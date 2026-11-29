'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {DatabaseSync} = require('node:sqlite');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {createStore} = require('../deploy-service/store.cjs');
const {createServer} = require('../deploy-service/server.cjs');

test('store creates composite indexes for jobs, evidence, and changes', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'batch2-idx-'));
  const file = path.join(dir, 'db.sqlite');
  const store = createStore({filename: file});
  try {
    const db = new DatabaseSync(file, {readOnly: true});
    try {
      const names = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='index'").all().map(r => r.name));
      assert.ok(names.has('jobs_site_status'));
      assert.ok(names.has('jobs_status_due'));
      assert.ok(names.has('evidence_site_kind'));
      assert.ok(names.has('changes_created'));
    } finally {
      db.close();
    }
  } finally {
    store.close();
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

test('/api/changes supports bounded pagination, rejects invalid params, and static assets return ETag/304', async (t) => {
  const store = createStore({filename: ':memory:'});
  t.after(() => store.close());
  store.seedSites([{id: 'A001', entryUrl: 'https://alpha.example', enabled: true}]);
  const ev = store.saveEvidence({
    siteId: 'A001',
    url: 'https://alpha.example/plans',
    body: 'Plan body',
    kind: 'page',
    observedAt: '2026-11-20T00:00:00Z'
  });
  for (let i = 0; i < 3; i++) {
    const p = store.createProposal({
      siteId: 'A001',
      patch: {refund: {status: 'observed', summary: `Policy v${i + 1}`}},
      evidenceIds: [ev.id],
      expectedRevision: i
    });
    store.reviewProposal(p.id, {approved: true, expectedRevision: i, reviewer: 'tester'});
  }

  const server = createServer({store, adminToken: 'batch2-strong-admin-token-1234567890'});
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;

  const p1 = await (await fetch(`${base}/api/changes?page=1&limit=2`)).json();
  assert.equal(p1.page, 1);
  assert.equal(p1.limit, 2);
  assert.equal(p1.hasMore, true);
  assert.equal(p1.items.length, 2);

  const p2 = await (await fetch(`${base}/api/changes?page=2&limit=2`)).json();
  assert.equal(p2.hasMore, false);
  assert.equal(p2.items.length, 1);

  assert.equal((await fetch(`${base}/api/changes?limit=999`)).status, 400);
  assert.equal((await fetch(`${base}/api/changes?page=0`)).status, 400);

  // Static ETag / 304
  const css1 = await fetch(`${base}/index.css`);
  assert.equal(css1.status, 200);
  const etag = css1.headers.get('etag');
  assert.ok(etag);
  const css2 = await fetch(`${base}/index.css`, {headers: {'If-None-Match': etag}});
  assert.equal(css2.status, 304);
});

test('rate limiter enforces 429 with Retry-After on admin auth brute-force and public bursts', async (t) => {
  const store = createStore({filename: ':memory:'});
  t.after(() => store.close());
  const server = createServer({
    store,
    adminToken: 'batch2-strong-admin-token-1234567890',
    rateLimit: {windowMs: 60000, adminAuthFailMax: 2, publicApiMax: 3}
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;

  // Admin auth failures: first 2 return 401, 3rd returns 429
  assert.equal((await fetch(`${base}/api/admin/referrals`, {headers: {Authorization: 'Bearer wrong'}})).status, 401);
  assert.equal((await fetch(`${base}/api/admin/referrals`, {headers: {Authorization: 'Bearer wrong'}})).status, 401);
  const blockedAdmin = await fetch(`${base}/api/admin/referrals`, {headers: {Authorization: 'Bearer wrong'}});
  assert.equal(blockedAdmin.status, 429);
  assert.ok(Number(blockedAdmin.headers.get('retry-after')) >= 1);

  // Public burst: first 3 allowed, 4th returns 429
  for (let i = 0; i < 3; i++) assert.equal((await fetch(`${base}/api/changes`)).status, 200);
  const blockedPub = await fetch(`${base}/api/changes`);
  assert.equal(blockedPub.status, 429);
  assert.ok(Number(blockedPub.headers.get('retry-after')) >= 1);
});
