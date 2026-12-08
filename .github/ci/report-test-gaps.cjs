'use strict';
// Consume Node's TAP report, not the presence of fixtures alone. A missing
// historical input leaves a real SKIP in Node's totals and in the job summary.
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '../..');
const work = (...files) => files.map(file => `work/performance-20261111-${file}`);

// Older tests predate historicalCaptureOptions and emit a description instead
// of paths. Keep their prerequisites visible too; do not read archive contents.
function legacyInputs(reason) {
  switch (reason) {
    case 'Original minified FlyV client capture unavailable':
      return ['tests/fixtures/A178-reviewed-client-20261121.js.gz'];
    case 'Retained actual original is unavailable':
      return work('eighth/live/duyao-main-index.json', 'eighth/live/main-brand-dom-associations.json');
    case 'Retained policy originals not packaged in this checkout':
      return require('../../tests/fixtures/operator-policy-retained-cases.json').map(row => row.ref.file);
    case 'Optional retained ninth-round entries unavailable':
      return work('ninth/policy-entries.json');
    case 'Retained project originals unavailable': {
      const prefix = 'catalog/refresh/2026-10-26/';
      return [
        ...['issue237', 'comment6433472561', 'issue200', 'comment6389084366', 'comment6401337816']
          .map(id => `core-auth-batch93/raw/github-${id}-rest.json`),
        'core-auth-batch378/raw/core-public-1yunti-b378-issue343-scoped-experiences-935dfa787c19.json',
        'core-auth-batch379/raw/core-public-sanfen-b379-issue344-refund-claim-ef97767c4132.json',
      ].map(file => prefix + file);
    }
    case 'Actual fifth-round retained artifacts are unavailable in this checkout':
      return work('fifth/independent-linkcube-early-visual.json', 'fifth/live/linkcube-early.png');
    case 'Sixth-round retained actual DOM snapshots are unavailable':
      return ['sdm', 'yy'].flatMap(slug => work(`sixth/live/jcnotes-${slug}-snapshot.json`, `sixth/live/jcnotes-${slug}.json`));
    case 'Actual seventh-round Renzhe snapshot is unavailable':
      return work('seventh/live/jcnotes-renzhe-snapshot.json');
    case 'Frozen seventh-round SS-ID candidate is unavailable':
      return work('seventh/ssid-reuse-candidate.json');
    case 'Actual fifth-round manifest is not retained in this checkout':
      return work('fifth/reference-manifest.json');
    case 'Optional retained ninth-round manifest unavailable':
      return work('ninth/reference-manifest.json');
    case 'Retained DOM baselines not packaged':
      return require('../../collection/url-collectors/reviewed-feedback-parsers.cjs').profiles.map(row => row.baseline.sourceRef.file);
    case 'Root capture unavailable':
      return work('tenth/live/bywave-video-review.json');
    case 'Root retained identity proof unavailable':
    case 'Root retained review unavailable':
      return [...work('tenth/live/bywave-video-review.json', 'tenth/live/bitz-video-review.json'),
        ...require('../../collection/url-collectors/vpsknow-additional-video-profiles.json')
          .profiles.flatMap(row => row.identityProofs.map(proof => proof.file))];
    case 'Actual retained two-representation source files unavailable':
      return ['work/performance-20261112-eleventh/live/kexinyun-review.json', 'work/performance-20261112-eleventh/live/shared-reader-A175.json'];
    case 'Retained original/audit unavailable':
      return work('ninth/video-source-audit.json');
    case 'Root fresh capture unavailable':
      return work('ninth/video-source-audit.json', 'ninth/live/tag-video-report.json');
    default:
      return [];
  }
}

// deploy-financial-card.test.cjs exercises these cases with constructed
// fixtures when the originals are absent. Its passes are not archive replays.
const financialReplayInputs = [
  'financial-gaps-20261104-v8/eggtart_channel_historical_refund.json',
  'unread-official-financial-20261104-v7/viewturbo_private_email_payment_options.json',
  'youtu-kuromis-20261104-v5/review/review-candidates.json',
  'kuromis-confirmed-login-20261104-v6/review-A022/review-candidates.json',
  'pricing-auth-20261110-v24/A027-tos.json',
  'fnf-pricing-20261110-v26/capture-1.json',
].map(file => 'work/collection-runs/' + file);
const missing = file => !fs.existsSync(path.join(root, file));
const capturePrefix = 'Historical capture unavailable: ';
function summarize(tap) {
  const counts = Object.fromEntries([...tap.matchAll(/^# (tests|pass|fail|cancelled|skipped|todo) (\d+)\r?$/gm)]
    .map(([, name, value]) => [name, Number(value)]));
  if (Object.keys(counts).length !== 6) throw new Error('Node did not produce a complete TAP summary');
  const gaps = [...tap.matchAll(/^\s*(?:not )?ok \d+ - (.*?) # (SKIP|TODO)(?: (.*?))?\r?$/gm)]
    .map(([, name, kind, reason = '']) => ({name, kind, reason}));
  const files = [...new Set(gaps.flatMap(({reason}) => reason.startsWith(capturePrefix)
    ? reason.slice(capturePrefix.length).split(', ')
    : legacyInputs(reason).filter(missing)))].sort();
  return {counts, gaps, files, fallbackFiles: financialReplayInputs.filter(missing).sort()};
}

const escapeMarkdown = text => text.replace(/[&<>]/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;'}[c]))
  .replace(/[\\`*_\[\]]/g, '\\$&');

if (require.main === module) {
  const [, , filename, mode] = process.argv;
  if (!filename) {
    console.error('Usage: node .github/ci/report-test-gaps.cjs <tap-file|-> [--require-browser-coverage]');
    process.exit(2);
  }
  const {counts, gaps, files, fallbackFiles} = summarize(fs.readFileSync(filename === '-' ? 0 : filename, 'utf8'));
  if (mode === '--require-browser-coverage') {
    if (!counts.tests || counts.tests !== counts.pass || gaps.length) throw new Error('Chromium browser regressions must run and pass without skips');
  } else {
    console.log('## Full regression coverage\n');
    console.log(`Tests: **${counts.tests}** — ${counts.pass} passed, ${counts.fail} failed, ` +
      `${counts.cancelled} cancelled, **${counts.skipped} skipped**, ${counts.todo} todo. Skips and todos are not passes.\n`);
    const printPaths = paths => console.log(paths.map(file => `- \`${file.replace(/`/g, '\\`')}\``).join('\n') + '\n');
    const missingPaths = new Set([...files, ...fallbackFiles]).size;
    if (missingPaths) console.log(`**${missingPaths} unique missing historical paths** across the two categories below. A path can appear in both categories.\n`);
    console.log(`### Missing historical inputs for skipped tests (identified paths: ${files.length})\n`);
    if (files.length) {
      console.log('Missing manifests are listed by path; files referenced only by those manifests cannot be enumerated from this checkout.\n');
      printPaths(files);
    } else console.log('No unavailable historical files were identified in the skip reasons.\n');
    if (fallbackFiles.length) {
      console.log(`### Missing originals covered only by synthetic fixtures (${fallbackFiles.length} paths)\n`);
      console.log('The financial-card tests exercise rendering, but do not replay these originals.\n');
      printPaths(fallbackFiles);
    }
    if (gaps.length) {
      console.log('<details><summary>All skipped and todo test cases</summary>\n');
      for (const {name, kind, reason} of gaps) console.log(`- **${kind}** ${escapeMarkdown(name)}${reason ? ': ' + escapeMarkdown(reason) : ''}`);
      console.log('\n</details>');
    }
    if (process.env.GITHUB_ACTIONS && (counts.skipped || counts.todo || fallbackFiles.length)) {
      console.error(`::warning title=Incomplete regression coverage::${counts.skipped} skipped tests, ${counts.todo} todo tests, ${missingPaths} missing historical inputs. See the job summary.`);
    }
  }
}

module.exports = {summarize};
