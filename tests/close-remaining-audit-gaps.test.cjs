'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {extractReferralUrls, extractPrimaryReferralUrl} = require('../lib/referral-extractor.cjs');
const {checkAllReferrals} = require('../lib/referral-health.cjs');
const {makeNeedsSearch} = require('../lib/needs-search.cjs');
const {createStore} = require('../deploy-service/store.cjs');
const {createServer} = require('../deploy-service/server.cjs');

test('referral-extractor extracts same-origin HTTPS invite links and store.admitCollectedReferrals binds them automatically', async (t) => {
  const html = `
    <div>Your invite link: https://alpha.example/#/register?code=MYCODE88</div>
    <div>External link: https://evil.example/register?aff=bad</div>
  `;
  assert.deepEqual(
    extractReferralUrls({body: html, siteOrigin: 'https://alpha.example'}),
    ['https://alpha.example/#/register?code=MYCODE88']
  );
  assert.equal(
    extractPrimaryReferralUrl({body: html, siteOrigin: 'https://alpha.example'}),
    'https://alpha.example/#/register?code=MYCODE88'
  );

  const store = createStore({filename: ':memory:'});
  t.after(() => store.close());
  store.seedSites([{id: 'A001', entryUrl: 'https://alpha.example/', enabled: true}]);
  store.saveEvidence({
    siteId: 'A001',
    url: 'https://alpha.example/invite',
    body: html,
    kind: 'authorized_account_page',
    observedAt: '2026-11-29T00:00:00Z'
  });

  const out = store.admitCollectedReferrals();
  assert.equal(out.boundCount, 1);
  assert.equal(out.bound[0].url, 'https://alpha.example/#/register?code=MYCODE88');
  assert.equal(out.bound[0].status, 'verified_user_referral');
});

test('/go/:siteId redirects to verified referral URL, records privacy-safe clicks, and referral-health detects dead links', async (t) => {
  const store = createStore({filename: ':memory:'});
  t.after(() => store.close());
  store.seedSites([{id: 'A001', entryUrl: 'https://alpha.example/', enabled: true}]);
  const refUrl = 'https://alpha.example/register?code=USER99';
  const ev = store.saveEvidence({
    siteId: 'A001',
    url: 'https://alpha.example/account',
    body: 'Invite: ' + refUrl,
    kind: 'authorized_account_page',
    observedAt: '2026-11-29T00:00:00Z'
  });
  store.setReferral({siteId: 'A001', url: refUrl, disclosure: '用户推荐链接', evidenceId: ev.id});

  const token = 'close-gaps-admin-9f8e7d6c5b4a3210-strong';
  const server = createServer({store, adminToken: token});
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;

  // Public redirect without following
  const goRes = await fetch(`${base}/go/A001`, {redirect: 'manual'});
  assert.equal(goRes.status, 302);
  assert.equal(goRes.headers.get('location'), refUrl);

  // Admin click stats
  const statsRes = await fetch(`${base}/api/admin/referrals/stats?days=7`, {headers: {Authorization: 'Bearer ' + token}});
  assert.equal(statsRes.status, 200);
  const stats = await statsRes.json();
  assert.equal(stats.totalClicks, 1);
  assert.equal(stats.bySite[0].siteId, 'A001');
  assert.equal(stats.bySite[0].linkType, 'verified_user_referral');

  // Referral health checker with mocked fetch
  const health = await checkAllReferrals(
    [
      {siteId: 'A001', url: 'https://ok.example/ref?code=1'},
      {siteId: 'A002', url: 'https://moved.example/ref?code=2'},
      {siteId: 'A003', url: 'https://dead.example/ref?code=3'}
    ],
    {
      fetchImpl: async (url) => {
        if (url.includes('ok.example')) return {status: 200, headers: new Headers()};
        if (url.includes('moved.example')) return {status: 302, headers: new Headers({location: 'https://newdomain.example/'})};
        return {status: 404, headers: new Headers()};
      }
    }
  );
  assert.equal(health.total, 3);
  assert.equal(health.okCount, 2);
  assert.equal(health.deadCount, 1);
  assert.equal(health.originChangedCount, 1);
});

test('needs-search currency=ALL ranks cross-currency plans in reference CNY equivalent', () => {
  const catalog = [
    {
      id: 'A001',
      name: 'CNYAir',
      officialUrl: 'https://cny.example',
      coreInfo: {
        pricing: {
          plans: [{name: 'P1', amount: 25, currency: 'CNY', billingPeriod: '月付', quota: '每月 100 GB', amountBasis: 'original_billing_period_total', observedAt: '2026-11-29T00:00:00Z', sourceIds: ['S1']}]
        }
      }
    },
    {
      id: 'A002',
      name: 'USDAir',
      officialUrl: 'https://usd.example',
      coreInfo: {
        pricing: {
          plans: [{name: 'P2', amount: 2, currency: 'USD', billingPeriod: '月付', quota: '每月 100 GB', amountBasis: 'original_billing_period_total', observedAt: '2026-11-29T00:00:00Z', sourceIds: ['S2']}]
        }
      }
    }
  ];
  const search = makeNeedsSearch({evidenceAsOf: '2026-11-29T00:00:00Z', rawExport: () => ({snapshotId: 's1', catalog})});
  const res = search.search({view: 'plans', currency: 'ALL', maxMonthly: '20'});
  assert.equal(res.total, 1);
  assert.equal(res.items[0].id, 'A002');
  assert.equal(res.items[0].comparison.referenceCurrency, 'CNY');
  assert.ok(res.limitations[0].includes('参考汇率'));
});

test('autoApproveLowRiskProposals approves <=5% pricing tweaks and skips large jumps or policy edits', async (t) => {
  const store = createStore({filename: ':memory:'});
  t.after(() => store.close());
  store.seedSites([
    {id: 'A001', entryUrl: 'https://a1.example/', enabled: true, initialDocument: {pricing: {plans: [{name: 'Std', amount: 100, currency: 'CNY', billingPeriod: '年付', quota: '每月 100 GB'}]}}},
    {id: 'A002', entryUrl: 'https://a2.example/', enabled: true, initialDocument: {pricing: {plans: [{name: 'Std', amount: 100, currency: 'CNY', billingPeriod: '年付', quota: '每月 100 GB'}]}}}
  ]);
  const ev1 = store.saveEvidence({siteId: 'A001', url: 'https://a1.example/p', body: '103', kind: 'page', observedAt: '2026-11-29T00:00:00Z'});
  const ev2 = store.saveEvidence({siteId: 'A002', url: 'https://a2.example/p', body: '150', kind: 'page', observedAt: '2026-11-29T00:00:00Z'});
  store.createProposal({siteId: 'A001', patch: {pricing: {plans: [{name: 'Std', amount: 103, currency: 'CNY', billingPeriod: '年付', quota: '每月 100 GB'}]}}, evidenceIds: [ev1.id], expectedRevision: 0});
  store.createProposal({siteId: 'A002', patch: {pricing: {plans: [{name: 'Std', amount: 150, currency: 'CNY', billingPeriod: '年付', quota: '每月 100 GB'}]}}, evidenceIds: [ev2.id], expectedRevision: 0});

  const result = store.autoApproveLowRiskProposals({maxPriceDeltaPct: 0.05});
  assert.equal(result.approvedCount, 1);
  assert.equal(result.skippedCount, 1);
  assert.equal(result.approved[0].siteId, 'A001');
  assert.equal(store.getSite('A001').revision, 1);
  assert.equal(store.getSite('A002').revision, 0);
});
