'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createStore } = require('../deploy-service/store.cjs');
const { openControlStore } = require('../deploy-service/control-store.cjs');
const { createServer } = require('../deploy-service/server.cjs');

async function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'checkpoint-clear-'));
  const dbFile = path.join(dir, 'state.sqlite');
  const store = createStore({ filename: dbFile });
  const configs = [
    { recordId: 'A001', name: 'Alpha', entryUrl: 'https://alpha.example/', allowedHosts: ['alpha.example'], enabled: true, fields: ['pricing'], maxPages: 2, refreshIntervalMs: 604800000 },
    { recordId: 'A002', name: 'Beta', entryUrl: 'https://beta.example/', allowedHosts: ['beta.example'], enabled: true, fields: ['pricing'], maxPages: 2, refreshIntervalMs: 604800000 }
  ];
  store.seedSites(configs.map(c => ({ ...c, initialDocument: {} })));
  const control = openControlStore({ filename: dbFile, store });
  control.initializeProfiles(configs);
  const adminToken = 'test-admin-token-for-checkpoint-clear-12345';
  const server = createServer({ store, controlStore: control, adminToken });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    control.close();
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  async function request(route, body) {
    const res = await fetch(`http://127.0.0.1:${port}${route}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        Authorization: `Bearer ${adminToken}`,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' })
      },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    return { httpStatus: res.status, ...(await res.json()) };
  }
  async function createCheckpoint(siteId, url, type = 'cloudflare') {
    await request('/api/admin/collection/control', { engineEnabled: true, actor: 'tester' });
    await request(`/api/admin/collectors/${siteId}/validate`, { actor: 'tester' });
    const claim = (await request('/api/admin/collection/runner/claim', { worker: 'test-iab', siteId })).job;
    assert.ok(claim && claim.jobId, `expected claim for ${siteId}`);
    const out = await request('/api/admin/collection/runner/result', {
      jobId: claim.jobId,
      token: claim.token,
      captures: [{ url, body: 'SYNTHETIC blocked page', observedAt: '2026-12-08T00:00:00Z', kind: 'verification_checkpoint' }],
      checkpoint: { type, url, reason: 'blocked for test' }
    });
    assert.equal(out.status, 'blocked');
    const st = await request('/api/admin/collection/status');
    return st.checkpoints.find(c => c.siteId === siteId);
  }
  return { request, createCheckpoint, store, control };
}

test('single checkpoint clear removes checkpoint, logs audit event, preserves evidence, and rejects missing id', async t => {
  const { request, createCheckpoint, store, control } = await setup(t);
  const cp = await createCheckpoint('A001', 'https://alpha.example/');
  assert.ok(cp && cp.id);
  const evidenceBefore = store.listEvidence().length;
  assert.ok(evidenceBefore >= 1);

  const cleared = await request(`/api/admin/collection/checkpoints/${encodeURIComponent(cp.id)}/clear`, {
    actor: 'ops-admin',
    reason: 'manual_reset'
  });
  assert.equal(cleared.httpStatus, 200);
  assert.equal(cleared.cleared, 1);
  assert.equal(cleared.checkpointId, cp.id);
  assert.equal(cleared.siteId, 'A001');
  assert.equal(cleared.previousStatus, 'open');

  const st = await request('/api/admin/collection/status');
  assert.equal(st.checkpoints.length, 0);
  assert.equal(store.listEvidence().length, evidenceBefore);

  const ev = control.listEvents().find(e => e.type === 'checkpoint_cleared');
  assert.ok(ev);
  assert.equal(ev.siteId, 'A001');
  assert.equal(ev.actor, 'ops-admin');
  assert.equal(ev.details.checkpointId, cp.id);

  const missing = await request(`/api/admin/collection/checkpoints/${encodeURIComponent(cp.id)}/clear`, { actor: 'ops-admin' });
  assert.equal(missing.httpStatus, 409);
});

test('bulk checkpoint clear supports siteId filter, open/resolved/all scopes, and rejects invalid scope', async t => {
  const { request, createCheckpoint } = await setup(t);
  await createCheckpoint('A001', 'https://alpha.example/', 'cloudflare');
  await createCheckpoint('A002', 'https://beta.example/', 'captcha');

  const badScope = await request('/api/admin/collection/checkpoints/clear', { actor: 'ops-admin', scope: 'invalid' });
  assert.equal(badScope.httpStatus, 400);

  const bySite = await request('/api/admin/collection/checkpoints/clear', { actor: 'ops-admin', siteId: 'A001', scope: 'open' });
  assert.equal(bySite.httpStatus, 200);
  assert.equal(bySite.cleared, 1);
  assert.equal(bySite.siteId, 'A001');

  let st = await request('/api/admin/collection/status');
  assert.equal(st.checkpoints.length, 1);
  assert.equal(st.checkpoints[0].siteId, 'A002');

  const clearResolvedOnly = await request('/api/admin/collection/checkpoints/clear', { actor: 'ops-admin', scope: 'resolved' });
  assert.equal(clearResolvedOnly.httpStatus, 200);
  assert.equal(clearResolvedOnly.cleared, 0);

  const clearAll = await request('/api/admin/collection/checkpoints/clear', { actor: 'ops-admin', scope: 'all' });
  assert.equal(clearAll.httpStatus, 200);
  assert.equal(clearAll.cleared, 1);

  st = await request('/api/admin/collection/status');
  assert.equal(st.checkpoints.length, 0);
});
