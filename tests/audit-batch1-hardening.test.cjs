'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const {extractCapabilities} = require('../lib/capability-tags.cjs');
const {publicUrl} = require('../deploy-service/public-url.cjs');
const {validateWebhookUrl} = require('../deploy-service/ops-alerts.cjs');
const {renderAirportPage, safeJsonLd} = require('../deploy-service/seo-geo.cjs');
const {createPublicGateway} = require('../deploy-service/three-services/public-gateway.cjs');

test('capability-tags recognizes scoped_measurements_available from core-info', () => {
  const caps = extractCapabilities({
    name: 'Measured Site',
    coreInfo: {
      stability: {status: 'scoped_measurements_available'},
      pricing: {plans: [{name: 'IEPL ChatGPT 专线'}]}
    }
  });
  assert.equal(caps.sourceBasis, 'verified_and_advertised');
  assert.equal(caps.sourceBadge, '含实测记录');
});

test('publicUrl redacts expanded sensitive query parameters', () => {
  const cleaned = publicUrl('https://example.com/plan?api_key=1&apikey=2&sig=3&signature=4&jwt=5&sid=6&csrf=7&credential=8&plan=pro');
  assert.equal(cleaned, 'https://example.com/plan?plan=pro');
});

test('ops-alerts validateWebhookUrl rejects private/loopback/local hosts', () => {
  assert.equal(validateWebhookUrl('https://127.0.0.1/hook'), null);
  assert.equal(validateWebhookUrl('https://10.0.0.5/hook'), null);
  assert.equal(validateWebhookUrl('https://169.254.169.254/latest/meta-data'), null);
  assert.equal(validateWebhookUrl('https://localhost/hook'), null);
  assert.equal(validateWebhookUrl('https://alerts.internal/hook'), null);
  assert.equal(validateWebhookUrl('https://hooks.example.com/notify'), 'https://hooks.example.com/notify');
});

test('seo-geo Product JSON-LD omits self-generated aggregateRating/review, isolates AggregateOffer currency, and adds nofollow on /go/ links', () => {
  const html = renderAirportPage({
    record: {
      id: 'A001',
      name: 'MixCurrency',
      pricing: {
        plans: [
          {name: 'USD Starter', amount: 2, currency: 'USD', billingPeriod: '月付'},
          {name: 'CNY Basic', amount: 15, currency: 'CNY', billingPeriod: '月付'},
          {name: 'CNY Pro', amount: 35, currency: 'CNY', billingPeriod: '月付'}
        ]
      }
    },
    link: {type: 'official_site', url: 'https://mix.example.com'},
    origin: 'https://vpn.vigorai.top',
    evidenceAsOf: '2026-12-24'
  });
  assert.ok(!html.includes('"@type":"AggregateRating"'));
  assert.ok(!html.includes('"@type":"Review"'));
  assert.ok(html.includes('公开资料完整度'));
  assert.ok(html.includes('rel="nofollow noopener noreferrer"'));
  assert.ok(html.includes('"lowPrice":15'));
  assert.ok(html.includes('"highPrice":35'));
  assert.ok(html.includes('"priceCurrency":"CNY"'));
  assert.ok(!safeJsonLd({a: '\u2028\u2029'}).includes('\u2028'));
});

test('public-gateway Basic Auth rate-limit isolates real client IPs behind trusted reverse proxy', () => {
  const token = 'A'.repeat(16) + 'B'.repeat(16) + '12345678';
  const gate = createPublicGateway({
    adminHost: 'admin.example.com',
    publicWebHosts: 'vpn.example.com',
    adminToken: token,
    trustedReverseProxies: '127.0.0.1'
  });
  const mkReq = (xff) => ({
    method: 'GET',
    headers: {
      host: 'admin.example.com',
      authorization: 'Basic ' + Buffer.from('admin:wrong').toString('base64'),
      'x-forwarded-for': xff
    },
    socket: {remoteAddress: '127.0.0.1'}
  });
  const mkRes = () => ({
    headers: {},
    setHeader(k, v) { this.headers[k] = v; },
    writeHead(code) { this.statusCode = code; return this; },
    end() {}
  });
  for (let i = 0; i < 20; i++) {
    const res = mkRes();
    gate(mkReq('203.0.113.10'), res, '/api/admin/status');
  }
  const blockedRes = mkRes();
  gate(mkReq('203.0.113.10'), blockedRes, '/api/admin/status');
  assert.equal(blockedRes.statusCode, 429);

  // Different real client IP behind same reverse proxy must NOT be locked out
  const otherRes = mkRes();
  gate(mkReq('203.0.113.20'), otherRes, '/api/admin/status');
  assert.equal(otherRes.statusCode, 401);
});

test('GitHub Actions workflows pin actions to 40-char commit SHAs', () => {
  const wfDir = path.join(__dirname, '..', '.github', 'workflows');
  for (const name of fs.readdirSync(wfDir).filter((f) => f.endsWith('.yml'))) {
    const body = fs.readFileSync(path.join(wfDir, name), 'utf8');
    const uses = [...body.matchAll(/uses:\s*([^\s#]+)/g)].map((m) => m[1]);
    for (const ref of uses) {
      assert.match(ref, /@[a-f0-9]{40}$/, `${name} has unpinned action: ${ref}`);
    }
  }
});
