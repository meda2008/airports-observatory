'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');

const {createPublicGateway} = require('../deploy-service/three-services/public-gateway.cjs');
const {HostRateLimiter} = require('../lib/base-site-collector.cjs');
const {comparison, makeNeedsSearch} = require('../lib/needs-search.cjs');
const {customerSummary} = require('../lib/customer-summary.cjs');
const {extractKnown} = require('../collection/url-collectors/index.cjs');
const {createServer} = require('../deploy-service/server.cjs');
const {createStore} = require('../deploy-service/store.cjs');

function mockRes() {
  const headers = {};
  return {
    statusCode: 200,
    headers,
    body: '',
    setHeader(k, v) { headers[String(k).toLowerCase()] = v; },
    getHeader(k) { return headers[String(k).toLowerCase()]; },
    writeHead(code, h = {}) {
      this.statusCode = code;
      for (const [k, v] of Object.entries(h)) headers[String(k).toLowerCase()] = v;
    },
    end(chunk = '') { this.body += String(chunk || ''); }
  };
}

test('public-gateway allows /theme-toggle.js on adminHost and rate-limits Basic Auth failures', () => {
  const token = 'Strong-Admin-Token-For-Gateway-Test-2026!';
  const gw = createPublicGateway({
    publicWebHosts: ['vpn.vigorai.top'],
    publicApiHost: 'api.example.invalid',
    adminHost: 'admin.example.invalid',
    frontendOrigin: 'https://vpn.vigorai.top',
    adminToken: token
  });

  const themeRes = mockRes();
  const themeDecision = gw(
    {method: 'GET', headers: {host: 'admin.example.invalid'}, socket: {remoteAddress: '198.51.100.8'}},
    themeRes,
    '/theme-toggle.js'
  );
  assert.equal(themeDecision.handled, undefined);

  const badAuth = 'Basic ' + Buffer.from('admin:wrong-pass').toString('base64');
  let lastRes = null;
  for (let i = 0; i < 25; i++) {
    lastRes = mockRes();
    gw(
      {method: 'GET', headers: {host: 'admin.example.invalid', authorization: badAuth}, socket: {remoteAddress: '198.51.100.7'}},
      lastRes,
      '/api/admin/status'
    );
  }
  assert.equal(lastRes.statusCode, 429);
  assert.ok(Number(lastRes.headers['retry-after']) >= 1);
});

test('HostRateLimiter cleans up queues Map after tasks settle', async () => {
  let now = 1000;
  const limiter = new HostRateLimiter({minIntervalMs: 10, jitterMs: 0, clock: () => now, sleepImpl: async (ms) => { now += ms; }});
  await Promise.all([
    limiter.schedule('example.com', async () => 1),
    limiter.schedule('example.com', async () => 2),
    limiter.schedule('other.example', async () => 3)
  ]);
  assert.equal(limiter.queues.size, 0);
});

test('needs-search ranks card/multi-year periods and allows CNY text budget with currency=ALL', () => {
  const base = {
    name: 'Standard',
    amount: 240,
    currency: 'CNY',
    billingPeriod: '两年付',
    amountBasis: 'original_billing_period_total',
    quota: '每月100GB',
    sourceIds: ['src-1'],
    observedAt: '2026-12-01T00:00:00Z'
  };
  const twoYear = comparison(base, 'CNY');
  assert.ok(twoYear);
  assert.equal(twoYear.months, 24);
  assert.equal(twoYear.monthlyAmount, 10);

  const monthCard = comparison({...base, amount: 25, billingPeriod: '月卡'}, 'CNY');
  assert.ok(monthCard);
  assert.equal(monthCard.months, 1);

  const rec = {
    id: 'A001',
    name: 'TestAirport',
    officialUrl: 'https://test.example',
    coreInfo: {pricing: {plans: [base]}}
  };
  const search = makeNeedsSearch({rawExport: () => ({catalog: [rec]})});
  const res = search.search({currency: 'ALL', needs: '每月30元以内'});
  assert.equal(res.status, 'ranked_advertised_prices');
  assert.equal(res.items.length, 1);
});

test('v2board-generic-native-plans matches via extractKnown and propagates currency + payment methods', () => {
  const observedAt = '2026-12-10T00:00:00Z';
  const observations = [
    {
      evidenceId: 'ev-cfg',
      url: 'https://panel.example.org/api/v1/guest/comm/config',
      observedAt,
      metadata: {representation: 'v2board_generic_native_guest_config_json'},
      body: JSON.stringify({data: {currency: 'CNY', currency_symbol: '¥'}})
    },
    {
      evidenceId: 'ev-plan',
      url: 'https://panel.example.org/api/v1/user/plan/fetch',
      observedAt,
      metadata: {representation: 'v2board_generic_native_plan_json'},
      body: JSON.stringify({data: [{name: 'Lite', transfer_enable: 100, month_price: 1500, show: 1}]})
    },
    {
      evidenceId: 'ev-pay',
      url: 'https://panel.example.org/api/v1/user/order/getPaymentMethod',
      observedAt,
      metadata: {representation: 'v2board_generic_native_payment_methods_json'},
      body: JSON.stringify({data: [{name: 'Alipay', payment: 'alipay'}, {name: 'USDT TRC20', payment: 'usdt'}]})
    }
  ];
  const result = extractKnown(observations, {recordId: 'A032'});
  assert.ok(result && result.patch);
  assert.equal(result.patch.pricing.plans[0].currency, 'CNY');
  assert.equal(result.patch.pricing.plans[0].amount, 15);
  assert.deepEqual(result.patch.payment.methods, ['支付宝', 'USDT']);
});

test('customerSummary suppresses payment methods when status is unconfirmed or evidenceLevel is unknown', () => {
  const hidden1 = customerSummary({}, {payment: {status: 'not_confirmed', methods: ['支付宝']}});
  assert.deepEqual(hidden1.paymentMethods, []);
  const hidden2 = customerSummary({}, {payment: {status: 'page_observed_unverified', evidenceLevel: 'unknown', methods: ['支付宝']}});
  assert.deepEqual(hidden2.paymentMethods, []);
  const shown = customerSummary({}, {payment: {status: 'page_observed_unverified', methods: ['支付宝', 'USDT']}});
  assert.deepEqual(shown.paymentMethods, ['支付宝', 'USDT']);
});

test('server supports HEAD on mailbox-privacy/measurement-status and blocks locked-out IPs before secret check', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'airports-hardening-'));
  const store = createStore({filename: path.join(dir, 'test.sqlite')});
  const token = 'Server-Lockout-Test-Admin-Token-2026!';
  const server = createServer({serviceProvider: () => ({rawExport: () => ({catalog: []})}), store, adminToken: token});
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    store.close();
    fs.rmSync(dir, {recursive: true, force: true});
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const {port} = server.address();
  const base = `http://127.0.0.1:${port}`;

  const head1 = await fetch(`${base}/api/mailbox-privacy`, {method: 'HEAD'});
  assert.equal(head1.status, 200);
  const head2 = await fetch(`${base}/api/measurement-status`, {method: 'HEAD'});
  assert.equal(head2.status, 200);

  for (let i = 0; i < 20; i++) {
    await fetch(`${base}/api/admin/auth/login`, {
      method: 'POST',
      headers: {'content-type': 'application/json'},
      body: JSON.stringify({token: 'wrong-token-' + i})
    });
  }
  const locked = await fetch(`${base}/api/admin/auth/login`, {
    method: 'POST',
    headers: {'content-type': 'application/json'},
    body: JSON.stringify({token})
  });
  assert.equal(locked.status, 429);
});
