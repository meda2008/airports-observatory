'use strict';
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const net = require('node:net');
const {stripCandidateReferrals} = require('../lib/candidate-url.cjs');

const IGNORED_HOSTS = new Set([
  'github.com', 'raw.githubusercontent.com', 'gist.github.com', 'gitlab.com',
  't.me', 'telegram.me', 'telegram.org', 'twitter.com', 'x.com',
  'youtube.com', 'youtu.be', 'google.com', 'cloudflare.com', 'jsdelivr.net',
  'unpkg.com', 'cdnjs.cloudflare.com', 'npmjs.com', 'nodejs.org',
  'wikipedia.org', 'reddit.com', 'discord.gg', 'discord.com',
  'apple.com', 'play.google.com', 'microsoft.com', 'example.com', 'example.org',
  'localhost', '127.0.0.1'
]);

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
    if (/\.(?:png|jpe?g|gif|webp|svg|ico|css|js|json|xml|pdf|zip|tar|gz|apk|exe|dmg|mp4|mp3)$/i.test(u.pathname)) return null;
    return {url: stripCandidateReferrals(u), hostname: u.hostname.toLowerCase()};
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
  const bareUrlRe = /https:\/\/[^\s"'<>()[\]`]+/g;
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
  for (const file of [catalogFile, path.join(root, 'catalog', 'supplement.json')]) {
    if (!fs.existsSync(file)) continue;
    try {
      const data = JSON.parse(fs.readFileSync(file, 'utf8'));
      const list = Array.isArray(data) ? data : (data.catalog || data.items || Object.values(data.records || data.sites || {}));
      for (const r of list || []) {
        for (const u of [r?.officialUrl, r?.url, r?.website?.url, r?.coreInfo?.website?.url]) {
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

function searchGithubCandidates(spawnSync) {
  const proc = spawnSync('gh', ['search', 'repos', '机场 导航 OR 机场 评测', '--limit', '10', '--json', 'fullName,url,description,homepageUrl'], {
    encoding: 'utf8',
    timeout: 20000,
    windowsHide: true
  });
  if (proc.error?.code === 'ENOENT') throw Error('gh was not found; install it or specify --file');
  if (proc.error?.code === 'ETIMEDOUT') throw Error('gh search timed out after 20 seconds');
  if (proc.error?.code === 'ENOBUFS') throw Error('gh search output exceeded its buffer limit');
  if (proc.error) throw Error('gh search process could not run');
  if (proc.signal) throw Error(`gh search was interrupted by ${proc.signal}`);
  if (proc.status !== 0) throw Error(`gh search failed (exit ${proc.status}); check gh authentication and connectivity`);
  let repos;
  try { repos = JSON.parse(proc.stdout); }
  catch { throw Error('gh search did not return valid JSON'); }
  if (!Array.isArray(repos) || repos.some((r) => !r || typeof r.fullName !== 'string' || !r.fullName ||
    [r.description, r.homepageUrl].some((field) => field != null && typeof field !== 'string'))) {
    throw Error('gh search returned an unexpected repository list');
  }
  const texts = repos.map((r) => [r.fullName, r.description, r.homepageUrl].filter(Boolean).join(' ')).join('\n');
  return extractCandidateLinks(texts).map((c) => ({...c, source: 'github_auto_discovery'}));
}

function parseDiscoveryArgs(args) {
  const options = {};
  const valueFlags = {'--file': 'inputFile', '--db': 'filename', '--interval-minutes': 'intervalMinutes'};
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (flag === '--dry-run' && !options.dryRun) { options.dryRun = true; continue; }
    if (!Object.hasOwn(valueFlags, flag) || Object.hasOwn(options, valueFlags[flag])) throw Error('unknown or repeated discovery option');
    const value = args[++i];
    if (!value?.trim() || value.startsWith('--')) throw Error(`${flag} requires a value`);
    options[valueFlags[flag]] = value;
  }
  if (options.intervalMinutes !== undefined) {
    const minutes = Number(options.intervalMinutes);
    if (!/^\d+$/.test(options.intervalMinutes) || minutes < 1 || minutes > 10080) throw Error('--interval-minutes must be a whole number from 1 to 10080');
    if (options.dryRun || !options.filename || options.filename === ':memory:') throw Error('--interval-minutes requires --db with an existing database file and cannot be combined with --dry-run');
    options.intervalMs = minutes * 60000;
  }
  options.dryRun ||= !options.filename;
  return options;
}

function runDiscovery(options, spawnSync) {
  const {dryRun, filename, inputFile, intervalMs} = options;
  if (intervalMs) {
    try { if (!fs.statSync(filename).isFile()) throw Error(); }
    catch { throw Error('scheduled discovery requires an existing --db file'); }
  }
  const existingHosts = loadExistingHostnames();
  let candidates;
  if (inputFile) {
    let content;
    try { content = fs.readFileSync(inputFile, 'utf8'); }
    catch (error) { throw Error(`could not read the discovery --file input (${error.code || 'read failed'})`); }
    candidates = discoverFromText(content, {existingHosts, source: 'file_auto_discovery'});
  } else {
    candidates = searchGithubCandidates(spawnSync).filter((c) => !existingHosts.has(c.hostname));
  }
  if (dryRun) return {dryRun: true, discoveredCount: candidates.length, candidates};
  const {createStore} = require('../deploy-service/store.cjs');
  let store;
  try { store = createStore({filename}); }
  catch (error) { throw Error(`could not open the discovery --db store (${error.code || 'open failed'})`); }
  try { return ingestCandidates(store, candidates); }
  finally { store.close(); }
}

function runDiscoveryCli(args, {
  log = console.log, report = console.error, onResult = () => {},
  spawnSync = cp.spawnSync, setTimer = setInterval
} = {}) {
  let options;
  try { options = parseDiscoveryArgs(args); }
  catch (error) {
    report(JSON.stringify({status: 'failed', error: error.message}));
    onResult(2);
    return;
  }
  const tick = () => {
    const context = options.intervalMs ? {attemptedAt: new Date().toISOString()} : {};
    let code = 0;
    try {
      const result = runDiscovery(options, spawnSync);
      const {total, insertedCount, duplicateCount, rejectedCount} = result;
      const summary = {...context, status: rejectedCount ? 'partial_failure' : 'completed', total, insertedCount, duplicateCount, rejectedCount};
      log(options.intervalMs ? JSON.stringify(summary) : JSON.stringify(result, null, 2));
      if (rejectedCount) {
        code = 1;
        report(JSON.stringify({...context, status: 'failed', error: 'candidate ingestion reported rejections', rejectedCount}));
      }
    } catch (error) {
      code = 1;
      report(JSON.stringify({...context, status: 'failed', error: error.message}));
    }
    onResult(code);
  };
  tick();
  if (options.intervalMs) return setTimer(tick, options.intervalMs);
}

if (require.main === module) {
  runDiscoveryCli(process.argv.slice(2), {onResult: (code) => { process.exitCode = code; }});
}

module.exports = {
  isIgnoredHost,
  normalizeCandidateUrl,
  extractCandidateLinks,
  loadExistingHostnames,
  discoverFromText,
  ingestCandidates,
  runDiscoveryCli
};
