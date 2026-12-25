'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {createThreeServiceApi} = require('../deploy-service/three-service-api.cjs');
const {createWebServer} = require('../deploy-service/three-services/web.cjs');
const {createPublicGateway} = require('../deploy-service/three-services/public-gateway.cjs');
const seoGeo = require('../deploy-service/seo-geo.cjs');

const ALL_GUIDE_SLUGS = [
  'under-10-cny',
  'under-20-cny',
  'under-50-cny',
  'monthly',
  'annual',
  'high-traffic',
  'onetime',
  'established',
  'fast',
  'multi-device',
  'alipay',
  'wechat',
  'usdt',
  'refund'
];

test('requestOrigin honors valid PUBLIC_ORIGIN and falls back safely on invalid values', () => {
  const req = {headers: {host: 'internal:8080', 'x-forwarded-proto': 'https'}};
  assert.equal(seoGeo.requestOrigin(req, 'https://airports.example.com/'), 'https://airports.example.com');
  assert.equal(seoGeo.requestOrigin(req, 'javascript:alert(1)'), 'http://internal:8080');
  assert.equal(seoGeo.requestOrigin(req, '', true), 'https://internal:8080');
});

test('SEO & GEO endpoints (/robots.txt, /sitemap.xml, /llms.txt, /airports/:id, /guides, /guides/*) render valid metadata, JSON-LD, and proxy through web.cjs', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'seo-geo-e2e-'));
  const adminToken = 'seo-geo-admin-auth-9f8e7d6c5b4a3210-strong';
  const internalToken = 'seo-geo-worker-rpc-1a2b3c4d5e6f7890-strong';
  const api = createThreeServiceApi({filename: path.join(dir, 'db.sqlite'), adminToken, internalToken});
  await new Promise(resolve => api.server.listen(0, '127.0.0.1', resolve));
  const apiUrl = `http://127.0.0.1:${api.server.address().port}`;

  const web = createWebServer({upstream: apiUrl});
  await new Promise(resolve => web.listen(0, '127.0.0.1', resolve));
  const webUrl = `http://127.0.0.1:${web.address().port}`;

  t.after(async () => {
    await new Promise(resolve => web.close(resolve));
    await new Promise(resolve => api.server.close(resolve));
    fs.rmSync(dir, {recursive: true, force: true});
  });

  // 1. robots.txt
  const robotsRes = await fetch(`${webUrl}/robots.txt`);
  assert.equal(robotsRes.status, 200);
  const robots = await robotsRes.text();
  assert.ok(robots.includes('Allow: /airports/'));
  assert.ok(robots.includes('Allow: /guides'));
  assert.ok(robots.includes('Allow: /guides/'));
  assert.ok(robots.includes('Disallow: /console'));
  assert.ok(robots.includes('Disallow: /api/'));
  assert.ok(robots.includes('Sitemap: '));

  // 2. sitemap.xml
  const sitemapRes = await fetch(`${webUrl}/sitemap.xml`);
  assert.equal(sitemapRes.status, 200);
  assert.ok(sitemapRes.headers.get('content-type').includes('application/xml'));
  const sitemap = await sitemapRes.text();
  assert.ok(sitemap.includes('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">'));
  assert.ok(sitemap.includes('/guides</loc>'));
  for (const slug of ALL_GUIDE_SLUGS) {
    assert.ok(sitemap.includes(`/guides/${slug}</loc>`), `Missing /guides/${slug} in sitemap.xml`);
  }
  assert.ok(sitemap.includes('/airports/A001</loc>'));

  // 3. llms.txt
  const llmsRes = await fetch(`${webUrl}/llms.txt`);
  assert.equal(llmsRes.status, 200);
  const llms = await llmsRes.text();
  assert.ok(llms.includes('# 航向 · Airports Observatory'));
  assert.ok(llms.includes('/guides)'));
  for (const slug of ALL_GUIDE_SLUGS) {
    assert.ok(llms.includes(`/guides/${slug}`), `Missing /guides/${slug} in llms.txt`);
  }
  assert.ok(llms.includes('/airports/A001'));
  const icoRes = await fetch(`${webUrl}/favicon.ico`);
  assert.equal(icoRes.status, 200);
  const svgRes = await fetch(`${webUrl}/favicon.svg`);
  assert.equal(svgRes.status, 200);

  // 4. SSR airport page /airports/A001 + 404 on unknown
  const airportRes = await fetch(`${webUrl}/airports/A001`);
  assert.equal(airportRes.status, 200);
  const airportHtml = await airportRes.text();
  assert.ok(airportHtml.includes('<link rel="canonical"'));
  assert.ok(airportHtml.includes('property="og:title"'));
  assert.ok(airportHtml.includes('application/ld+json'));
  assert.ok(airportHtml.includes('"@type":"Product"'));
  assert.ok(!airportHtml.includes('"@type":"Review"'));
  assert.ok(!airportHtml.includes('"@type":"AggregateRating"'));
  assert.ok(airportHtml.includes('公开资料完整度'));
  assert.ok(airportHtml.includes('"@type":"FAQPage"'));
  assert.ok(airportHtml.includes('"@type":"BreadcrumbList"'));
  assert.ok(airportHtml.includes('怎么样？'));
  assert.ok(airportHtml.includes('/go/A001'));
  assert.ok(airportHtml.includes('href="/#/airport/A001"'));
  const goRes = await fetch(`${webUrl}/go/A001`, {redirect: 'manual'});
  assert.equal(goRes.status, 302);
  assert.equal(goRes.headers.get('x-robots-tag'), 'noindex, nofollow');
  assert.equal((await fetch(`${webUrl}/airports/A999`)).status, 404);

  // 5. Guides index page /guides
  const guidesIndexRes = await fetch(`${webUrl}/guides`);
  assert.equal(guidesIndexRes.status, 200);
  const guidesIndexHtml = await guidesIndexRes.text();
  assert.ok(guidesIndexHtml.includes('"@type":"CollectionPage"'));
  assert.ok(guidesIndexHtml.includes('"@type":"ItemList"'));
  for (const slug of ALL_GUIDE_SLUGS) {
    assert.ok(guidesIndexHtml.includes(`/guides/${slug}`), `Missing /guides/${slug} on /guides index`);
  }

  // 6. Programmatic SEO guides + 404 on unknown
  for (const slug of ALL_GUIDE_SLUGS) {
    const gRes = await fetch(`${webUrl}/guides/${slug}`);
    assert.equal(gRes.status, 200, `Expected 200 for /guides/${slug}`);
    const gHtml = await gRes.text();
    assert.ok(gHtml.includes('"@type":"ItemList"'));
    assert.ok(gHtml.includes('"@type":"FAQPage"'));
    assert.ok(gHtml.includes('"@type":"BreadcrumbList"'));
    assert.ok(gHtml.includes('<link rel="canonical"'));
    assert.ok(gHtml.includes('/go/A'), `Expected outbound /go/A* CTA on /guides/${slug}`);
  }
  assert.equal((await fetch(`${webUrl}/guides/unknown-slug`)).status, 404);

  // 7. Home index.html has OpenGraph, WebSite JSON-LD, and /guides entry
  const homeHtml = await (await fetch(`${webUrl}/`)).text();
  assert.ok(homeHtml.includes('property="og:title"'));
  assert.ok(homeHtml.includes('"@type":"WebSite"'));
  assert.ok(homeHtml.includes('href="/guides"'));
});

test('public-gateway allows SEO/GEO routes on publicWebHosts while keeping admin blocked', () => {
  const gw = createPublicGateway({
    publicWebHosts: 'airports.example.com',
    adminHost: 'admin.example.com',
    adminToken: 'seo-gw-admin-auth-9f8e7d6c5b4a3210-strong'
  });
  const mkRes = () => ({headers: {}, status: null, setHeader(k, v) { this.headers[k] = v; }, writeHead(s, h) { this.status = s; Object.assign(this.headers, h || {}); }, end() {}});

  for (const route of ['/robots.txt', '/sitemap.xml', '/llms.txt', '/airports/A001', '/guides', '/guides/under-20-cny', '/guides/onetime', '/guides/refund', '/go/A001']) {
    const res = mkRes();
    const out = gw({method: 'GET', headers: {host: 'airports.example.com'}, socket: {remoteAddress: '10.0.0.1'}}, res, route);
    assert.equal(out.publicWeb, true, `Expected publicWeb true for ${route}`);
    assert.equal(res.status, null);
  }
});

test('renderAirportPage shows primary billing period in 4-column table and folds other periods into <details> while keeping full JSON-LD', () => {
  const record = {
    id: 'A066',
    name: '多周期测试机场',
    updatedAt: '2026-12-08T00:00:00Z',
    summary: {
      price: {amount: 15, currency: 'CNY', billingPeriod: '月付'},
      display: {
        speed: '300 Mbps',
        stability: '稳定',
        operatingHistory: '2022年',
        payment: '支付宝 · USDT',
        refund: '不支持退款'
      }
    },
    pricing: {
      plans: [
        {name: '入门月付', amount: 15, currency: 'CNY', billingPeriod: '月付', quota: '100GB/月', maxDevices: 3},
        {name: '进阶月付', amount: 30, currency: 'CNY', billingPeriod: '月付', quota: '300GB/月', maxDevices: 5},
        {name: '入门季付', amount: 42, currency: 'CNY', billingPeriod: '季付', quota: '100GB/月', maxDevices: 3},
        {name: '入门年付', amount: 150, currency: 'CNY', billingPeriod: '年付', quota: '100GB/月', maxDevices: 3}
      ]
    }
  };
  const html = seoGeo.renderAirportPage({
    record,
    link: {url: 'https://airport.example/ref', type: 'verified_user_referral'},
    origin: 'https://vpn.vigorai.top',
    evidenceAsOf: '2026-12-08'
  });

  // Main table uses 4 concise columns and shows only primary billing period
  assert.ok(html.includes('<thead><tr><th scope="col">套餐</th><th scope="col">价格</th><th scope="col">流量</th><th scope="col">设备</th></tr></thead>'));
  assert.ok(html.includes('<h2>套餐价格（2 组 · 月付）</h2>'));
  assert.ok(!html.includes('<h2>公开套餐与标价明细</h2>'));

  // Secondary periods are folded inside native <details> (still crawlable in HTML)
  const detailsIdx = html.indexOf('<details class="detail-notes-collapse other-plans-collapse">');
  assert.ok(detailsIdx > 0, 'Expected collapsed <details> for other billing periods');
  assert.ok(html.includes('<summary>查看其他周期套餐（2 组）</summary>'));
  const bodyIdx = html.indexOf('<body');
  const beforeDetails = html.slice(bodyIdx, detailsIdx);
  const insideDetails = html.slice(detailsIdx);
  assert.ok(beforeDetails.includes('入门月付') && beforeDetails.includes('进阶月付'));
  assert.ok(!beforeDetails.includes('入门季付') && !beforeDetails.includes('入门年付'));
  assert.ok(insideDetails.includes('入门季付') && insideDetails.includes('入门年付'));

  // Full SEO/GEO structured data still includes all 4 offers
  assert.ok(html.includes('"offerCount":4'));
  assert.ok(html.includes('"lowPrice":15'));
  assert.ok(html.includes('"highPrice":150'));
  assert.ok(html.includes('"@type":"FAQPage"'));
  assert.ok(html.includes('<link rel="canonical" href="https://vpn.vigorai.top/airports/A066">'));
});

test('public index.html includes canonical, og:url, WebSite JSON-LD, single h1, and descriptive title', () => {
  const indexHtml = fs.readFileSync(path.join(__dirname, '..', 'deploy-service', 'public', 'index.html'), 'utf8');
  const indexJs = fs.readFileSync(path.join(__dirname, '..', 'deploy-service', 'public', 'index.js'), 'utf8');
  assert.ok(indexHtml.includes('<link rel="canonical" href="https://vpn.vigorai.top/">'));
  assert.ok(indexHtml.includes('<meta property="og:url" content="https://vpn.vigorai.top/">'));
  assert.ok(indexHtml.includes('"@type":"WebSite","name":"航向 · 机场套餐目录与比价","url":"https://vpn.vigorai.top/"'));
  const h1Matches = indexHtml.match(/<h1[\s>]/gi) || [];
  assert.equal(h1Matches.length, 1, 'Homepage index.html must have exactly one <h1> tag');
  const titleMatch = indexHtml.match(/<title>([^<]+)<\/title>/i);
  assert.ok(titleMatch && titleMatch[1].trim().length >= 20, 'Homepage <title> must be at least 20 characters');
  assert.ok(!indexJs.includes("document.title = '航向 · 机场套餐目录与比价'"), 'index.js must not overwrite <title> with a short title');
});

test('social links (X and YouTube) appear in index.html, JSON-LD sameAs, and SSR pages', () => {
  const indexHtml = fs.readFileSync(path.join(__dirname, '..', 'deploy-service', 'public', 'index.html'), 'utf8');
  assert.ok(indexHtml.includes('href="https://x.com/willi29230"'));
  assert.ok(indexHtml.includes('href="https://www.youtube.com/@vigor-gpt"'));
  assert.ok(indexHtml.includes('href="https://www.tiktok.com/@meda.williams"'));
  assert.ok(indexHtml.includes('"sameAs":["https://x.com/willi29230","https://www.youtube.com/@vigor-gpt","https://www.tiktok.com/@meda.williams"]'));

  const guidesHtml = seoGeo.renderGuidesIndexPage({origin: 'https://vpn.vigorai.top', evidenceAsOf: '2026-12-09'});
  assert.ok(guidesHtml.includes('href="https://x.com/willi29230"'));
  assert.ok(guidesHtml.includes('href="https://www.youtube.com/@vigor-gpt"'));
  assert.ok(guidesHtml.includes('href="https://www.tiktok.com/@meda.williams"'));
});

test('Google AdSense helpers validate client/slot, render ads.txt, and web.cjs injects AdSense on public / only', async () => {
  assert.equal(seoGeo.normalizeAdSenseClient('ca-pub-1234567890123456'), 'ca-pub-1234567890123456');
  assert.equal(seoGeo.normalizeAdSenseClient('invalid-id<script>'), '');
  assert.equal(seoGeo.renderAdsTxt({client: 'ca-pub-1234567890123456'}), 'google.com, pub-1234567890123456, DIRECT, f08c47fec0942fa0\n');
  assert.equal(seoGeo.renderAdsTxt({client: ''}), '');
  const {isPublicPageRoute} = require('../deploy-service/three-services/public-gateway.cjs');
  assert.equal(isPublicPageRoute('/ads.txt'), true);

  const webServer = createWebServer({
    upstream: 'http://127.0.0.1:9',
    proxyKey: 'a'.repeat(64),
    adsenseClient: 'ca-pub-1234567890123456',
    adsenseHomeSlot: '9876543210',
    gatewayOptions: {
      publicWebHosts: 'vpn.vigorai.top',
      adminHost: 'admin.vigorai.top',
      apiHost: 'api.vigorai.top',
      frontendOrigin: 'https://vpn.vigorai.top',
      adminToken: require('node:crypto').randomBytes(24).toString('hex')
    }
  });
  await new Promise((resolve) => webServer.listen(0, '127.0.0.1', resolve));
  try {
    const port = webServer.address().port;
    const getWithHost = (host, reqPath = '/') => new Promise((resolve, reject) => {
      const req = require('node:http').request({hostname: '127.0.0.1', port, path: reqPath, method: 'GET', headers: {host}}, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8')}));
      });
      req.on('error', reject);
      req.end();
    });
    const homeRes = await getWithHost('vpn.vigorai.top', '/');
    assert.equal(homeRes.status, 200);
    assert.ok(homeRes.body.includes('meta name="google-adsense-account" content="ca-pub-1234567890123456"'));
    assert.ok(homeRes.body.includes('pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=ca-pub-1234567890123456'));
    assert.ok(homeRes.body.includes('data-ad-slot="9876543210"'));
    assert.ok((homeRes.headers['content-security-policy'] || '').includes('pagead2.googlesyndication.com'));

    const adminRes = await getWithHost('admin.vigorai.top', '/');
    assert.equal(adminRes.status, 200);
    assert.ok(!adminRes.body.includes('adsbygoogle.js'));
    assert.ok(!(adminRes.headers['content-security-policy'] || '').includes('pagead2.googlesyndication.com'));
  } finally {
    await new Promise((resolve) => webServer.close(resolve));
  }
});


test('4-step GEO upgrades: answer bricks, 7 FAQs, horizontal similar links, 5 informational guides, and /methodology E-E-A-T page', () => {
  const {isPublicPageRoute} = require('../deploy-service/three-services/public-gateway.cjs');
  assert.equal(isPublicPageRoute('/methodology'), true);
  assert.equal(isPublicPageRoute('/guides/iepl-vs-transit'), true);

  const catalogItems = [
    {id: 'A001', name: 'TestAirportA', coreInfo: {pricing: {plans: [{name: '月付', amount: 20, currency: 'CNY', billingPeriod: '月付', quota: '100GB/月', maxDevices: 3}]}}},
    {id: 'A002', name: 'TestAirportB', coreInfo: {pricing: {plans: [{name: '月付', amount: 18, currency: 'CNY', billingPeriod: '月付', quota: '100GB/月', maxDevices: 5}]}}},
    {id: 'A003', name: 'TestAirportC', coreInfo: {pricing: {plans: [{name: '月付', amount: 22, currency: 'CNY', billingPeriod: '月付', quota: '200GB/月', maxDevices: 3}]}}}
  ];

  // 1. Airport detail page has H2 answer bricks, 7 FAQs, and horizontal similar-price links
  const detailHtml = seoGeo.renderAirportPage({
    record: {
      id: 'A001',
      name: 'TestAirportA',
      pricing: catalogItems[0].coreInfo.pricing,
      payment: {methods: ['支付宝']},
      refund: {summary: '24小时内未使用可退款'}
    },
    catalogItems,
    link: {url: 'https://a.example/ref', type: 'verified_user_referral'},
    origin: 'https://vpn.vigorai.top',
    evidenceAsOf: '2026-12-10'
  });
  assert.ok(detailHtml.includes('class="plans-section geo-bricks"'));
  assert.ok(detailHtml.includes('TestAirportA 2026 年套餐多少钱？入门门槛高吗？'));
  assert.ok(detailHtml.includes('related-airports-grid'));
  assert.ok(detailHtml.includes('/airports/A002') && detailHtml.includes('/airports/A003'));
  assert.ok(detailHtml.includes('支持几台设备同时在线'));
  assert.ok(detailHtml.includes('同价位的替代机场有哪些'));

  // 2. All 5 informational intent-map guides render Article + FAQPage + BreadcrumbList + answer bricks
  for (const slug of ['iepl-vs-transit', 'onetime-vs-monthly', 'avoid-runaway', 'protocols-clients', 'airport-vs-vpn']) {
    const html = seoGeo.renderGuidePage({
      slug,
      catalogItems,
      origin: 'https://vpn.vigorai.top',
      evidenceAsOf: '2026-12-10'
    });
    assert.ok(html && html.includes('"@type":"Article"'), `Expected Article JSON-LD on ${slug}`);
    assert.ok(html.includes('"@type":"FAQPage"'), `Expected FAQPage JSON-LD on ${slug}`);
    assert.ok(html.includes('class="plans-section geo-bricks"'), `Expected answer bricks on ${slug}`);
    assert.ok(html.includes('/methodology'), `Expected /methodology link on ${slug}`);
  }

  // 3. /methodology page renders Organization + Dataset + BreadcrumbList JSON-LD
  const methodHtml = seoGeo.renderMethodologyPage({
    origin: 'https://vpn.vigorai.top',
    items: catalogItems,
    evidenceAsOf: '2026-12-10'
  });
  assert.ok(methodHtml.includes('"@type":"Organization"'));
  assert.ok(methodHtml.includes('"@type":"Dataset"'));
  assert.ok(methodHtml.includes('"@type":"BreadcrumbList"'));
  assert.ok(methodHtml.includes('静态参考汇率'));

  // 4. robots.txt, sitemap.xml, and llms.txt include /methodology and informational guides
  assert.ok(seoGeo.renderRobotsTxt({origin: 'https://vpn.vigorai.top'}).includes('Allow: /methodology'));
  const sitemap = seoGeo.renderSitemapXml({origin: 'https://vpn.vigorai.top', items: catalogItems, lastmod: '2026-12-10'});
  assert.ok(sitemap.includes('<loc>https://vpn.vigorai.top/methodology</loc>'));
  assert.ok(sitemap.includes('<loc>https://vpn.vigorai.top/guides/iepl-vs-transit</loc>'));
  const llms = seoGeo.renderLlmsTxt({origin: 'https://vpn.vigorai.top', items: catalogItems, evidenceAsOf: '2026-12-10'});
  assert.ok(llms.includes('https://vpn.vigorai.top/methodology'));
  assert.ok(llms.includes('https://vpn.vigorai.top/guides/iepl-vs-transit'));
});


test('IndexNow key routing and AdSense compliance pages (/privacy, /terms, /contact)', () => {
  const {isPublicPageRoute} = require('../deploy-service/three-services/public-gateway.cjs');
  const key = seoGeo.resolveIndexNowKey();
  assert.match(key, /^[a-f0-9]{32}$/);
  assert.equal(isPublicPageRoute(`/${key}.txt`), true);
  assert.equal(isPublicPageRoute('/privacy'), true);
  assert.equal(isPublicPageRoute('/terms'), true);
  assert.equal(isPublicPageRoute('/contact'), true);

  for (const page of ['privacy', 'terms', 'contact']) {
    const html = seoGeo.renderCompliancePage({page, origin: 'https://vpn.vigorai.top', evidenceAsOf: '2026-12-11'});
    assert.ok(html && html.includes(`href="https://vpn.vigorai.top/${page}"`), `Missing canonical for ${page}`);
    assert.ok(html.includes('"@type":"BreadcrumbList"'));
  }
  const privacyHtml = seoGeo.renderCompliancePage({page: 'privacy', origin: 'https://vpn.vigorai.top', evidenceAsOf: '2026-12-11'});
  assert.ok(privacyHtml.includes('Google AdSense') && privacyHtml.includes('adssettings.google.com'));

  const sitemap = seoGeo.renderSitemapXml({origin: 'https://vpn.vigorai.top', items: [], lastmod: '2026-12-11'});
  assert.ok(sitemap.includes('<loc>https://vpn.vigorai.top/privacy</loc>'));
  assert.ok(sitemap.includes('<loc>https://vpn.vigorai.top/terms</loc>'));
  assert.ok(sitemap.includes('<loc>https://vpn.vigorai.top/contact</loc>'));
});


test('shared /theme-toggle.js component is registered and mounted across homepage, console, and SSR pages', () => {
  const gatewaySrc = fs.readFileSync(path.join(__dirname, '..', 'deploy-service', 'three-services', 'public-gateway.cjs'), 'utf8');
  assert.ok(gatewaySrc.includes("'/theme-toggle.js'"));
  assert.ok(fs.existsSync(path.join(__dirname, '..', 'deploy-service', 'public', 'theme-toggle.js')));

  const indexHtml = fs.readFileSync(path.join(__dirname, '..', 'deploy-service', 'public', 'index.html'), 'utf8');
  const consoleHtml = fs.readFileSync(path.join(__dirname, '..', 'deploy-service', 'public', 'console.html'), 'utf8');
  assert.ok(indexHtml.includes('<script src="/theme-toggle.js"></script>') && indexHtml.includes('id="theme-toggle"'));
  assert.ok(consoleHtml.includes('<script src="/theme-toggle.js"></script>') && consoleHtml.includes('id="theme-toggle"'));

  const guidesHtml = seoGeo.renderGuidesIndexPage({origin: 'https://vpn.vigorai.top', evidenceAsOf: '2026-12-11'});
  const methodHtml = seoGeo.renderMethodologyPage({origin: 'https://vpn.vigorai.top', items: [], evidenceAsOf: '2026-12-11'});
  const privacyHtml = seoGeo.renderCompliancePage({page: 'privacy', origin: 'https://vpn.vigorai.top', evidenceAsOf: '2026-12-11'});
  for (const html of [guidesHtml, methodHtml, privacyHtml]) {
    assert.ok(html.includes('<script src="/theme-toggle.js"></script>'));
    assert.ok(html.includes('id="theme-toggle"'));
  }
});
