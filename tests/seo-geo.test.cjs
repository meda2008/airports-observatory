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
  'monthly',
  'high-traffic',
  'onetime',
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

  // 4. SSR airport page /airports/A001 + 404 on unknown
  const airportRes = await fetch(`${webUrl}/airports/A001`);
  assert.equal(airportRes.status, 200);
  const airportHtml = await airportRes.text();
  assert.ok(airportHtml.includes('<link rel="canonical"'));
  assert.ok(airportHtml.includes('property="og:title"'));
  assert.ok(airportHtml.includes('application/ld+json'));
  assert.ok(airportHtml.includes('"@type":"Product"'));
  assert.ok(airportHtml.includes('"@type":"FAQPage"'));
  assert.ok(airportHtml.includes('/go/A001'));
  assert.ok(airportHtml.includes('href="/#/airport/A001"'));
  assert.equal((await fetch(`${webUrl}/go/A001`, {redirect: 'manual'})).status, 302);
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
