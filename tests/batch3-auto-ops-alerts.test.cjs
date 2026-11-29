'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {createStore} = require('../deploy-service/store.cjs');
const {createServer} = require('../deploy-service/server.cjs');
const {createOpsAlerter, validateWebhookUrl, sanitizeAlertText} = require('../deploy-service/ops-alerts.cjs');

test('ops-alerts validates HTTPS-only URLs, redacts secrets, deduplicates within cooldown, and handles failures safely', async () => {
  assert.equal(validateWebhookUrl('http://insecure.example/hook'), null);
  assert.equal(validateWebhookUrl('https://user:pass@hook.example/path'), null);
  assert.equal(validateWebhookUrl('https://hooks.example.com/notify'), 'https://hooks.example.com/notify');

  assert.equal(
    sanitizeAlertText('email user@example.com token=secret123'),
    'email [redacted-email] token=[redacted]'
  );

  let now = 100000;
  const sentBodies = [];
  const alerter = createOpsAlerter({
    webhookUrl: 'https://hooks.example.com/notify',
    cooldownMs: 60000,
    now: () => now,
    fetchImpl: async (url, init) => {
      sentBodies.push({url, body: JSON.parse(init.body)});
      return {ok: true, status: 200};
    }
  });
  assert.equal(alerter.enabled, true);

  const first = await alerter.notify('pub_fail', {severity: 'critical', title: 'Fail', detail: 'token=abc'});
  assert.equal(first.sent, true);
  assert.equal(sentBodies.length, 1);
  assert.equal(sentBodies[0].body.detail, 'token=[redacted]');

  // Within cooldown -> suppressed
  now += 10000;
  const second = await alerter.notify('pub_fail', {severity: 'critical', title: 'Fail'});
  assert.equal(second.sent, false);
  assert.equal(second.reason, 'cooldown');
  assert.equal(sentBodies.length, 1);

  // After cooldown -> sent again
  now += 60000;
  const third = await alerter.notify('pub_fail', {severity: 'critical', title: 'Fail again'});
  assert.equal(third.sent, true);
  assert.equal(sentBodies.length, 2);

  // Network error swallowed safely
  const failingAlerter = createOpsAlerter({
    webhookUrl: 'https://hooks.example.com/notify',
    fetchImpl: async () => { throw new Error('ECONNREFUSED'); }
  });
  const res = await failingAlerter.notify('net_err', {title: 'Down'});
  assert.equal(res.sent, false);
  assert.equal(res.reason, 'network_error');
});

test('POST /api/admin/review/batch approves multiple proposals with single publication sync and isolates stale conflicts', async (t) => {
  const store = createStore({filename: ':memory:'});
  t.after(() => store.close());
  store.seedSites([
    {id: 'A001', entryUrl: 'https://alpha.example', enabled: true},
    {id: 'A002', entryUrl: 'https://beta.example', enabled: true}
  ]);
  const ev1 = store.saveEvidence({siteId: 'A001', url: 'https://alpha.example/p', body: 'A1', kind: 'page', observedAt: '2026-11-20T00:00:00Z'});
  const ev2 = store.saveEvidence({siteId: 'A002', url: 'https://beta.example/p', body: 'A2', kind: 'page', observedAt: '2026-11-20T00:00:00Z'});
  const p1 = store.createProposal({siteId: 'A001', patch: {refund: {status: 'observed', summary: '3 天退款'}}, evidenceIds: [ev1.id], expectedRevision: 0});
  const p2 = store.createProposal({siteId: 'A002', patch: {refund: {status: 'observed', summary: '7 天退款'}}, evidenceIds: [ev2.id], expectedRevision: 0});

  let syncCalls = 0;
  const server = createServer({
    store,
    adminToken: 'batch3-strong-admin-token-1234567890',
    syncPublication: async () => { syncCalls++; return {status: 'published', snapshotId: 'snap-batch'}; }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const headers = {Authorization: 'Bearer batch3-strong-admin-token-1234567890', 'Content-Type': 'application/json'};

  const res = await fetch(`${base}/api/admin/review/batch`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      approved: true,
      reviewer: 'ops-admin',
      items: [
        {id: p1.id, expectedRevision: 0},
        {id: p2.id, expectedRevision: 99} // stale revision -> should fail individually
      ]
    })
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.approvedCount, 1);
  assert.equal(body.failedCount, 1);
  assert.equal(body.results[0].ok, true);
  assert.equal(body.results[1].ok, false);
  assert.equal(syncCalls, 1);
  assert.equal(body.publication.status, 'published');
});
