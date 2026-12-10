'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  extractCandidatesFromText,
  probeAirportPanel,
  discoverNewAirports
} = require('../deploy-service/candidate-discovery.cjs');
const {createStore} = require('../deploy-service/store.cjs');

function makeRes(body, {status = 200, url = 'https://example.test/'} = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    url,
    async text() { return typeof body === 'string' ? body : JSON.stringify(body); }
  };
}

test('extractCandidatesFromText filters ignored hosts, strips referrals, and extracts labels', () => {
  const sample = `
    - [Github](https://github.com/user/repo)
    - [AlphaCloud](https://alpha.demojet.net/#/register?code=ABC123)
    - [BetaVPN](https://beta.demojet.org/auth/register?aff=999)
    - <a href="https://jichang.gg/review">Review</a>
  `;
  const list = extractCandidatesFromText(sample, 'unit_test');
  assert.equal(list.length, 2);
  assert.equal(list[0].url, 'https://alpha.demojet.net');
  assert.equal(list[0].name, 'AlphaCloud');
  assert.equal(list[1].url, 'https://beta.demojet.org');
});

test('probeAirportPanel verifies V2Board/SSPanel and rejects blogs/parked pages', async () => {
  const fakeFetch = async (url) => {
    if (url === 'https://v2.example.net/api/v1/guest/comm/config') {
      return makeRes({data: {is_email_verify: 1, app_name: 'V2Jet', currency: 'CNY'}}, {url});
    }
    if (url === 'https://ss.example.net/api/v1/guest/comm/config') return makeRes('not found', {status: 404, url});
    if (url === 'https://ss.example.net') {
      return makeRes('<html><title>SSJet - 高速专线</title><body><a href="/auth/register">注册</a> sspanel clash 节点订阅</body></html>', {url});
    }
    if (url === 'https://blog.example.net/api/v1/guest/comm/config') return makeRes('404', {status: 404, url});
    if (url === 'https://blog.example.net') {
      return makeRes('<html><title>My WordPress Blog</title><body>wp-content clash review</body></html>', {url});
    }
    return makeRes('', {status: 404, url});
  };

  const r1 = await probeAirportPanel(fakeFetch, {name: 'v2.example.net', url: 'https://v2.example.net', discoveredFrom: 'test'});
  assert.equal(r1.verified, true);
  assert.equal(r1.panelType, 'v2board_xboard');
  assert.equal(r1.name, 'V2Jet');

  const r2 = await probeAirportPanel(fakeFetch, {name: 'ss.example.net', url: 'https://ss.example.net', discoveredFrom: 'test'});
  assert.equal(r2.verified, true);
  assert.equal(r2.panelType, 'sspanel');
  assert.equal(r2.name, 'SSJet');

  const r3 = await probeAirportPanel(fakeFetch, {name: 'blog.example.net', url: 'https://blog.example.net', discoveredFrom: 'test'});
  assert.equal(r3.verified, false);
  assert.equal(r3.reason, 'parked_or_blog');
});

test('discoverNewAirports + store discovery run lifecycle deduplicates and ingests verified candidates', async () => {
  const fakeFetch = async (url) => {
    if (url.startsWith('https://api.github.com/search/repositories')) {
      return makeRes({
        items: [{full_name: 'demo/airport-list', default_branch: 'main', description: 'https://known.example.com', homepage: ''}]
      }, {url});
    }
    if (url === 'https://raw.githubusercontent.com/demo/airport-list/main/README.md') {
      return makeRes('[NewJet](https://newjet.example.io/#/register?code=123)\n[Known](https://known.example.com)', {url});
    }
    if (url === 'https://newjet.example.io/api/v1/guest/comm/config') {
      return makeRes({data: {is_invite_force: 0, app_name: 'NewJet Cloud'}}, {url});
    }
    return makeRes('', {status: 404, url});
  };

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cand-disc-'));
  const store = createStore({filename: path.join(dir, 'test.sqlite')});
  try {
    const enq = store.enqueueCandidateDiscovery({requestedBy: 'tester'});
    assert.equal(enq.alreadyActive, false);
    assert.equal(enq.run.status, 'queued');

    const enq2 = store.enqueueCandidateDiscovery({requestedBy: 'tester'});
    assert.equal(enq2.alreadyActive, true);
    assert.equal(enq2.run.id, enq.run.id);

    const claimed = store.claimCandidateDiscovery();
    assert.equal(claimed.runId, enq.run.id);

    const res = await discoverNewAirports({
      fetchImpl: fakeFetch,
      existingHosts: ['known.example.com'],
      githubQueries: ['机场'],
      publicSources: []
    });
    assert.equal(res.verifiedCount, 1);
    assert.equal(res.candidates[0].name, 'NewJet Cloud');

    const done = store.completeCandidateDiscovery({
      runId: claimed.runId,
      status: 'completed',
      candidates: res.candidates,
      summary: {scannedSources: res.scannedSources, probedHosts: res.probedHosts, verifiedCount: res.verifiedCount}
    });
    assert.equal(done.status, 'completed');
    assert.equal(done.summary.insertedCount, 1);
    assert.deepEqual(done.summary.insertedNames, ['NewJet Cloud']);

    const list = store.listCandidates({status: 'pending'});
    assert.equal(list.items.length, 1);
    assert.equal(list.items[0].name, 'NewJet Cloud');
    assert.equal(list.items[0].url, 'https://newjet.example.io/');
  } finally {
    store.close();
    fs.rmSync(dir, {recursive: true, force: true});
  }
});
