'use strict';
const {
  normalizePublicIp,
  countryCode,
  sanitizeIpQuality,
  sanitizeUnlocks
} = require('./egress-observation.cjs');

const VALID_REMOTE_STATUSES = new Set([
  'ok',
  'timeout',
  'connection_error',
  'http_error',
  'proxy_error',
  'tls_error',
  'byte_limit'
]);

const MAX_BATCH_OBSERVATIONS = 100;
const MAX_CLOCK_SKEW_FUTURE_MS = 5 * 60 * 1000;
const MAX_OBSERVATION_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const CST_OFFSET_MS = 8 * 60 * 60 * 1000;

function isChinaPeakHour(timestamp) {
  const ms = typeof timestamp === 'number' ? timestamp : Date.parse(timestamp);
  if (!Number.isFinite(ms)) return false;
  const cstHour = new Date(ms + CST_OFFSET_MS).getUTCHours();
  return cstHour >= 20 && cstHour <= 23;
}

function chinaCalendarDay(timestamp) {
  const ms = typeof timestamp === 'number' ? timestamp : Date.parse(timestamp);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms + CST_OFFSET_MS).toISOString().slice(0, 10);
}

function cleanText(value, maxLen, fieldError) {
  if (typeof value !== 'string') throw Error(fieldError);
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > maxLen || /[\p{Cc}\p{Cf}]/u.test(trimmed)) {
    throw Error(fieldError);
  }
  return trimmed;
}

function cleanOptionalText(value, maxLen, fieldError) {
  if (value === undefined || value === null || value === '') return null;
  return cleanText(value, maxLen, fieldError);
}

function cleanOptionalFinite(value, min, max, decimals, fieldError) {
  if (value === undefined || value === null) return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < min || n > max) throw Error(fieldError);
  return decimals === null ? Math.round(n) : Number(n.toFixed(decimals));
}

function cleanRemoteEgress(raw) {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'object' || Array.isArray(raw)) throw Error('invalid_remote_probe_egress');
  const ip = raw.ip ? normalizePublicIp(raw.ip) : null;
  const cc = raw.countryCode ? countryCode(raw.countryCode) : null;
  const ipQuality = raw.ipQuality ? sanitizeIpQuality(raw.ipQuality) : null;
  const unlocks = raw.unlocks ? sanitizeUnlocks(raw.unlocks) : null;
  if (!ip && !cc && !ipQuality && !unlocks) return null;
  return {
    ip,
    countryCode: cc,
    ...(ipQuality ? { ipQuality } : {}),
    ...(unlocks ? { unlocks } : {})
  };
}

function cleanRemoteProbeBatch(payload, { now = Date.now, siteExists } = {}) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw Error('invalid_remote_probe_payload');
  }
  const probeId = typeof payload.probeId === 'string' ? payload.probeId.trim() : '';
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(probeId)) throw Error('invalid_remote_probe_id');
  const region = cleanText(payload.region, 64, 'invalid_remote_probe_region');
  const isp = cleanText(payload.isp, 64, 'invalid_remote_probe_isp');
  const network = cleanOptionalText(payload.network, 200, 'invalid_remote_probe_network') || `${isp} (${region})`;

  if (!Array.isArray(payload.observations) || payload.observations.length < 1 || payload.observations.length > MAX_BATCH_OBSERVATIONS) {
    throw Error('invalid_remote_probe_observations');
  }

  const currentMs = now();
  const observations = payload.observations.map((item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw Error('invalid_remote_probe_observation');
    }
    const siteId = typeof item.siteId === 'string' ? item.siteId.trim() : '';
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(siteId) || siteId === 'A159') {
      throw Error('invalid_remote_probe_site_id');
    }
    if (typeof siteExists === 'function' && !siteExists(siteId)) {
      throw Error('remote_probe_site_not_found');
    }
    const nodeLabel = cleanOptionalText(item.nodeLabel, 80, 'invalid_remote_probe_node_label');
    let declaredCountryCode = null;
    if (item.declaredCountryCode !== undefined && item.declaredCountryCode !== null && item.declaredCountryCode !== '') {
      declaredCountryCode = countryCode(String(item.declaredCountryCode).trim().toUpperCase());
      if (!declaredCountryCode) throw Error('invalid_remote_probe_country_code');
    }
    const ts = Date.parse(item.observedAt);
    if (!Number.isFinite(ts) || ts > currentMs + MAX_CLOCK_SKEW_FUTURE_MS || ts < currentMs - MAX_OBSERVATION_AGE_MS) {
      throw Error('invalid_remote_probe_timestamp');
    }
    const observedAt = new Date(ts).toISOString();
    const status = typeof item.status === 'string' ? item.status.trim() : '';
    if (!VALID_REMOTE_STATUSES.has(status)) throw Error('invalid_remote_probe_status');

    const latencyMs = cleanOptionalFinite(item.latencyMs, 0, 60000, 2, 'invalid_remote_probe_latency');
    const downloadMbps = cleanOptionalFinite(item.downloadMbps, 0, 10000, 3, 'invalid_remote_probe_speed');
    const bytesRead = cleanOptionalFinite(item.bytesRead, 0, 100 * 1024 * 1024, null, 'invalid_remote_probe_bytes');
    const elapsedMs = cleanOptionalFinite(item.elapsedMs, 0, 120000, 2, 'invalid_remote_probe_elapsed');
    const errorReason = cleanOptionalText(item.errorReason, 120, 'invalid_remote_probe_error_reason');
    const egress = cleanRemoteEgress(item.egress);

    return {
      siteId,
      nodeLabel,
      declaredCountryCode,
      observedAt,
      isPeakHour: isChinaPeakHour(ts),
      status,
      latencyMs: status === 'ok' ? latencyMs : latencyMs,
      downloadMbps: status === 'ok' ? downloadMbps : null,
      bytesRead,
      elapsedMs,
      errorReason: status === 'ok' ? null : errorReason,
      ...(egress ? { egress } : {})
    };
  });

  return {
    probeId,
    region,
    isp,
    network,
    observations
  };
}

function nearestRank(values) {
  const sorted = values.filter(Number.isFinite).toSorted((a, b) => a - b);
  return Object.fromEntries(
    [['p10', 0.1], ['p50', 0.5], ['p90', 0.9]].map(([key, q]) => [
      key,
      sorted.length ? sorted[Math.max(0, Math.ceil(q * sorted.length) - 1)] : null
    ])
  );
}

function summarizeSiteRemoteObservations(siteId, rows, { windowDays = 7 } = {}) {
  const ordered = [...rows].sort((a, b) => Date.parse(a.observedAt) - Date.parse(b.observedAt));
  const sampleCount = ordered.length;
  const success = ordered.filter((r) => r.status === 'ok');
  const peakRows = ordered.filter((r) => r.isPeakHour === true);
  const peakSuccess = peakRows.filter((r) => r.status === 'ok');

  const latencies = success.map((r) => r.latencyMs).filter(Number.isFinite);
  const peakLatencies = peakSuccess.map((r) => r.latencyMs).filter(Number.isFinite);
  const speeds = success.map((r) => r.downloadMbps).filter(Number.isFinite);
  const peakSpeeds = peakSuccess.map((r) => r.downloadMbps).filter(Number.isFinite);

  const latencyMsQuantiles = nearestRank(latencies);
  const peakLatencyQuantiles = nearestRank(peakLatencies);
  const downloadMbpsQuantiles = nearestRank(speeds);
  const peakDownloadQuantiles = nearestRank(peakSpeeds);

  const probes = [...new Set(ordered.map((r) => r.probeId).filter(Boolean))];
  const regions = [...new Set(ordered.map((r) => r.region).filter(Boolean))];
  const isps = [...new Set(ordered.map((r) => r.isp).filter(Boolean))];
  const distinctDays = new Set(ordered.map((r) => chinaCalendarDay(r.observedAt)).filter(Boolean)).size;
  const peakDistinctDays = new Set(peakRows.map((r) => chinaCalendarDay(r.observedAt)).filter(Boolean)).size;

  const latestWithEgress = [...ordered].reverse().find((r) => r.egress && (r.egress.ip || r.egress.ipQuality || r.egress.unlocks)) || null;

  return {
    siteId,
    windowDays,
    sampleCount,
    successCount: success.length,
    availabilityPct: sampleCount ? Number(((100 * success.length) / sampleCount).toFixed(2)) : null,
    peakSampleCount: peakRows.length,
    peakSuccessCount: peakSuccess.length,
    peakAvailabilityPct: peakRows.length ? Number(((100 * peakSuccess.length) / peakRows.length).toFixed(2)) : null,
    latencyMsQuantiles,
    peakLatencyP50Ms: peakLatencyQuantiles.p50,
    speedSampleCount: speeds.length,
    downloadMbpsQuantiles,
    peakSpeedSampleCount: peakSpeeds.length,
    peakDownloadP50Mbps: peakDownloadQuantiles.p50,
    probeCount: probes.length,
    regions,
    isps,
    distinctDays,
    peakDistinctDays,
    windowStart: ordered[0]?.observedAt || null,
    windowEnd: ordered.at(-1)?.observedAt || null,
    latestObservedAt: ordered.at(-1)?.observedAt || null,
    latestEgress: latestWithEgress
      ? {
          observedAt: latestWithEgress.observedAt,
          nodeLabel: latestWithEgress.nodeLabel || null,
          ...latestWithEgress.egress
        }
      : null,
    eligibleForPeakRanking: peakRows.length >= 20 && peakDistinctDays >= 3
  };
}

module.exports = {
  VALID_REMOTE_STATUSES,
  MAX_BATCH_OBSERVATIONS,
  isChinaPeakHour,
  chinaCalendarDay,
  cleanRemoteProbeBatch,
  summarizeSiteRemoteObservations
};
