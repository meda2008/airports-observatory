'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createProvider, matchGenericMessage } = require('../deploy-service/gmail-readonly-code.cjs');
const { collectNative, ACCOUNT_RECIPE } = require('../deploy-service/v2board-generic-native.cjs');

const now = Date.parse('2026-12-09T01:00:00Z');

test('matchGenericMessage extracts Chinese/English OTPs, scores matching site higher, and rejects stale mail', () => {
  const mk = (subject, body, ts = now - 3000) => ({
    id: 'm1',
    internalDate: String(ts),
    payload: {
      mimeType: 'text/plain',
      headers: [
        { name: 'From', value: 'SuperBiu <noreply@biubiu.club>' },
        { name: 'To', value: 'user@gmail.com' },
        { name: 'Subject', value: subject }
      ],
      body: { data: Buffer.from(body).toString('base64url') }
    }
  });
  const hit = matchGenericMessage(
    mk('SuperBiu 注册验证码', '您好，您的邮箱验证码为：849201，5分钟内有效。'),
    { recipient: 'user@gmail.com', origin: 'https://ccount.biubiu.club', siteName: 'SuperBiu', requestedAt: new Date(now - 8000).toISOString(), now }
  );
  assert.equal(hit.code, '849201');
  assert.ok(hit.score >= 5);

  const stale = matchGenericMessage(
    mk('SuperBiu 注册验证码', '验证码：849201', now - 600000),
    { recipient: 'user@gmail.com', origin: 'https://ccount.biubiu.club', siteName: 'SuperBiu', requestedAt: new Date(now - 8000).toISOString(), now }
  );
  assert.equal(stale, null);
});

test('findAnyCode checks inbox then spam (includeSpamTrash=true) and returns spam OTP', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gmail-generic-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'gmail-readonly.json');
  fs.writeFileSync(file, JSON.stringify({
    mailbox: 'user@gmail.com',
    client_type: 'desktop_pkce',
    client_id: 'cid',
    refresh_token: 'rtok',
    scopes: ['https://www.googleapis.com/auth/gmail.readonly']
  }));

  const queries = [];
  const fetchImpl = async (raw) => {
    const u = new URL(raw);
    if (u.hostname === 'oauth2.googleapis.com') {
      return { ok: true, json: async () => ({ access_token: 'atok', expires_in: 3600, scope: 'https://www.googleapis.com/auth/gmail.readonly' }) };
    }
    if (u.pathname.endsWith('/profile')) {
      return { ok: true, json: async () => ({ emailAddress: 'user@gmail.com' }) };
    }
    if (u.pathname.endsWith('/messages')) {
      const q = u.searchParams.get('q');
      const inc = u.searchParams.get('includeSpamTrash');
      queries.push({ q, inc });
      return { ok: true, json: async () => ({ messages: q.startsWith('in:spam') ? [{ id: 'spam1' }] : [] }) };
    }
    return {
      ok: true,
      json: async () => ({
        id: 'spam1',
        internalDate: String(now - 2000),
        payload: {
          mimeType: 'text/html',
          headers: [
            { name: 'From', value: 'noreply@biubiu.club' },
            { name: 'To', value: 'user@gmail.com' },
            { name: 'Subject', value: 'Verification Code' }
          ],
          body: { data: Buffer.from('<p>Your verification code is <b>551923</b></p>').toString('base64url') }
        }
      })
    };
  };

  const provider = createProvider({ file, fetchImpl, clock: () => now });
  const found = await provider.findAnyCode({
    origin: 'https://ccount.biubiu.club',
    recipient: 'user@gmail.com',
    siteName: 'SuperBiu',
    requestedAt: new Date(now - 6000).toISOString()
  });
  assert.equal(found.code, '551923');
  assert.equal(found.folder, 'in:spam');
  assert.equal(queries.length, 2);
  assert.ok(queries[0].q.startsWith('in:inbox'));
  assert.equal(queries[1].inc, 'true');
});

test('v2board_native_account_readonly sends email verify, reads OTP from spam, and registers with email_code', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'v2b-otp-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let registeredBody = null;
  let sentVerify = false;

  const transport = async (url, opts) => {
    if (url.endsWith('/guest/comm/config')) {
      return { status: 200, text: async () => JSON.stringify({ data: { tos_url: null, is_email_verify: 1, is_invite_force: 0, is_recaptcha: 0 } }) };
    }
    if (url.endsWith('/passport/auth/login')) {
      return { status: 500, text: async () => JSON.stringify({ message: '邮箱或密码错误' }) };
    }
    if (url.endsWith('/passport/comm/sendEmailVerify')) {
      sentVerify = true;
      return { status: 200, text: async () => JSON.stringify({ data: true }) };
    }
    if (url.endsWith('/passport/auth/register')) {
      registeredBody = JSON.parse(opts.body);
      return { status: 200, text: async () => JSON.stringify({ data: { auth_data: 'Bearer otp-tok' } }) };
    }
    if (url.endsWith('/user/info')) {
      return { status: 200, text: async () => JSON.stringify({ data: { email: 'user@gmail.com' } }) };
    }
    if (url.endsWith('/user/plan/fetch')) {
      return { status: 200, text: async () => JSON.stringify({ data: [{ id: 1, name: 'Biu Mini', show: 1, transfer_enable: 100, month_price: 1800 }] }) };
    }
    if (url.endsWith('/user/invite/fetch')) {
      return { status: 200, text: async () => JSON.stringify({ data: { codes: [{ code: 'BIU777' }] } }) };
    }
    return { status: 404, text: async () => '{}' };
  };

  const fakeProvider = {
    async findAnyCode() {
      return { code: '739104', folder: 'in:spam', receivedAt: new Date(now).toISOString() };
    }
  };

  const out = await collectNative({
    config: { recordId: 'A196', name: 'SuperBiu', entryUrl: 'https://ccount.biubiu.club/#/login', readOnlyRecipe: ACCOUNT_RECIPE, fields: ['pricing', 'referral'] },
    credential: { origin: 'https://ccount.biubiu.club', email: 'user@gmail.com', password: 'pw' },
    sessionDir: dir,
    transport,
    emailProvider: fakeProvider,
    clock: () => now
  });
  assert.equal(sentVerify, true);
  assert.equal(registeredBody.email_code, '739104');
  assert.equal(out.checkpoint, null);
  assert.equal(out.captures.length, 2);
});
