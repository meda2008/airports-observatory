#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { requestViaProxy, probeEgressQuality } = require('../lib/proxy-route-observer.cjs');
const { EGRESS_TRACE_URL, parseCloudflareTrace } = require('../lib/egress-observation.cjs');

const DEFAULT_SPEED_TARGET_BASE = 'https://speed.cloudflare.com/__down?bytes=';
const DEFAULT_SPEED_BYTES = 512 * 1024;
const MAX_SPEED_BYTES = 4 * 1024 * 1024;
const MIN_SPEED_BYTES = 64 * 1024;

function resolveToken(config) {
  if (process.env.PROBE_TOKEN) return process.env.PROBE_TOKEN.trim();
  const tokenFile = process.env.PROBE_TOKEN_FILE || config.tokenFile;
  if (tokenFile) return fs.readFileSync(tokenFile, 'utf8').trim();
  if (typeof config.token === 'string' && config.token.trim()) return config.token.trim();
  return '';
}

async function switchClashSelector({ clashApiUrl, clashSelector, clashNodeName, clashSecret, timeoutMs = 5000, fetchImpl = fetch }) {
  const base = new URL(clashApiUrl);
  if (!['http:', 'https:'].includes(base.protocol)) throw Error('invalid_clash_api_url');
  const endpoint = new URL('/proxies/' + encodeURIComponent(clashSelector), base);
  const headers = { 'content-type': 'application/json' };
  if (clashSecret) headers.authorization = 'Bearer ' + clashSecret;
  const res = await fetchImpl(endpoint, {
    method: 'PUT',
    headers,
    body: JSON.stringify({ name: clashNodeName }),
    signal: AbortSignal.timeout(timeoutMs)
  });
  if (!res.ok) {
    const err = Error('clash_selector_switch_failed_' + res.status);
    err.status = res.status;
    throw err;
  }
  return true;
}

async function probeTarget(target, {
  timeoutMs = 8000,
  speedTargetBase = DEFAULT_SPEED_TARGET_BASE,
  traceUrl = EGRESS_TRACE_URL,
  requestImpl = requestViaProxy,
  qualityImpl = probeEgressQuality,
  fetchImpl = fetch,
  settleMs = 150
} = {}) {
  const observedAt = new Date().toISOString();
  const siteId = String(target.siteId || '').trim();
  const nodeLabel = target.nodeLabel ? String(target.nodeLabel).trim() : null;
  const declaredCountryCode = target.declaredCountryCode ? String(target.declaredCountryCode).trim().toUpperCase() : null;
  const proxyUrl = target.proxyUrl;
  const targetTimeout = Math.min(Math.max(Number(target.timeoutMs || timeoutMs) || 8000, 1000), 30000);

  if (target.clashApiUrl && target.clashSelector && target.clashNodeName) {
    try {
      await switchClashSelector({
        clashApiUrl: target.clashApiUrl,
        clashSelector: target.clashSelector,
        clashNodeName: target.clashNodeName,
        clashSecret: target.clashSecret || process.env.CLASH_API_SECRET || '',
        timeoutMs: Math.min(targetTimeout, 5000),
        fetchImpl
      });
      if (settleMs > 0) await new Promise((r) => setTimeout(r, settleMs));
    } catch (error) {
      return {
        siteId,
        nodeLabel,
        declaredCountryCode,
        observedAt,
        status: 'proxy_error',
        latencyMs: null,
        downloadMbps: null,
        bytesRead: null,
        elapsedMs: null,
        errorReason: String(error?.message || 'clash_switch_failed').slice(0, 120)
      };
    }
  }

  const trace = await requestImpl(proxyUrl, traceUrl, {
    timeoutMs: targetTimeout,
    maxBytes: 4096,
    readBody: true
  });

  if (trace.status !== 'ok' || !trace.tlsHandshakeVerified) {
    const status = ['timeout', 'connection_error', 'http_error', 'proxy_error', 'tls_error', 'byte_limit'].includes(trace.status)
      ? trace.status
      : 'connection_error';
    return {
      siteId,
      nodeLabel,
      declaredCountryCode,
      observedAt: trace.observedAt || observedAt,
      status,
      latencyMs: Number.isFinite(trace.latencyMs) ? Number(trace.latencyMs.toFixed(2)) : null,
      downloadMbps: null,
      bytesRead: Number.isInteger(trace.bytesRead) ? trace.bytesRead : null,
      elapsedMs: Number.isFinite(trace.elapsedMs) ? Number(trace.elapsedMs.toFixed(2)) : null,
      errorReason: String(trace.reason || 'trace_failed').slice(0, 120)
    };
  }

  const parsedTrace = parseCloudflareTrace(trace.body || '');
  let egress = parsedTrace ? { ip: parsedTrace.ip, countryCode: parsedTrace.countryCode } : null;

  let downloadMbps = null;
  let bytesRead = Number.isInteger(trace.bytesRead) ? trace.bytesRead : 0;
  let elapsedMs = Number.isFinite(trace.elapsedMs) ? Number(trace.elapsedMs.toFixed(2)) : null;

  const requestedSpeedBytes = target.speedBytes === undefined ? DEFAULT_SPEED_BYTES : Number(target.speedBytes);
  if (Number.isFinite(requestedSpeedBytes) && requestedSpeedBytes > 0) {
    const speedBytes = Math.min(MAX_SPEED_BYTES, Math.max(MIN_SPEED_BYTES, Math.floor(requestedSpeedBytes)));
    const speedUrl = target.speedUrl || `${speedTargetBase}${speedBytes}`;
    const speedRes = await requestImpl(proxyUrl, speedUrl, {
      timeoutMs: Math.max(targetTimeout, 12000),
      maxBytes: speedBytes + 4096,
      readBody: false
    });
    if (speedRes.status === 'ok' && speedRes.bodyComplete && speedRes.bytesRead > 0 && speedRes.elapsedMs > 0) {
      downloadMbps = Number(((speedRes.bytesRead * 8) / (speedRes.elapsedMs * 1000)).toFixed(3));
      bytesRead = speedRes.bytesRead;
      elapsedMs = Number(speedRes.elapsedMs.toFixed(2));
    }
  }

  if (target.probeQuality === true && egress) {
    try {
      const quality = await qualityImpl(proxyUrl, {
        timeoutMs: Math.min(targetTimeout, 6000),
        actualCountry: egress.countryCode,
        declaredCountryCode,
        requestImpl
      });
      egress = {
        ...egress,
        ...(quality?.ipQuality ? { ipQuality: quality.ipQuality } : {}),
        ...(quality?.unlocks ? { unlocks: quality.unlocks } : {})
      };
    } catch {
      // Non-fatal: keep base latency/speed observation even if quality probe fails.
    }
  }

  return {
    siteId,
    nodeLabel,
    declaredCountryCode,
    observedAt: trace.observedAt || observedAt,
    status: 'ok',
    latencyMs: Number.isFinite(trace.latencyMs) ? Number(trace.latencyMs.toFixed(2)) : null,
    downloadMbps,
    bytesRead,
    elapsedMs,
    errorReason: null,
    ...(egress ? { egress } : {})
  };
}

async function pushBatch({ apiUrl, token, batch, timeoutMs = 15000, fetchImpl = fetch }) {
  const url = new URL(apiUrl);
  if (!['http:', 'https:'].includes(url.protocol)) throw Error('invalid_probe_api_url');
  if (!token || token.length < 32) throw Error('invalid_probe_token');
  const res = await fetchImpl(url, {
    method: 'POST',
    headers: {
      authorization: 'Bearer ' + token,
      'content-type': 'application/json'
    },
    body: JSON.stringify(batch),
    signal: AbortSignal.timeout(timeoutMs)
  });
  const text = await res.text();
  let parsed = null;
  try { parsed = JSON.parse(text); } catch {}
  if (!res.ok) {
    const err = Error(parsed?.error || 'probe_ingest_http_' + res.status);
    err.status = res.status;
    throw err;
  }
  return parsed?.value ?? parsed;
}

function saveOutbox(outboxDir, batch) {
  if (!outboxDir) return null;
  fs.mkdirSync(outboxDir, { recursive: true, mode: 0o700 });
  const id = Date.now() + '-' + crypto.randomBytes(6).toString('hex') + '.json';
  const file = path.join(outboxDir, id);
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(batch), { mode: 0o600 });
  fs.renameSync(tmp, file);
  return file;
}

async function flushOutbox({ outboxDir, apiUrl, token, timeoutMs = 15000, fetchImpl = fetch }) {
  if (!outboxDir || !fs.existsSync(outboxDir)) return { flushed: 0, remaining: 0 };
  const files = fs.readdirSync(outboxDir).filter((f) => f.endsWith('.json')).sort();
  let flushed = 0;
  for (const name of files) {
    const full = path.join(outboxDir, name);
    let batch;
    try {
      batch = JSON.parse(fs.readFileSync(full, 'utf8'));
    } catch {
      fs.rmSync(full, { force: true });
      continue;
    }
    try {
      await pushBatch({ apiUrl, token, batch, timeoutMs, fetchImpl });
      fs.rmSync(full, { force: true });
      flushed++;
    } catch (error) {
      if ([400, 413, 422].includes(error?.status)) {
        fs.renameSync(full, full.replace(/\.json$/, '.rejected'));
      } else {
        break;
      }
    }
  }
  const remaining = fs.readdirSync(outboxDir).filter((f) => f.endsWith('.json')).length;
  return { flushed, remaining };
}

async function runProbeCycle(config, {
  dryRun = false,
  requestImpl = requestViaProxy,
  qualityImpl = probeEgressQuality,
  fetchImpl = fetch
} = {}) {
  const targets = Array.isArray(config.targets) ? config.targets : [];
  if (!targets.length) throw Error('no_probe_targets_configured');
  const observations = [];
  for (const target of targets) {
    const merged = {
      proxyUrl: config.proxyUrl,
      clashApiUrl: config.clashApiUrl,
      clashSelector: config.clashSelector,
      clashSecret: config.clashSecret,
      speedBytes: config.speedBytes,
      probeQuality: config.probeQuality,
      ...target
    };
    const obs = await probeTarget(merged, {
      timeoutMs: config.timeoutMs,
      speedTargetBase: config.speedTargetBase || DEFAULT_SPEED_TARGET_BASE,
      traceUrl: config.traceUrl || EGRESS_TRACE_URL,
      settleMs: config.settleMs ?? 150,
      requestImpl,
      qualityImpl,
      fetchImpl
    });
    observations.push(obs);
  }
  const batch = {
    probeId: config.probeId,
    region: config.region,
    isp: config.isp,
    network: config.network || `${config.isp} (${config.region})`,
    observations
  };
  if (dryRun) {
    return { dryRun: true, batch, pushed: null, outbox: null };
  }
  const token = resolveToken(config);
  const outboxDir = config.outboxDir || process.env.PROBE_OUTBOX_DIR || null;
  let outbox = { flushed: 0, remaining: 0 };
  if (outboxDir) {
    outbox = await flushOutbox({ apiUrl: config.apiUrl, token, outboxDir, timeoutMs: config.pushTimeoutMs || 15000, fetchImpl });
  }
  try {
    const pushed = await pushBatch({ apiUrl: config.apiUrl, token, batch, timeoutMs: config.pushTimeoutMs || 15000, fetchImpl });
    return { dryRun: false, batch, pushed, outbox };
  } catch (error) {
    if (outboxDir && ![400, 401, 403, 413, 422].includes(error?.status)) {
      const queuedFile = saveOutbox(outboxDir, batch);
      return { dryRun: false, batch, pushed: null, queuedFile, error: error.message, outbox };
    }
    throw error;
  }
}

async function main() {
  const args = process.argv.slice(2);
  const getArg = (flag) => {
    const i = args.indexOf(flag);
    return i >= 0 && i + 1 < args.length ? args[i + 1] : null;
  };
  const configPath = getArg('--config') || process.env.PROBE_CONFIG_FILE;
  if (!configPath) {
    console.error('Usage: node scripts/domestic-probe.cjs --config <probe-config.json> [--once] [--dry-run] [--interval-ms 900000]');
    process.exit(2);
  }
  const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  const dryRun = args.includes('--dry-run');
  const once = args.includes('--once') || dryRun || !getArg('--interval-ms');
  const intervalMs = Number(getArg('--interval-ms') || config.intervalMs || 900000);

  let stopping = false;
  process.once('SIGINT', () => { stopping = true; });
  process.once('SIGTERM', () => { stopping = true; });

  do {
    try {
      const result = await runProbeCycle(config, { dryRun });
      const summary = {
        at: new Date().toISOString(),
        probeId: result.batch.probeId,
        targets: result.batch.observations.length,
        ok: result.batch.observations.filter((o) => o.status === 'ok').length,
        dryRun: result.dryRun,
        pushed: result.pushed,
        queued: Boolean(result.queuedFile),
        outbox: result.outbox
      };
      console.log(JSON.stringify(dryRun ? { ...summary, observations: result.batch.observations } : summary, null, dryRun ? 2 : 0));
    } catch (error) {
      console.error(JSON.stringify({ at: new Date().toISOString(), error: error.message }));
      if (once) process.exit(1);
    }
    if (once || stopping) break;
    await new Promise((r) => setTimeout(r, Math.max(10000, intervalMs)));
  } while (!stopping);
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}

module.exports = {
  probeTarget,
  switchClashSelector,
  pushBatch,
  flushOutbox,
  runProbeCycle
};
