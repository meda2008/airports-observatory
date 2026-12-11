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

test('v2board_guest_plan_readonly retries transient 503 once and captures useful guest comm config metadata', async () => {
  let planAttempts = 0;
  const transport = async (url) => {
    if (url.endsWith('/guest/plan/fetch')) {
      planAttempts++;
      if (planAttempts === 1) return { status: 503, headers: new Map(), text: async () => 'temporarily unavailable' };
      return { status: 200, text: async () => JSON.stringify({ data: [{ id: 1, name: 'Lite', show: 1, transfer_enable: 100, month_price: 1200 }] }) };
    }
    if (url.endsWith('/guest/comm/config')) {
      return { status: 200, text: async () => JSON.stringify({ data: { app_name: 'LiteAir', currency: 'CNY', currency_symbol: '¥', try_out_plan_id: 3 } }) };
    }
    return { status: 404, text: async () => '{}' };
  };
  const out = await collectNative({
    config: { recordId: 'A168', entryUrl: 'https://lite.example.org/', readOnlyRecipe: GUEST_RECIPE, fields: ['pricing'] },
    transport,
    sleepImpl: async () => {}
  });
  assert.equal(out.checkpoint, null);
  assert.equal(planAttempts, 2);
  assert.equal(out.captures.length, 2);
  assert.equal(out.captures[1].metadata.representation, 'v2board_generic_native_guest_config_json');
  assert.equal(out.ordersCreated, 0);
  assert.equal(out.paymentExecuted, false);
});

test('v2board_native_account_readonly captures read-only payment methods, knowledge, notices and same-origin TOS without creating orders', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'v2b-supp-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const transport = async (url) => {
    if (url.endsWith('/guest/comm/config')) {
      return {
        status: 200,
        text: async () => JSON.stringify({
          data: { app_name: 'FullAir', currency: 'CNY', tos_url: 'https://full.example.org/tos', is_recaptcha: 0 }
        })
      };
    }
    if (url.endsWith('/passport/auth/login')) return { status: 200, text: async () => JSON.stringify({ data: { auth_data: 'Bearer tok-full' } }) };
    if (url.endsWith('/user/info')) return { status: 200, text: async () => JSON.stringify({ data: { email: 'u@example.com' } }) };
    if (url.endsWith('/user/plan/fetch')) return { status: 200, text: async () => JSON.stringify({ data: [{ id: 1, name: 'Standard', show: 1, transfer_enable: 200, month_price: 2000 }] }) };
    if (url.endsWith('/user/order/getPaymentMethod')) return { status: 200, text: async () => JSON.stringify({ data: [{ id: 1, name: '支付宝', payment: 'AlipayF2F' }] }) };
    if (url.includes('/user/knowledge/fetch')) return { status: 200, text: async () => JSON.stringify({ data: { '客户端': [{ id: 1, title: 'Clash Verge 教程' }] } }) };
    if (url.endsWith('/user/notice/fetch')) return { status: 200, text: async () => JSON.stringify({ data: [{ id: 1, title: '2022周年公告', content: '自2022年稳定运营至今' }] }) };
    if (url === 'https://full.example.org/tos') return { status: 200, text: async () => '<html><body>服务条款：本服务为数字商品，购买后7天内未使用可申请工单退款，严格不记录用户访问日志。</body></html>' };
    return { status: 404, text: async () => '{}' };
  };
  const out = await collectNative({
    config: { recordId: 'A169', entryUrl: 'https://full.example.org/', readOnlyRecipe: ACCOUNT_RECIPE, fields: ['pricing', 'payment', 'refund', 'compatibility'] },
    credential: { origin: 'https://full.example.org', email: 'u@example.com', password: 'pw' },
    sessionDir: dir,
    transport,
    sleepImpl: async () => {}
  });
  assert.equal(out.checkpoint, null);
  assert.equal(out.ordersCreated, 0);
  assert.equal(out.paymentExecuted, false);
  const reps = out.captures.map(c => c.metadata.representation);
  assert.deepEqual(reps, [
    'v2board_generic_native_plan_json',
    'v2board_generic_native_guest_config_json',
    'v2board_generic_native_payment_methods_json',
    'v2board_generic_native_knowledge_json',
    'v2board_generic_native_notices_json',
    'v2board_generic_native_tos_html'
  ]);
});

test('v2board_guest_plan_readonly blocks cleanly on Cloudflare challenge HTML without retrying', async () => {
  let calls = 0;
  const transport = async () => {
    calls++;
    return { status: 403, text: async () => '<html><title>Just a moment...</title><body>Verify you are human Cloudflare Turnstile</body></html>' };
  };
  const out = await collectNative({
    config: { recordId: 'A170', entryUrl: 'https://cf.example.org/', readOnlyRecipe: GUEST_RECIPE, fields: ['pricing'] },
    transport,
    sleepImpl: async () => {}
  });
  assert.equal(calls, 1);
  assert.equal(out.checkpoint?.type, 'v2board_generic_interactive_verification_required');
  assert.equal(out.ordersCreated, 0);
});
