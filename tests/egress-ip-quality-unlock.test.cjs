'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  EGRESS_QUALITY_METHODOLOGY,
  QUALITY_PROBE_URLS,
  classifyIpType,
  parseIpQualityResponse,
  parseChatGptProbe,
  parseClaudeProbe,
  parseGeminiProbe,
  parseNetflixProbe,
  parseDisneyProbe,
  parseGoogleRiskProbe,
  sanitizeIpQuality,
  sanitizeUnlocks
} = require('../lib/egress-observation.cjs');
const { observeProxyEgress } = require('../lib/proxy-route-observer.cjs');
const { openMeasurementStore, cleanProfile } = require('../deploy-service/measurement-store.cjs');
const { createMeasurementWorker } = require('../deploy-service/measurement-worker.cjs');
const { extractCapabilities } = require('../lib/capability-tags.cjs');
const { renderAirportPage } = require('../deploy-service/seo-geo.cjs');

test('IP type classifier distinguishes residential ISP, hosting DC, and native IP status', () => {
  assert.equal(classifyIpType({ org: 'NTT Communications Corporation', isp: 'NTT' }), 'residential');
  assert.equal(classifyIpType({ org: 'Amazon.com, Inc.', isp: 'AWS' }), 'hosting');
  assert.equal(classifyIpType({ org: 'DigitalOcean, LLC' }), 'hosting');
  assert.equal(classifyIpType({ org: 'Chunghwa Telecom Co., Ltd.' }), 'residential');
  assert.equal(classifyIpType({ org: 'Custom Regional Network' }), 'isp');

  const resJp = parseIpQualityResponse(
    JSON.stringify({
      success: true,
      country_code: 'JP',
      connection: { asn: 4713, org: 'NTT Communications', isp: 'NTT Communications' }
    }),
    { actualCountry: 'JP', declaredCountryCode: 'JP' }
  );
  assert.equal(resJp.asn, 'AS4713');
  assert.equal(resJp.ipType, 'residential');
  assert.equal(resJp.isNative, true);
  assert.equal(resJp.riskLevel, 'low');

  const hostingBroadcast = parseIpQualityResponse(
    JSON.stringify({
      success: true,
      country_code: 'US',
      connection: { asn: 14061, org: 'DigitalOcean, LLC', isp: 'DigitalOcean' }
    }),
    { actualCountry: 'JP', declaredCountryCode: 'JP' }
  );
  assert.equal(hostingBroadcast.ipType, 'hosting');
  assert.equal(hostingBroadcast.isNative, false);
  assert.equal(hostingBroadcast.riskLevel, 'medium');
});

test('AI, streaming, and Google risk unlock parsers handle positive, negative, and unknown responses', () => {
  assert.equal(parseChatGptProbe({ statusCode: 200, body: '{"status":"normal"}' }), 'yes');
  assert.equal(parseChatGptProbe({ statusCode: 403, body: 'unsupported_country' }), 'no');
  assert.equal(parseChatGptProbe({ statusCode: null, body: '' }), 'unknown');

  assert.equal(parseClaudeProbe({ statusCode: 200, body: 'fl=1\nloc=JP\n' }), 'yes');
  assert.equal(parseClaudeProbe({ statusCode: 200, body: 'fl=1\nloc=HK\n' }), 'no');
  assert.equal(parseClaudeProbe({ statusCode: 403, body: 'app-unavailable' }), 'no');

  assert.equal(parseGeminiProbe({ statusCode: 200, body: '<html>Gemini</html>' }), 'yes');
  assert.equal(parseGeminiProbe({ statusCode: 200, location: 'https://gemini.google.com/faq' }), 'no');

  assert.equal(parseNetflixProbe({ nonOriginalStatus: 200, originalStatus: 200 }), 'full');
  assert.equal(parseNetflixProbe({ nonOriginalStatus: 404, originalStatus: 200 }), 'originals');
  assert.equal(parseNetflixProbe({ nonOriginalStatus: 403, originalStatus: 403 }), 'no');
  assert.equal(parseNetflixProbe({ nonOriginalStatus: null, originalStatus: null }), 'unknown');

  assert.equal(parseDisneyProbe({ statusCode: 200, body: '<html>Disney+</html>' }), 'yes');
  assert.equal(parseDisneyProbe({ statusCode: 403, body: 'unavailable' }), 'no');

  assert.equal(parseGoogleRiskProbe({ statusCode: 429, body: '' }), true);
  assert.equal(parseGoogleRiskProbe({ statusCode: 302, location: 'https://www.google.com/sorry/index' }), true);
  assert.equal(parseGoogleRiskProbe({ statusCode: 200, body: '<html>Results</html>' }), false);

  const highRisk = sanitizeIpQuality({ asn: 'AS4713', org: 'NTT', ipType: 'residential', isNative: true, riskLevel: 'low', googleCaptcha: true });
  assert.equal(highRisk.riskLevel, 'high');
  assert.equal(sanitizeUnlocks({ chatgpt: 'unknown', claude: 'unknown', gemini: 'unknown', netflix: 'unknown', disney: 'unknown' }), null);
});

test('observeProxyEgress with probeQuality runs IP quality + unlock probes after trace and persists through measurement store', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egress-quality-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const profile = cleanProfile({
    id: 'jp-quality-01',
    siteId: 'A001',
    kind: 'egress',
    enabled: true,
    routeId: 'route-jp-01',
    proxyUrl: 'http://127.0.0.1:7890/',
    nodeLabel: '日本家宽 01',
    declaredCountryCode: 'JP',
    identityVerified: true,
    publishEgress: true,
    probeQuality: true
  });

  const mockRequest = async (_proxyUrl, targetUrl) => {
    if (targetUrl.includes('cloudflare.com/cdn-cgi/trace')) {
      return { status: 'ok', statusCode: 200, tlsHandshakeVerified: true, bodyComplete: true, bytesRead: 64, bodyBytesReceived: 64, latencyMs: 42, elapsedMs: 48, observedAt: '2026-12-25T10:00:00.000Z', body: 'ip=1.2.3.4\nloc=JP\n' };
    }
    if (targetUrl === QUALITY_PROBE_URLS.ipWhois) {
      return { status: 'ok', statusCode: 200, bodyBytesReceived: 180, body: JSON.stringify({ success: true, country_code: 'JP', connection: { asn: 4713, org: 'NTT Communications', isp: 'NTT' } }) };
    }
    if (targetUrl === QUALITY_PROBE_URLS.chatgpt) {
      return { status: 'ok', statusCode: 200, bodyBytesReceived: 40, body: '{"status":"normal"}' };
    }
    if (targetUrl === QUALITY_PROBE_URLS.claude) {
      return { status: 'ok', statusCode: 200, bodyBytesReceived: 30, body: 'fl=1\nloc=JP\n' };
    }
    if (targetUrl === QUALITY_PROBE_URLS.gemini) {
      return { status: 'ok', statusCode: 200, bodyBytesReceived: 50, body: '<html>Gemini</html>' };
    }
    if (targetUrl === QUALITY_PROBE_URLS.netflixNonOriginal) {
      return { status: 'ok', statusCode: 200, bodyBytesReceived: 50, body: '<html>Netflix</html>' };
    }
    if (targetUrl === QUALITY_PROBE_URLS.netflixOriginal) {
      return { status: 'ok', statusCode: 200, bodyBytesReceived: 50, body: '<html>Netflix</html>' };
    }
    if (targetUrl === QUALITY_PROBE_URLS.disney) {
      return { status: 'ok', statusCode: 200, bodyBytesReceived: 50, body: '<html>Disney+</html>' };
    }
    if (targetUrl === QUALITY_PROBE_URLS.googleRisk) {
      return { status: 'ok', statusCode: 200, bodyBytesReceived: 50, body: '<html>Google</html>' };
    }
    throw new Error('Unexpected URL: ' + targetUrl);
  };

  const measured = await observeProxyEgress(profile, { requestImpl: mockRequest });
  assert.equal(measured.status, 'ok');
  assert.equal(measured.egress.ip, '1.2.3.4');
  assert.equal(measured.egress.countryCode, 'JP');
  assert.equal(measured.egress.ipQuality.ipType, 'residential');
  assert.equal(measured.egress.ipQuality.isNative, true);
  assert.equal(measured.egress.ipQuality.googleCaptcha, false);
  assert.equal(measured.egress.unlocks.chatgpt, 'yes');
  assert.equal(measured.egress.unlocks.claude, 'yes');
  assert.equal(measured.egress.unlocks.gemini, 'yes');
  assert.equal(measured.egress.unlocks.netflix, 'full');
  assert.equal(measured.egress.unlocks.disney, 'yes');
  assert.ok(measured.trafficBudgetBytes > 64);

  const store = openMeasurementStore({ filename: path.join(dir, 'm.sqlite') });
  t.after(() => store.close());
  store.setEnabled(true);
  store.configure(profile);
  const worker = createMeasurementWorker({
    store,
    egressMeasure: (p, opts) => observeProxyEgress(p, { ...opts, requestImpl: mockRequest })
  });
  const run = await worker.runOne({ id: profile.id });
  assert.equal(run.status, 'ok');

  const obs = store.observations(profile.id);
  assert.equal(obs[0].methodology, EGRESS_QUALITY_METHODOLOGY);

  const pub = store.publicEgress('A001');
  assert.equal(pub.length, 1);
  assert.equal(pub[0].ipQuality.ipType, 'residential');
  assert.equal(pub[0].ipQuality.isNative, true);
  assert.equal(pub[0].unlocks.netflix, 'full');

  // Capability tags upgrade automatically from verified egress rows
  const caps = extractCapabilities({ id: 'A001', coreInfo: { pricing: { plans: [] } } }, { egress: pub });
  assert.equal(caps.sourceBadge, '含实测记录');
  assert.ok(caps.ipTypes.includes('residential'));
  assert.ok(caps.ipTypes.includes('native'));
  assert.ok(caps.unlocks.includes('ai'));
  assert.ok(caps.unlocks.includes('streaming'));
  assert.equal(caps.verifiedSummary.observedNodes, 1);

  // SSR detail page renders IP type/purity and AI/streaming unlock columns
  const html = renderAirportPage({
    origin: 'https://vpn.vigorai.top',
    record: {
      id: 'A001',
      name: 'Demo Airport',
      pricing: { plans: [{ name: '月付', amount: 20, currency: 'CNY', billingPeriod: '月付' }] },
      egressResults: pub
    },
    catalogItems: [],
    link: { url: '/go/A001', type: 'verified_user_referral' },
    evidenceAsOf: '2026-12-25'
  });
  assert.match(html, /IP 类型 \/ 纯净度/);
  assert.match(html, /家宽\/住宅 · 原生/);
  assert.match(html, /ChatGPT \/ Claude \/ Gemini \/ Netflix全解锁 \/ Disney\+/);
});
