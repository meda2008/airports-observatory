'use strict';
/**
 * Compliant batch referral collector for user-owned airport accounts.
 * - Supports V2Board / Xboard (header + cookie forwarding), SSPanel, WHMCS, and Playwright SPA form login.
 * - Supports authorized email-OTP verification via optional MAILBOX_OTP_URL / emailCodeProvider hook (codes stay in memory only).
 * - Strictly respects access controls: NEVER bypasses Cloudflare challenges, Turnstile, reCAPTCHA, hCaptcha, Geetest, or image CAPTCHAs.
 * - Never prints credentials, OTP codes, tokens, or cookies.
 */
const fs = require('node:fs');
const path = require('node:path');
const { validateEmailCode } = require('../deploy-service/auth.cjs');

const CRED_PATH = process.env.CREDENTIALS_FILE || '/run/secrets/website-credentials.json';
const SESS_DIR = process.env.STANDALONE_SESSION_DIR || '/collector-state/browser-sessions';
const MAILBOX_OTP_URL = process.env.MAILBOX_OTP_URL || '';
const MAILBOX_OTP_TOKEN = process.env.MAILBOX_OTP_TOKEN || '';
function cliArg(flag) { const i = process.argv.indexOf(flag); return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : ''; }
const PREV_PATH = cliArg('--prev') || process.env.REFERRAL_PREV_FILE || '/collector-state/referral-harvest-latest.json';
const OUT_PATH = cliArg('--out') || process.env.REFERRAL_OUT_FILE || '/collector-state/referral-harvest-latest.json';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const PW_CONCURRENCY = 4;

function loadPlaywright() {
  for (const p of ['/app/deploy-service/node_modules/playwright', 'playwright']) {
    try { return require(p); } catch {}
  }
  throw new Error('playwright module not found');
}

function tryJson(text) {
  try { return JSON.parse(text); } catch { return null; }
}

function isValidCode(code) {
  return typeof code === 'string' && /^[A-Za-z0-9_-]{2,64}$/.test(code.trim()) && !/^(undefined|null|none|nan|true|false)$/i.test(code.trim());
}

function extractRefFromString(text, origin) {
  if (!text || typeof text !== 'string') return null;
  let hostBase = '';
  try { hostBase = new URL(origin).hostname.replace(/^www\./, ''); } catch {}
  const escapedOrigin = origin.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const escapedHost = hostBase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  const patterns = [
    new RegExp(`${escapedOrigin}\\/(?:#\\/)?(?:auth\\/)?(?:register|signup|index\\.php)\\?(?:[^"'\\s<>]*&)?(?:code|aff|ref|invite|invite_code|affid)=([A-Za-z0-9_-]{2,64})`, 'i'),
    new RegExp(`${escapedOrigin}\\/aff\\.php\\?aff=([A-Za-z0-9_-]{1,32})`, 'i'),
    new RegExp(`${escapedOrigin}\\/r\\/([A-Za-z0-9_-]{3,32})`, 'i'),
    escapedHost ? new RegExp(`https:\\/\\/[a-z0-9.-]*${escapedHost}\\/(?:#\\/)?(?:auth\\/)?(?:register|signup)\\?(?:[^"'\\s<>]*&)?(?:code|aff|ref|invite|invite_code|affid)=([A-Za-z0-9_-]{2,64})`, 'i') : null,
    /https:\/\/[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}\/(?:#\/)?(?:auth\/)?(?:register|signup)\?(?:[^"'\s<>]*&)?(?:code|aff|ref|invite|invite_code|affid)=([A-Za-z0-9_-]{2,64})/i,
    /https:\/\/[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}\/aff\.php\?aff=([A-Za-z0-9_-]{1,32})/i,
  ].filter(Boolean);

  for (const re of patterns) {
    const m = text.match(re);
    if (m && isValidCode(m[1])) {
      const url = m[0].replace(/[.,;!?'"`)\]}]+$/, '');
      try {
        const u = new URL(url);
        if (u.protocol === 'https:' && !u.username && !u.password) {
          return { url: u.href, code: m[1].trim() };
        }
      } catch {}
    }
  }
  return null;
}

function matchCreds(site, credData) {
  const master = credData.master || { email: 'meda2008@gmail.com', password: '' };
  const accounts = Array.isArray(credData.accounts) ? credData.accounts : [];
  const host = new URL(site.origin).hostname.toLowerCase();
  const fullName = String(site.name || '').toLowerCase().trim();
  const baseName = fullName.replace(/\s*\([^)]*\)/g, '').trim();

  const acct = accounts.find(a => {
    if (!a) return false;
    try { if (a.url && new URL(a.url).hostname.toLowerCase() === host) return true; } catch {}
    const an = String(a.name || '').toLowerCase().trim();
    const anBase = an.replace(/\s*\([^)]*\)/g, '').trim();
    return Boolean(an && (an === fullName || an === baseName || anBase === baseName));
  });

  const creds = [];
  if (acct?.email && acct?.password) creds.push({ email: acct.email, password: acct.password, source: 'account_match' });
  if (!creds.length || creds[0].password !== master.password || creds[0].email !== master.email) {
    creds.push({ email: master.email, password: master.password, source: 'master_default' });
  }
  let altOrigin = null;
  if (acct?.url) {
    try {
      const u = new URL(acct.url);
      if (u.protocol === 'https:') altOrigin = u.origin;
    } catch {}
  }
  return { creds, altOrigin };
}

async function requestAuthorizedEmailOtp({ siteId, origin, recipient, requestedAt }) {
  if (!MAILBOX_OTP_URL) {
    try {
      const gmail = require('../deploy-service/gmail-readonly-code.cjs');
      if (gmail.resolveConfiguredMailbox()) {
        const provider = gmail.createProvider();
        const found = siteId && gmail.hasSiteBinding(siteId)
          ? await provider.findCode({ siteId, origin, recipient, requestedAt })
          : await provider.findAnyCode({ origin, recipient, requestedAt });
        if (found) return validateEmailCode(found, { origin, recipient, requestedAt });
      }
    } catch {}
    return null;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 35000);
  try {
    const res = await fetch(MAILBOX_OTP_URL, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        ...(MAILBOX_OTP_TOKEN ? { Authorization: `Bearer ${MAILBOX_OTP_TOKEN}` } : {}),
      },
      body: JSON.stringify({ origin, recipient, requestedAt }),
    });
    if (!res.ok) return null;
    const envelope = await res.json();
    return validateEmailCode(envelope, { origin, recipient, requestedAt, maxClockSkewMs: 5000 });
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function detectPageGate(page) {
  const info = await page.evaluate(() => {
    const html = document.documentElement?.outerHTML || '';
    const text = document.body?.innerText || '';
    const title = document.title || '';
    const hasCf = /Just a moment|Attention Required|cf-browser-verification|challenges\.cloudflare\.com/i.test(html + title);
    const hasTurnstile = Boolean(document.querySelector('iframe[src*="challenges.cloudflare.com"], input[name="cf-turnstile-response"], .cf-turnstile'));
    const hasRecaptcha = Boolean(document.querySelector('iframe[src*="recaptcha"], .g-recaptcha, #recaptcha'));
    const hasHcaptcha = Boolean(document.querySelector('iframe[src*="hcaptcha"], .h-captcha'));
    const hasGeetest = Boolean(document.querySelector('.geetest_btn, .geetest_holder, [class*="geetest"]'));
    const hasImgCaptcha = Boolean(document.querySelector('img[src*="captcha" i], img[alt*="验证码"], input[placeholder*="图形验证码"], input[placeholder*="图片验证码"]'));
    return { hasCf, hasTurnstile, hasRecaptcha, hasHcaptcha, hasGeetest, hasImgCaptcha, textLen: text.length };
  }).catch(() => ({}));

  if (info.hasCf) return 'blocked_cloudflare';
  if (info.hasTurnstile || info.hasRecaptcha || info.hasHcaptcha || info.hasGeetest || info.hasImgCaptcha) return 'blocked_captcha';
  return null;
}

async function tryCollectFromPage(page, interceptedCodes, fallbackOrigin) {
  const curOrigin = (() => { try { return new URL(page.url()).origin; } catch { return fallbackOrigin; } })();

  // 1. Check intercepted API codes first
  for (const item of interceptedCodes) {
    if (item.url) {
      const hit = extractRefFromString(item.url, curOrigin);
      if (hit) return { ...hit, via: 'intercepted_api_url', portalOrigin: curOrigin };
    }
    if (isValidCode(item.code)) {
      const isHash = page.url().includes('#/');
      const url = isHash
        ? `${curOrigin}/#/register?code=${encodeURIComponent(item.code)}`
        : `${curOrigin}/auth/register?code=${encodeURIComponent(item.code)}`;
      return { url, code: item.code, via: 'intercepted_api_code', portalOrigin: curOrigin };
    }
  }

  // 2. Check clipboard hook, DOM inputs, data-clipboard-text, onclick, hrefs, and full HTML
  const domData = await page.evaluate(() => {
    const copied = window.__copiedTexts || [];
    const clipboardAttrs = Array.from(document.querySelectorAll('[data-clipboard-text], [onclick]'))
      .map(el => (el.getAttribute('data-clipboard-text') || '') + ' ' + (el.getAttribute('onclick') || ''))
      .filter(Boolean);
    const inputs = Array.from(document.querySelectorAll('input, textarea'))
      .map(el => el.value || '').filter(Boolean);
    const hrefs = Array.from(document.querySelectorAll('a[href]'))
      .map(el => el.href || '').filter(h => /register|aff|invite|code=|ref=/i.test(h));
    const html = document.documentElement?.outerHTML || '';
    const text = document.body?.innerText || '';
    return { copied, clipboardAttrs, inputs, hrefs, text, html };
  }).catch(() => ({ copied: [], clipboardAttrs: [], inputs: [], hrefs: [], text: '', html: '' }));

  for (const blob of [...domData.copied, ...domData.clipboardAttrs, ...domData.inputs, ...domData.hrefs, domData.text, domData.html]) {
    const hit = extractRefFromString(blob, curOrigin);
    if (hit) return { ...hit, via: domData.copied.length ? 'clipboard_extract' : 'dom_extract', portalOrigin: curOrigin };
  }
  const altMatch = domData.html.match(/https:\/\/[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}\/[^\s"'<>]*?(?:code|aff|ref|invite)=([A-Za-z0-9_-]{3,64})/i);
  if (altMatch && isValidCode(altMatch[1])) {
    return { url: altMatch[0], code: altMatch[1], via: 'html_alt_extract', portalOrigin: curOrigin };
  }
  return null;
}

async function collectWithPlaywright(browser, site, creds, altOrigin, sessFile) {
  const contextOpts = { userAgent: UA, ignoreHTTPSErrors: false };
  if (sessFile && fs.existsSync(sessFile)) contextOpts.storageState = sessFile;
  const context = await browser.newContext(contextOpts);
  await context.addInitScript(() => {
    window.__copiedTexts = [];
    try {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: async (text) => { window.__copiedTexts.push(String(text)); },
          readText: async () => window.__copiedTexts[window.__copiedTexts.length - 1] || '',
        },
      });
    } catch {}
    const origExec = document.execCommand?.bind(document);
    document.execCommand = function (cmd, ...args) {
      if (String(cmd).toLowerCase() === 'copy') {
        const sel = window.getSelection()?.toString() || '';
        const activeVal = document.activeElement?.value || '';
        if (sel) window.__copiedTexts.push(sel);
        if (activeVal) window.__copiedTexts.push(activeVal);
      }
      return origExec ? origExec(cmd, ...args) : false;
    };
  });
  const page = await context.newPage();

  const interceptedCodes = [];
  page.on('response', async (resp) => {
    try {
      const u = resp.url();
      if (!/invite|aff|referr|promot|rebate/i.test(u)) return;
      const ct = resp.headers()['content-type'] || '';
      if (!ct.includes('json')) return;
      const j = tryJson(await resp.text());
      if (!j) return;
      const d = j.data || j;
      if (Array.isArray(d?.codes)) {
        const active = d.codes.find(c => c && isValidCode(c.code) && c.status !== 1) || d.codes.find(c => c && isValidCode(c.code));
        if (active) interceptedCodes.push({ code: active.code.trim() });
      }
      for (const k of ['invite_url', 'aff_link', 'referral_url', 'link', 'url']) {
        if (typeof d?.[k] === 'string' && d[k].startsWith('https://')) {
          interceptedCodes.push({ url: d[k] });
        }
      }
      if (isValidCode(d?.code)) interceptedCodes.push({ code: d.code.trim() });
    } catch {}
  });

  try {
    const originsToTry = [site.origin];
    if (altOrigin && altOrigin !== site.origin) originsToTry.push(altOrigin);

    let lastStatus = 'unsupported_panel_or_manual_required';
    let lastDetail = '';

    for (const startOrigin of originsToTry) {
      // Navigate to origin
      try {
        await page.goto(startOrigin, { waitUntil: 'domcontentloaded', timeout: 14000 });
        await page.waitForTimeout(2000);
      } catch (e) {
        lastStatus = 'network_error';
        lastDetail = e.message.slice(0, 80);
        continue;
      }

      const gate0 = await detectPageGate(page);
      if (gate0) { lastStatus = gate0; continue; }

      // Check if we're already logged in!
      const isLoggedInNow = async () => {
        const pwCount = await page.locator('input[type="password"]').count().catch(() => 0);
        if (pwCount > 0) return false;
        const txt = await page.evaluate(() => document.body?.innerText || '').catch(() => '');
        return /退出登录|退出账号|注销|我的订阅|购买订阅|我的邀请|邀请返利|用户中心|仪表盘|Log out|Sign out|Dashboard/i.test(txt);
      };

      let authed = await isLoggedInNow();

      // If not logged in, switch away from register pages (2 password fields or /register URL) to login
      if (!authed) {
        const isRegisterPage = async () => {
          const u = page.url();
          const pwN = await page.locator('input[type="password"]').count().catch(() => 0);
          return /register|signup/i.test(u) || pwN >= 2;
        };
        let hasPw = (await page.locator('input[type="password"]').count().catch(() => 0)) === 1 && !(await isRegisterPage());
        if (!hasPw) {
          const loginLink = page.locator('a, button').filter({ hasText: /^(登录|立即登录|已有账号|去登录|返回登录|用户登录|会员登录|控制台|用户中心|Sign in|Log in|Login|Client Area)$/i }).first();
          if (await loginLink.count().catch(() => 0) > 0 && await loginLink.isVisible().catch(() => false)) {
            await loginLink.click().catch(() => {});
            await page.waitForTimeout(2000);
            hasPw = (await page.locator('input[type="password"]').count().catch(() => 0)) === 1 && !(await isRegisterPage());
          }
        }
        if (!hasPw) {
          const curOrig = (() => { try { return new URL(page.url()).origin; } catch { return startOrigin; } })();
          for (const lp of ['/login', '/#/login', '/auth/login', '/clientarea.php', '/user']) {
            try {
              const r = await page.goto(curOrig + lp, { waitUntil: 'domcontentloaded', timeout: 10000 });
              if (!r || r.status() >= 400) continue;
              await page.waitForTimeout(1800);
              const g = await detectPageGate(page);
              if (g) { lastStatus = g; break; }
              if (await isLoggedInNow()) { authed = true; break; }
              if ((await page.locator('input[type="password"]').count().catch(() => 0)) === 1) {
                hasPw = true;
                break;
              }
            } catch {}
          }
        }

        if (!authed && hasPw) {
          const gateLogin = await detectPageGate(page);
          if (gateLogin) { lastStatus = gateLogin; continue; }

          // Attempt compliant form login (no CAPTCHA bypass; optional authorized email-OTP)
          for (const cred of creds) {
            if (!cred.password) continue;
            try {
              const emailInput = page.locator('input[type="email"], input[name="email"], input[name="username"], input[placeholder*="邮箱"], input[placeholder*="账号"], input[placeholder*="Email" i], input[type="text"]').first();
              const pwInput = page.locator('input[type="password"]').first();
              if (await emailInput.count() === 0 || await pwInput.count() === 0) break;

              await emailInput.fill(cred.email);
              await pwInput.fill(cred.password);

              // If the form explicitly asks for an email verification code (NOT an image captcha), request via authorized mailbox hook
              const emailCodeInput = page.locator('input[placeholder*="邮箱验证码"], input[name*="email_code" i]').first();
              if (await emailCodeInput.count().catch(() => 0) > 0 && await emailCodeInput.isVisible().catch(() => false)) {
                if (!MAILBOX_OTP_URL) { lastStatus = 'email_otp_provider_required'; break; }
                const sendBtn = page.locator('button, a').filter({ hasText: /发送验证码|获取验证码|Send Code/i }).first();
                const requestedAt = new Date().toISOString();
                if (await sendBtn.count().catch(() => 0) > 0) await sendBtn.click().catch(() => {});
                const otp = await requestAuthorizedEmailOtp({
                  origin: new URL(page.url()).origin,
                  recipient: cred.email,
                  requestedAt,
                });
                if (!otp) { lastStatus = 'email_otp_timeout_or_invalid'; break; }
                await emailCodeInput.fill(otp);
              }

              const submitBtn = page.locator('button[type="submit"], input[type="submit"], button:has-text("登录"), button:has-text("登入"), button:has-text("Login"), button:has-text("Sign in")').first();
              if (await submitBtn.count() > 0) {
                await submitBtn.click();
              } else {
                await pwInput.press('Enter');
              }
              await page.waitForTimeout(3500);

              const gateAfter = await detectPageGate(page);
              if (gateAfter) { lastStatus = gateAfter; break; }

              if (await isLoggedInNow()) {
                authed = true;
                break;
              }
              const bodyTxt = await page.evaluate(() => document.body?.innerText || '').catch(() => '');
              if (/验证码|人机|captcha|turnstile|滑块/i.test(bodyTxt)) {
                lastStatus = 'blocked_captcha';
                break;
              }
              if (/邮箱或密码错误|密码错误|账号不存在|invalid|incorrect/i.test(bodyTxt)) {
                lastStatus = 'login_rejected';
                lastDetail = '邮箱或密码错误';
              }
            } catch {}
          }
        }
      }

      if (!authed) continue;

      // Authenticated! Now navigate to invite / affiliate page and extract referral URL
      const portalOrigin = (() => { try { return new URL(page.url()).origin; } catch { return startOrigin; } })();

      // Try clicking visible invite menu item first
      const inviteMenu = page.locator('a, button, li, span').filter({ hasText: /^(我的邀请|邀请返利|邀请好友|推广中心|推广返佣|邀请管理|邀请有礼|Affiliate|Affiliates|Invite|Referral)$/i }).first();
      if (await inviteMenu.count().catch(() => 0) > 0 && await inviteMenu.isVisible().catch(() => false)) {
        await inviteMenu.click().catch(() => {});
        await page.waitForTimeout(2500);
        // If "生成邀请码" / "创建邀请码" control (button or <a> like #ctinvcode) is visible and no code yet, click it once (own-account generation only)
        let hit = await tryCollectFromPage(page, interceptedCodes, portalOrigin);
        if (!hit) {
          const genBtn = page.locator('#ctinvcode, button, a').filter({ hasText: /^(生成邀请码|创建邀请码|生成链接|Generate)$/i }).first();
          if (await genBtn.count().catch(() => 0) > 0 && await genBtn.isVisible().catch(() => false)) {
            await genBtn.click().catch(() => {});
            await page.waitForTimeout(2500);
            hit = await tryCollectFromPage(page, interceptedCodes, portalOrigin);
          }
        }
        if (hit) {
          return {
            id: site.id, name: site.name, origin: site.origin,
            status: 'collected', panel: 'playwright_spa',
            code: hit.code, referralUrl: hit.url,
            portalOrigin: hit.portalOrigin,
            method: `playwright_${hit.via}`,
          };
        }
      }

      // Fallback: try common invite routes on portalOrigin (including /inv, /invite, /affiliate)
      const inviteRoutes = ['/inv', '/invite', '/#/invites', '/#/invite', '/#/affiliate', '/user/invite', '/affiliate', '/affiliates.php'];
      for (const ir of inviteRoutes) {
        try {
          const resp = await page.goto(portalOrigin + ir, { waitUntil: 'domcontentloaded', timeout: 10000 });
          if (!resp || resp.status() >= 400) continue;
          await page.waitForTimeout(2200);
          if ((await page.locator('input[type="password"]').count().catch(() => 0)) > 0) continue;
          let hit = await tryCollectFromPage(page, interceptedCodes, portalOrigin);
          if (!hit) {
            const genBtn = page.locator('#ctinvcode, button, a').filter({ hasText: /^(生成邀请码|创建邀请码|生成链接|Generate)$/i }).first();
            if (await genBtn.count().catch(() => 0) > 0 && await genBtn.isVisible().catch(() => false)) {
              await genBtn.click().catch(() => {});
              await page.waitForTimeout(2500);
              hit = await tryCollectFromPage(page, interceptedCodes, portalOrigin);
            }
          }
          if (hit) {
            return {
              id: site.id, name: site.name, origin: site.origin,
              status: 'collected', panel: 'playwright_spa',
              code: hit.code, referralUrl: hit.url,
              portalOrigin: hit.portalOrigin,
              method: `playwright_${hit.via}`,
            };
          }
        } catch {}
      }

      return { id: site.id, name: site.name, origin: site.origin, status: 'invite_not_found_after_login', portalOrigin };
    }

    return { id: site.id, name: site.name, origin: site.origin, status: lastStatus, ...(lastDetail ? { detail: lastDetail } : {}) };
  } finally {
    await context.close().catch(() => {});
  }
}

async function main() {
  const prev = JSON.parse(fs.readFileSync(PREV_PATH, 'utf8'));
  const credData = JSON.parse(fs.readFileSync(CRED_PATH, 'utf8'));
  const svc = require('/app/lib/catalog-service.cjs').makeCatalogService();
  const byId = new Map(svc.rawExport().catalog.map(x => [x.id, x]));

  // Keep valid previously collected referrals (exclude code=undefined)
  const collectedMap = new Map();
  const retryFromInvalid = [];
  for (const x of prev.collected) {
    if (isValidCode(x.code)) collectedMap.set(x.id, x);
    else retryFromInvalid.push({ id: x.id, name: x.name, origin: x.origin, status: 'invite_not_found_after_login' });
  }

  // Target primary uncollected sites that were NOT already confirmed Cloudflare/Captcha blocked
  const allUncollected = [...prev.uncollected, ...retryFromInvalid];
  const pwTargets = allUncollected.filter(u => {
    if (collectedMap.has(u.id)) return false;
    const rec = byId.get(u.id);
    const hasPlans = Array.isArray(rec?.coreInfo?.pricing?.plans) && rec.coreInfo.pricing.plans.length > 0;
    if (!hasPlans || /bing\.com/i.test(u.origin || '')) return false;
    return ['unsupported_panel_or_manual_required', 'invite_fetch_failed', 'invite_not_found_after_login'].includes(u.status)
      || (u.status === 'login_rejected' && /HTTP 200|^\s*$/i.test(u.detail || ''));
  });

  const sessById = new Map();
  if (fs.existsSync(SESS_DIR)) {
    for (const f of fs.readdirSync(SESS_DIR)) {
      if (/^A\d+-[a-f0-9]+\.json$/.test(f)) {
        const id = f.split('-')[0];
        if (!sessById.has(id)) sessById.set(id, path.join(SESS_DIR, f));
      }
    }
  }

  const { chromium } = loadPlaywright();
  const browser = await chromium.launch({ headless: true });
  const updatedStatus = new Map();

  try {
    let cursor = 0;
    await Promise.all(Array.from({ length: PW_CONCURRENCY }, async () => {
      while (true) {
        const idx = cursor++;
        if (idx >= pwTargets.length) break;
        const site = pwTargets[idx];
        const { creds, altOrigin } = matchCreds(site, credData);
        const res = await collectWithPlaywright(browser, site, creds, altOrigin, sessById.get(site.id));
        if (res.status === 'collected') {
          collectedMap.set(site.id, res);
        } else {
          updatedStatus.set(site.id, res);
        }
      }
    }));
  } finally {
    await browser.close().catch(() => {});
  }

  const finalCollected = [...collectedMap.values()].sort((a, b) => a.id.localeCompare(b.id));
  const finalUncollected = allUncollected
    .filter(u => !collectedMap.has(u.id))
    .map(u => updatedStatus.get(u.id) || u);

  const summary = {};
  for (const r of [...finalCollected, ...finalUncollected]) {
    summary[r.status] = (summary[r.status] || 0) + 1;
  }

  const out = {
    generatedAt: new Date().toISOString(),
    totalTargets: prev.totalTargets,
    pwTargetsChecked: pwTargets.length,
    newlyCollectedCount: finalCollected.length - (prev.collected.length - retryFromInvalid.length),
    summary,
    collected: finalCollected,
    uncollected: finalUncollected,
  };
  fs.writeFileSync(OUT_PATH, JSON.stringify(out, null, 2));
  console.log(JSON.stringify({
    totalTargets: out.totalTargets,
    pwTargetsChecked: out.pwTargetsChecked,
    totalCollected: finalCollected.length,
    newlyCollectedCount: out.newlyCollectedCount,
    summary,
    outPath: OUT_PATH,
  }));
}

if (require.main === module) {
  main().catch(e => { console.error(e); process.exit(1); });
}
module.exports = { extractRefFromString, isValidCode };
