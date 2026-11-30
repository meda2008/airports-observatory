'use strict';
const net = require('node:net');

function isSafePublicHttps(raw) {
  try {
    const u = new URL(String(raw || '').trim());
    const h = u.hostname.toLowerCase();
    if (u.protocol !== 'https:' || u.username || u.password || u.port) return false;
    if (!h.includes('.') || net.isIP(h) || /(?:^|\.)(?:localhost|local|internal|invalid)$/.test(h)) return false;
    return true;
  } catch {
    return false;
  }
}

async function checkReferralUrl(url, {fetchImpl = globalThis.fetch, timeoutMs = 8000} = {}) {
  if (!isSafePublicHttps(url)) return {url, ok: false, status: null, error: 'unsafe_url', latencyMs: 0};
  const started = Date.now();
  const origin = new URL(url).origin;
  const probe = async (method) => fetchImpl(url, {
    method,
    redirect: 'manual',
    headers: {'User-Agent': 'AirportsObservatoryHealthCheck/1.0'},
    signal: globalThis.AbortSignal?.timeout?.(timeoutMs)
  });
  try {
    let res = await probe('HEAD');
    if (res.status === 405 || res.status === 501) res = await probe('GET');
    const latencyMs = Date.now() - started;
    const loc = res.headers?.get?.('location') || null;
    let originChanged = false;
    if (loc) {
      try {
        originChanged = new URL(loc, url).origin !== origin;
      } catch {}
    }
    const ok = res.status >= 200 && res.status < 400;
    return {url, ok, status: res.status, latencyMs, redirectLocation: loc, originChanged};
  } catch (error) {
    return {url, ok: false, status: null, error: error?.name || 'network_error', latencyMs: Date.now() - started};
  }
}

async function checkAllReferrals(referrals, {fetchImpl = globalThis.fetch, timeoutMs = 8000, concurrency = 4} = {}) {
  const list = Array.isArray(referrals) ? referrals : [];
  const results = new Array(list.length);
  let cursor = 0;
  async function worker() {
    while (cursor < list.length) {
      const idx = cursor++;
      const ref = list[idx];
      const check = await checkReferralUrl(ref.url, {fetchImpl, timeoutMs});
      results[idx] = {siteId: ref.siteId || ref.recordId, ...check};
    }
  }
  await Promise.all(Array.from({length: Math.min(concurrency, Math.max(1, list.length))}, () => worker()));
  const deadCount = results.filter((r) => !r.ok).length;
  const originChangedCount = results.filter((r) => r.originChanged).length;
  return {total: results.length, okCount: results.length - deadCount, deadCount, originChangedCount, results};
}

module.exports = {isSafePublicHttps, checkReferralUrl, checkAllReferrals};
