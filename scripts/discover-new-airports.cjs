'use strict';
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const net = require('node:net');

const IGNORED_HOSTS = new Set([
  'github.com', 'raw.githubusercontent.com', 'gist.github.com', 'gitlab.com',
  't.me', 'telegram.me', 'telegram.org', 'twitter.com', 'x.com',
  'youtube.com', 'youtu.be', 'google.com', 'cloudflare.com', 'jsdelivr.net',
  'unpkg.com', 'cdnjs.cloudflare.com', 'npmjs.com', 'nodejs.org',
  'wikipedia.org', 'reddit.com', 'discord.gg', 'discord.com',
  'apple.com', 'play.google.com', 'microsoft.com', 'example.com', 'example.org',
  'localhost', '127.0.0.1'
]);

const AFF_PARAM_RE = /^(?:aff|affid|affiliate|ref|referral|invite|invite_code|code|from)$/i;

function isIgnoredHost(hostname) {
  const h = String(hostname || '').toLowerCase().replace(/^www\./, '');
  if (!h || !h.includes('.') || net.isIP(h)) return true;
  if (/(?:^|\.)(?:local|localhost|internal|invalid|test)$/.test(h)) return true;
  if (IGNORED_HOSTS.has(h)) return true;
  for (const blocked of IGNORED_HOSTS) {
    if (h.endsWith('.' + blocked)) return true;
  }
  return false;
}

function normalizeCandidateUrl(raw) {
  try {
    const u = new URL(String(raw || '').trim());
    if (u.protocol !== 'https:' || u.username || u.password || u.port) return null;
    if (isIgnoredHost(u.hostname)) return null;
    for (const k of [...u.searchParams.keys()]) {
      if (AFF_PARAM_RE.test(k)) u.searchParams.delete(k);
    }
    return {url: u.origin + '/', hostname: u.hostname.toLowerCase()};
  } catch {
    return null;
  }
}

function extractCandidateLinks(text = '') {
  const found = new Map();
  const mdLinkRe = /\[([^\]]{2,80})\]\((https:\/\/[^\s)]+)\)/g;
  for (const m of String(text).matchAll(mdLinkRe)) {
    const norm = normalizeCandidateUrl(m[2]);
    if (!norm || found.has(norm.hostname)) continue;
    const label = m[1].replace(/[`*_~]/g, '').trim().slice(0, 80);
    found.set(norm.hostname, {name: label || norm.hostname, url: norm.url, hostname: norm.hostname});
  }
  const bareUrlRe = /https:\/\/[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}(?:\/[^\s"'<>)\]]*)?/g;
  for (const m of String(text).matchAll(bareUrlRe)) {
    const norm = normalizeCandidateUrl(m[0]);
    if (!norm || found.has(norm.hostname)) continue;
    found.set(norm.hostname, {name: norm.hostname, url: norm.url, hostname: norm.hostname});
  }
  return [...found.values()];
}

function loadExistingHostnames(root = path.resolve(__dirname, '..')) {
  const hosts = new Set();
  const catalogFile = path.join(root, 'catalog', 'catalog.v1.json');
  if (fs.existsSync(catalogFile)) {
    try {
      const data = JSON.parse(fs.readFileSync(catalogFile, 'utf8'));
      for (const r of data.catalog || data.items || []) {
        for (const u of [r.officialUrl, r.coreInfo?.website?.url]) {
          if (!u) continue;
          try { hosts.add(new URL(u).hostname.toLowerCase()); } catch {}
        }
      }
    } catch {}
  }
  return hosts;
}

function discoverFromText(text, {existingHosts = new Set(), source = 'auto_discovery'} = {}) {
  return extractCandidateLinks(text)
    .filter((c) => !existingHosts.has(c.hostname))
    .map((c) => ({...c, source}));
}

function ingestCandidates(store, candidates, {dryRun = false} = {}) {
  const inserted = [], duplicates = [], rejected = [];
  for (const c of candidates) {
    if (dryRun) {
      inserted.push(c);
      continue;
    }
    try {
      const res = store.submitCandidate({name: c.name, url: c.url, source: c.source || 'auto_discovery', note: c.note || ''});
      if (res.duplicate) duplicates.push({...c, reason: res.reason || 'duplicate'});
      else inserted.push(res.candidate);
    } catch (error) {
      rejected.push({...c, error: error.message});
    }
  }
  return {total: candidates.length, insertedCount: inserted.length, duplicateCount: duplicates.length, rejectedCount: rejected.length, inserted, duplicates, rejected};
}

function searchGithubCandidates(query = '机场 导航 OR 机场 评测', limit = 10) {
  const proc = cp.spawnSync('gh', ['search', 'repos', query, '--limit', String(limit), '--json', 'fullName,url,description,homepageUrl'], {
    encoding: 'utf8',
    timeout: 20000,
    windowsHide: true
  });
  if (proc.status !== 0) return [];
  const repos = JSON.parse(proc.stdout || '[]');
  const texts = repos.map((r) => [r.fullName, r.description, r.homepageUrl].filter(Boolean).join(' ')).join('\n');
  return extractCandidateLinks(texts).map((c) => ({...c, source: 'github_auto_discovery'}));
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const fileIdx = args.indexOf('--file');
  const dbIdx = args.indexOf('--db');
  const root = path.resolve(__dirname, '..');
  const existingHosts = loadExistingHostnames(root);
  let candidates = [];
  if (fileIdx !== -1 && args[fileIdx + 1]) {
    const content = fs.readFileSync(args[fileIdx + 1], 'utf8');
    candidates = discoverFromText(content, {existingHosts, source: 'file_auto_discovery'});
  } else {
    candidates = searchGithubCandidates().filter((c) => !existingHosts.has(c.hostname));
  }
  if (dryRun || dbIdx === -1) {
    console.log(JSON.stringify({dryRun: true, discoveredCount: candidates.length, candidates}, null, 2));
  } else {
    const {createStore} = require('../deploy-service/store.cjs');
    const store = createStore({filename: args[dbIdx + 1]});
    try {
      console.log(JSON.stringify(ingestCandidates(store, candidates, {dryRun: false}), null, 2));
    } finally {
      store.close();
    }
  }
}

module.exports = {
  isIgnoredHost,
  normalizeCandidateUrl,
  extractCandidateLinks,
  loadExistingHostnames,
  discoverFromText,
  ingestCandidates
};
