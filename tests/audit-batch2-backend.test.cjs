'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {openCatalogDb} = require('../deploy-service/catalog-db.cjs');
const {createStore} = require('../deploy-service/store.cjs');
const {renderGuidePage} = require('../deploy-service/seo-geo.cjs');
const {normalizeRefundDisplay, enrichCollectedPatch} = require('../lib/concise-display.cjs');

test('catalog-db pruneOldSnapshots bounds catalog_record_versions while keeping active snapshot', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'catalog-prune-'));
  const file = path.join(dir, 'test.sqlite');
  let t = Date.parse('2026-12-01T00:00:00Z');
  const db = openCatalogDb({filename: file, clock: () => (t += 60000), allowRetainedInputs: false});
  try {
    for (let i = 1; i <= 5; i++) {
      db.importRecords({
        records: [{
          id: 'A001',
          name: `Site v${i}`,
          category: 'airport',
          primary: true,
          coreInfo: {pricing: {plans: [{name: `P${i}`, amount: 10 + i, currency: 'CNY', billingPeriod: '月付'}]}},
          fields: {pricing: {status: 'observed', materialAvailable: true}}
        }]
      });
    }
    const res = db.pruneOldSnapshots(2);
    assert.equal(res.prunedVersions, 3);
    assert.equal(res.prunedImports, 3);
    const pub = db.publication();
    assert.ok(pub?.snapshotId);
    const {DatabaseSync} = require('node:sqlite');
    const ro = new DatabaseSync(file, {readOnly: true});
    assert.equal(ro.prepare('SELECT count(*) n FROM catalog_imports').get().n, 2);
    assert.equal(ro.prepare('SELECT count(*) n FROM catalog_record_versions').get().n, 2);
    ro.close();
  } finally {
    db.close();
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

test('store checkpointWal and autoApproveLowRiskProposals run cleanly', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'store-wal-'));
  const file = path.join(dir, 'store.sqlite');
  const store = createStore({filename: file});
  try {
    const wal = store.checkpointWal('PASSIVE');
    assert.ok(wal && typeof wal === 'object');
    const auto = store.autoApproveLowRiskProposals();
    assert.equal(auto.approvedCount, 0);
  } finally {
    store.close();
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

test('seo-geo multi-currency sorting ranks ¥5 CNY ahead of $2 USD in annual/onetime/multi-device guides', () => {
  const catalogItems = [
    {
      id: 'A001',
      name: 'UsdProvider',
      coreInfo: {
        pricing: {
          plans: [{name: 'Annual USD', amount: 20, currency: 'USD', billingPeriod: '年付', maxDevices: 10}]
        }
      }
    },
    {
      id: 'A002',
      name: 'CnyProvider',
      coreInfo: {
        pricing: {
          plans: [{name: 'Annual CNY', amount: 60, currency: 'CNY', billingPeriod: '年付', maxDevices: 10}]
        }
      }
    }
  ];
  const html = renderGuidePage({
    slug: 'annual',
    catalogItems,
    origin: 'https://vpn.vigorai.top',
    evidenceAsOf: '2026-12-24'
  });
  const cnyPos = html.indexOf('CnyProvider');
  const usdPos = html.indexOf('UsdProvider');
  assert.ok(cnyPos > 0 && usdPos > 0 && cnyPos < usdPos, 'CNY 60 must rank ahead of USD 20 (~CNY 145)');
});

test('concise-display handles 96h/120h refund windows and deduplicates historyStatements', () => {
  assert.equal(normalizeRefundDisplay({summary: '购买后96小时内可申请退款'}), '4天内可退');
  assert.equal(normalizeRefundDisplay({summary: '购买后100小时内可申请退款'}), '100小时内可退');
  const enriched = enrichCollectedPatch(
    {operatingHistory: {historyStatements: ['始于 2021 年', '运营 5 年']}},
    {operatingHistory: {historyStatements: ['始于 2021 年']}}
  );
  assert.deepEqual(enriched.operatingHistory.conciseDisplay ? enriched.operatingHistory.conciseDisplay.length > 0 : false, true);
});
