'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { cleanProfile } = require('../deploy-service/measurement-store.cjs');
const { createMeasurementWorker } = require('../deploy-service/measurement-worker.cjs');
const { openHttpMeasurementStore } = require('../deploy-service/measurement-worker-http.cjs');
const { createThreeServiceApi } = require('../deploy-service/three-service-api.cjs');
const { observeProxyEgress } = require('../lib/proxy-route-observer.cjs');
const { EGRESS_METHODOLOGY, parseCloudflareTrace } = require('../lib/egress-observation.cjs');

const profile = {
  id: 'fixture-egress', siteId: 'A001', kind: 'egress', enabled: true,
  routeId: 'private-route-label', proxyUrl: 'http://127.0.0.1:7890/', secretRef: 'private-auth-ref',
  nodeLabel: '日本 01', declaredCountryCode: 'JP', identityVerified: true, publishEgress: true,
};

test('egress profiles have a fixed trace target and require an explicit named route for publication', () => {
  const configured = cleanProfile(profile);
  assert.equal(configured.intervalMs, 86400000);
  assert.equal(configured.maxBytes, 1024);
  assert.equal(configured.expectedEgressIp, undefined);
  for (const invalid of [
    { proxyUrl: 'http://example.org:7890/' }, { routeId: undefined }, { identityVerified: false },
    { egressUrl: 'https://example.org/' }, { synthetic: true }, { declaredCountryCode: 'Japan' },
    { expectedEgressIp: '127.0.0.1' }, { publishEgress: 'true' },
  ]) {
    assert.throws(() => cleanProfile({ ...profile, ...invalid }));
  }
  assert.deepEqual(parseCloudflareTrace('fl=9\r\nip=8.8.8.8\r\nloc=JP\r\ncolo=NRT'), { ip: '8.8.8.8', countryCode: 'JP' });
  assert.deepEqual(parseCloudflareTrace('ip=2606:4700:0000::1111\nloc=XX'), { ip: '2606:4700::1111', countryCode: null });
  assert.equal(parseCloudflareTrace('ip=fd00::1\nloc=JP'), null);
  assert.equal(parseCloudflareTrace('ip=192.168.0.1\nloc=JP'), null);
});

test('a failed egress tunnel tries one CONNECT to the fixed provider and records no IP', async t => {
  const connections = [];
  const proxy = http.createServer();
  proxy.on('connect', (req, socket) => {
    connections.push(req.url);
    socket.end('HTTP/1.1 502 Bad Gateway\r\n\r\n');
  });
  await new Promise(resolve => proxy.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => proxy.close(resolve)));
  const result = await observeProxyEgress({ ...profile, secretRef: undefined, proxyUrl: `http://127.0.0.1:${proxy.address().port}/` });
  assert.deepEqual(connections, ['www.cloudflare.com:443']);
  assert.equal(result.status, 'proxy_error');
  assert.equal(result.egress, undefined);
});

test('collector observations reach airport details with revision, failure and privacy boundaries', async t => {
  const adminToken = 'egress-test-admin-token-with-valid-length';
  const token = 'egress-test-worker-token-with-valid-length';
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egress-probe-fixture-'));
  const app = createThreeServiceApi({ filename: path.join(dir, 'api.sqlite'), adminToken, internalToken: token });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise(resolve => app.server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const baseUrl = `http://127.0.0.1:${app.server.address().port}`;
  const admin = async (route, body) => {
    const response = await fetch(baseUrl + '/api/admin/measurements' + route, {
      headers: { Authorization: 'Bearer ' + adminToken, 'Content-Type': 'application/json' },
      ...(body ? { method: 'POST', body: JSON.stringify({ actor: 'fixture', ...body }) } : {}),
    });
    assert.equal(response.status, 200, await response.clone().text());
    return response.json();
  };
  const detail = async (id = 'A001') => (await fetch(baseUrl + '/api/airports/' + id)).json();
  const store = openHttpMeasurementStore({ baseUrl, token, outboxDirectory: null });
  const observedAt = '2026-11-27T07:12:00.000Z';
  let succeeds = true;
  const requested = [];
  const worker = createMeasurementWorker({
    store,
    routeMeasure: () => assert.fail('egress probes cannot run a download'),
    egressMeasure: async p => {
      requested.push(p.id);
      return succeeds
        ? { status: 'ok', observedAt, tlsHandshakeVerified: true, bodyComplete: true, bytesRead: 72,
          egress: { ip: '2606:4700::1111', countryCode: 'CN' } }
        : { status: 'timeout', observedAt, bytesRead: null };
    },
  });

  app.measurements.setExecutor({ owner: 'collector', enabled: true });
  await admin('/control', { enabled: true });
  await admin('/profile', { profile: { ...profile, expectedEgressIp: '2606:4700::1001' } });
  const hidden = { ...profile, id: 'fixture-private', nodeLabel: 'private node', publishEgress: false };
  await admin('/profile', { profile: hidden });
  assert.equal((await detail()).egress[0].status, 'pending');
  assert.equal((await worker.runOne({ id: hidden.id })).status, 'ok');
  assert.equal((await worker.runOne({ id: profile.id })).status, 'ok');
  assert.deepEqual(requested, [hidden.id, profile.id]);

  const result = await detail();
  assert.deepEqual(result.egress, [{ nodeLabel: '日本 01', declaredCountryCode: 'JP', status: 'observed',
    observedAt, ip: '2606:4700::1111', ipFamily: 6, countryCode: 'CN', expectedIpMatch: false }]);
  for (const internal of [profile.routeId, profile.proxyUrl, profile.secretRef, hidden.nodeLabel, '2606:4700::1001']) {
    assert.ok(!JSON.stringify(result.egress).includes(internal));
  }
  assert.deepEqual((await detail('A002')).egress, []);
  const { items: [raw] } = await admin('/observations?profileId=' + profile.id);
  assert.equal(raw.methodology, EGRESS_METHODOLOGY);
  assert.equal(raw.measurementVerified, false);
  assert.equal((await admin('/propose', { profileId: profile.id })).reason, 'egress_observation_only');
  assert.equal((await admin('')).realMeasurementStatus, 'NOT_CONFIGURED');

  succeeds = false;
  await admin('/request-run', { profileId: profile.id });
  assert.equal((await worker.runOne({ id: profile.id })).status, 'timeout');
  const [failure] = (await detail()).egress;
  assert.equal(failure.status, 'failed');
  assert.equal(failure.ip, null);
  await admin('/profile', { profile });
  assert.equal((await detail()).egress[0].status, 'pending');
  await admin('/profile', { profile: { ...profile, publishEgress: false } });
  assert.deepEqual((await detail()).egress, []);
});
