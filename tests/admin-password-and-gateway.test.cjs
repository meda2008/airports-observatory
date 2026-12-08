'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

const { createPublicGateway } = require('../deploy-service/three-services/public-gateway.cjs');
const { createStore } = require('../deploy-service/store.cjs');
const { createServer } = require('../deploy-service/server.cjs');

const crypto = require('node:crypto');
test('public-gateway serves /index.css on adminHost and allows non-80 HTTPS admin port origin', () => {
  const token = crypto.randomBytes(36).toString('base64url');
  const gw = createPublicGateway({
    adminHost: 'admin.example.com',
    publicWebHosts: ['vpn.example.com'],
    frontendOrigin: 'https://vpn.example.com',
    adminToken: token,
  });

  const cssRes = { writeHead() {}, end() {}, setHeader() {} };
  const cssResult = gw({ method: 'GET', headers: { host: 'admin.example.com:18443' }, socket: { remoteAddress: '127.0.0.1' } }, cssRes, '/index.css');
  assert.equal(cssResult.admin, true);

  const postRes = { writeHead() {}, end() {}, setHeader() {} };
  const postResult = gw({
    method: 'POST',
    headers: { host: 'admin.example.com:18443', origin: 'https://admin.example.com:18443', 'sec-fetch-site': 'same-origin' },
    socket: { remoteAddress: '127.0.0.1' },
  }, postRes, '/api/admin/auth/login');
  assert.equal(postResult.admin, true);
});

test('POST /api/admin/auth/password rotates admin password in SQLite and invalidates old token', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'admin-pw-'));
  const dbPath = path.join(dir, 'test.sqlite');
  const store = createStore({ filename: dbPath });
  const initToken = 'InitAdminToken_1234567890_ABCDEF';
  const server = createServer({ store, adminToken: initToken, serviceProvider: () => ({ rawExport: () => ({ catalog: [] }) }) });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;

  try {
    // 1. Login with initial token
    const login1 = await fetch(`${base}/api/admin/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: base },
      body: JSON.stringify({ token: initToken, reviewer: 'tester' }),
    });
    assert.equal(login1.status, 200);
    const cookie = (login1.headers.get('set-cookie') || '').split(';')[0];
    assert.ok(cookie.startsWith('airports_admin_session='));

    // 2. Change password
    const newPassword = 'NewStrongPassword_2026!#';
    const change = await fetch(`${base}/api/admin/auth/password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: base, Cookie: cookie },
      body: JSON.stringify({ currentPassword: initToken, newPassword }),
    });
    assert.equal(change.status, 200);
    const changeBody = await change.json();
    assert.equal(changeBody.updated, true);

    // 3. Old token is now rejected
    const oldLogin = await fetch(`${base}/api/admin/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: base },
      body: JSON.stringify({ token: initToken, reviewer: 'tester' }),
    });
    assert.equal(oldLogin.status, 401);

    // 4. New password succeeds
    const newLogin = await fetch(`${base}/api/admin/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: base },
      body: JSON.stringify({ password: newPassword, reviewer: 'tester' }),
    });
    assert.equal(newLogin.status, 200);
  } finally {
    await new Promise(r => server.close(r));
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
