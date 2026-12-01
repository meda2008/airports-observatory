'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {openCatalogDb} = require('../deploy-service/catalog-db.cjs');
const {openControlStore} = require('../deploy-service/control-store.cjs');
const {makeNeedsSearch} = require('../lib/needs-search.cjs');
const {createStore} = require('../deploy-service/store.cjs');
const {createServer} = require('../deploy-service/server.cjs');

function fixtureService() {
  const catalog = [
    {
      id: 'A001',
      name: 'AlphaAir',
      officialUrl: 'https://alpha.example',
      coreInfo: {
        website: {url: 'https://alpha.example'},
        payment: {status: 'observed', methods: ['支付宝', 'USDT'], sourceIds: ['S1']},
        refund: {status: 'observed', summary: '3 天内支持退款'},
        pricing: {
          plans: [
            {name: 'Lite', amount: 15, currency: 'CNY', billingPeriod: '月付', quota: '每月 100 GB', amountBasis: 'original_billing_period_total', observedAt: '2026-11-20T00:00:00Z', sourceIds: ['S1']},
            {name: 'Pro', amount: 30, currency: 'CNY', billingPeriod: '月付', quota: '每月 300 GB', amountBasis: 'original_billing_period_total', observedAt: '2026-11-20T00:00:00Z', sourceIds: ['S1']}
          ]
        }
      }
    },
    {
      id: 'A002',
      name: 'BetaAir',
      officialUrl: 'https://beta.example',
      coreInfo: {
        website: {url: 'https://beta.example'},
        payment: {status: 'observed', methods: ['微信支付'], sourceIds: ['S2']},
        refund: {status: 'observed', summary: '不支持退款'},
        pricing: {
          plans: [
            {name: 'Starter', amount: 12, currency: 'CNY', billingPeriod: '月付', quota: '每月 50 GB', amountBasis: 'original_billing_period_total', observedAt: '2026-11-20T00:00:00Z', sourceIds: ['S2']}
          ]
        }
      }
    }
  ];
  return {evidenceAsOf: '2026-11-20T00:00:00Z', rawExport: () => ({snapshotId: 'snap-1', evidenceAsOf: '2026-11-20T00:00:00Z', catalog})};
}

test('needs-search filters plans by minQuotaGB and payment and exposes paymentSummary/refundSummary', () => {
  const search = makeNeedsSearch(fixtureService());
  const byQuota = search.search({view: 'plans', currency: 'CNY', minQuotaGB: '200'});
  assert.equal(byQuota.total, 1);
  assert.equal(byQuota.items[0].plan.name, 'Pro');
  assert.equal(byQuota.items[0].paymentSummary, '支付宝 / USDT');
  assert.equal(byQuota.items[0].refundSummary, '3 天内支持退款');

  const byPayment = search.search({view: 'plans', currency: 'CNY', payment: '微信'});
  assert.equal(byPayment.total, 1);
  assert.equal(byPayment.items[0].id, 'A002');

  assert.throws(() => search.search({view: 'plans', minQuotaGB: '-10'}), /最低月流量/);
});

test('store.referralCoverage detects missing and origin-mismatched referrals and DELETE /api/admin/referrals removes bindings', async (t) => {
  const store = createStore({filename: ':memory:'});
  t.after(() => store.close());
  store.seedSites([
    {id: 'A001', entryUrl: 'https://alpha.example', enabled: true},
    {id: 'A002', entryUrl: 'https://beta.example', enabled: true}
  ]);
  const url = 'https://alpha.example/register?code=USER123';
  const ev = store.saveEvidence({
    siteId: 'A001',
    url: 'https://alpha.example/account',
    body: 'My invite link: ' + url,
    kind: 'authorized_account_page',
    observedAt: '2026-11-20T00:00:00Z'
  });
  store.setReferral({siteId: 'A001', url, disclosure: '用户推荐链接', evidenceId: ev.id});

  const cov1 = store.referralCoverage();
  assert.equal(cov1.totalSites, 2);
  assert.equal(cov1.boundCount, 1);
  assert.equal(cov1.missingCount, 1);
  assert.equal(cov1.originMismatchCount, 0);

  // Simulate airport domain change on A001 -> coverage must flag origin mismatch
  store.seedSites([{id: 'A001', entryUrl: 'https://alpha-new.example', enabled: true}]);
  const cov2 = store.referralCoverage();
  assert.equal(cov2.boundCount, 0);
  assert.equal(cov2.originMismatchCount, 1);
  assert.equal(cov2.mismatchedSites[0].siteId, 'A001');

  // Test HTTP GET coverage & DELETE endpoint
  const server = createServer({store, adminToken: 'batch1-strong-admin-token-1234567890'});
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const headers = {Authorization: 'Bearer batch1-strong-admin-token-1234567890'};

  const getRes = await fetch(`${base}/api/admin/referrals`, {headers});
  assert.equal(getRes.status, 200);
  const getBody = await getRes.json();
  assert.equal(getBody.coverage.originMismatchCount, 1);

  const delRes = await fetch(`${base}/api/admin/referrals?siteId=A001`, {method: 'DELETE', headers});
  assert.equal(delRes.status, 200);
  const delBody = await delRes.json();
  assert.equal(delBody.deleted, true);
  assert.equal(store.listReferrals().length, 0);
});

function referralFixture(t, {profiles = false} = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'airport-referral-'));
  const filename = path.join(root, 'catalog.sqlite');
  const store = createStore({filename});
  const catalog = openCatalogDb({filename, store, root});
  const control = profiles ? openControlStore({filename, store}) : null;
  const token = 'referral-fixture-admin-token-123456789';
  const server = createServer({store, catalogDb: catalog, adminToken: token});
  t.after(async () => {
    if (server.listening) await new Promise(resolve => server.close(resolve));
    control?.close();
    catalog.close();
    store.close();
    fs.rmSync(root, {recursive: true, force: true});
  });
  const listen = async () => {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    return async (route, method = 'GET') => {
      const res = await fetch(`http://127.0.0.1:${server.address().port}${route}`, {method, headers: {Authorization: `Bearer ${token}`}});
      assert.equal(res.status, 200, route);
      return res.json();
    };
  };
  return {root, filename, store, catalog, control, listen};
}

const observedAt = '2026-11-20T00:00:00Z';
const importedURL = 'https://alpha.example/register?invite=imported-fixture';
function retainedReferral(row, props = {}) {
  return {
    ...row,
    primary: true,
    fields: {referral: {status: 'verified_user_referral', materialAvailable: true, missing: false, sourceIds: ['imported-proof']}},
    sourceEvidence: [{id: 'imported-proof', url: 'https://alpha.example/account', kind: 'authorized_account_page'}],
    importedReferral: {
      recordId: row.id, url: importedURL, owner: 'user', status: 'verified_user_referral',
      sourceIds: ['imported-proof'], evidenceId: 'imported-proof', disclosure: 'Imported fixture disclosure', verifiedAt: observedAt, ...props
    }
  };
}

async function assertReferralSurfaces(get, {url, sourceId, type = 'official_fallback', covered = 0, missing = 1, id = 'A001'} = {}) {
  const detail = (await get(`/api/airports/${id}`)).item;
  const directory = (await get(`/api/catalog?q=${id}`)).items[0];
  const card = (await get(`/api/catalog?view=card&q=${id}`)).items[0];
  const search = (await get(`/api/search?view=plans&q=${id}`)).items[0];
  const groupedSearch = (await get(`/api/search?q=${id}`)).items[0];
  const stats = await get('/api/stats');
  for (const row of [detail, directory, card, search, groupedSearch]) {
    assert.equal(row.link.type, type);
    if (url !== undefined) assert.equal(row.link.url, url);
  }
  for (const row of [detail, directory]) {
    assert.equal(row.fields.referral.status, sourceId ? 'verified_user_referral' : 'not_confirmed');
    assert.equal(row.fields.referral.materialAvailable, Boolean(sourceId));
    assert.equal(row.fields.referral.missing, !sourceId);
    assert.deepEqual(row.fields.referral.sourceIds, sourceId ? [sourceId] : []);
  }
  assert.equal(stats.counts.ownedReferrals, covered);
  assert.deepEqual(stats.coverage.referral, {materialAvailable: covered, missing});
}

function saveReferralEvidence(store, siteId, url, captureUrl = `${new URL(url).origin}/account`) {
  return store.saveEvidence({siteId, url: captureUrl, body: `Fixture referral: ${url}`, kind: 'authorized_account_page', observedAt});
}

test('imported referrals are revocable without a collector site and cannot reappear after reconciliation or reopening', async t => {
  const {filename, root, store, catalog, listen} = referralFixture(t);
  const [alpha] = fixtureService().rawExport().catalog;
  const retained = retainedReferral(alpha);
  catalog.importRecords({records: [retained]});
  const get = await listen();
  assert.equal(store.getSite('A001'), undefined);
  await assertReferralSurfaces(get, {url: importedURL, type: 'verified_user_referral', sourceId: 'imported-proof', covered: 1, missing: 0});
  let admin = await get('/api/admin/referrals');
  assert.equal(admin.items[0].siteId, 'A001');
  assert.equal(admin.coverage.boundCount, 1);
  assert.deepEqual(await get('/api/admin/referrals?siteId=A001', 'DELETE'), {siteId: 'A001', deleted: true});
  await assertReferralSurfaces(get, {url: 'https://alpha.example/'});
  assert.equal(catalog.exportBundle().records[0].importedReferral, null);
  assert.equal(catalog.exportBundle().records[0].fields.referral.materialAvailable, false);
  assert.deepEqual(await get('/api/admin/referrals?siteId=A001', 'DELETE'), {siteId: 'A001', deleted: false});
  admin = await get('/api/admin/referrals');
  assert.deepEqual(admin.items, []);
  assert.equal(admin.coverage.boundCount, 0);
  assert.equal(admin.coverage.missingCount, 1);

  catalog.sync();
  catalog.importRecords({records: [retained]}); // Replay stale imported material.
  const reopened = openCatalogDb({filename, root}); // No store object needed on the read side.
  try {
    assert.equal(reopened.detail('A001').item.link.type, 'official_fallback');
    assert.equal(reopened.search({view: 'plans'}).items[0].link.type, 'official_fallback');
    assert.equal(reopened.stats().counts.ownedReferrals, 0);
  } finally { reopened.close(); }
  await assertReferralSurfaces(get);

  store.seedSites([{id: 'A001', entryUrl: 'https://alpha.example/'}]);
  const localURL = 'https://alpha.example/register?invite=local-fixture';
  const evidence = saveReferralEvidence(store, 'A001', localURL);
  store.setReferral({siteId: 'A001', url: localURL, disclosure: 'Local fixture disclosure', evidenceId: evidence.id});
  await assertReferralSurfaces(get, {url: localURL, type: 'verified_user_referral', sourceId: evidence.id, covered: 1, missing: 0});
  catalog.sync();
  assert.equal(catalog.exportBundle().records[0].importedReferral.url, localURL);
  assert.deepEqual(await get('/api/admin/referrals?siteId=A001', 'DELETE'), {siteId: 'A001', deleted: true});
  await assertReferralSurfaces(get);
});

test('current profile and published origin both gate referrals, and mismatches never inflate coverage', async t => {
  const {store, catalog, control, listen} = referralFixture(t, {profiles: true});
  const [alpha, beta] = fixtureService().rawExport().catalog;
  store.seedSites([{id: 'A001', entryUrl: 'https://stale-seed.example/'}]);
  control.initializeProfiles([{recordId: 'A001', entryUrl: 'https://alpha.example/'}]);
  const bad = retainedReferral(beta, {url: 'https://beta.example/invite?code=bad', sourceIds: ['unbound-source']});
  const retained = retainedReferral(alpha);
  catalog.importRecords({records: [retained, bad]});
  const get = await listen();
  await assertReferralSurfaces(get, {url: importedURL, type: 'verified_user_referral', sourceId: 'imported-proof', covered: 1, missing: 1});
  assert.equal(catalog.detail('A002').item.link.type, 'official_fallback');
  assert.equal(store.referralCoverage().boundCount, 1);

  const localURL = 'https://alpha.example/register?invite=profile-fixture';
  const evidence = saveReferralEvidence(store, 'A001', localURL);
  const set = (url, proof) => store.setReferral({siteId: 'A001', url, disclosure: 'Fixture disclosure', evidenceId: proof.id});
  assert.throws(() => set(localURL, saveReferralEvidence(store, 'A001', localURL, 'https://other.example/account')), /evidence origin mismatch/);
  assert.equal(set(localURL, evidence).url, localURL); // Current profile wins over the old sites.config seed.
  await assertReferralSurfaces(get, {url: localURL, type: 'verified_user_referral', sourceId: evidence.id, covered: 1, missing: 1});

  control.updateProfile('A001', {expectedRevision: 1, config: {entryUrl: 'https://alpha.example:8443/', allowedHosts: ['alpha.example']}});
  await assertReferralSurfaces(get, {url: 'https://alpha.example/', missing: 2});
  assert.equal(store.referralCoverage().mismatchedSites[0].authority, 'profile');
  assert.throws(() => set(localURL, evidence), /Referral origin mismatch/);

  control.updateProfile('A001', {expectedRevision: 2, config: {entryUrl: 'https://alpha.example/'}});
  const moved = {...retained, coreInfo: {...retained.coreInfo, website: {url: 'https://alpha-new.example/'}}};
  catalog.importRecords({records: [moved, bad]});
  await assertReferralSurfaces(get, {url: 'https://alpha-new.example/', missing: 2});
  const coverage = store.referralCoverage();
  assert.equal(coverage.boundCount, 0);
  assert.equal(coverage.missingCount, 1);
  assert.equal(coverage.originMismatchCount, 1);
  assert.equal(coverage.mismatchedSites[0].authority, 'published');
  assert.throws(() => set(localURL, evidence), /Referral origin mismatch/);

  catalog.importRecords({records: [retained, bad]});
  assert.equal(catalog.detail('A001').item.link.url, localURL);
  assert.deepEqual(await get('/api/admin/referrals?siteId=A001', 'DELETE'), {siteId: 'A001', deleted: true});
  // Deleting the local override also suppresses the still-current import.
  await assertReferralSurfaces(get, {url: 'https://alpha.example/', missing: 2});
});
