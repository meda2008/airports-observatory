'use strict';

const net = require('node:net');
const { publicIP } = require('../deploy-service/public-destination.cjs');

const EGRESS_TRACE_URL = 'https://www.cloudflare.com/cdn-cgi/trace';
const EGRESS_METHODOLOGY = 'explicit_http_proxy_https_tunnel_cloudflare_trace';
const globalIPv6 = new net.BlockList();
globalIPv6.addSubnet('2000::', 3, 'ipv6');
const reservedIPv6 = new net.BlockList();
reservedIPv6.addSubnet('2001:db8::', 32, 'ipv6');
reservedIPv6.addSubnet('3fff::', 20, 'ipv6');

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
  const lines = body.split(/\r?\n/);
  const ip = normalizePublicIp(lines.find(line => line.startsWith('ip='))?.slice(3));
  if (!ip) return null;
  return { ip, countryCode: countryCode(lines.find(line => line.startsWith('loc='))?.slice(4)) };
}

module.exports = { EGRESS_TRACE_URL, EGRESS_METHODOLOGY, normalizePublicIp, countryCode, parseCloudflareTrace };
