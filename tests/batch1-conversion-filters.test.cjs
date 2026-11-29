'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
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
        payment: {status: 'observed', methods: ['支付宝', 'USDT']},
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
        payment: {status: 'observed', methods: ['微信支付']},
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
