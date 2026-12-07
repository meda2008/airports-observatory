'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {createThreeServiceApi} = require('../deploy-service/three-service-api.cjs');
const {createServer} = require('../deploy-service/server.cjs');
const {createStore} = require('../deploy-service/store.cjs');
const {createPublicGateway} = require('../deploy-service/three-services/public-gateway.cjs');
const {signedProxyHeaders} = require('../deploy-service/proxy-identity.cjs');

test('three-service-api custom admin routes accept HttpOnly session cookie from /api/admin/auth/login', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'final-polish-sess-'));
  const adminToken = 'final-polish-admin-9f8e7d6c5b4a3210-strong';
  const internalToken = 'final-polish-worker-1a2b3c4d5e6f7890-strong';
  const app = createThreeServiceApi({filename: path.join(dir, 'db.sqlite'), adminToken, internalToken});
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise(resolve => app.server.close(resolve));
    fs.rmSync(dir, {recursive: true, force: true});
  });
  const base = `http://127.0.0.1:${app.server.address().port}`;

  const login = await fetch(`${base}/api/admin/auth/login`, {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({token: adminToken, reviewer: 'meda2008'})
  });
  assert.equal(login.status, 200);
  const cookie = (login.headers.get('set-cookie') || '').split(';')[0];
  assert.ok(cookie.startsWith('airports_admin_session='));

  const compRes = await fetch(`${base}/api/admin/collectors/completeness`, {headers: {Cookie: cookie}});
  assert.equal(compRes.status, 200);
});

test('server isolates rate-limit buckets using signed client IPs', async (t) => {
  const store = createStore({filename: ':memory:'});
  const proxyKey = 'final-polish-test-proxy-key-'.repeat(3);
  const server = createServer({store, proxyKey, rateLimit: {windowMs: 60000, publicApiMax: 1}});
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    store.close();
  });
  const host = `127.0.0.1:${server.address().port}`;
  const route = '/api/changes';
  const request = headers => fetch(`http://${host}${route}`, {headers});
  const signed = ip => signedProxyHeaders(proxyKey, 'GET', route, {ip, secure: true, host});

  assert.equal((await request({'X-Forwarded-For': '203.0.113.10'})).status, 200);
  assert.equal((await request({'X-Forwarded-For': '203.0.113.11'})).status, 429);
  assert.equal((await request(signed('203.0.113.10'))).status, 200);
  assert.equal((await request(signed('203.0.113.10'))).status, 429);
  assert.equal((await request(signed('203.0.113.11'))).status, 200);
});

test('public-gateway apiHost allows POST /api/submissions while keeping /api/catalog read-only, and pricing-13.html is removed', () => {
  assert.equal(fs.existsSync(path.resolve(__dirname, '../deploy-service/public/pricing-13.html')), false);
  const indexJs = fs.readFileSync(path.resolve(__dirname, '../deploy-service/public/index.js'), 'utf8');
  assert.ok(indexJs.includes("'/go/' + siteId"));

  const gw = createPublicGateway({
    apiHost: 'api.example.com',
    adminHost: 'admin.example.com',
    frontendOrigin: 'https://airports.example.com',
    adminToken: 'gw-polish-admin-9f8e7d6c5b4a3210-strong'
  });
  const mkRes = () => ({headers: {}, status: null, setHeader(k, v) { this.headers[k] = v; }, writeHead(s, h) { this.status = s; Object.assign(this.headers, h || {}); }, end() {}});

  const subRes = mkRes();
  const subDecision = gw({method: 'POST', headers: {host: 'api.example.com', origin: 'https://airports.example.com'}, socket: {remoteAddress: '10.0.0.1'}}, subRes, '/api/submissions');
  assert.equal(subDecision.handled, undefined);
  assert.equal(subRes.status, null);

  const catRes = mkRes();
  const catDecision = gw({method: 'POST', headers: {host: 'api.example.com', origin: 'https://airports.example.com'}, socket: {remoteAddress: '10.0.0.1'}}, catRes, '/api/catalog');
  assert.equal(catDecision.handled, true);
  assert.equal(catRes.status, 405);
});
