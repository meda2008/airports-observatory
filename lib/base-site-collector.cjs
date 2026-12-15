'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const engine = require('./collection-engine.cjs');

const DEFAULT_RETRY_POLICY = Object.freeze({
  maxRetries: 2,
  baseDelayMs: 600,
  maxDelayMs: 6000,
  timeoutMs: 12000
});

const RETRYABLE_HTTP = new Set([408, 425, 429, 500, 502, 503, 504]);
const RETRYABLE_ERROR_RE = /timeout|timed out|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|fetch failed|network|socket/i;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
}

function stripHtml(html) {
  return String(html || '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '\n')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '\n')
    .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, '\n')
    .replace(/<\/(?:p|div|li|tr|h[1-6]|section|article|br|dd|dt)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function extractTitle(html) {
  const m = String(html || '').match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return m ? stripHtml(m[1]).slice(0, 200) : '';
}

function extractLinks(html, baseUrl) {
  const out = [];
  const re = /<a\b[^>]*href=["']([^"'#][^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = re.exec(String(html || ''))) && out.length < 120) {
    try {
      const resolved = new URL(m[1].trim(), baseUrl).href;
      out.push({url: resolved, label: stripHtml(m[2]).slice(0, 120)});
    } catch {}
  }
  return out;
}

function parseRetryAfterMs(headerValue, now = Date.now()) {
  if (!headerValue) return null;
  const seconds = Number(headerValue);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(30000, seconds * 1000);
  const dateMs = Date.parse(headerValue);
  if (Number.isFinite(dateMs)) return Math.min(30000, Math.max(0, dateMs - now));
  return null;
}

class HostRateLimiter {
  constructor({minIntervalMs = 800, jitterMs = null, clock = null, sleepImpl = null} = {}) {
    this.minIntervalMs = minIntervalMs;
    // Keep tests deterministic when custom clock or sleepImpl is injected unless jitterMs is explicitly set
    this.jitterMs = Number.isFinite(jitterMs) ? Math.max(0, jitterMs) : (clock || sleepImpl ? 0 : 250);
    this.clock = clock || (() => Date.now());
    this.sleep = sleepImpl || sleep;
    this.nextAllowed = new Map();
    this.queues = new Map();
  }

  cooldown(host, delayMs) {
    if (!host || !Number.isFinite(delayMs) || delayMs <= 0) return;
    const until = this.clock() + delayMs;
    const prev = this.nextAllowed.get(host) || 0;
    if (until > prev) this.nextAllowed.set(host, until);
  }

  isCoolingDown(host) {
    if (!host) return false;
    return (this.nextAllowed.get(host) || 0) - this.clock() > this.minIntervalMs * 2;
  }

  async schedule(host, fn, {deadline = Infinity} = {}) {
    const prev = this.queues.get(host) || Promise.resolve();
    let release;
    const current = new Promise((resolve) => { release = resolve; });
    const next = prev.then(() => current);
    this.queues.set(host, next);
    await prev;
    try {
      const waitMs = (this.nextAllowed.get(host) || 0) - this.clock();
      if (waitMs > 0) {
        if (this.clock() + waitMs > deadline) {
          const err = new Error('rate_limit_budget_exceeded');
          err.code = 'RATE_LIMIT_BUDGET';
          throw err;
        }
        await this.sleep(waitMs);
      }
      const jitter = this.jitterMs > 0 ? Math.floor(Math.random() * this.jitterMs) : 0;
      this.nextAllowed.set(host, this.clock() + this.minIntervalMs + jitter);
      return await fn();
    } finally {
      release();
      if (this.queues.get(host) === next) this.queues.delete(host);
    }
  }
}

class BaseSiteCollector {
  constructor(profile, options = {}) {
    if (!profile || typeof profile !== 'object') throw new Error('collector_profile_required');
    this.profile = profile;
    this.config = profile.config || profile;
    this.siteId = this.config.recordId || profile.siteId || 'UNKNOWN';
    this.name = this.config.name || this.siteId;
    this.adapter = this.config.adapter || 'generic';
    this.entryUrl = this.config.entryUrl || '';
    this.allowedHosts = new Set(Array.isArray(this.config.allowedHosts) ? this.config.allowedHosts : []);
    if (this.entryUrl) {
      try { this.allowedHosts.add(new URL(this.entryUrl).hostname); } catch {}
    }
    this.maxPages = Number.isInteger(this.config.maxPages) ? Math.min(8, Math.max(1, this.config.maxPages)) : 4;
    this.fields = Array.isArray(this.config.fields) && this.config.fields.length ? this.config.fields : engine.FIELDS;
    this.renderMode = ['auto', 'http', 'browser'].includes(this.config.renderMode) ? this.config.renderMode : 'auto';
    this.retryPolicy = {...DEFAULT_RETRY_POLICY, ...(this.config.retryPolicy || {}), ...(options.retryPolicy || {})};
    this.fetchImpl = options.fetchImpl || globalThis.fetch;
    this.browser = options.browser || null;
    this.rateLimiter = options.rateLimiter || new HostRateLimiter({clock: options.clock, sleepImpl: options.sleepImpl});
    this.sessionDir = options.sessionDir || null;
    this.credentials = options.credentials || null;
    this.clock = options.clock || (() => Date.now());
    this.sleep = options.sleepImpl || sleep;
  }

  get collectorClass() {
    return this.constructor.name;
  }

  isAllowedUrl(url) {
    const clean = engine.safeUrl(url);
    if (!clean) return false;
    try {
      return this.allowedHosts.has(new URL(clean).hostname);
    } catch {
      return false;
    }
  }

  getCandidateEntryUrls() {
    const urls = [];
    const add = (u) => {
      if (u && this.isAllowedUrl(u) && !urls.includes(u)) urls.push(u);
    };
    add(this.entryUrl);
    for (const u of this.config.fallbackUrls || []) add(u);
    return urls;
  }

  getGuestApiPaths() {
    if (Array.isArray(this.config.guestApiPaths) && this.config.guestApiPaths.length) {
      return this.config.guestApiPaths;
    }
    return [];
  }

  getPublicFallbackPaths(missingFields = []) {
    const configured = Array.isArray(this.config.publicPaths) ? this.config.publicPaths : [];
    const defaults = [];
    if (missingFields.includes('pricing')) defaults.push('/pricing', '/plans');
    if (missingFields.includes('trial')) defaults.push('/trial', '/free-trial', '/plans', '/pricing');
    if (missingFields.includes('refund') || missingFields.includes('privacy')) {
      defaults.push('/tos', '/terms', '/terms-of-service', '/refund', '/refund-policy', '/privacy', '/privacy-policy', '/legal/privacy', '/legal/terms');
    }
    if (missingFields.includes('compatibility') || missingFields.includes('payment')) {
      defaults.push('/faq', '/help', '/support', '/docs', '/knowledge', '/clients');
    }
    if (missingFields.includes('operatingHistory')) {
      defaults.push('/about', '/about-us', '/announcements', '/status');
    }
    return [...new Set([...configured, ...defaults])];
  }

  rankLink(link) {
    const text = `${link.label || ''} ${link.url || ''}`;
    if (/pricing|plans?|套餐|价格/i.test(text)) return 12;
    if (/refund|privacy|tos|terms|退款|隐私|条款/i.test(text)) return 10;
    if (/trial|试用|体验/i.test(text)) return 9;
    if (/about|关于|公告|announcement|status/i.test(text)) return 8;
    if (/payment|支付|付款|faq|help|support|docs?|knowledge|client|客户端/i.test(text)) return 7;
    return 1;
  }

  parseGuestApiPayload(url, payload, capturedAt, context = {}) {
    if (!payload || typeof payload !== 'object') return null;
    const data = payload.data && typeof payload.data === 'object' ? payload.data : payload;
    const lines = [];
    if (typeof data.app_name === 'string' && data.app_name.trim()) lines.push(`站点名称：${data.app_name.trim()}`);
    if (typeof data.app_description === 'string' && data.app_description.trim()) lines.push(`站点说明：${stripHtml(data.app_description)}`);
    if (typeof data.tos_url === 'string' && data.tos_url.trim()) lines.push(`服务条款链接：${data.tos_url.trim()}`);
    if (typeof data.currency === 'string' && data.currency.trim()) lines.push(`声明币种：${data.currency.trim()}`);
    if (typeof data.currency_symbol === 'string' && data.currency_symbol.trim()) lines.push(`货币符号：${data.currency_symbol.trim()}`);
    if (Number(data.try_out_plan_id) > 0) {
      const hours = Number(data.try_out_hour);
      lines.push(Number.isFinite(hours) && hours > 0 ? `配置中声明存在试用套餐（试用时长 ${hours} 小时，未验证可用性）` : '配置中声明存在试用套餐（未验证可用性）');
    }

    const currencyCode = typeof data.currency === 'string' && data.currency.trim()
      ? data.currency.trim().toUpperCase()
      : (typeof context.currency === 'string' && context.currency.trim() ? context.currency.trim().toUpperCase() : null);
    const currencySymbol = typeof data.currency_symbol === 'string' && data.currency_symbol.trim()
      ? data.currency_symbol.trim()
      : (typeof context.currencySymbol === 'string' && context.currencySymbol.trim() ? context.currencySymbol.trim() : '¥');
    const fmtPrice = (cents) => {
      const amt = (cents / 100).toFixed(2);
      return currencyCode ? `${amt} ${currencyCode}` : `${currencySymbol}${amt}`;
    };

    const blocks = [];
    const items = Array.isArray(data) ? data : Array.isArray(data.plans) ? data.plans : [];
    const priceFields = [
      ['month_price', '月付'],
      ['quarter_price', '季付'],
      ['half_year_price', '半年付'],
      ['year_price', '年付'],
      ['two_year_price', '两年付'],
      ['three_year_price', '三年付'],
      ['onetime_price', '一次性']
    ];
    for (const p of items.slice(0, 30)) {
      if (!p || typeof p !== 'object') continue;
      if (p.payment && p.name && !p.transfer_enable && !p.month_price) {
        lines.push(`支付方式：${String(p.name).trim()} (${String(p.payment).trim()})`);
        continue;
      }
      if (p.title && (p.content || p.body) && !p.month_price) {
        const snippet = stripHtml(p.content || p.body).slice(0, 400);
        if (snippet) lines.push(`${String(p.title).trim()}：${snippet}`);
        continue;
      }
      if (!p.name) continue;
      const parts = [String(p.name)];
      if (Number.isFinite(p.transfer_enable) && p.transfer_enable > 0) parts.push(`流量 ${p.transfer_enable} GB`);
      if (Number.isFinite(p.speed_limit) && p.speed_limit > 0) parts.push(`限速 ${p.speed_limit} Mbps`);
      if (Number.isFinite(p.device_limit) && p.device_limit > 0) parts.push(`设备限制 ${p.device_limit} 台`);
      if (Number.isFinite(p.capacity_limit) && p.capacity_limit > 0) parts.push(`剩余名额 ${p.capacity_limit}`);
      for (const [k, label] of priceFields) {
        if (Number.isFinite(p[k]) && p[k] > 0) parts.push(`${label} ${fmtPrice(p[k])}`);
      }
      if (Number.isFinite(p.reset_price) && p.reset_price > 0) parts.push(`重置流量 ${fmtPrice(p.reset_price)}`);
      if (typeof p.content === 'string' && p.content.trim()) parts.push(stripHtml(p.content).slice(0, 400));
      const blockText = parts.join(' · ');
      lines.push(blockText);
      blocks.push({text: blockText});
    }

    const text = engine.redact(lines.join('\n'));
    if (!text.trim()) return null;
    const links = [];
    if (typeof data.tos_url === 'string' && this.isAllowedUrl(data.tos_url)) {
      links.push({url: data.tos_url, label: '服务条款'});
    }
    return {
      url,
      title: `${this.name} 公开配置接口`,
      text,
      capturedAt,
      blocks,
      links,
      kind: 'public_guest_api'
    };
  }

  extractHints(snapshot, sourceId) {
    return engine.extract(snapshot, sourceId);
  }

  sessionFilePath(origin) {
    if (!this.sessionDir || !origin) return null;
    const digest = crypto.createHash('sha256').update(origin).digest('hex').slice(0, 16);
    return path.join(this.sessionDir, `${this.siteId}-${digest}.json`);
  }

  loadSavedSession(origin) {
    const file = this.sessionFilePath(origin);
    if (!file || !fs.existsSync(file)) return null;
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      return null;
    }
  }

  classifyHttpSnapshot(status, snapshot) {
    const rawClass = engine.classify(snapshot);
    if (status === 429) return 'rate_limited';
    if (status >= 400) return rawClass === 'needs_human_verification' ? rawClass : 'http_error';
    return rawClass;
  }

  async fetchWithRetry(url, {accept = 'text/html,application/xhtml+xml', deadline, metrics}) {
    const {maxRetries, baseDelayMs, maxDelayMs, timeoutMs} = this.retryPolicy;
    let lastError = null;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      const remaining = deadline - this.clock();
      if (remaining <= 200) throw new Error('collection_job_budget_exceeded');
      try {
        let currentUrl = url;
        let res = null;
        for (let hop = 0; hop <= 5; hop++) {
          const hopRemaining = deadline - this.clock();
          if (hopRemaining <= 200) throw new Error('collection_job_budget_exceeded');
          const hopHost = new URL(currentUrl).hostname;
          res = await this.rateLimiter.schedule(hopHost, () => {
            metrics.httpRequests++;
            return this.fetchImpl(currentUrl, {
              method: 'GET',
              redirect: 'manual',
              headers: {
                'User-Agent': 'Mozilla/5.0 (compatible; AirportsObservatoryBot/2.0; +read-only)',
                Accept: accept,
                'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8'
              },
              signal: AbortSignal.timeout(Math.min(timeoutMs, Math.max(500, hopRemaining)))
            });
          }, {deadline});
          if (res.status >= 300 && res.status < 400 && res.headers?.get?.('location')) {
            if (hop >= 5) {
              const err = new Error('too_many_redirects');
              err.code = 'UNSAFE_REDIRECT';
              throw err;
            }
            const nextRaw = new URL(res.headers.get('location'), currentUrl).href;
            const safeNext = engine.safeUrl(nextRaw);
            if (!safeNext || !this.isAllowedUrl(safeNext)) {
              const err = new Error('unsafe_redirect');
              err.code = 'UNSAFE_REDIRECT';
              throw err;
            }
            currentUrl = safeNext;
            continue;
          }
          if (!res.url) {
            try { Object.defineProperty(res, 'url', {value: currentUrl, configurable: true}); } catch {}
          }
          break;
        }

        if (res.status === 429) {
          const retryAfterMs = parseRetryAfterMs(res.headers?.get?.('retry-after'), this.clock()) ?? Math.min(maxDelayMs, baseDelayMs * 2 ** (attempt + 1));
          this.rateLimiter.cooldown(new URL(currentUrl).hostname, retryAfterMs);
          if (attempt < maxRetries && this.clock() + retryAfterMs < deadline) {
            metrics.retries++;
            await this.sleep(retryAfterMs);
            continue;
          }
        } else if (RETRYABLE_HTTP.has(res.status) && attempt < maxRetries) {
          const backoff = Math.min(maxDelayMs, baseDelayMs * 2 ** attempt);
          if (this.clock() + backoff < deadline) {
            metrics.retries++;
            await this.sleep(backoff);
            continue;
          }
        }
        return res;
      } catch (error) {
        lastError = error;
        const msg = String(error?.message || error);
        if (error?.code === 'RATE_LIMIT_BUDGET' || error?.code === 'UNSAFE_REDIRECT' || !RETRYABLE_ERROR_RE.test(msg) || attempt >= maxRetries) {
          throw error;
        }
        const backoff = Math.min(maxDelayMs, baseDelayMs * 2 ** attempt);
        if (this.clock() + backoff >= deadline) throw error;
        metrics.retries++;
        await this.sleep(backoff);
      }
    }
    throw lastError || new Error('fetch_retry_exhausted');
  }

  async fetchHttpPage(url, {deadline, metrics}) {
    const capturedAt = new Date(this.clock()).toISOString();
    let res;
    try {
      res = await this.fetchWithRetry(url, {deadline, metrics});
    } catch (error) {
      if (error?.code === 'UNSAFE_REDIRECT') return {status: 'unsafe_redirect', capturedAt};
      throw error;
    }
    const finalUrl = engine.safeUrl(res.url || url);
    if (!finalUrl || !this.isAllowedUrl(finalUrl)) {
      return {status: 'unsafe_redirect', httpStatus: res.status, finalUrl: null, capturedAt};
    }
    const html = (await res.text()).slice(0, 300000);
    const title = extractTitle(html);
    const text = engine.redact(stripHtml(html));
    const snapshot = {
      url: finalUrl,
      title,
      text,
      capturedAt,
      passwordForm: /<input[^>]+type=["']?password/i.test(html),
      blocks: text.split(/\n{2,}/).filter(Boolean).slice(0, 80).map((t) => ({text: t})),
      links: extractLinks(html, finalUrl)
    };
    const classification = this.classifyHttpSnapshot(res.status, snapshot);
    return {finalUrl, httpStatus: res.status, html, text, snapshot, classification, capturedAt};
  }

  async probeGuestApis(origin, {deadline, metrics}) {
    const paths = this.getGuestApiPaths();
    const snapshots = [];
    const host = new URL(origin).hostname;
    const guestContext = {currency: null, currencySymbol: null};
    for (const apiPath of paths) {
      if (this.clock() >= deadline - 500) break;
      const target = new URL(apiPath, origin).href;
      try {
        const res = await this.fetchWithRetry(target, {accept: 'application/json', deadline, metrics});
        if (res.status === 429) {
          this.rateLimiter.cooldown(host, 15000);
          break;
        }
        const body = (await res.text()).slice(0, 200000);
        if (res.status === 403 && /just a moment|verify you are human|turnstile|captcha|cf-browser-verification/i.test(body)) {
          this.rateLimiter.cooldown(host, 60000);
          break;
        }
        if (res.status !== 200) continue;
        let parsed;
        try { parsed = JSON.parse(body); } catch { continue; }
        const d = parsed?.data && typeof parsed.data === 'object' ? parsed.data : parsed;
        if (d && !Array.isArray(d)) {
          if (typeof d.currency === 'string' && d.currency.trim()) guestContext.currency = d.currency.trim();
          if (typeof d.currency_symbol === 'string' && d.currency_symbol.trim()) guestContext.currencySymbol = d.currency_symbol.trim();
        }
        const snap = this.parseGuestApiPayload(target, parsed, new Date(this.clock()).toISOString(), guestContext);
        if (snap) snapshots.push(snap);
      } catch {}
    }
    return snapshots;
  }

  async renderWithBrowser(url, {deadline, metrics}) {
    if (!this.browser?.newContext) return {status: 'browser_unavailable'};
    metrics.browserUsed = true;
    const origin = new URL(url).origin;
    const savedState = this.loadSavedSession(origin);
    const context = await this.browser.newContext({
      acceptDownloads: false,
      locale: 'zh-CN',
      ...(savedState ? {storageState: savedState} : {})
    });
    try {
      if (typeof context.routeWebSocket === 'function') {
        await context.routeWebSocket('**/*', (r) => r.close());
      }
      if (typeof context.route === 'function') {
        const blockedResourceTypes = new Set(['image', 'media', 'font']);
        await context.route('**/*', (route) => {
          const req = route.request();
          const method = req.method?.() || 'GET';
          if (!['GET', 'HEAD', 'OPTIONS'].includes(method)) return route.abort();
          const resourceType = req.resourceType?.();
          if (resourceType && blockedResourceTypes.has(resourceType)) return route.abort();
          const isMain = req.isNavigationRequest?.() && !req.frame?.().parentFrame?.();
          if (isMain && !this.isAllowedUrl(req.url())) return route.abort();
          return route.continue();
        });
      }
      const page = await context.newPage();
      const navTimeout = Math.min(20000, Math.max(1500, deadline - this.clock()));
      await page.goto(url, {waitUntil: 'domcontentloaded', timeout: navTimeout});
      await page.waitForLoadState?.('networkidle', {timeout: Math.min(6000, Math.max(1000, deadline - this.clock()))}).catch(() => {});

      const waitSelector = this.config.spaWaitSelector;
      if (waitSelector && typeof page.waitForSelector === 'function') {
        await page.waitForSelector(waitSelector, {timeout: Math.min(5000, Math.max(500, deadline - this.clock()))}).catch(() => {});
      }

      // Bounded hydration poll for SPA apps (never bypasses challenges)
      let evalData = null;
      const pollUntil = Math.min(deadline - 500, this.clock() + 5000);
      while (this.clock() <= pollUntil) {
        evalData = await page.evaluate(() => {
          const text = document.body?.innerText || '';
          const links = [...document.querySelectorAll('a[href]')].slice(0, 80).map((a) => ({
            url: a.href,
            label: (a.innerText || '').trim().slice(0, 120)
          }));
          const passwordForm = document.querySelectorAll('input[type="password"]').length > 0;
          return {url: location.href, title: document.title || '', text, links, passwordForm};
        });
        const trimmed = String(evalData?.text || '').trim();
        const probeClass = engine.classify(evalData);
        if (probeClass !== 'empty_or_loading' || trimmed.length >= 80) break;
        await this.sleep(400);
      }

      const capturedAt = new Date(this.clock()).toISOString();
      if (!evalData) return {status: 'budget_exceeded', capturedAt};
      const finalUrl = engine.safeUrl(evalData.url || url);
      if (!finalUrl || !this.isAllowedUrl(finalUrl)) return {status: 'unsafe_redirect', capturedAt};
      const text = engine.redact(evalData.text || '');
      const snapshot = {
        url: finalUrl,
        title: evalData.title || '',
        text,
        capturedAt,
        passwordForm: Boolean(evalData.passwordForm),
        blocks: text.split(/\n{2,}/).filter(Boolean).slice(0, 80).map((t) => ({text: t})),
        links: evalData.links || []
      };
      let classification = engine.classify(snapshot);
      if (classification === 'access_protection_wait' && this.clock() + 5500 < deadline) {
        await this.sleep(5500);
        const retryEval = await page.evaluate(() => ({
          url: location.href,
          title: document.title || '',
          text: document.body?.innerText || '',
          links: [...document.querySelectorAll('a[href]')].slice(0, 80).map((a) => ({url: a.href, label: (a.innerText || '').trim().slice(0, 120)})),
          passwordForm: document.querySelectorAll('input[type="password"]').length > 0
        }));
        const retryUrl = engine.safeUrl(retryEval.url || finalUrl);
        if (!retryUrl || !this.isAllowedUrl(retryUrl)) return {status: 'unsafe_redirect', capturedAt};
        snapshot.url = retryUrl;
        snapshot.title = retryEval.title || '';
        snapshot.text = engine.redact(retryEval.text || '');
        snapshot.blocks = snapshot.text.split(/\n{2,}/).filter(Boolean).slice(0, 80).map((t) => ({text: t}));
        snapshot.links = retryEval.links || [];
        snapshot.passwordForm = Boolean(retryEval.passwordForm);
        classification = engine.classify(snapshot);
      }
      return {status: 'ok', finalUrl: snapshot.url, text: snapshot.text, snapshot, classification, capturedAt};
    } finally {
      await context.close().catch(() => {});
    }
  }

  buildCheckpoint(classification, url, extraReason = '') {
    const reasons = {
      needs_human_verification: '目标页面存在 Cloudflare 或交互式人机验证，按安全规范不自动绕过；请人工在专用会话完成验证后恢复',
      login_required: '目标页面需要账号登录；请配置同域凭据或持久化会话后复采',
      empty_or_loading: this.browser ? '浏览器渲染后页面仍为空壳或加载中，需针对该站配置专用等待选择器或接口配方' : '目标为 SPA 前端渲染空壳，当前环境未启用 Playwright 浏览器',
      rate_limited: '目标站点返回 HTTP 429 限流，已进入域级冷却等待下次调度',
      http_error: '目标站点返回 HTTP 错误状态码',
      fetch_failed: '目标站点网络超时或连接失败'
    };
    return {
      type: classification,
      url: engine.safeUrl(url) || this.entryUrl,
      reason: [reasons[classification] || classification, extraReason].filter(Boolean).join('；'),
      automaticBypassAttempted: false
    };
  }

  async collect({missingFields = null, jobBudgetMs = 45000} = {}) {
    const startedAt = this.clock();
    const deadline = startedAt + jobBudgetMs;
    const targetFields = Array.isArray(missingFields) && missingFields.length ? missingFields : this.fields;
    const metrics = {httpRequests: 0, retries: 0, browserUsed: false, elapsedMs: 0};
    const pagesVisited = [];
    const captures = [];
    const allHints = [];
    const seenUrls = new Set();
    const strategyUsed = [];

    const candidates = this.getCandidateEntryUrls();
    if (!candidates.length) {
      return {
        siteId: this.siteId, name: this.name, adapter: this.adapter, collectorClass: this.collectorClass,
        status: 'blocked', classification: 'entry_missing', strategyUsed, matchedFields: [], hintCount: 0,
        hints: [], pagesVisited, captures, checkpoint: this.buildCheckpoint('entry_missing', ''), metrics
      };
    }

    const recordSnapshot = (snap, classification, kind = 'public_rendered_or_http') => {
      const sha = engine.sha(snap.text || '');
      pagesVisited.push({url: snap.url, classification, kind, bodySha256: sha});
      if (classification === 'content_observed' && snap.text?.trim()) {
        const sourceId = `SITE-${this.siteId}-${sha.slice(0, 16)}`;
        captures.push({url: snap.url, kind, observedAt: snap.capturedAt, bodySha256: sha, bodyPreview: snap.text.slice(0, 1500)});
        const extracted = this.extractHints(snap, sourceId).filter((h) => targetFields.includes(h.field));
        allHints.push(...extracted);
      }
    };

    let primaryResult = null;
    let primaryError = null;
    const httpSeenBases = new Set();
    for (const url of candidates) {
      if (this.clock() >= deadline - 500) break;
      const baseNoHash = url.split('#')[0];
      if (httpSeenBases.has(baseNoHash)) continue;
      httpSeenBases.add(baseNoHash);
      try {
        strategyUsed.push('http');
        const res = await this.fetchHttpPage(url, {deadline, metrics});
        if (res.status === 'unsafe_redirect') continue;
        seenUrls.add(res.finalUrl);
        primaryResult = res;
        if (res.classification === 'needs_human_verification') {
          this.rateLimiter.cooldown(new URL(res.finalUrl).hostname, 60000);
          break;
        }
        if (res.classification === 'rate_limited') {
          this.rateLimiter.cooldown(new URL(res.finalUrl).hostname, 15000);
          break;
        }
        if (res.classification === 'content_observed') break;
      } catch (err) {
        primaryError = err;
      }
    }

    if (!primaryResult) {
      metrics.elapsedMs = this.clock() - startedAt;
      return {
        siteId: this.siteId, name: this.name, adapter: this.adapter, collectorClass: this.collectorClass,
        status: 'blocked', classification: 'fetch_failed', strategyUsed, matchedFields: [], hintCount: 0,
        hints: [], pagesVisited, captures,
        checkpoint: this.buildCheckpoint('fetch_failed', candidates[0], String(primaryError?.message || '').slice(0, 140)),
        metrics
      };
    }

    let activeSnapshot = primaryResult.snapshot;
    let activeClass = primaryResult.classification;
    const origin = new URL(primaryResult.finalUrl).origin;
    const primaryHost = new URL(primaryResult.finalUrl).hostname;
    const isHardBlocked = (cls) => cls === 'needs_human_verification' || cls === 'rate_limited';
    const matchedSet = () => new Set(allHints.map((h) => h.field));
    const hasRemaining = () => targetFields.some((f) => !matchedSet().has(f));

    // L2: Probe safe public guest APIs for SPA / V2Board sites (skip if host already challenged or rate-limited)
    let guestSnapsCount = 0;
    const looksLikeV2Board = this.adapter === 'v2board' || /v2board|xboard|window\.settings/i.test(primaryResult.html || '');
    if (!isHardBlocked(activeClass) && (activeClass === 'empty_or_loading' || looksLikeV2Board)) {
      const guestSnaps = await this.probeGuestApis(origin, {deadline, metrics});
      guestSnapsCount = guestSnaps.length;
      if (guestSnaps.length) {
        strategyUsed.push('guest_api');
        for (const gs of guestSnaps) {
          recordSnapshot(gs, 'content_observed', 'public_guest_api');
          if (gs.links?.length) activeSnapshot.links.push(...gs.links);
        }
      }
    }

    // L3: Upgrade to Playwright browser rendering for SPA empty shells or explicit browser renderMode.
    // Skip unnecessary browser launch when guest APIs already answered every requested field.
    const needsBrowser = this.renderMode === 'browser' || (activeClass === 'empty_or_loading' && (guestSnapsCount === 0 || hasRemaining()));
    if (!isHardBlocked(activeClass) && needsBrowser && this.renderMode !== 'http' && this.browser && this.clock() < deadline - 2000) {
      try {
        strategyUsed.push('browser_spa');
        const rendered = await this.renderWithBrowser(primaryResult.finalUrl, {deadline, metrics});
        if (rendered.status === 'ok') {
          activeSnapshot = rendered.snapshot;
          activeClass = rendered.classification;
          if (activeClass === 'needs_human_verification') {
            this.rateLimiter.cooldown(primaryHost, 60000);
          }
        }
      } catch {}
    }

    recordSnapshot(activeSnapshot, activeClass, metrics.browserUsed ? 'rendered_public_page' : 'http_public_page');

    // Phase 4: Follow ranked same-origin safe read links (or public policy fallback paths on login/missing fields)
    if (!isHardBlocked(activeClass) && hasRemaining() && pagesVisited.length < this.maxPages) {
      const subQueue = [];
      if (activeClass === 'content_observed' && Array.isArray(activeSnapshot.links)) {
        const ranked = activeSnapshot.links
          .filter((l) => !seenUrls.has(l.url) && engine.safeReadLink(l, origin))
          .sort((a, b) => this.rankLink(b) - this.rankLink(a));
        for (const l of ranked) subQueue.push(l.url);
      }
      if (activeClass === 'login_required' || subQueue.length === 0) {
        const remainingFields = targetFields.filter((f) => !matchedSet().has(f));
        for (const p of this.getPublicFallbackPaths(remainingFields)) {
          try {
            const candidateUrl = new URL(p, origin).href;
            if (!seenUrls.has(candidateUrl) && this.isAllowedUrl(candidateUrl)) subQueue.push(candidateUrl);
          } catch {}
        }
      }

      for (const nextUrl of subQueue) {
        if (pagesVisited.length >= this.maxPages || !hasRemaining() || this.clock() >= deadline - 1000) break;
        if (seenUrls.has(nextUrl)) continue;
        seenUrls.add(nextUrl);
        try {
          if (metrics.browserUsed && this.browser && this.renderMode !== 'http') {
            const subRendered = await this.renderWithBrowser(nextUrl, {deadline, metrics});
            if (subRendered.status === 'ok') {
              if (isHardBlocked(subRendered.classification)) {
                this.rateLimiter.cooldown(primaryHost, subRendered.classification === 'needs_human_verification' ? 60000 : 15000);
                break;
              }
              if (subRendered.classification === 'content_observed') {
                strategyUsed.push('subpage_browser');
                recordSnapshot(subRendered.snapshot, 'content_observed', 'rendered_public_subpage');
              }
            }
          } else {
            const sub = await this.fetchHttpPage(nextUrl, {deadline, metrics});
            if (sub.status === 'unsafe_redirect') continue;
            if (isHardBlocked(sub.classification)) {
              this.rateLimiter.cooldown(primaryHost, sub.classification === 'needs_human_verification' ? 60000 : 15000);
              break;
            }
            if (sub.classification === 'content_observed') {
              strategyUsed.push('subpage');
              recordSnapshot(sub.snapshot, 'content_observed', 'http_public_subpage');
            }
          }
        } catch {}
      }
    }

    metrics.elapsedMs = this.clock() - startedAt;
    const matchedFields = [...matchedSet()];
    const hasObservedContent = pagesVisited.some((p) => p.classification === 'content_observed');
    const finalClassification = hasObservedContent ? 'content_observed' : activeClass;
    const status = hasObservedContent ? 'observed' : 'blocked';
    const checkpoint = hasObservedContent ? null : this.buildCheckpoint(finalClassification, primaryResult.finalUrl);

    return {
      siteId: this.siteId,
      name: this.name,
      adapter: this.adapter,
      collectorClass: this.collectorClass,
      status,
      classification: finalClassification,
      strategyUsed: [...new Set(strategyUsed)],
      matchedFields,
      hintCount: allHints.length,
      hints: allHints.slice(0, 20),
      pagesVisited,
      captures,
      checkpoint,
      metrics
    };
  }
}

module.exports = {
  BaseSiteCollector,
  HostRateLimiter,
  DEFAULT_RETRY_POLICY,
  stripHtml,
  extractTitle,
  extractLinks,
  parseRetryAfterMs
};
