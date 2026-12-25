'use strict';

const net = require('node:net');
const { publicIP } = require('../deploy-service/public-destination.cjs');

const EGRESS_TRACE_URL = 'https://www.cloudflare.com/cdn-cgi/trace';
const EGRESS_METHODOLOGY = 'explicit_http_proxy_https_tunnel_cloudflare_trace';
const EGRESS_QUALITY_METHODOLOGY = 'explicit_http_proxy_https_tunnel_egress_ip_quality_and_unlock_probes';

const QUALITY_PROBE_URLS = {
  ipWhois: 'https://ipwho.is/',
  chatgpt: 'https://ios.chat.openai.com/public-api/mobile/server_status/v1',
  claude: 'https://claude.ai/cdn-cgi/trace',
  gemini: 'https://gemini.google.com/',
  netflixNonOriginal: 'https://www.netflix.com/title/70143836',
  netflixOriginal: 'https://www.netflix.com/title/81280792',
  disney: 'https://www.disneyplus.com/',
  googleRisk: 'https://www.google.com/search?q=test&hl=en'
};

const globalIPv6 = new net.BlockList();
globalIPv6.addSubnet('2000::', 3, 'ipv6');
const reservedIPv6 = new net.BlockList();
reservedIPv6.addSubnet('2001:db8::', 32, 'ipv6');
reservedIPv6.addSubnet('3fff::', 20, 'ipv6');

const HOSTING_KEYWORDS_RE = /\b(?:amazon|aws|google\s*cloud|google\s*llc|gcp|microsoft|azure|digitalocean|vultr|linode|akamai\s*connected|hetzner|ovh|oracle\s*cloud|alibaba|aliyun|tencent|huawei\s*cloud|ucloud|zenlayer|m247|leaseweb|contabo|racknerd|cloudcone|psychz|quadranet|cogent|choopa|constant|datacamp|cdn77|cloudflare|fastly|fly\.io|scaleway|upcloud|kamatera|hostinger|hostwinds|colocrossing|server|hosting|datacenter|data\s*center|cloud|vps|colo|dedicated|bandwagon|it7|dmit|xtom|misaka|bgp\.net|clawcloud)\b/i;

const RESIDENTIAL_ISP_KEYWORDS_RE = /\b(?:comcast|xfinity|at&t|verizon|spectrum|charter|cox\s*communications|t-mobile|ntt\s*communications|ntt\s*east|ntt\s*west|ocn|kddi|softbank|rakuten\s*mobile|j:com|sony\s*network|chunghwa|hinet|taiwan\s*mobile|fareastone|hkt|pccw|hong\s*kong\s*broadband|hkbn|smartone|singtel|starhub|m1\s*limited|myrepublic|kt\s*corp|sk\s*broadband|lg\s*uplus|british\s*telecom|bt\s*group|virgin\s*media|sky\s*uk|vodafone|deutsche\s*telekom|orange|free\s*sas|sfr|telstra|optus|bell\s*canada|rogers|telus|residential|broadband|telecom|cable|fiber|fibre)\b/i;

const VALID_IP_TYPES = new Set(['residential', 'isp', 'hosting', 'unknown']);
const VALID_UNLOCK_TRI = new Set(['yes', 'no', 'unknown']);
const VALID_NETFLIX = new Set(['full', 'originals', 'no', 'unknown']);
const VALID_RISK = new Set(['low', 'medium', 'high', 'unknown']);

function normalizePublicIp(ip) {
  if (typeof ip !== 'string' || ip.includes('%')) return null;
  if (publicIP(ip)) return ip;
  if (!net.isIPv6(ip) || !globalIPv6.check(ip, 'ipv6') || reservedIPv6.check(ip, 'ipv6')) return null;
  return new URL(`https://[${ip}]/`).hostname.slice(1, -1);
}

function countryCode(value) {
  return typeof value === 'string' && /^[A-Z]{2}$/.test(value) && value !== 'XX' ? value : null;
}

function parseCloudflareTrace(body) {
  const lines = String(body || '').split(/\r?\n/);
  const ip = normalizePublicIp(lines.find(line => line.startsWith('ip='))?.slice(3));
  if (!ip) return null;
  return { ip, countryCode: countryCode(lines.find(line => line.startsWith('loc='))?.slice(4)) };
}

function cleanShortText(value, maxLen = 80) {
  if (typeof value !== 'string') return null;
  const cleaned = value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  return cleaned ? cleaned.slice(0, maxLen) : null;
}

function classifyIpType({ org = '', isp = '', hosting = null, type = '' } = {}) {
  if (hosting === true) return 'hosting';
  const rawType = String(type || '').toLowerCase();
  if (rawType === 'residential') return 'residential';
  if (rawType === 'hosting' || rawType === 'datacenter' || rawType === 'business') return 'hosting';
  const combined = `${org || ''} ${isp || ''}`.trim();
  if (!combined) return 'unknown';
  if (HOSTING_KEYWORDS_RE.test(combined)) return 'hosting';
  if (RESIDENTIAL_ISP_KEYWORDS_RE.test(combined)) return 'residential';
  if (rawType === 'isp' || /\bisp\b/i.test(combined)) return 'isp';
  return 'isp';
}

function parseIpQualityResponse(body, { actualCountry = null, declaredCountryCode = null } = {}) {
  let data;
  try {
    data = typeof body === 'string' ? JSON.parse(body) : body;
  } catch {
    return null;
  }
  if (!data || typeof data !== 'object' || data.success === false) return null;

  const conn = data.connection && typeof data.connection === 'object' ? data.connection : {};
  const rawAsn = conn.asn ?? data.asn ?? null;
  const asnNum = typeof rawAsn === 'number' && Number.isInteger(rawAsn) && rawAsn > 0
    ? rawAsn
    : typeof rawAsn === 'string' && /^AS(\d+)$/i.test(rawAsn.trim())
      ? Number(rawAsn.trim().slice(2))
      : typeof data.org === 'string' && /^AS(\d+)\b/i.test(data.org.trim())
        ? Number(data.org.trim().match(/^AS(\d+)\b/i)[1])
        : null;

  const org = cleanShortText(conn.org || data.org || '', 80);
  const isp = cleanShortText(conn.isp || data.isp || org || '', 80);
  const asnCountry = countryCode(String(data.country_code || data.country || '').toUpperCase());
  const ipType = classifyIpType({
    org,
    isp,
    hosting: typeof data.hosting === 'boolean' ? data.hosting : null,
    type: data.ipType || data.ip_type || ''
  });

  const resolvedCountry = countryCode(actualCountry) || asnCountry;
  let isNative = null;
  if (resolvedCountry && asnCountry) {
    if (resolvedCountry !== asnCountry) {
      isNative = false;
    } else if (declaredCountryCode && resolvedCountry !== declaredCountryCode) {
      isNative = false;
    } else {
      isNative = ipType !== 'hosting';
    }
  } else if (resolvedCountry && declaredCountryCode) {
    isNative = resolvedCountry === declaredCountryCode && ipType !== 'hosting';
  }

  return {
    asn: asnNum ? `AS${asnNum}` : null,
    org: org || isp || null,
    ipType,
    isNative,
    riskLevel: ipType === 'residential' ? 'low' : ipType === 'isp' ? 'low' : ipType === 'hosting' ? 'medium' : 'unknown',
    googleCaptcha: null
  };
}

function parseChatGptProbe({ statusCode = null, body = '' } = {}) {
  if (statusCode === null) return 'unknown';
  const text = String(body || '');
  if (/unsupported_country|region_not_supported|cf-error|just a moment|access denied|vpn/i.test(text)) return 'no';
  if (statusCode === 403 || statusCode === 451 || statusCode === 429) return 'no';
  if (statusCode >= 200 && statusCode < 300) {
    if (/status|ok|normal|healthy|server/i.test(text) || text.trim().startsWith('{')) return 'yes';
    return 'yes';
  }
  return 'unknown';
}

function parseClaudeProbe({ statusCode = null, body = '', location = '' } = {}) {
  if (statusCode === null) return 'unknown';
  const text = `${body || ''} ${location || ''}`;
  if (/app-unavailable|unsupported|not available in your country|blocked/i.test(text)) return 'no';
  if (statusCode === 403 || statusCode === 451) return 'no';
  if (statusCode >= 200 && statusCode < 400) {
    const locMatch = String(body || '').match(/^loc=([A-Z]{2})$/m);
    if (locMatch && ['CN', 'HK', 'MO', 'RU', 'BY', 'KP', 'IR', 'SY', 'CU'].includes(locMatch[1])) return 'no';
    return 'yes';
  }
  return 'unknown';
}

function parseGeminiProbe({ statusCode = null, body = '', location = '' } = {}) {
  if (statusCode === null) return 'unknown';
  const text = `${body || ''} ${location || ''}`;
  if (/unsupported|faq|not available in your country|g\.co\/gemini\/unavailable/i.test(text)) return 'no';
  if (statusCode === 403 || statusCode === 451) return 'no';
  if (statusCode >= 200 && statusCode < 300) return 'yes';
  return 'unknown';
}

function parseNetflixProbe({ nonOriginalStatus = null, originalStatus = null } = {}) {
  if (nonOriginalStatus === 200) return 'full';
  if (originalStatus === 200) return 'originals';
  if (nonOriginalStatus === 403 || nonOriginalStatus === 404 || originalStatus === 403 || originalStatus === 404) return 'no';
  return 'unknown';
}

function parseDisneyProbe({ statusCode = null, body = '', location = '' } = {}) {
  if (statusCode === null) return 'unknown';
  const text = `${body || ''} ${location || ''}`;
  if (/unavailable|not available in your region|restricted/i.test(text)) return 'no';
  if (statusCode === 403 || statusCode === 451) return 'no';
  if (statusCode >= 200 && statusCode < 400) return 'yes';
  return 'unknown';
}

function parseGoogleRiskProbe({ statusCode = null, body = '', location = '' } = {}) {
  if (statusCode === null) return null;
  const text = `${body || ''} ${location || ''}`;
  if (statusCode === 429 || /\/sorry\/|unusual traffic|g-recaptcha/i.test(text)) return true;
  if (statusCode >= 200 && statusCode < 300) return false;
  return null;
}

function sanitizeIpQuality(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const ipType = VALID_IP_TYPES.has(raw.ipType) ? raw.ipType : 'unknown';
  const riskLevel = VALID_RISK.has(raw.riskLevel) ? raw.riskLevel : 'unknown';
  const asn = typeof raw.asn === 'string' && /^AS\d{1,10}$/.test(raw.asn) ? raw.asn : null;
  const org = cleanShortText(raw.org, 80);
  const isNative = typeof raw.isNative === 'boolean' ? raw.isNative : null;
  const googleCaptcha = typeof raw.googleCaptcha === 'boolean' ? raw.googleCaptcha : null;
  const finalRisk = googleCaptcha === true ? 'high' : riskLevel;
  return { asn, org, ipType, isNative, riskLevel: finalRisk, googleCaptcha };
}

function sanitizeUnlocks(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const chatgpt = VALID_UNLOCK_TRI.has(raw.chatgpt) ? raw.chatgpt : 'unknown';
  const claude = VALID_UNLOCK_TRI.has(raw.claude) ? raw.claude : 'unknown';
  const gemini = VALID_UNLOCK_TRI.has(raw.gemini) ? raw.gemini : 'unknown';
  const netflix = VALID_NETFLIX.has(raw.netflix) ? raw.netflix : 'unknown';
  const disney = VALID_UNLOCK_TRI.has(raw.disney) ? raw.disney : 'unknown';
  if ([chatgpt, claude, gemini, netflix, disney].every(v => v === 'unknown')) return null;
  return { chatgpt, claude, gemini, netflix, disney };
}

module.exports = {
  EGRESS_TRACE_URL,
  EGRESS_METHODOLOGY,
  EGRESS_QUALITY_METHODOLOGY,
  QUALITY_PROBE_URLS,
  normalizePublicIp,
  countryCode,
  parseCloudflareTrace,
  classifyIpType,
  parseIpQualityResponse,
  parseChatGptProbe,
  parseClaudeProbe,
  parseGeminiProbe,
  parseNetflixProbe,
  parseDisneyProbe,
  parseGoogleRiskProbe,
  sanitizeIpQuality,
  sanitizeUnlocks
};
