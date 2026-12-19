'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {HostRateLimiter} = require('../lib/base-site-collector.cjs');
const {loadConfiguredCollectors} = require('../lib/site-collectors-factory.cjs');
const {auditDatabase} = require('./audit-catalog-gaps.cjs');

const ROOT = path.resolve(__dirname, '..');

const LOCAL_BROWSER_CANDIDATES = [
  process.env.PLAYWRIGHT_EXECUTABLE_PATH,
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/usr/bin/google-chrome'
].filter(Boolean);

async function tryLaunchBrowser(mode = 'auto') {
  if (mode === 'off') return {browser: null, reason: 'disabled_by_flag'};
  const candidates = [
    path.join(ROOT, 'deploy-service/node_modules/playwright'),
    'playwright'
  ];
  for (const modPath of candidates) {
    let pw;
    try { pw = require(modPath); } catch { continue; }
    if (!pw?.chromium?.launch) continue;
    try {
      const browser = await pw.chromium.launch({headless: true, timeout: 20000});
      return {browser, reason: 'playwright_chromium_ready'};
    } catch (defaultErr) {
      for (const exe of LOCAL_BROWSER_CANDIDATES) {
        if (!fs.existsSync(exe)) continue;
        try {
          const browser = await pw.chromium.launch({headless: true, executablePath: exe, timeout: 20000});
          return {browser, reason: `playwright_local_browser:${path.basename(exe)}`};
        } catch {}
      }
      if (mode === 'on') throw defaultErr;
    }
  }
  if (mode === 'on') throw new Error('playwright_not_installed: run `npm --prefix deploy-service ci && npm --prefix deploy-service exec -- playwright install chromium`');
  return {browser: null, reason: 'playwright_not_installed_http_and_guest_api_only'};
}

async function runWithConcurrency(items, concurrency, worker) {
  const results = new Array(items.length);
  let cursor = 0;
  async function next() {
    while (cursor < items.length) {
      const idx = cursor++;
      results[idx] = await worker(items[idx], idx);
    }
  }
  await Promise.all(Array.from({length: Math.min(concurrency, items.length)}, next));
  return results;
}

async function runSiteCollectors({
  root = ROOT,
  siteIds = null,
  missingOnly = true,
  limit = 100,
  concurrency = 6,
  browserMode = 'auto',
  jobBudgetMs = 30000,
  outFile = null
} = {}) {
  const audit = auditDatabase({root});
  const gapById = new Map(audit.gaps.map((g) => [g.id, g]));
  const {browser, reason: browserStatus} = await tryLaunchBrowser(browserMode);
  const rateLimiter = new HostRateLimiter({minIntervalMs: 900});

  try {
    let collectors = loadConfiguredCollectors({
      root,
      enabledOnly: true,
      browser,
      rateLimiter,
      sessionDir: path.join(root, 'deploy-service/data/standalone-sessions')
    });

    if (Array.isArray(siteIds) && siteIds.length) {
      const wanted = new Set(siteIds);
      collectors = collectors.filter((c) => wanted.has(c.siteId));
    } else if (missingOnly) {
      collectors = collectors.filter((c) => gapById.has(c.siteId));
    }

    collectors = collectors.slice(0, limit);

    const results = await runWithConcurrency(collectors, concurrency, async (collector) => {
      const gap = gapById.get(collector.siteId);
      const missingFields = gap ? [...new Set([...(gap.missing || []), ...(gap.secondaryMissing || [])])] : null;
      return collector.collect({missingFields, jobBudgetMs});
    });

    const byClassification = {};
    const byStrategy = {};
    for (const r of results) {
      byClassification[r.classification] = (byClassification[r.classification] || 0) + 1;
      for (const s of r.strategyUsed || []) byStrategy[s] = (byStrategy[s] || 0) + 1;
    }

    const report = {
      executedAt: new Date().toISOString(),
      snapshotId: audit.snapshotId,
      browserStatus,
      summary: {
        configuredActive: collectors.length,
        observed: results.filter((r) => r.status === 'observed').length,
        matchedRecords: results.filter((r) => r.matchedFields.length > 0).length,
        totalHints: results.reduce((sum, r) => sum + r.hintCount, 0),
        blocked: results.filter((r) => r.status === 'blocked').length,
        totalRetries: results.reduce((sum, r) => sum + (r.metrics?.retries || 0), 0),
        byClassification,
        byStrategy
      },
      results
    };

    if (outFile) {
      const target = path.resolve(root, outFile);
      fs.mkdirSync(path.dirname(target), {recursive: true});
      fs.writeFileSync(target, JSON.stringify(report, null, 2) + '\n');
    }
    return report;
  } finally {
    if (browser) await browser.close().catch(() => {});
  }
}

async function main(argv = process.argv.slice(2)) {
  const siteArg = argv.find((a) => a.startsWith('--site='));
  const siteIds = siteArg ? siteArg.split('=')[1].split(',').map((s) => s.trim()).filter(Boolean) : null;
  const missingOnly = !argv.includes('--all');
  const limitArg = argv.find((a) => a.startsWith('--limit='));
  const limit = limitArg ? Math.max(1, Math.min(300, Number(limitArg.split('=')[1]) || 100)) : 100;
  const concArg = argv.find((a) => a.startsWith('--concurrency='));
  const concurrency = concArg ? Math.max(1, Math.min(10, Number(concArg.split('=')[1]) || 6)) : 6;
  const budgetArg = argv.find((a) => a.startsWith('--budget='));
  const jobBudgetMs = budgetArg ? Math.max(5000, Math.min(60000, Number(budgetArg.split('=')[1]) || 30000)) : 30000;
  const browserArg = argv.find((a) => a.startsWith('--browser='));
  const browserMode = browserArg ? browserArg.split('=')[1] : 'auto';
  const outArg = argv.find((a) => a.startsWith('--out='));
  const outFile = outArg ? outArg.split('=')[1] : null;

  const report = await runSiteCollectors({siteIds, missingOnly, limit, concurrency, browserMode, jobBudgetMs, outFile});
  console.log(JSON.stringify({
    executedAt: report.executedAt,
    snapshotId: report.snapshotId,
    browserStatus: report.browserStatus,
    summary: report.summary,
    matched: report.results
      .filter((r) => r.matchedFields.length > 0)
      .map((r) => ({
        siteId: r.siteId,
        name: r.name,
        collectorClass: r.collectorClass,
        strategyUsed: r.strategyUsed,
        matchedFields: r.matchedFields,
        hintCount: r.hintCount,
        sampleQuotes: r.hints.slice(0, 2).map((h) => ({field: h.field, quote: h.quote.slice(0, 120)}))
      }))
  }, null, 2));
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err?.message || err);
    process.exitCode = 1;
  });
}

module.exports = {runSiteCollectors, tryLaunchBrowser};
