'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const GUEST_RECIPE = 'v2board_guest_plan_readonly';
const ACCOUNT_RECIPE = 'v2board_native_account_readonly';
const MAX_CAPTURES = 8;
const RETRYABLE_GET_HTTP = new Set([429, 502, 503, 504]);
const CHALLENGE_HTML_RE = /just a moment|verify you are human|turnstile|cf-browser-verification|captcha/i;
const sha = s => crypto.createHash('sha256').update(s).digest('hex');

function hasUsefulConfigMeta(gd) {
  if (!gd || typeof gd !== 'object' || Array.isArray(gd)) return false;
  return Boolean(
    (typeof gd.app_name === 'string' && gd.app_name.trim())
    || (typeof gd.app_description === 'string' && gd.app_description.trim())
    || (typeof gd.tos_url === 'string' && gd.tos_url.trim())
    || (typeof gd.currency === 'string' && gd.currency.trim())
    || (typeof gd.currency_symbol === 'string' && gd.currency_symbol.trim())
    || Number(gd.try_out_plan_id) > 0
  );
}

function isSameOriginHttps(rawUrl, origin) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return false;
  try {
    const u = new URL(rawUrl.trim(), origin);
    return u.protocol === 'https:' && u.origin === origin && !/[?&](?:token|auth|key|password)=/i.test(u.search);
  } catch {
    return false;
  }
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, Math.max(0, ms)));
}

function configured(config) {
  return [GUEST_RECIPE, ACCOUNT_RECIPE].includes(config?.readOnlyRecipe) && typeof config?.entryUrl === 'string' && config.entryUrl.startsWith('https://');
}

async function collectNative({ config, credential, sessionDir, beforePage = async () => {}, jobBudgetMs = 60000, clock = Date.now, transport = fetch, emailProvider, sleepImpl = sleep } = {}) {
  const origin = new URL(config.entryUrl).origin;
  const siteId = config.recordId;
  const captures = [];
  const started = clock();
  let signinRequests = 0, accessRequests = 0, priceRequests = 0, recovered = false, sessionMode = 'cold_login';
  const block = (type, reason) => ({
    captures,
    checkpoint: { type, url: origin, stage: 'native_api', reason },
    capabilities: { login: { status: 'not_verified' }, nativeApi: { sessionMode, signinRequests, accessRequests, priceRequests } },
    ordersCreated: 0,
    paymentExecuted: false,
    browser: 'service_native_api'
  });

  if (!configured(config)) return block('v2board_generic_scope_rejected', 'V2Board 通用采集配置不匹配');

  async function call(url, method = 'GET', { headers = {}, bodyObj = null, accept = 'application/json' } = {}) {
    const maxAttempts = method === 'GET' ? 2 : 1;
    let lastErr = null;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      await beforePage();
      const left = jobBudgetMs - (clock() - started);
      if (left < 1000) throw Error('v2board_generic_budget_exhausted');
      const reqHeaders = { Accept: accept, ...headers };
      const opts = { method, headers: reqHeaders, redirect: 'error', signal: AbortSignal.timeout(Math.min(12000, left)) };
      if (bodyObj) {
        reqHeaders['content-type'] = 'application/json';
        opts.body = JSON.stringify(bodyObj);
      }
      try {
        const r = await transport(url, opts);
        const body = await r.text();
        const observedAt = new Date(clock()).toISOString();
        let value = null;
        try { value = JSON.parse(body); } catch {}
        if (!value && [403, 503].includes(r.status) && CHALLENGE_HTML_RE.test(body.slice(0, 4000))) {
          throw Error('v2board_generic_interactive_verification_required');
        }
        if (method === 'GET' && RETRYABLE_GET_HTTP.has(r.status) && attempt + 1 < maxAttempts) {
          const retryAfter = Number(r.headers?.get?.('retry-after'));
          const delayMs = Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(5000, retryAfter * 1000) : 800;
          if (jobBudgetMs - (clock() - started) > delayMs + 1500) {
            await sleepImpl(delayMs);
            continue;
          }
        }
        return { url, status: r.status, body, value, observedAt };
      } catch (err) {
        if (/^v2board_/.test(err?.message || '')) throw err;
        lastErr = err;
        if (method === 'GET' && attempt + 1 < maxAttempts && jobBudgetMs - (clock() - started) > 2500) {
          await sleepImpl(800);
          continue;
        }
        throw err;
      }
    }
    throw lastErr || Error('v2board_generic_transport_failed');
  }

  try {
    if (config.readOnlyRecipe === GUEST_RECIPE) {
      const plans = await call(origin + '/api/v1/guest/plan/fetch');
      priceRequests++;
      if (plans.status !== 200 || !Array.isArray(plans.value?.data) || !plans.value.data.length) {
        throw Error('v2board_guest_plan_unavailable');
      }
      captures.push({
        url: plans.url,
        body: plans.body.slice(0, 200000),
        observedAt: plans.observedAt,
        kind: 'operator_visible_page',
        metadata: { representation: 'v2board_generic_native_plan_json', portalOrigin: origin, authenticationObserved: false }
      });
      if (captures.length < MAX_CAPTURES && jobBudgetMs - (clock() - started) > 3000) {
        try {
          const cfg = await call(origin + '/api/v1/guest/comm/config');
          if (cfg.status === 200 && hasUsefulConfigMeta(cfg.value?.data)) {
            captures.push({
              url: cfg.url,
              body: cfg.body.slice(0, 200000),
              observedAt: cfg.observedAt,
              kind: 'operator_visible_page',
              metadata: { representation: 'v2board_generic_native_guest_config_json', portalOrigin: origin, authenticationObserved: false }
            });
          }
        } catch {}
      }
      return {
        captures,
        checkpoint: null,
        capabilities: {
          login: { status: 'not_verified' },
          nativeApi: { status: 'verified', authenticatedCheck: 'public_guest_plan_fetch', sessionMode: 'public_guest', signinRequests: 0, accessRequests: 0, priceRequests }
        },
        ordersCreated: 0,
        paymentExecuted: false,
        browser: 'service_native_api'
      };
    }

    if (!credential?.email || !credential?.password) {
      return block('v2board_generic_credential_missing', '缺少可用账号凭据');
    }

    const dir = path.join(sessionDir, 'v2board-generic', siteId);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = path.join(dir, 'session.json');
    const regFile = path.join(dir, 'registration-attempt.json');
    const binding = sha(origin + '|' + credential.email + '|' + credential.password);
    let state = null;
    try {
      const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (saved?.binding === binding && typeof saved.auth === 'string' && saved.auth) state = saved;
    } catch {}
    if (state) sessionMode = 'cached_session';

    const g = await call(origin + '/api/v1/guest/comm/config');
    if (g.status !== 200 || !g.value?.data) throw Error('v2board_generic_guest_unverified');
    const gd = g.value.data;
    if ([gd.is_captcha, gd.is_recaptcha, gd.geetest_enable, gd.turnstile_enable].some(v => v === 1 || v === '1' || v === true)) {
      throw Error('v2board_generic_interactive_verification_required');
    }

    async function signin() {
      if (signinRequests++) throw Error('v2board_generic_login_retry_limit');
      let r = await call(origin + '/api/v1/passport/auth/login', 'POST', {
        bodyObj: { email: credential.email, password: credential.password }
      });
      if (r.status !== 200 || typeof r.value?.data?.auth_data !== 'string' || !r.value.data.auth_data) {
        const needsEmailVerify = [gd.is_email_verify, gd.email_verify].some(x => x === 1 || x === '1' || x === true);
        const canRegister = process.env.V2BOARD_DISABLE_AUTO_REGISTER !== '1' && config.allowAutoRegister !== false && !fs.existsSync(regFile)
          && !gd.tos_url
          && ![gd.is_invite_force].some(x => x === 1 || x === '1' || x === true)
          && ([400, 401, 403, 422].includes(r.status) || (r.status === 500 && /邮箱或密码错误|用户不存在/i.test(String(r.value?.message || ''))))
          && !/captcha|人机|验证码|cloudflare/i.test(JSON.stringify(r.value || {}));
        if (canRegister) {
          let emailCode = null;
          if (needsEmailVerify) {
            const gmail = require('./gmail-readonly-code.cjs');
            const provider = emailProvider || gmail.createProvider({ clock });
            const requestedAt = new Date(clock()).toISOString();
            const sent = await call(origin + '/api/v1/passport/comm/sendEmailVerify', 'POST', {
              bodyObj: { email: credential.email }
            });
            if (sent.status !== 200) throw Error('v2board_email_code_send_failed');
            const found = await gmail.waitForCode(provider, {
              origin,
              recipient: credential.email,
              siteName: config.name || '',
              requestedAt
            }, { timeoutMs: Math.min(40000, Math.max(8000, jobBudgetMs - (clock() - started) - 5000)), pollMs: 2500, clock, beforePoll: beforePage });
            if (!found?.code) throw Error('v2board_email_code_not_found_in_inbox_or_spam');
            emailCode = found.code;
          }
          fs.writeFileSync(regFile, JSON.stringify({ origin, needsEmailVerify, attemptedAt: new Date(clock()).toISOString() }), { mode: 0o600, flag: 'wx' });
          r = await call(origin + '/api/v1/passport/auth/register', 'POST', {
            bodyObj: { email: credential.email, password: credential.password, ...(emailCode ? { email_code: emailCode } : {}) }
          });
        }
      }
      if (r.status !== 200 || typeof r.value?.data?.auth_data !== 'string' || !r.value.data.auth_data) {
        throw Error('v2board_generic_authentication_rejected');
      }
      state = { binding, auth: r.value.data.auth_data };
    }

    if (!state) await signin();
    let info = await call(origin + '/api/v1/user/info', 'GET', { headers: { Authorization: state.auth } });
    accessRequests++;
    if ([401, 403].includes(info.status) && signinRequests === 0) {
      state = null;
      await signin();
      recovered = true;
      info = await call(origin + '/api/v1/user/info', 'GET', { headers: { Authorization: state.auth } });
      accessRequests++;
    }
    if (info.status !== 200 || info.value?.data?.email?.toLowerCase() !== credential.email.toLowerCase()) {
      throw Error('v2board_generic_session_unverified');
    }

    const safe = r => ![credential.email, credential.password, state.auth].some(x => x && r.body.includes(x));
    const plans = await call(origin + '/api/v1/user/plan/fetch', 'GET', { headers: { Authorization: state.auth } });
    priceRequests++;
    if (plans.status !== 200 || !Array.isArray(plans.value?.data) || !plans.value.data.length || !safe(plans)) {
      throw Error('v2board_generic_plan_schema_changed');
    }
    captures.push({
      url: plans.url,
      body: plans.body.slice(0, 200000),
      observedAt: plans.observedAt,
      kind: 'authorized_account_page',
      metadata: { representation: 'v2board_generic_native_plan_json', portalOrigin: origin, authenticationObserved: true }
    });

    if (captures.length < MAX_CAPTURES && hasUsefulConfigMeta(gd) && safe(g)) {
      captures.push({
        url: g.url,
        body: g.body.slice(0, 200000),
        observedAt: g.observedAt,
        kind: 'operator_visible_page',
        metadata: { representation: 'v2board_generic_native_guest_config_json', portalOrigin: origin, authenticationObserved: false }
      });
    }

    if (config.fields?.includes('referral')) {
      try {
        let inv = await call(origin + '/api/v1/user/invite/fetch', 'GET', { headers: { Authorization: state.auth } });
        if (config.allowInviteCreate === true && inv.status === 200 && Array.isArray(inv.value?.data?.codes) && !inv.value.data.codes.length) {
          try {
            await call(origin + '/api/v1/user/invite/save', 'GET', { headers: { Authorization: state.auth } });
            inv = await call(origin + '/api/v1/user/invite/fetch', 'GET', { headers: { Authorization: state.auth } });
            if (inv.status === 200 && Array.isArray(inv.value?.data?.codes) && !inv.value.data.codes.length) {
              await call(origin + '/api/v1/user/invite/save', 'POST', { headers: { Authorization: state.auth } });
              inv = await call(origin + '/api/v1/user/invite/fetch', 'GET', { headers: { Authorization: state.auth } });
            }
          } catch {}
        }
        if (inv.status === 200 && Array.isArray(inv.value?.data?.codes) && inv.value.data.codes.length && safe(inv)) {
          captures.push({
            url: inv.url,
            body: inv.body.slice(0, 200000),
            observedAt: inv.observedAt,
            kind: 'authorized_account_page',
            metadata: { representation: 'original_native_invite_http_json', authenticationObserved: true }
          });
        }
      } catch {}
    }

    // Best-effort read-only supplementary captures (zero order creation, zero payment execution)
    const supplementaryEndpoints = [
      {
        path: '/api/v1/user/order/getPaymentMethod',
        representation: 'v2board_generic_native_payment_methods_json',
        hasData: v => Array.isArray(v?.data) && v.data.length > 0
      },
      {
        path: '/api/v1/user/knowledge/fetch?language=zh-CN',
        representation: 'v2board_generic_native_knowledge_json',
        hasData: v => Boolean(v?.data && (Array.isArray(v.data) ? v.data.length > 0 : Object.keys(v.data).length > 0))
      },
      {
        path: '/api/v1/user/notice/fetch',
        representation: 'v2board_generic_native_notices_json',
        hasData: v => Array.isArray(v?.data) && v.data.length > 0
      }
    ];
    for (const ep of supplementaryEndpoints) {
      if (captures.length >= MAX_CAPTURES || jobBudgetMs - (clock() - started) <= 3000) break;
      try {
        const resp = await call(origin + ep.path, 'GET', { headers: { Authorization: state.auth } });
        if (resp.status === 200 && ep.hasData(resp.value) && safe(resp)) {
          captures.push({
            url: resp.url,
            body: resp.body.slice(0, 200000),
            observedAt: resp.observedAt,
            kind: 'authorized_account_page',
            metadata: { representation: ep.representation, portalOrigin: origin, authenticationObserved: true }
          });
        }
      } catch {}
    }

    if (captures.length < MAX_CAPTURES && jobBudgetMs - (clock() - started) > 3000 && isSameOriginHttps(gd.tos_url, origin)) {
      try {
        const tosUrl = new URL(gd.tos_url.trim(), origin).href;
        const tos = await call(tosUrl, 'GET', { accept: 'text/html,application/xhtml+xml,text/plain' });
        if (tos.status === 200 && tos.body.trim().length >= 40 && safe(tos)) {
          captures.push({
            url: tos.url,
            body: tos.body.slice(0, 120000),
            observedAt: tos.observedAt,
            kind: 'operator_visible_page',
            metadata: { representation: 'v2board_generic_native_tos_html', portalOrigin: origin, authenticationObserved: false }
          });
        }
      } catch {}
    }

    const tmp = file + '.' + crypto.randomUUID();
    fs.writeFileSync(tmp, JSON.stringify({ ...state, lastVerifiedAt: plans.observedAt }), { mode: 0o600, flag: 'wx' });
    fs.renameSync(tmp, file);

    return {
      captures,
      checkpoint: null,
      capabilities: {
        login: { status: 'session_observed' },
        nativeApi: { status: 'verified', authenticatedCheck: 'user_info', accountIdentityVerified: true, sessionMode, recovered, signinRequests, accessRequests, priceRequests }
      },
      ordersCreated: 0,
      paymentExecuted: false,
      browser: 'service_native_api'
    };
  } catch (e) {
    return block(/^v2board_[a-z_]+$/.test(e.message) ? e.message : 'v2board_generic_transport_failed', 'V2Board 通用原生接口采集未完成；未建单或付款。');
  }
}

module.exports = { GUEST_RECIPE, ACCOUNT_RECIPE, configured, collectNative };
