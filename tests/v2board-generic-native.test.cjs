'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { collectNative, GUEST_RECIPE, ACCOUNT_RECIPE } = require('../deploy-service/v2board-generic-native.cjs');
const { extract } = require('../collection/url-collectors/v2board-generic-native-plans.cjs');

test('v2board_guest_plan_readonly fetches public guest plans and extracts structured pricing', async () => {
  const sample = { status: 'success', data: [{ id: 1, name: '暮光轻量版', show: 1, transfer_enable: 100, month_price: 1500, year_price: 15000 }] };
  const out = await collectNative({
    config: { recordId: 'A167', entryUrl: 'https://wfsdaz.twilightttt.sbs/#/plans', readOnlyRecipe: GUEST_RECIPE, fields: ['pricing'] },
    transport: async () => ({ status: 200, text: async () => JSON.stringify(sample) })
  });
  assert.equal(out.checkpoint, null);
  assert.equal(out.captures.length, 1);
  const parsed = extract({ ...out.captures[0], evidenceId: 'ev-test-167' });
  assert.equal(parsed.pricing.plans.length, 2);
  assert.equal(parsed.pricing.plans[0].amount, 15);
  assert.equal(parsed.pricing.plans[1].amount, 150);
});

test('v2board_native_account_readonly registers once when no terms/captcha and extracts plans + invite', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'v2b-gen-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const calls = [];
  const transport = async (url) => {
    calls.push(url);
    if (url.endsWith('/guest/comm/config')) return { status: 200, text: async () => JSON.stringify({ data: { tos_url: null, is_email_verify: 0, is_invite_force: 0, is_recaptcha: 0 } }) };
    if (url.endsWith('/passport/auth/login')) return { status: 500, text: async () => JSON.stringify({ message: '邮箱或密码错误' }) };
    if (url.endsWith('/passport/auth/register')) return { status: 200, text: async () => JSON.stringify({ data: { auth_data: 'Bearer tok123' } }) };
    if (url.endsWith('/user/info')) return { status: 200, text: async () => JSON.stringify({ data: { email: 'u@example.com' } }) };
    if (url.endsWith('/user/plan/fetch')) return { status: 200, text: async () => JSON.stringify({ data: [{ id: 1, name: 'Pro', show: 1, transfer_enable: 200, month_price: 2000 }] }) };
    if (url.endsWith('/user/invite/fetch')) return { status: 200, text: async () => JSON.stringify({ data: { codes: [{ code: 'ABC123' }] } }) };
    return { status: 404, text: async () => '{}' };
  };
  const out = await collectNative({
    config: { recordId: 'A043', entryUrl: 'https://efbng.guangzssytt.buzz/', readOnlyRecipe: ACCOUNT_RECIPE, fields: ['pricing', 'referral'] },
    credential: { origin: 'https://efbng.guangzssytt.buzz', email: 'u@example.com', password: 'pw' },
    sessionDir: dir,
    transport
  });
  assert.equal(out.checkpoint, null);
  assert.equal(out.captures.length, 2);
  assert.ok(calls.some(u => u.endsWith('/passport/auth/register')));
  assert.ok(calls.some(u => u.endsWith('/user/invite/fetch')));
});
