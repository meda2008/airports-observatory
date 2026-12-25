'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const {
  renderAirportPage,
  renderGuidePage,
  renderSitemapXml
} = require('../deploy-service/seo-geo.cjs');

const ROOT = path.resolve(__dirname, '..');

function makeRecord(overrides = {}) {
  return {
    id: 'A777',
    name: 'Test Airport',
    domain: 'test.example.com',
    officialUrl: 'https://test.example.com/',
    referralUrl: 'https://test.example.com/#/register?code=abc',
    availability: 'public_verified',
    updatedAt: '2026-12-10T08:00:00Z',
    pricing: {
      observedAt: '2026-12-12T08:00:00Z',
      plans: [
        {name: '月付基础', amount: 20, currency: 'CNY', period: 'month', trafficGb: 100}
      ]
    },
    conciseDisplay: {
      hasMeasuredEvidence: true,
      priceRange: '¥20/月起',
      summary: '测试机场摘要'
    },
    capabilities: {
      tags: ['netflix', 'openai'],
      evidenceStatus: 'scoped_measurements_available'
    },
    egressResults: [
      {nodeName: 'HK-01', claimedRegion: '香港', detectedRegion: '香港', consistent: true}
    ],
    ...overrides
  };
}

test('Batch 3: SSR /airports/:id suppresses AdSense, renders egressResults table, and shows clear affiliate disclosure', () => {
  const prevClient = process.env.GOOGLE_ADSENSE_CLIENT;
  const prevSlot = process.env.GOOGLE_ADSENSE_SLOT_DETAIL;
  process.env.GOOGLE_ADSENSE_CLIENT = 'ca-pub-1234567890123456';
  process.env.GOOGLE_ADSENSE_SLOT_DETAIL = '9876543210';
  try {
    const rec = makeRecord();
    const html = renderAirportPage({
      origin: 'https://vpn.vigorai.top',
      record: rec,
      catalogItems: [rec],
      link: {url: '/go/A777', type: 'verified_user_referral'},
      evidenceAsOf: '2026-12-24'
    });

    assert.match(html, /前往官网/);
    assert.match(html, /含邀请返佣|含返佣/);
    assert.doesNotMatch(html, /推荐直达官网/);
    assert.match(html, /HK-01/);
    assert.match(html, /出口 IP 实测记录/);
    assert.doesNotMatch(html, /data-ad-slot="9876543210"/);
  } finally {
    if (prevClient === undefined) delete process.env.GOOGLE_ADSENSE_CLIENT;
    else process.env.GOOGLE_ADSENSE_CLIENT = prevClient;
    if (prevSlot === undefined) delete process.env.GOOGLE_ADSENSE_SLOT_DETAIL;
    else process.env.GOOGLE_ADSENSE_SLOT_DETAIL = prevSlot;
  }
});

test('Batch 3: SSR informational article guide retains AdSense while transactional guide suppresses it', () => {
  const prevClient = process.env.GOOGLE_ADSENSE_CLIENT;
  const prevSlot = process.env.GOOGLE_ADSENSE_SLOT_DETAIL;
  process.env.GOOGLE_ADSENSE_CLIENT = 'ca-pub-1234567890123456';
  process.env.GOOGLE_ADSENSE_SLOT_DETAIL = '9876543210';
  try {
    const rec = makeRecord();
    const articleHtml = renderGuidePage({
      origin: 'https://vpn.vigorai.top',
      slug: 'iepl-vs-transit',
      catalogItems: [rec],
      evidenceAsOf: '2026-12-24'
    });
    const tableHtml = renderGuidePage({
      origin: 'https://vpn.vigorai.top',
      slug: 'fast',
      catalogItems: [rec],
      evidenceAsOf: '2026-12-24'
    });

    assert.match(articleHtml, /data-ad-slot="9876543210"/);
    assert.doesNotMatch(tableHtml, /data-ad-slot="9876543210"/);
  } finally {
    if (prevClient === undefined) delete process.env.GOOGLE_ADSENSE_CLIENT;
    else process.env.GOOGLE_ADSENSE_CLIENT = prevClient;
    if (prevSlot === undefined) delete process.env.GOOGLE_ADSENSE_SLOT_DETAIL;
    else process.env.GOOGLE_ADSENSE_SLOT_DETAIL = prevSlot;
  }
});

test('Batch 3: sitemap.xml uses per-record real updatedAt/observedAt instead of uniform snapshot timestamp', () => {
  const recA = makeRecord({id: 'A001', updatedAt: '2026-11-05T00:00:00Z', pricing: {observedAt: '2026-11-08T00:00:00Z', plans: []}});
  const recB = makeRecord({id: 'A002', updatedAt: '2026-12-01T00:00:00Z', pricing: {observedAt: '2026-12-03T00:00:00Z', plans: []}});
  const xml = renderSitemapXml({
    origin: 'https://vpn.vigorai.top',
    items: [recA, recB],
    lastmod: '2026-12-24'
  });

  assert.match(xml, /<loc>https:\/\/vpn\.vigorai\.top\/airports\/A001<\/loc>\s*<lastmod>2026-11-05<\/lastmod>/);
  assert.match(xml, /<loc>https:\/\/vpn\.vigorai\.top\/airports\/A002<\/loc>\s*<lastmod>2026-12-01<\/lastmod>/);
});

test('Batch 3: frontend UX fixes (console.html closing tag, assistance.js siteId param, index.css >=16px inputs, index.js cleanups)', () => {
  const consoleHtml = fs.readFileSync(path.join(ROOT, 'deploy-service/public/console.html'), 'utf8');
  assert.doesNotMatch(consoleHtml, /<h2 id="discard-title">[^<]*<\/h1>/);
  assert.match(consoleHtml, /<h2 id="discard-title">[^<]*<\/h2>/);

  const assistanceJs = fs.readFileSync(path.join(ROOT, 'deploy-service/public/assistance.js'), 'utf8');
  assert.match(assistanceJs, /URLSearchParams/);

  const indexJs = fs.readFileSync(path.join(ROOT, 'deploy-service/public/index.js'), 'utf8');
  assert.match(indexJs, /含实测/);
  assert.match(indexJs, /官网宣称/);
  assert.match(indexJs, /前往官网/);
  assert.match(indexJs, /含邀请返佣/);
  const resetListeners = indexJs.match(/search-reset['"]?\)\.addEventListener\(['"]click/g) || [];
  assert.ok(resetListeners.length <= 1, 'should not bind duplicate #search-reset click listeners');
});

test('Batch 3: vigorai-site dist includes contact@vigorai.top and contextual vpn.vigorai.top callout on AI/network posts', () => {
  const contactHtml = fs.readFileSync(path.join(ROOT, 'vigorai-site/dist/contact.html'), 'utf8');
  assert.match(contactHtml, /mailto:contact@vigorai\.top/);

  const postsDir = path.join(ROOT, 'vigorai-site/dist/posts');
  const postFiles = fs.readdirSync(postsDir).filter((f) => f.endsWith('.html'));
  assert.ok(postFiles.length >= 16);
  let calloutCount = 0;
  for (const f of postFiles) {
    const html = fs.readFileSync(path.join(postsDir, f), 'utf8');
    if (html.includes('延伸工具 · 机场观察台（vpn.vigorai.top）')) calloutCount += 1;
  }
  assert.ok(calloutCount >= 4, `expected contextual callout on AI/network posts, found ${calloutCount}`);
});
