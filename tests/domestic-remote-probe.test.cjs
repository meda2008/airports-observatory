'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const {
  isChinaPeakHour,
  cleanRemoteProbeBatch
} = require('../lib/remote-probe.cjs');
const { openMeasurementStore } = require('../deploy-service/measurement-store.cjs');
const { createThreeServiceApi } = require('../deploy-service/three-service-api.cjs');
const { runProbeCycle, flushOutbox } = require('../scripts/domestic-probe.cjs');

test('isChinaPeakHour classifies 20:00-23:59 Asia/Shanghai accurately', () => {
  assert.equal(isChinaPeakHour('2026-12-25T11:59:59.000Z'), false); // 19:59:59 CST
  assert.equal(isChinaPeakHour('2026-12-25T12:00:00.000Z'), true);  // 20:00:00 CST
  assert.equal(isChinaPeakHour('2026-12-25T14:30:00.000Z'), true);  // 22:30:00 CST
  assert.equal(isChinaPeakHour('2026-12-25T15:59:59.000Z'), true);  // 23:59:59 CST
  assert.equal(isChinaPeakHour('2026-12-25T16:00:00.000Z'), false); // 00:00:00 CST
});

test('cleanRemoteProbeBatch validates fields, rejects A159 and bad timestamps, and sanitizes egress', () => {
  const fixedNow = Date.parse('2026-12-25T13:00:00.000Z');
  const cleaned = cleanRemoteProbeBatch({
    probeId: 'cn-sh-ct-01',
    region: 'CN-SH',
    isp: 'ChinaTelecom',
    observations: [{
      siteId: 'A001',
      nodeLabel: '香港 IEPL 01',
      declaredCountryCode: 'hk',
      observedAt: '2026-12-25T12:30:00.000Z',
      status: 'ok',
      latencyMs: 42.567,
      downloadMbps: 185.1234,
      bytesRead: 524288,
      elapsedMs: 22.66,
      egress: {
        ip: '1.1.1.2',
        countryCode: 'HK',
        ipQuality: { ipType: 'residential', asn: 'AS4515', org: 'HKT', isNative: true, riskLevel: 'low', googleCaptcha: false },
        unlocks: { chatgpt: 'yes', claude: 'yes', gemini: 'yes', netflix: 'full', disney: 'yes' }
      }
    }]
  }, { now: () => fixedNow, siteExists: (id) => id === 'A001' });

  assert.equal(cleaned.network, 'ChinaTelecom (CN-SH)');
  assert.equal(cleaned.observations[0].isPeakHour, true);
  assert.equal(cleaned.observations[0].declaredCountryCode, 'HK');
  assert.equal(cleaned.observations[0].latencyMs, 42.57);
  assert.equal(cleaned.observations[0].downloadMbps, 185.123);
  assert.equal(cleaned.observations[0].egress.ipQuality.ipType, 'residential');
  assert.equal(cleaned.observations[0].egress.unlocks.netflix, 'full');

  assert.throws(() => cleanRemoteProbeBatch({
    probeId: 'cn-sh-ct-01', region: 'CN-SH', isp: 'CT',
    observations: [{ siteId: 'A159', observedAt: '2026-12-25T12:30:00.000Z', status: 'ok' }]
  }, { now: () => fixedNow }), /invalid_remote_probe_site_id/);

  assert.throws(() => cleanRemoteProbeBatch({
    probeId: 'cn-sh-ct-01', region: 'CN-SH', isp: 'CT',
    observations: [{ siteId: 'A999', observedAt: '2026-12-25T12:30:00.000Z', status: 'ok' }]
  }, { now: () => fixedNow, siteExists: () => false }), /remote_probe_site_not_found/);

  assert.throws(() => cleanRemoteProbeBatch({
    probeId: 'cn-sh-ct-01', region: 'CN-SH', isp: 'CT',
    observations: [{ siteId: 'A001', observedAt: '2026-12-25T15:00:00.000Z', status: 'ok' }]
  }, { now: () => fixedNow }), /invalid_remote_probe_timestamp/);
});

test('measurement-store remote probe ingest is idempotent, append-only, and summarizes peak-hour stats', () => {
  const fixedNow = Date.parse('2026-12-25T15:00:00.000Z');
  const store = openMeasurementStore({ filename: ':memory:', now: () => fixedNow });
  try {
    const batch = {
      probeId: 'cn-sh-ct-01',
      region: 'CN-SH',
      isp: 'ChinaTelecom',
      network: '上海电信家宽',
      observations: [
        { siteId: 'A001', nodeLabel: 'HK-01', observedAt: '2026-12-25T05:00:00.000Z', status: 'ok', latencyMs: 40, downloadMbps: 200 },
        { siteId: 'A001', nodeLabel: 'HK-01', observedAt: '2026-12-25T12:15:00.000Z', status: 'ok', latencyMs: 65, downloadMbps: 120 },
        { siteId: 'A001', nodeLabel: 'HK-01', observedAt: '2026-12-25T13:15:00.000Z', status: 'timeout', latencyMs: null, downloadMbps: null, errorReason: 'request_deadline' }
      ]
    };

    const first = store.ingestRemoteProbe(batch, { siteExists: () => true });
    assert.equal(first.accepted, 3);
    assert.equal(first.duplicated, 0);

    // Retry same batch -> 100% idempotent
    const second = store.ingestRemoteProbe(batch, { siteExists: () => true });
    assert.equal(second.accepted, 0);
    assert.equal(second.duplicated, 3);

    // Append-only triggers prevent UPDATE and DELETE
    assert.throws(() => store.db.prepare("UPDATE remote_probe_observations SET status='ok'").run(), /append_only_remote_observations/);
    assert.throws(() => store.db.prepare('DELETE FROM remote_probe_observations').run(), /append_only_remote_observations/);

    const probes = store.remoteProbes();
    assert.equal(probes.length, 1);
    assert.equal(probes[0].probeId, 'cn-sh-ct-01');
    assert.equal(probes[0].totalObservations, 3);

    const summary = store.remoteProbeSummary({ siteId: 'A001', windowDays: 7 });
    assert.equal(summary.sampleCount, 3);
    assert.equal(summary.successCount, 2);
    assert.equal(summary.availabilityPct, 66.67);
    assert.equal(summary.peakSampleCount, 2);
    assert.equal(summary.peakSuccessCount, 1);
    assert.equal(summary.peakAvailabilityPct, 50);
    assert.equal(summary.peakLatencyP50Ms, 65);
    assert.equal(summary.peakDownloadP50Mbps, 120);
    assert.equal(summary.eligibleForPeakRanking, false);
  } finally {
    store.close();
  }
});

test('end-to-end domestic-probe -> /internal/probes/ingest & /api/admin/measurements/remote-probes with Clash switch and outbox flush', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'domestic-probe-e2e-'));
  const dbFile = path.join(tmpDir, 'airports.sqlite');
  const adminToken = crypto.randomBytes(32).toString('hex');
  const internalToken = crypto.randomBytes(32).toString('hex');
  const { server: apiServer } = createThreeServiceApi({
    filename: dbFile,
    adminToken,
    internalToken,
    startupMode: 'local-seed'
  });

  const switchedNodes = [];
  const mockClash = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      switchedNodes.push({ url: req.url, auth: req.headers.authorization, body: JSON.parse(body || '{}') });
      res.writeHead(204);
      res.end();
    });
  });

  await new Promise((r) => apiServer.listen(0, '127.0.0.1', r));
  await new Promise((r) => mockClash.listen(0, '127.0.0.1', r));
  const apiPort = apiServer.address().port;
  const clashPort = mockClash.address().port;
  const tmpOutbox = fs.mkdtempSync(path.join(os.tmpdir(), 'domestic-probe-outbox-'));

  try {
    // 1. Unauthenticated internal ingest must be rejected with 401
    const unauth = await fetch(`http://127.0.0.1:${apiPort}/internal/probes/ingest`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ probeId: 'p1', region: 'CN-SH', isp: 'CT', observations: [] })
    });
    assert.equal(unauth.status, 401);

    const mockRequestImpl = async (_proxyUrl, targetUrl) => {
      if (targetUrl.includes('/cdn-cgi/trace')) {
        return {
          status: 'ok',
          reason: null,
          statusCode: 200,
          tlsHandshakeVerified: true,
          bytesRead: 96,
          bodyBytesReceived: 96,
          latencyMs: 38.4,
          elapsedMs: 41.2,
          bodyComplete: true,
          observedAt: new Date().toISOString(),
          body: 'ip=1.1.1.2\nloc=HK\ncolo=HKG\n'
        };
      }
      return {
        status: 'ok',
        reason: null,
        statusCode: 200,
        tlsHandshakeVerified: true,
        bytesRead: 524288,
        bodyBytesReceived: 524288,
        latencyMs: 39.1,
        elapsedMs: 40.0,
        bodyComplete: true,
        observedAt: new Date().toISOString()
      };
    };

    const mockQualityImpl = async () => ({
      ipQuality: { ipType: 'isp', asn: 'AS9269', org: 'HKBN', isNative: true, riskLevel: 'low', googleCaptcha: false },
      unlocks: { chatgpt: 'yes', claude: 'yes', gemini: 'yes', netflix: 'full', disney: 'yes' },
      extraBytes: 4096
    });

    // 2. Simulate transient OCI outage -> batch queued to outbox
    const queuedResult = await runProbeCycle({
      probeId: 'cn-sh-ct-01',
      region: 'CN-SH',
      isp: 'ChinaTelecom',
      apiUrl: 'http://127.0.0.1:1/internal/probes/ingest',
      token: internalToken,
      outboxDir: tmpOutbox,
      proxyUrl: 'http://127.0.0.1:7890',
      clashApiUrl: `http://127.0.0.1:${clashPort}`,
      clashSelector: 'ProbeSelect',
      clashSecret: 'clash-sec',
      settleMs: 0,
      targets: [{ siteId: 'A001', nodeLabel: 'HK-IEPL-01', declaredCountryCode: 'HK', clashNodeName: 'Wget-HK-01', probeQuality: true }]
    }, { requestImpl: mockRequestImpl, qualityImpl: mockQualityImpl });

    assert.equal(queuedResult.pushed, null);
    assert.ok(queuedResult.queuedFile);
    assert.equal(switchedNodes.length, 1);
    assert.equal(switchedNodes[0].body.name, 'Wget-HK-01');
    assert.equal(switchedNodes[0].auth, 'Bearer clash-sec');

    // 3. Flush outbox when OCI is back + push fresh cycle
    const flushed = await flushOutbox({
      outboxDir: tmpOutbox,
      apiUrl: `http://127.0.0.1:${apiPort}/internal/probes/ingest`,
      token: internalToken
    });
    assert.equal(flushed.flushed, 1);
    assert.equal(flushed.remaining, 0);

    // 4. Verify admin remote-probes read endpoint returns probe + summary
    const adminRes = await fetch(`http://127.0.0.1:${apiPort}/api/admin/measurements/remote-probes?siteId=A001&windowDays=7`, {
      headers: { authorization: 'Bearer ' + adminToken }
    });
    assert.equal(adminRes.status, 200);
    const adminBody = await adminRes.json();
    assert.equal(adminBody.probes.length, 1);
    assert.equal(adminBody.probes[0].probeId, 'cn-sh-ct-01');
    assert.equal(adminBody.summaries.length, 1);
    assert.equal(adminBody.summaries[0].siteId, 'A001');
    assert.equal(adminBody.summaries[0].availabilityPct, 100);
    assert.equal(adminBody.summaries[0].latestEgress.ipQuality.ipType, 'isp');
    assert.equal(adminBody.summaries[0].latestEgress.unlocks.netflix, 'full');

    // 5. Verify admin remote-ingest endpoint also works
    const adminIngest = await fetch(`http://127.0.0.1:${apiPort}/api/admin/measurements/remote-ingest`, {
      method: 'POST',
      headers: { authorization: 'Bearer ' + adminToken, 'content-type': 'application/json' },
      body: JSON.stringify({
        probeId: 'cn-gd-cu-02',
        region: 'CN-GD',
        isp: 'ChinaUnicom',
        observations: [{ siteId: 'A001', nodeLabel: 'SG-01', observedAt: new Date().toISOString(), status: 'ok', latencyMs: 55.2, downloadMbps: 95.4 }]
      })
    });
    assert.equal(adminIngest.status, 200);
    const ingestJson = await adminIngest.json();
    assert.equal(ingestJson.accepted, 1);
  } finally {
    fs.rmSync(tmpOutbox, { recursive: true, force: true });
    await new Promise((r) => mockClash.close(r));
    await new Promise((r) => apiServer.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
