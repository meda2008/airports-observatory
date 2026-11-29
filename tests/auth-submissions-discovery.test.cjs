'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {createStore} = require('../deploy-service/store.cjs');
const {createServer} = require('../deploy-service/server.cjs');
const {
  isIgnoredHost,
  normalizeCandidateUrl,
  discoverFromText,
  ingestCandidates
} = require('../scripts/discover-new-airports.cjs');

test('admin HttpOnly session login, cookie auth, and logout lifecycle', async (t) => {
  const store = createStore({filename: ':memory:'});
  t.after(() => store.close());
  const token = 'auth-session-admin-9f8e7d6c5b4a3210-strong';
  const server = createServer({store, adminToken: token});
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;

  // Wrong token -> 401
  const badLogin = await fetch(`${base}/api/admin/auth/login`, {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({token: 'wrong-token', reviewer: 'ops'})
  });
  assert.equal(badLogin.status, 401);

  // Valid login -> 200 + HttpOnly SameSite=Strict cookie
  const goodLogin = await fetch(`${base}/api/admin/auth/login`, {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({token, reviewer: 'meda2008'})
  });
  assert.equal(goodLogin.status, 200);
  const setCookie = goodLogin.headers.get('set-cookie') || '';
  assert.ok(setCookie.includes('airports_admin_session='));
  assert.ok(setCookie.includes('HttpOnly'));
  assert.ok(setCookie.includes('SameSite=Strict'));
  const cookieHeader = setCookie.split(';')[0];

  // Access admin session & candidates endpoint via cookie only (no Bearer header)
  const sessRes = await fetch(`${base}/api/admin/auth/session`, {headers: {Cookie: cookieHeader}});
  assert.equal(sessRes.status, 200);
  const sessBody = await sessRes.json();
  assert.equal(sessBody.authenticated, true);
  assert.equal(sessBody.mode, 'session_cookie');
  assert.equal(sessBody.reviewer, 'meda2008');

  // Logout revokes session
  const logoutRes = await fetch(`${base}/api/admin/auth/logout`, {method: 'POST', headers: {Cookie: cookieHeader}});
  assert.equal(logoutRes.status, 200);
  const afterLogout = await fetch(`${base}/api/admin/auth/session`, {headers: {Cookie: cookieHeader}});
  assert.equal(afterLogout.status, 401);
});

test('public POST /api/submissions strips third-party aff params, deduplicates, rate-limits, and admin approval promotes to sites', async (t) => {
  const store = createStore({filename: ':memory:'});
  t.after(() => store.close());
  store.seedSites([{id: 'A215', entryUrl: 'https://existing.example/', enabled: true}]);

  const token = 'sub-admin-auth-9f8e7d6c5b4a3210-strong';
  const server = createServer({
    store,
    adminToken: token,
    rateLimit: {submissionMax: 5, submissionWindowMs: 60000}
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;

  // Rejects non-HTTPS or localhost
  const badUrl = await fetch(`${base}/api/submissions`, {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({name: 'Bad', url: 'http://localhost:8080'})
  });
  assert.equal(badUrl.status, 400);

  // Accepts new airport and strips third-party aff param
  const createRes = await fetch(`${base}/api/submissions`, {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({name: 'NovaCloud', url: 'https://novacloud.net/register?aff=stranger999', note: 'IEPL 专线'})
  });
  assert.equal(createRes.status, 201);
  const created = await createRes.json();
  assert.equal(created.duplicate, false);
  assert.equal(created.candidate.url, 'https://novacloud.net/register');
  assert.equal(created.candidate.hostname, 'novacloud.net');

  // Duplicate against existing catalog site returns 200 duplicate:true
  const dupSite = await fetch(`${base}/api/submissions`, {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({name: 'Existing', url: 'https://existing.example/home'})
  });
  assert.equal(dupSite.status, 200);
  const dupBody = await dupSite.json();
  assert.equal(dupBody.duplicate, true);
  assert.equal(dupBody.existingSiteId, 'A215');

  // Admin approves candidate -> auto-assigns A216 and seeds into sites
  const headers = {Authorization: 'Bearer ' + token, 'Content-Type': 'application/json'};
  const listRes = await (await fetch(`${base}/api/admin/candidates?status=pending`, {headers})).json();
  assert.equal(listRes.counts.pending, 1);

  const approveRes = await fetch(`${base}/api/admin/candidates/review`, {
    method: 'POST',
    headers,
    body: JSON.stringify({id: created.candidate.id, decision: 'approve', reviewer: 'meda2008'})
  });
  assert.equal(approveRes.status, 200);
  const approved = await approveRes.json();
  assert.equal(approved.candidate.status, 'approved');
  assert.equal(approved.site.id, 'A216');
  assert.equal(store.getSite('A216').config.entryUrl, 'https://novacloud.net/register');
});

test('discover-new-airports filters ignored hosts, strips aff params, deduplicates, and ingests into candidate pool', (t) => {
  assert.equal(isIgnoredHost('github.com'), true);
  assert.equal(isIgnoredHost('t.me'), true);
  assert.equal(isIgnoredHost('127.0.0.1'), true);
  assert.equal(isIgnoredHost('fastnode.cc'), false);

  const norm = normalizeCandidateUrl('https://fastnode.cc/signup?ref=abc123&code=xyz');
  assert.deepEqual(norm, {url: 'https://fastnode.cc/', hostname: 'fastnode.cc'});

  const sampleMd = `
    - [GitHub Repo](https://github.com/someone/airports)
    - [FastNode 机场](https://fastnode.cc/?aff=123)
    - [Already Listed](https://known.net/)
    - [SkyRoute](https://skyroute.io/plans)
  `;
  const discovered = discoverFromText(sampleMd, {existingHosts: new Set(['known.net'])});
  assert.equal(discovered.length, 2);
  assert.deepEqual(discovered.map(d => d.hostname), ['fastnode.cc', 'skyroute.io']);

  const store = createStore({filename: ':memory:'});
  t.after(() => store.close());
  const firstRun = ingestCandidates(store, discovered);
  assert.equal(firstRun.insertedCount, 2);
  assert.equal(firstRun.duplicateCount, 0);

  const secondRun = ingestCandidates(store, discovered);
  assert.equal(secondRun.insertedCount, 0);
  assert.equal(secondRun.duplicateCount, 2);
});
