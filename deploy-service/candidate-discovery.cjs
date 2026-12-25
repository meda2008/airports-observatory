'use strict';
const net = require('node:net');
const {assertPublicUrl} = require('./public-destination.cjs');
const {stripCandidateReferrals} = require('../lib/candidate-url.cjs');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const IGNORED_HOSTS = new Set([
  'github.com', 'raw.githubusercontent.com', 'gist.github.com', 'githubusercontent.com', 'gitlab.com',
  't.me', 'telegram.me', 'telegram.org', 'twitter.com', 'x.com', 'facebook.com', 'instagram.com',
  'youtube.com', 'youtu.be', 'tiktok.com', 'bilibili.com', 'zhihu.com', 'weibo.com', 'qq.com', 'weixin.qq.com',
  'google.com', 'googleapis.com', 'gstatic.com', 'bing.com', 'baidu.com', 'duckduckgo.com',
  'cloudflare.com', 'cloudfront.net', 'jsdelivr.net', 'unpkg.com', 'cdnjs.cloudflare.com', 'fastly.net',
  'npmjs.com', 'nodejs.org', 'pypi.org', 'docker.com', 'docker.io',
  'wikipedia.org', 'reddit.com', 'discord.gg', 'discord.com', 'medium.com', 'substack.com',
  'apple.com', 'play.google.com', 'microsoft.com', 'amazon.com', 'aws.amazon.com', 'oracle.com',
  'aliyun.com', 'tencent.com', 'huaweicloud.com', 'vultr.com', 'digitalocean.com', 'bandwagonhost.com',
  'netflix.com', 'disneyplus.com', 'openai.com', 'chatgpt.com', 'claude.ai', 'anthropic.com',
  'imgur.com', 'sm.ms', 'postimg.cc', 'shields.io', 'img.shields.io', 'badgen.net',
  'w3.org', 'schema.org', 'mozilla.org', 'example.com', 'example.org', 'localhost', '127.0.0.1',
  'vigorai.top', 'vpn.vigorai.top',
  // Common review/directory aggregators themselves (we read them as sources, not as airport candidates)
  'duyaoss.com', 'jichang.gg', 'kerrynotes.com', 'shadowrocket.one', 'clashx.pro', 'askahh.com', 'runtushare.net'
]);

const DEFAULT_GITHUB_QUERIES = [
  '机场 推荐 OR 机场 评测',
  '机场 导航 v2board OR clash 机场'
];

const DEFAULT_PUBLIC_SOURCES = [
  {name: 'jichang_gg', url: 'https://jichang.gg/'},
  {name: 'kerrynotes_reviews', url: 'https://kerrynotes.com/proxy/vpn-review/'},
  {name: 'tg_duyaoss', url: 'https://t.me/s/DuyaoSS'}
];

function isIgnoredHost(hostname) {
  const h = String(hostname || '').toLowerCase().replace(/^www\./, '').trim();
  if (!h || !h.includes('.') || net.isIP(h)) return true;
  if (/(?:^|\.)(?:local|localhost|internal|invalid|test|onion)$/.test(h)) return true;
  const envAdmin = String(process.env.ADMIN_HOST || '').toLowerCase().replace(/^www\./, '').trim();
  if (envAdmin && (h === envAdmin || h.endsWith('.' + envAdmin))) return true;
  if (IGNORED_HOSTS.has(h)) return true;
  for (const blocked of IGNORED_HOSTS) {
    if (h.endsWith('.' + blocked)) return true;
  }
  return false;
}

function registrableKey(hostname) {
  const parts = String(hostname || '').toLowerCase().replace(/^www\./, '').split('.').filter(Boolean);
  if (parts.length <= 2) return parts.join('.');
  const last2 = parts.slice(-2).join('.');
  if (/^(?:co|com|org|net|gov|edu)\.(?:uk|jp|hk|tw|cn|au|sg)$/.test(last2) && parts.length >= 3) {
    return parts.slice(-3).join('.');
  }
  return last2;
}

function normalizeCandidateOrigin(raw) {
  try {
    const cleaned = String(raw || '').trim().replace(/[.,;!?'"<>)\]}]+$/, '');
    const u = new URL(cleaned);
    if (u.protocol !== 'https:' || u.username || u.password || u.port) return null;
    if (isIgnoredHost(u.hostname)) return null;
    if (/\.(?:png|jpe?g|gif|webp|svg|ico|css|js|json|xml|pdf|zip|tar|gz|apk|exe|dmg|mp4|mp3)$/i.test(u.pathname)) return null;
    const stripped = stripCandidateReferrals(u);
    const origin = new URL(stripped).origin;
    return {
      url: origin,
      hostname: u.hostname.toLowerCase(),
      rootDomain: registrableKey(u.hostname)
    };
  } catch {
    return null;
  }
}

function extractCandidatesFromText(text = '', sourceLabel = 'public_source') {
  const found = new Map();
  const str = String(text || '');
  const mdLinkRe = /\[([^\]]{2,80})\]\((https:\/\/[^\s)]+)\)/g;
  for (const m of str.matchAll(mdLinkRe)) {
    const norm = normalizeCandidateOrigin(m[2]);
    if (!norm || found.has(norm.hostname)) continue;
    const label = m[1].replace(/[`*_~<>[\]]/g, '').trim().slice(0, 60);
    found.set(norm.hostname, {
      name: label && !/^https?:\/\//i.test(label) ? label : norm.hostname,
      url: norm.url,
      hostname: norm.hostname,
      rootDomain: norm.rootDomain,
      discoveredFrom: sourceLabel
    });
  }
  const hrefRe = /href=["'](https:\/\/[^"'\s<>]+)["']/gi;
  for (const m of str.matchAll(hrefRe)) {
    const norm = normalizeCandidateOrigin(m[1]);
    if (!norm || found.has(norm.hostname)) continue;
    found.set(norm.hostname, {
      name: norm.hostname,
      url: norm.url,
      hostname: norm.hostname,
      rootDomain: norm.rootDomain,
      discoveredFrom: sourceLabel
    });
  }
  const bareUrlRe = /https:\/\/[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}(?:\/[^\s"'<>()[\]`]*)?/g;
  for (const m of str.matchAll(bareUrlRe)) {
    const norm = normalizeCandidateOrigin(m[0]);
    if (!norm || found.has(norm.hostname)) continue;
    found.set(norm.hostname, {
      name: norm.hostname,
      url: norm.url,
      hostname: norm.hostname,
      rootDomain: norm.rootDomain,
      discoveredFrom: sourceLabel
    });
  }
  return [...found.values()];
}

function isSafePublicHttpsUrl(raw) {
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:' || u.username || u.password || u.port) return null;
    const h = u.hostname.toLowerCase();
    if (!h || !h.includes('.') || net.isIP(h)) return null;
    if (/(?:^|\.)(?:local|localhost|internal|invalid|test|onion)$/.test(h)) return null;
    return u.href;
  } catch {
    return null;
  }
}

async function fetchTextSafe(fetchImpl, url, {timeoutMs = 10000, headers = {}, signal = null, maxRedirects = 5} = {}) {
  const ctrl = new AbortController();
  const onAbort = () => ctrl.abort(signal?.reason);
  if (signal) {
    if (signal.aborted) return {ok: false, status: 0, finalUrl: url, text: '', error: 'aborted'};
    signal.addEventListener('abort', onAbort, {once: true});
  }
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    let currentUrl = url;
    for (let hop = 0; hop <= maxRedirects; hop++) {
      if (!isSafePublicHttpsUrl(currentUrl)) return {ok: false, status: 0, finalUrl: currentUrl, text: '', error: 'unsafe_url'};
      if (fetchImpl === globalThis.fetch) {
        try {
          await assertPublicUrl(currentUrl);
        } catch {
          return {ok: false, status: 0, finalUrl: currentUrl, text: '', error: 'unsafe_private_destination'};
        }
      }
      const res = await fetchImpl(currentUrl, {
        method: 'GET',
        redirect: 'manual',
        signal: ctrl.signal,
        headers: {
          'user-agent': UA,
          'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8',
          ...headers
        }
      });
      const loc = res.status >= 300 && res.status < 400 ? res.headers?.get?.('location') : null;
      if (loc) {
        if (hop >= maxRedirects) return {ok: false, status: 0, finalUrl: currentUrl, text: '', error: 'too_many_redirects'};
        const nextUrl = isSafePublicHttpsUrl(new URL(loc, currentUrl).href);
        if (!nextUrl) return {ok: false, status: 0, finalUrl: currentUrl, text: '', error: 'unsafe_redirect'};
        currentUrl = nextUrl;
        continue;
      }
      const text = await res.text();
      return {ok: res.ok, status: res.status, finalUrl: res.url || currentUrl, text};
    }
    return {ok: false, status: 0, finalUrl: currentUrl, text: '', error: 'too_many_redirects'};
  } catch (error) {
    return {ok: false, status: 0, finalUrl: url, text: '', error: error?.message || String(error)};
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onAbort);
  }
}

async function fetchGithubSources(fetchImpl, queries = DEFAULT_GITHUB_QUERIES, {maxReposPerQuery = 6, maxReadmes = 8, signal = null} = {}) {
  const candidates = [];
  const repoSeen = new Set();
  const readmeTargets = [];
  let sourcesOk = 0;

  for (const q of queries) {
    const apiUrl = `https://api.github.com/search/repositories?q=${encodeURIComponent(q)}&sort=updated&per_page=${maxReposPerQuery}`;
    const res = await fetchTextSafe(fetchImpl, apiUrl, {
      timeoutMs: 12000,
      signal,
      headers: {accept: 'application/vnd.github+json', 'user-agent': 'airports-observatory-discovery'}
    });
    if (!res.ok) continue;
    sourcesOk++;
    let parsed;
    try { parsed = JSON.parse(res.text); } catch { continue; }
    const items = Array.isArray(parsed?.items) ? parsed.items : [];
    for (const repo of items) {
      if (!repo?.full_name || repoSeen.has(repo.full_name)) continue;
      repoSeen.add(repo.full_name);
      const metaText = [repo.description, repo.homepage].filter(Boolean).join('\n');
      candidates.push(...extractCandidatesFromText(metaText, `github:${repo.full_name}`));
      if (readmeTargets.length < maxReadmes) {
        const branch = repo.default_branch || 'main';
        readmeTargets.push({fullName: repo.full_name, url: `https://raw.githubusercontent.com/${repo.full_name}/${branch}/README.md`});
      }
    }
  }

  await Promise.all(readmeTargets.map(async (target) => {
    const res = await fetchTextSafe(fetchImpl, target.url, {timeoutMs: 10000, signal});
    if (res.ok && res.text) {
      sourcesOk++;
      candidates.push(...extractCandidatesFromText(res.text.slice(0, 120000), `github_readme:${target.fullName}`));
    }
  }));

  return {sourcesOk, candidates};
}

async function probeAirportPanel(fetchImpl, candidate, {timeoutMs = 8000, signal = null} = {}) {
  const origin = candidate.url;

  // 1. V2Board / XBoard guest config API (highest precision)
  const guestRes = await fetchTextSafe(fetchImpl, `${origin}/api/v1/guest/comm/config`, {
    timeoutMs,
    signal,
    headers: {accept: 'application/json'}
  });
  if (guestRes.ok && guestRes.text && guestRes.text.trim().startsWith('{')) {
    try {
      const json = JSON.parse(guestRes.text);
      const data = json?.data;
      if (data && typeof data === 'object' && (
        'is_email_verify' in data ||
        'is_invite_force' in data ||
        'tos_url' in data ||
        'app_name' in data ||
        'currency' in data
      )) {
        const appName = typeof data.app_name === 'string' && data.app_name.trim() ? data.app_name.trim().slice(0, 60) : '';
        return {
          verified: true,
          panelType: 'v2board_xboard',
          name: appName || candidate.name,
          url: origin,
          note: `panel=v2board_xboard; source=${candidate.discoveredFrom}`
        };
      }
    } catch {}
  }

  // 2. Homepage HTML fingerprint (SSPanel / WHMCS / V2Board SPA / Airport portal)
  const homeRes = await fetchTextSafe(fetchImpl, origin, {timeoutMs, signal});
  if (!homeRes.ok && homeRes.status !== 403) {
    return {verified: false, reason: `http_${homeRes.status || 'err'}`};
  }
  const html = homeRes.text || '';
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch ? titleMatch[1].replace(/\s+/g, ' ').trim().slice(0, 80) : '';
  const lower = (title + '\n' + html.slice(0, 20000)).toLowerCase();

  // Reject parked / error / generic blog or review sites
  if (/aapanel|宝塔|站点创建成功|welcome to nginx|domain for sale|sedoparking|404 not found|page not found|wordpress|wp-content|hexo|hugo|jekyll|typecho|discourse|mediawiki/i.test(lower)) {
    return {verified: false, reason: 'parked_or_blog'};
  }

  let panelType = null;
  if (/v2board|xboard|window\.settings\s*=\s*\{[^}]*(?:title|background_url|logo)/i.test(lower)) {
    panelType = 'v2board_xboard';
  } else if (/sspanel|\/auth\/register|\/auth\/login|metron|malio/i.test(lower) && /(?:节点|订阅|流量|shadowsocks|trojan|v2ray|clash|专线|机场|加速)/i.test(lower)) {
    panelType = 'sspanel';
  } else if (/whmcs|cart\.php|clientarea\.php/i.test(lower) && /(?:节点|订阅|流量|shadowsocks|v2ray|clash|专线|机场|proxy|vpn)/i.test(lower)) {
    panelType = 'whmcs';
  } else if (/(?:clash|shadowrocket|v2ray|trojan|iepl|iplc|机场|节点订阅)/i.test(lower) && /(?:\/register|\/auth\/register|#\/register|立即注册|注册账号|套餐价格)/i.test(lower)) {
    panelType = 'airport_portal';
  }

  if (!panelType) {
    return {verified: false, reason: 'no_airport_panel_fingerprint'};
  }

  const finalOrigin = (() => {
    try {
      const u = new URL(homeRes.finalUrl || origin);
      return u.protocol === 'https:' && !isIgnoredHost(u.hostname) ? u.origin : origin;
    } catch {
      return origin;
    }
  })();

  const cleanTitle = title && !/^(?:home|index|login|register|登录|注册|just a moment)$/i.test(title)
    ? title.split(/[|\-—·]/)[0].trim().slice(0, 60)
    : '';

  return {
    verified: true,
    panelType,
    name: cleanTitle || candidate.name,
    url: finalOrigin,
    note: `panel=${panelType}; source=${candidate.discoveredFrom}`
  };
}

async function discoverNewAirports({
  fetchImpl = globalThis.fetch,
  existingHosts = [],
  githubQueries = DEFAULT_GITHUB_QUERIES,
  publicSources = DEFAULT_PUBLIC_SOURCES,
  maxProbes = 35,
  concurrency = 8,
  probeTimeoutMs = 8000,
  signal = null
} = {}) {
  const existingHostSet = new Set();
  const existingRootSet = new Set();
  for (const h of existingHosts) {
    const clean = String(h || '').toLowerCase().replace(/^www\./, '').trim();
    if (!clean) continue;
    existingHostSet.add(clean);
    existingRootSet.add(registrableKey(clean));
  }

  const rawMap = new Map();
  let scannedSources = 0;

  // 1. GitHub Search + READMEs
  const gh = await fetchGithubSources(fetchImpl, githubQueries, {signal});
  scannedSources += gh.sourcesOk;
  for (const c of gh.candidates) {
    if (!rawMap.has(c.rootDomain)) rawMap.set(c.rootDomain, c);
  }

  // 2. Public directory & TG preview sources
  await Promise.all(publicSources.map(async (src) => {
    if (!src?.url) return;
    const res = await fetchTextSafe(fetchImpl, src.url, {timeoutMs: 10000, signal});
    if (!res.ok || !res.text) return;
    scannedSources++;
    for (const c of extractCandidatesFromText(res.text.slice(0, 180000), `public:${src.name || src.url}`)) {
      if (!rawMap.has(c.rootDomain)) rawMap.set(c.rootDomain, c);
    }
  }));

  // Filter out already-known hosts/root domains
  const toProbe = [...rawMap.values()]
    .filter((c) => !existingHostSet.has(c.hostname.replace(/^www\./, '')) && !existingRootSet.has(c.rootDomain))
    .slice(0, maxProbes);

  const verified = [];
  const rejectedReasons = {};
  let idx = 0;
  await Promise.all(Array.from({length: Math.min(concurrency, Math.max(1, toProbe.length))}, async () => {
    while (idx < toProbe.length && !signal?.aborted) {
      const item = toProbe[idx++];
      const res = await probeAirportPanel(fetchImpl, item, {timeoutMs: probeTimeoutMs, signal});
      if (res.verified) {
        let finalHost = '';
        let finalRoot = '';
        try {
          finalHost = new URL(res.url).hostname.toLowerCase().replace(/^www\./, '');
          finalRoot = registrableKey(finalHost);
        } catch {}
        if ((finalHost && existingHostSet.has(finalHost)) || (finalRoot && existingRootSet.has(finalRoot))) {
          rejectedReasons.redirected_to_existing = (rejectedReasons.redirected_to_existing || 0) + 1;
          continue;
        }
        if (finalHost) existingHostSet.add(finalHost);
        if (finalRoot) existingRootSet.add(finalRoot);
        verified.push({
          name: res.name,
          url: res.url,
          source: `auto_discovery:${res.panelType}`,
          note: res.note
        });
      } else {
        const key = res.reason || 'unverified';
        rejectedReasons[key] = (rejectedReasons[key] || 0) + 1;
      }
    }
  }));

  return {
    scannedSources,
    rawDomains: rawMap.size,
    probedHosts: toProbe.length,
    verifiedCount: verified.length,
    rejectedReasons,
    candidates: verified
  };
}

module.exports = {
  IGNORED_HOSTS,
  DEFAULT_GITHUB_QUERIES,
  DEFAULT_PUBLIC_SOURCES,
  isIgnoredHost,
  registrableKey,
  normalizeCandidateOrigin,
  extractCandidatesFromText,
  probeAirportPanel,
  discoverNewAirports
};
