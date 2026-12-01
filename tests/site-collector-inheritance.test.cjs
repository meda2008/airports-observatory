'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {BaseSiteCollector, HostRateLimiter} = require('../lib/base-site-collector.cjs');
const {
  GenericSiteCollector,
  V2BoardSiteCollector,
  WhmcsSiteCollector,
  DocumentSiteCollector,
  FlyBitSiteCollector,
  registerSiteCollector,
  createSiteCollector,
  loadConfiguredCollectors
} = require('../lib/site-collectors-factory.cjs');

const noopSleep = async () => {};

test('all adapter and custom per-site collectors inherit from BaseSiteCollector and load from backend profile registry', () => {
  const configured = loadConfiguredCollectors({enabledOnly: true, sleepImpl: noopSleep});
  assert.ok(configured.length > 50, 'should load backend-configured per-site collectors');
  for (const c of configured) {
    assert.ok(c instanceof BaseSiteCollector, `${c.siteId} must inherit from BaseSiteCollector`);
  }
  const adapters = [
    ['generic', GenericSiteCollector],
    ['v2board', V2BoardSiteCollector],
    ['whmcs', WhmcsSiteCollector],
    ['document_site', DocumentSiteCollector],
    ['flybit', FlyBitSiteCollector]
  ];
  for (const [adapter, Cls] of adapters) {
    const inst = createSiteCollector({recordId: 'A901', name: 'Test', entryUrl: 'https://demo.example.org/', allowedHosts: ['demo.example.org'], adapter}, {sleepImpl: noopSleep});
    assert.ok(inst instanceof Cls);
    assert.ok(inst instanceof BaseSiteCollector);
  }
  class CustomA999Collector extends V2BoardSiteCollector {}
  registerSiteCollector('A999', CustomA999Collector);
  const custom = createSiteCollector({recordId: 'A999', name: 'Custom', entryUrl: 'https://demo.example.org/', allowedHosts: ['demo.example.org'], adapter: 'generic'}, {sleepImpl: noopSleep});
  assert.ok(custom instanceof CustomA999Collector);
  assert.ok(custom instanceof BaseSiteCollector);
});

test('BaseSiteCollector retries 429 with Retry-After and 503 with backoff under HostRateLimiter', async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls++;
    if (calls === 1) return {status: 429, url: 'https://rate.example.org/', headers: new Map([['retry-after', '1']]), text: async () => 'rate limited'};
    if (calls === 2) return {status: 503, url: 'https://rate.example.org/', headers: new Map(), text: async () => 'service unavailable'};
    return {
      status: 200,
      url: 'https://rate.example.org/',
      headers: new Map(),
      text: async () => '<html><title>Rate Demo</title><body><p>支持支付宝付款，购买后7天无理由退款。</p>' + '说明正文 '.repeat(25) + '</body></html>'
    };
  };
  const collector = createSiteCollector(
    {recordId: 'A902', name: 'RateDemo', entryUrl: 'https://rate.example.org/', allowedHosts: ['rate.example.org'], adapter: 'generic'},
    {fetchImpl, rateLimiter: new HostRateLimiter({minIntervalMs: 1, sleepImpl: noopSleep}), sleepImpl: noopSleep}
  );
  const res = await collector.collect({missingFields: ['payment', 'refund']});
  assert.equal(res.status, 'observed');
  assert.equal(res.metrics.retries, 2);
  assert.deepEqual(res.matchedFields.sort(), ['payment', 'refund']);
});

test('V2Board SPA empty shell automatically probes public guest API and extracts config/plan hints', async () => {
  const fetchImpl = async (url) => {
    if (url === 'https://spa.example.org/') {
      return {status: 200, url, headers: new Map(), text: async () => '<html><head><title>V2Board</title></head><body><div id="app"></div><script>window.settings={}</script></body></html>'};
    }
    if (url === 'https://spa.example.org/api/v1/guest/comm/config') {
      return {
        status: 200,
        url,
        headers: new Map(),
        text: async () => JSON.stringify({
          data: {
            app_name: 'DemoV2',
            app_description: '严格无日志隐私保护，支持支付宝与USDT，不支持退款。',
            currency: 'CNY',
            tos_url: 'https://spa.example.org/tos'
          }
        })
      };
    }
    if (url === 'https://spa.example.org/api/v1/guest/plan/fetch') {
      return {
        status: 200,
        url,
        headers: new Map(),
        text: async () => JSON.stringify({
          data: [{name: '标准版', transfer_enable: 200, month_price: 2000, content: '支持 Clash 与 Shadowrocket 客户端'}]
        })
      };
    }
    return {status: 404, url, headers: new Map(), text: async () => 'not found'};
  };

  const collector = createSiteCollector(
    {recordId: 'A903', name: 'DemoV2', entryUrl: 'https://spa.example.org/', allowedHosts: ['spa.example.org'], adapter: 'v2board'},
    {fetchImpl, rateLimiter: new HostRateLimiter({minIntervalMs: 1, sleepImpl: noopSleep}), sleepImpl: noopSleep}
  );
  const res = await collector.collect({missingFields: ['privacy', 'refund', 'payment', 'compatibility']});
  assert.equal(res.status, 'observed');
  assert.ok(res.strategyUsed.includes('guest_api'));
  assert.deepEqual(res.matchedFields.sort(), ['compatibility', 'payment', 'privacy', 'refund']);
});

test('BaseSiteCollector upgrades SPA empty shell to Playwright browser rendering when browser is available', async () => {
  const fetchImpl = async (url) => ({
    status: 200, url, headers: new Map(), text: async () => '<html><body><div id="root"></div></body></html>'
  });
  const fakeBrowser = {
    newContext: async () => ({
      routeWebSocket: async () => {},
      route: async () => {},
      newPage: async () => ({
        goto: async () => {},
        waitForLoadState: async () => {},
        evaluate: async () => ({
          url: 'https://hyd.example.org/',
          title: 'Hydrated SPA',
          text: '欢迎使用 Hydrated 服务，我们承诺不记录用户日志，隐私条款详见官网，支持支付宝付款。'.repeat(3),
          links: [],
          passwordForm: false
        })
      }),
      close: async () => {}
    })
  };
  const collector = createSiteCollector(
    {recordId: 'A904', name: 'Hydrated', entryUrl: 'https://hyd.example.org/', allowedHosts: ['hyd.example.org'], adapter: 'generic', guestApiPaths: []},
    {fetchImpl, browser: fakeBrowser, rateLimiter: new HostRateLimiter({minIntervalMs: 1, sleepImpl: noopSleep}), sleepImpl: noopSleep}
  );
  collector.getGuestApiPaths = () => [];
  const res = await collector.collect({missingFields: ['privacy', 'payment']});
  assert.equal(res.status, 'observed');
  assert.equal(res.metrics.browserUsed, true);
  assert.ok(res.strategyUsed.includes('browser_spa'));
  assert.deepEqual(res.matchedFields.sort(), ['payment', 'privacy']);
});

test('login_required falls back to same-origin public policy paths while needs_human_verification creates checkpoint without bypass', async () => {
  const loginFetch = async (url) => {
    if (url === 'https://login.example.org/login') {
      return {status: 200, url, headers: new Map(), text: async () => '<html><title>Login</title><body><form><input type="password"></form></body></html>'};
    }
    if (url === 'https://login.example.org/tos') {
      return {status: 200, url, headers: new Map(), text: async () => '<html><title>TOS</title><body><p>服务条款：虚拟商品一经售出不支持退款，我们高度重视用户隐私保护。</p>' + '条款详情 '.repeat(25) + '</body></html>'};
    }
    return {status: 404, url, headers: new Map(), text: async () => '404'};
  };
  const loginCollector = createSiteCollector(
    {recordId: 'A905', name: 'LoginSite', entryUrl: 'https://login.example.org/login', allowedHosts: ['login.example.org'], adapter: 'generic'},
    {fetchImpl: loginFetch, rateLimiter: new HostRateLimiter({minIntervalMs: 1, sleepImpl: noopSleep}), sleepImpl: noopSleep}
  );
  const loginRes = await loginCollector.collect({missingFields: ['refund', 'privacy']});
  assert.equal(loginRes.status, 'observed');
  assert.deepEqual(loginRes.matchedFields.sort(), ['privacy', 'refund']);

  const cfFetch = async (url) => ({
    status: 403, url, headers: new Map(), text: async () => '<html><title>Just a moment...</title><body>Verify you are human Cloudflare Turnstile</body></html>'
  });
  const cfCollector = createSiteCollector(
    {recordId: 'A906', name: 'CfSite', entryUrl: 'https://cf.example.org/', allowedHosts: ['cf.example.org'], adapter: 'generic'},
    {fetchImpl: cfFetch, rateLimiter: new HostRateLimiter({minIntervalMs: 1, sleepImpl: noopSleep}), sleepImpl: noopSleep}
  );
  const cfRes = await cfCollector.collect({missingFields: ['privacy']});
  assert.equal(cfRes.status, 'blocked');
  assert.equal(cfRes.classification, 'needs_human_verification');
  assert.equal(cfRes.checkpoint.automaticBypassAttempted, false);
});
