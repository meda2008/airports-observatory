'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {createStore} = require('../deploy-service/store.cjs');
const {createServer} = require('../deploy-service/server.cjs');
const {
  isIgnoredHost,
  normalizeCandidateUrl,
  discoverFromText,
  ingestCandidates,
  runDiscoveryCli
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
  const crossSite = await fetch(`${base}/api/admin/auth/logout`, {method: 'POST', headers: {Cookie: cookieHeader, Origin: 'https://unrelated.example', 'Sec-Fetch-Site': 'cross-site'}});
  assert.equal(crossSite.status, 403);
  const logoutRes = await fetch(`${base}/api/admin/auth/logout`, {method: 'POST', headers: {Cookie: cookieHeader, Origin: base}});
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
    body: JSON.stringify({name: 'NovaCloud', url: 'https://novacloud.net/register?aff=stranger999&locale=zh#/shop?ref=old&code=basic', note: 'IEPL 专线'})
  });
  assert.equal(createRes.status, 201);
  const created = await createRes.json();
  assert.equal(created.duplicate, false);
  assert.equal(created.candidate.url, 'https://novacloud.net/register?locale=zh#/shop?code=basic');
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

  const duplicateCandidate = await fetch(`${base}/api/submissions`, {
    method: 'POST', headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({name: 'Another report', url: 'https://novacloud.net/other'})
  });
  assert.equal(duplicateCandidate.status, 200);
  assert.deepEqual(await duplicateCandidate.json(), {duplicate: true, reason: 'existing_candidate'});

  // Admin approves candidate -> auto-assigns A216 and seeds into sites
  const headers = {Authorization: 'Bearer ' + token, 'Content-Type': 'application/json'};
  const listRes = await (await fetch(`${base}/api/admin/candidates?status=pending`, {headers})).json();
  assert.equal(listRes.counts.pending, 1);
  assert.equal(listRes.items[0].note, 'IEPL 专线');

  const approveRes = await fetch(`${base}/api/admin/candidates/review`, {
    method: 'POST',
    headers,
    body: JSON.stringify({id: created.candidate.id, decision: 'approve', reviewer: 'meda2008'})
  });
  assert.equal(approveRes.status, 200);
  const approved = await approveRes.json();
  assert.equal(approved.candidate.status, 'approved');
  assert.equal(approved.site.id, 'A216');
  assert.equal(store.getSite('A216').config.entryUrl, 'https://novacloud.net/register?locale=zh#/shop?code=basic');
});

test('corrected manual submission reopens a rejection without revealing its history', (t) => {
  const store = createStore({filename: ':memory:'});
  t.after(() => store.close());
  const first = {name: 'Example airport', url: 'https://airport.example/original', note: 'initial'};
  const candidate = store.submitCandidate(first).candidate;
  store.reviewCandidate(candidate.id, {decision: 'reject', reviewer: 'local test'});
  assert.deepEqual(store.submitCandidate(first), {duplicate: true, reason: 'existing_candidate'});
  assert.equal(store.submitCandidate({...first, source: 'auto_discovery', url: 'https://airport.example/'}).duplicate, true);
  const revised = store.submitCandidate({...first, url: 'https://airport.example/current'});
  assert.equal(revised.duplicate, false);
  assert.equal(revised.candidate.id, candidate.id);
  assert.equal(store.listCandidates({status: 'pending'}).items[0].reviewedAt, null);
  store.reviewCandidate(candidate.id, {decision: 'approve', reviewer: 'local test'});
  assert.equal(store.submitCandidate(first).reason, 'existing_site');
});

test('discover-new-airports filters ignored hosts, strips aff params, deduplicates, and ingests into candidate pool', (t) => {
  assert.equal(isIgnoredHost('github.com'), true);
  assert.equal(isIgnoredHost('t.me'), true);
  assert.equal(isIgnoredHost('127.0.0.1'), true);
  assert.equal(isIgnoredHost('fastnode.cc'), false);

  const norm = normalizeCandidateUrl('https://fastnode.cc/signup?ref=abc123&code=xyz');
  assert.deepEqual(norm, {url: 'https://fastnode.cc/signup?code=xyz', hostname: 'fastnode.cc'});

  const sampleMd = `
    - [GitHub Repo](https://github.com/someone/airports)
    - [FastNode 机场](https://fastnode.cc/?aff=123)
    - [Already Listed](https://known.net/)
    - [SkyRoute](https://skyroute.io/plans)
    - https://bad-port.example:8443/plans
    - https://shop.example?from=directory#/products?aff=old&lang=zh
  `;
  const discovered = discoverFromText(sampleMd, {existingHosts: new Set(['known.net'])});
  assert.deepEqual(discovered.map(d => d.url), [
    'https://fastnode.cc/', 'https://skyroute.io/plans', 'https://shop.example/?from=directory#/products?lang=zh'
  ]);

  const store = createStore({filename: ':memory:'});
  t.after(() => store.close());
  const firstRun = ingestCandidates(store, discovered);
  assert.equal(firstRun.insertedCount, 3);
  assert.equal(firstRun.duplicateCount, 0);

  const secondRun = ingestCandidates(store, discovered);
  assert.equal(secondRun.insertedCount, 0);
  assert.equal(secondRun.duplicateCount, 3);
});

function captureDiscoveryCli(args, options = {}) {
  const results = [], failures = [], codes = [], timers = [];
  runDiscoveryCli(args, {
    log: line => results.push(JSON.parse(line)),
    report: line => failures.push(JSON.parse(line)),
    onResult: code => codes.push(code),
    spawnSync: () => assert.fail('unexpected external discovery'),
    setTimer: (tick, delay) => timers.push({tick, delay}),
    ...options
  });
  return {results, failures, codes, timers};
}

test('discovery CLI reports source failures distinctly from a valid empty result', () => {
  for (const [processResult, expected] of [
    [{error: {code: 'ENOENT'}}, /gh was not found/],
    [{error: {code: 'ETIMEDOUT'}, signal: 'SIGTERM'}, /timed out/],
    [{status: null, signal: 'SIGTERM'}, /interrupted/],
    [{status: 1, stdout: '[]', stderr: 'private process diagnostic'}, /exit 1/],
    [{status: 0, stdout: ''}, /valid JSON/],
    [{status: 0, stdout: '{}'}, /unexpected repository list/],
    [{status: 0, stdout: '[null]'}, /unexpected repository list/]
  ]) {
    const run = captureDiscoveryCli(['--dry-run'], {spawnSync: () => processResult});
    assert.deepEqual(run.codes, [1]);
    assert.deepEqual(run.results, []);
    assert.deepEqual(run.timers, []);
    assert.match(run.failures[0].error, expected);
    assert.doesNotMatch(run.failures[0].error, /private process diagnostic/);
  }
  const empty = captureDiscoveryCli([], {spawnSync: () => ({status: 0, stdout: '[]'})});
  assert.deepEqual(empty.codes, [0]);
  assert.deepEqual(empty.results, [{dryRun: true, discoveredCount: 0, candidates: []}]);
  assert.deepEqual(empty.failures, []);
  assert.deepEqual(empty.timers, []);
});

test('discovery CLI requires complete, explicit scheduling arguments before discovery', () => {
  for (const args of [
    ['--file'], ['--file', '--dry-run'], ['--db'], ['--unexpected'],
    ['--interval-minutes', '1'], ['--interval-minutes', '1', '--db', ':memory:'],
    ['--interval-minutes', '1', '--dry-run', '--db', 'some.sqlite'],
    ['--interval-minutes', '0', '--db', 'some.sqlite'],
    ['--interval-minutes', '10081', '--db', 'some.sqlite']
  ]) {
    const run = captureDiscoveryCli(args);
    assert.deepEqual(run.codes, [2], args.join(' '));
    assert.equal(run.failures[0].status, 'failed');
    assert.deepEqual(run.results, []);
    assert.deepEqual(run.timers, []);
  }
});

test('scheduled discovery reports source and partial ingestion failures and only writes pending candidates', t => {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'airports-discovery-cli-'));
  let store;
  t.after(() => { store?.close(); fs.rmSync(dir, {recursive: true, force: true}); });
  const filename = path.join(dir, 'fixture.sqlite'), input = path.join(dir, 'retained.txt');
  const args = ['--file', input, '--db', filename, '--interval-minutes', '30'];
  const missingDb = captureDiscoveryCli(args);
  assert.deepEqual(missingDb.codes, [1]);
  assert.match(missingDb.failures[0].error, /existing --db/);
  assert.equal(fs.existsSync(filename), false);
  store = createStore({filename});
  const run = captureDiscoveryCli(args);
  assert.deepEqual(run.codes, [1]);
  assert.deepEqual(run.results, []);
  assert.match(run.failures[0].error, /could not read.*--file/);
  assert.equal(store.listCandidates().counts.pending, 0);
  assert.deepEqual(run.timers.map(timer => timer.delay), [30 * 60000]);

  fs.writeFileSync(input, '[Synthetic discovery](https://b06-discovery-fixture.example/?aff=old)');
  run.timers[0].tick();
  run.timers[0].tick();
  assert.deepEqual(run.codes, [1, 0, 0]);
  assert.deepEqual(run.results.map(x => [x.insertedCount, x.duplicateCount, x.rejectedCount]), [[1, 0, 0], [0, 1, 0]]);
  assert.ok(run.results.every(x => Number.isFinite(Date.parse(x.attemptedAt))));
  const {items} = store.listCandidates({status: 'pending'});
  assert.equal(items.length, 1);
  assert.equal(items[0].url, 'https://b06-discovery-fixture.example/');
  assert.equal(items[0].source, 'file_auto_discovery');
  assert.equal(items[0].assignedSiteId, null);
  assert.equal(store.listSites().length, 0);

  const db = new (require('node:sqlite').DatabaseSync)(filename);
  try { db.exec(`CREATE TRIGGER reject_discovery_fixture BEFORE INSERT ON candidate_airports
    WHEN NEW.hostname='b06-rejected.example' BEGIN SELECT RAISE(ABORT,'synthetic rejection'); END`); }
  finally { db.close(); }
  fs.writeFileSync(input, 'https://b06-discovery-fixture.example/ https://b06-rejected.example/');
  run.timers[0].tick();
  assert.deepEqual(run.codes, [1, 0, 0, 1]);
  assert.deepEqual(run.results.map(x => x.status), ['completed', 'completed', 'partial_failure']);
  assert.equal(run.failures[1].rejectedCount, 1);
  assert.match(run.failures[1].error, /ingestion reported rejections/);
  assert.equal(store.listCandidates().counts.pending, 1);

  const script = require.resolve('../scripts/discover-new-airports.cjs');
  const partial = require('node:child_process').spawnSync(process.execPath, [script, '--file', input, '--db', filename], {encoding: 'utf8', timeout: 10000});
  assert.equal(partial.status, 1, partial.stderr);
  assert.equal(JSON.parse(partial.stdout).rejectedCount, 1);
  assert.match(partial.stderr, /ingestion reported rejections/);
});
