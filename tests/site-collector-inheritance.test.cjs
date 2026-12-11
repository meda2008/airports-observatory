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

test('A003 custom ImmTelecomSiteCollector extends WhmcsSiteCollector and parses Basic and Standard CNY plans', () => {
  const {parseImmTelecomCartText} = require('../collection/site-collectors/custom/A003.cjs');
  const collector = createSiteCollector({
    recordId: 'A003',
    name: 'ImmTelecom',
    entryUrl: 'https://immtele.com/cart.php?gid=1',
    allowedHosts: ['immtele.com'],
    adapter: 'whmcs'
  }, {sleepImpl: noopSleep});
  assert.ok(collector instanceof WhmcsSiteCollector);
  assert.ok(collector instanceof BaseSiteCollector);
  assert.deepEqual(collector.getPublicFallbackPaths(), ['/cart.php?gid=4', '/cart.php?gid=1']);

  const basicText = [
    'Basic (Personal)', '针对中国大陆优化', '2.5Gbps 最高速率', '最多允许 2 个 IP 地址接入', '总共 300GB 流量（有效期一年）', '￥208.95CNY', '立即订购',
    'Basic Extended (Personal)', '每月 200GB 流量', '针对中国大陆优化', '2.5Gbps 最高速率', '最多允许 2 个 IP 地址接入', '￥129.99CNY', '每季', '立即订购'
  ].join('\n');
  const standardText = [
    'Standard (Personal)', '每月 500GB 流量', '针对中国大陆优化', '2.5Gbps 最高速率', '最多允许 2 个 IP 地址接入', '￥72.45CNY', '每月', '立即订购',
    'Standard (Team Access)', '每月 500GB 流量', '针对中国大陆优化', '2.5Gbps 最高速率', '最多允许 5 个 IP 地址接入', '￥103.95CNY', '每月', '立即订购',
    'Standard Extended (Personal)', '每月 1000GB 流量', '针对中国大陆优化', '2.5Gbps 最高速率', '最多允许 2 个 IP 地址接入', '￥143.85CNY', '每月', '立即订购',
    'Standard Extended (Team Access)', '每月 1000GB 流量', '针对中国大陆优化', '2.5Gbps 最高速率', '最多允许 10 个 IP 地址接入', '￥177.45CNY', '每月', '立即订购'
  ].join('\n');

  const basicPlans = parseImmTelecomCartText(basicText, {group: 'Basic', sourceId: 'TEST-BASIC'});
  const standardPlans = parseImmTelecomCartText(standardText, {group: 'Standard', sourceId: 'TEST-STANDARD'});
  assert.equal(basicPlans.length, 2);
  assert.equal(standardPlans.length, 4);
  assert.deepEqual(basicPlans.map((p) => [p.name, p.amount, p.currency, p.billingPeriod]), [
    ['Basic (Personal)', 208.95, 'CNY', '年付'],
    ['Basic Extended (Personal)', 129.99, 'CNY', '季付']
  ]);
  assert.deepEqual(standardPlans.map((p) => [p.name, p.amount, p.currency, p.billingPeriod]), [
    ['Standard (Personal)', 72.45, 'CNY', '月付'],
    ['Standard (Team Access)', 103.95, 'CNY', '月付'],
    ['Standard Extended (Personal)', 143.85, 'CNY', '月付'],
    ['Standard Extended (Team Access)', 177.45, 'CNY', '月付']
  ]);
});

test('BaseSiteCollector fast-stops on human verification challenge without probing fallbacks/APIs/browser and triggers host cooldown', async () => {
  const requestedUrls = [];
  let browserLaunched = false;
  const fetchImpl = async (url) => {
    requestedUrls.push(url);
    return {
      status: 403,
      url,
      headers: new Map(),
      text: async () => '<html><title>Just a moment...</title><body>Verify you are human Cloudflare Turnstile</body></html>'
    };
  };
  const fakeBrowser = {
    newContext: async () => {
      browserLaunched = true;
      throw new Error('browser should not be launched after challenge');
    }
  };
  let now = 100000;
  const limiter = new HostRateLimiter({minIntervalMs: 100, clock: () => now, sleepImpl: noopSleep});
  const collector = createSiteCollector(
    {
      recordId: 'A907',
      name: 'BlockedV2',
      entryUrl: 'https://blocked.example.org/',
      fallbackUrls: ['https://blocked.example.org/pricing'],
      allowedHosts: ['blocked.example.org'],
      adapter: 'v2board'
    },
    {fetchImpl, browser: fakeBrowser, rateLimiter: limiter, clock: () => now, sleepImpl: noopSleep}
  );
  const res = await collector.collect({missingFields: ['pricing', 'payment', 'refund']});
  assert.equal(res.status, 'blocked');
  assert.equal(res.classification, 'needs_human_verification');
  assert.equal(res.checkpoint.automaticBypassAttempted, false);
  assert.equal(browserLaunched, false);
  assert.deepEqual(requestedUrls, ['https://blocked.example.org/']);
  assert.equal(limiter.isCoolingDown('blocked.example.org'), true);
});

test('V2Board guest API propagates currency from comm/config into structured pricing, trial and skips unnecessary browser launch', async () => {
  let browserLaunched = false;
  const fetchImpl = async (url) => {
    if (url === 'https://v2api.example.org/') {
      return {status: 200, url, headers: new Map(), text: async () => '<html><body><div id="app"></div><script>window.settings={}</script></body></html>'};
    }
    if (url === 'https://v2api.example.org/api/v1/guest/comm/config') {
      return {
        status: 200,
        url,
        headers: new Map(),
        text: async () => JSON.stringify({
          data: {
            app_name: 'FastV2',
            currency: 'CNY',
            currency_symbol: '¥',
            try_out_plan_id: 2,
            try_out_hour: 24
          }
        })
      };
    }
    if (url === 'https://v2api.example.org/api/v1/guest/plan/fetch') {
      return {
        status: 200,
        url,
        headers: new Map(),
        text: async () => JSON.stringify({
          data: [{
            name: '高级套餐',
            transfer_enable: 300,
            month_price: 2500,
            two_year_price: 48000,
            speed_limit: 500,
            device_limit: 5,
            content: '支持 Clash Verge 与 Hysteria2'
          }]
        })
      };
    }
    return {status: 404, url, headers: new Map(), text: async () => 'not found'};
  };
  const fakeBrowser = {
    newContext: async () => {
      browserLaunched = true;
      throw new Error('browser should be skipped when guest API satisfies all fields');
    }
  };
  const collector = createSiteCollector(
    {recordId: 'A908', name: 'FastV2', entryUrl: 'https://v2api.example.org/', allowedHosts: ['v2api.example.org'], adapter: 'v2board'},
    {fetchImpl, browser: fakeBrowser, rateLimiter: new HostRateLimiter({minIntervalMs: 1, sleepImpl: noopSleep}), sleepImpl: noopSleep}
  );
  const res = await collector.collect({missingFields: ['pricing', 'trial', 'compatibility']});
  assert.equal(res.status, 'observed');
  assert.equal(browserLaunched, false);
  assert.deepEqual(res.matchedFields.sort(), ['compatibility', 'pricing', 'trial']);
  const priceHint = res.hints.find((h) => h.field === 'pricing');
  assert.equal(priceHint.amount, 25);
  assert.equal(priceHint.currency, 'CNY');
});

test('BaseSiteCollector renderWithBrowser aborts heavy image/media/font assets and sets zh-CN locale', async () => {
  let capturedRouteHandler = null;
  let capturedContextOpts = null;
  const fakeBrowser = {
    newContext: async (opts) => {
      capturedContextOpts = opts;
      return {
        routeWebSocket: async () => {},
        route: async (_pattern, handler) => { capturedRouteHandler = handler; },
        newPage: async () => ({
          goto: async () => {},
          waitForLoadState: async () => {},
          evaluate: async () => ({
            url: 'https://asset.example.org/',
            title: 'AssetTest',
            text: '支持支付宝付款，支持 Clash 客户端，严格无日志保护。'.repeat(4),
            links: [],
            passwordForm: false
          })
        }),
        close: async () => {}
      };
    }
  };
  const collector = createSiteCollector(
    {recordId: 'A909', name: 'AssetTest', entryUrl: 'https://asset.example.org/', allowedHosts: ['asset.example.org'], adapter: 'generic', renderMode: 'browser'},
    {
      fetchImpl: async (url) => ({status: 200, url, headers: new Map(), text: async () => '<html><body><div id="root"></div></body></html>'}),
      browser: fakeBrowser,
      rateLimiter: new HostRateLimiter({minIntervalMs: 1, sleepImpl: noopSleep}),
      sleepImpl: noopSleep
    }
  );
  collector.getGuestApiPaths = () => [];
  await collector.collect({missingFields: ['payment']});
  assert.equal(capturedContextOpts.locale, 'zh-CN');
  assert.equal(typeof capturedRouteHandler, 'function');

  const actions = [];
  for (const rType of ['image', 'media', 'font', 'document', 'xhr']) {
    capturedRouteHandler({
      request: () => ({
        method: () => 'GET',
        resourceType: () => rType,
        isNavigationRequest: () => rType === 'document',
        frame: () => ({parentFrame: () => null}),
        url: () => 'https://asset.example.org/'
      }),
      abort: () => actions.push([rType, 'abort']),
      continue: () => actions.push([rType, 'continue'])
    });
  }
  assert.deepEqual(actions, [
    ['image', 'abort'],
    ['media', 'abort'],
    ['font', 'abort'],
    ['document', 'continue'],
    ['xhr', 'continue']
  ]);
});
