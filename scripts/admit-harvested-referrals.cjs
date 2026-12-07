'use strict';
/**
 * Admit verified same-origin user referrals from a collect-referrals.cjs harvest JSON
 * into the collector SQLite store via saveEvidence(kind='authorized_account_page') + setReferral() + catalogDb.sync().
 */
const fs = require('node:fs');
const { createStore } = require('/app/deploy-service/store.cjs');
const { openCatalogDb } = require('/app/deploy-service/catalog-db.cjs');

const HARVEST_PATH = process.argv[2] || '/collector-state/referral-harvest-v8-20261206.json';
const DB_PATH = process.env.STORE_FILE || '/data/collector.sqlite';
const DISCLOSURE = '此链接来自维护者本人账号；通过链接注册或购买，维护者可能获得返佣。推荐收益不参与数据判断或价格排序。';

function admitHarvest(harvestPath = HARVEST_PATH, dbPath = DB_PATH) {
  const report = JSON.parse(fs.readFileSync(harvestPath, 'utf8').replace(/^\uFEFF/, ''));
  const store = createStore({ filename: dbPath });
  const catalogDb = openCatalogDb({ filename: dbPath, store, root: '/app' });
  const admitted = [];
  const skipped = [];

  try {
    const existing = new Map(store.listReferrals().map(r => [r.siteId, r]));
    const observedAt = report.generatedAt || new Date().toISOString();

    for (const item of (report.collected || [])) {
      const site = store.getSite(item.id);
      if (!site || !site.config?.entryUrl) {
        skipped.push({ id: item.id, reason: 'site_not_in_store' });
        continue;
      }
      let entryOrigin, refOrigin;
      try {
        entryOrigin = new URL(site.config.entryUrl).origin;
        refOrigin = new URL(item.referralUrl).origin;
      } catch {
        skipped.push({ id: item.id, reason: 'invalid_url' });
        continue;
      }
      if (entryOrigin !== refOrigin) {
        skipped.push({ id: item.id, reason: 'dedicated_affiliate_domain', entryOrigin, refOrigin });
        continue;
      }
      const prev = existing.get(item.id);
      if (prev && prev.status === 'verified_user_referral' && prev.url === item.referralUrl) {
        skipped.push({ id: item.id, reason: 'already_bound' });
        continue;
      }

      const ev = store.saveEvidence({
        siteId: item.id,
        url: item.portalOrigin || entryOrigin,
        body: `Verified owned referral observed for ${item.name} (${item.id}) via ${item.method}:\n${item.referralUrl}`,
        observedAt,
        kind: 'authorized_account_page',
      });
      const res = store.setReferral({
        siteId: item.id,
        url: item.referralUrl,
        disclosure: DISCLOSURE,
        evidenceId: ev.evidenceId,
      });
      admitted.push({ id: item.id, name: item.name, url: item.referralUrl, status: res.status });
    }

    const syncRes = catalogDb.sync();
    const refCov = store.referralCoverage();
    return {
      admittedCount: admitted.length,
      skippedCount: skipped.length,
      admitted,
      skipped,
      snapshotId: syncRes.snapshotId,
      referralCoverage: {
        totalSites: refCov.totalSites,
        boundCount: refCov.boundCount,
        missingCount: refCov.missingCount,
      },
    };
  } finally {
    catalogDb.close();
    store.close();
  }
}

if (require.main === module) {
  console.log(JSON.stringify(admitHarvest(), null, 2));
}
module.exports = { admitHarvest };
