'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {createThreeServiceApi} = require('../deploy-service/three-service-api.cjs');
const {createServer} = require('../deploy-service/server.cjs');
const {createStore} = require('../deploy-service/store.cjs');
const {openCatalogDb} = require('../deploy-service/catalog-db.cjs');
const {createWebServer} = require('../deploy-service/three-services/web.cjs');

const ADMIN_TOKEN = 'e2e-admin-auth-9f8e7d6c5b4a3210-strong-key';
const INTERNAL_TOKEN = 'e2e-worker-rpc-1a2b3c4d5e6f7890-strong-key';

test('end-to-end functional verification across all public, console, and assistance pages', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-all-pages-'));
  const dbFile = path.join(dir, 'airports.sqlite');

  const api = createThreeServiceApi({
    filename: dbFile,
    adminToken: ADMIN_TOKEN,
    internalToken: INTERNAL_TOKEN
  });
  await new Promise(resolve => api.server.listen(0, '127.0.0.1', resolve));
  const apiUrl = `http://127.0.0.1:${api.server.address().port}`;

  const web = createWebServer({upstream: apiUrl});
  await new Promise(resolve => web.listen(0, '127.0.0.1', resolve));
  const webUrl = `http://127.0.0.1:${web.address().port}`;

  t.after(async () => {
    await new Promise(resolve => web.close(resolve));
    await new Promise(resolve => api.server.close(resolve));
    fs.rmSync(dir, {recursive: true, force: true});
  });

  // 1. Public landing page & static assets
  for (const [route, expectedContentType, marker] of [
    ['/', 'text/html', 'id="plan-title"'],
    ['/index.html', 'text/html', 'id="theme-toggle"'],
    ['/index.css', 'text/css', ':root[data-theme="dark"]'],
    ['/index.js', 'text/javascript', 'offer-actions'],
    ['/plan-conditions.js', 'text/javascript', 'function'],
    ['/console', 'text/html', 'id="batch-approve-proposals"'],
    ['/console.css', 'text/css', '.console-nav'],
    ['/console.js', 'text/javascript', '/api/admin/review/batch']
  ]) {
    const res = await fetch(webUrl + route);
    assert.equal(res.status, 200, `Expected 200 for ${route}`);
    assert.ok(res.headers.get('content-type').includes(expectedContentType), `Content-Type mismatch on ${route}`);
    assert.ok(res.headers.get('content-security-policy'), `Missing CSP on ${route}`);
    const body = await res.text();
    assert.ok(body.includes(marker), `Expected marker "${marker}" in ${route}`);
  }

  // 2. Public directory & plan search APIs (home, catalog, detail, stats, changes)
  const statsRes = await fetch(webUrl + '/api/stats');
  assert.equal(statsRes.status, 200);
  const stats = await statsRes.json();
  assert.ok(stats && typeof stats === 'object' && Object.keys(stats).length > 0);

  const searchRes = await fetch(webUrl + '/api/search?view=plans&currency=CNY&page=1');
  assert.equal(searchRes.status, 200);
  const searchData = await searchRes.json();
  assert.ok(Array.isArray(searchData.items));

  const filteredSearch = await fetch(webUrl + '/api/search?view=plans&currency=CNY&minQuotaGB=50&payment=%E6%94%AF%E4%BB%98%E5%AE%9D');
  assert.equal(filteredSearch.status, 200);

  const catalogRes = await fetch(webUrl + '/api/catalog?view=card&scope=primary&page=1');
  assert.equal(catalogRes.status, 200);
  const catalogData = await catalogRes.json();
  assert.ok(catalogData.items.length > 0);

  const firstId = catalogData.items[0].id;
  const detailRes = await fetch(webUrl + '/api/airports/' + firstId);
  assert.equal(detailRes.status, 200);
  const detailData = await detailRes.json();
  assert.equal(detailData.item?.id ?? detailData.id, firstId);

  const changesRes = await fetch(webUrl + '/api/changes?page=1&limit=10');
  assert.equal(changesRes.status, 200);
  const changesData = await changesRes.json();
  assert.equal(changesData.page, 1);
  assert.equal(changesData.limit, 10);

  // 3. Admin authentication boundary (unauthenticated -> 401, wrong token -> 401, valid token -> 200)
  for (const adminRoute of [
    '/api/admin/status?view=summary',
    '/api/admin/collectors',
    '/api/admin/collectors/completeness',
    '/api/admin/jobs?page=1',
    '/api/admin/proposals?page=1',
    '/api/admin/referrals',
    '/api/admin/assistance-page',
    '/api/admin/assistance-script',
    '/api/admin/assistance/A016'
  ]) {
    assert.equal((await fetch(webUrl + adminRoute)).status, 401, `Unauthenticated ${adminRoute} must be 401`);
    assert.equal(
      (await fetch(webUrl + adminRoute, {headers: {Authorization: 'Bearer ' + INTERNAL_TOKEN}})).status,
      401,
      `Internal token must not access admin route ${adminRoute}`
    );
    const authed = await fetch(webUrl + adminRoute, {headers: {Authorization: 'Bearer ' + ADMIN_TOKEN}});
    assert.equal(authed.status, 200, `Authenticated ${adminRoute} must be 200`);
  }

  // Verify assistance page HTML & referral coverage structure
  const assistHtml = await (await fetch(webUrl + '/api/admin/assistance-page', {headers: {Authorization: 'Bearer ' + ADMIN_TOKEN}})).text();
  for (const id of ['id="start"', 'id="snapshot"', 'id="resume"', 'id="cancel"', 'id="coordinates"']) {
    assert.ok(assistHtml.includes(id), `Missing ${id} in assistance.html`);
  }

  const refData = await (await fetch(webUrl + '/api/admin/referrals', {headers: {Authorization: 'Bearer ' + ADMIN_TOKEN}})).json();
  assert.ok(Array.isArray(refData.items));
  assert.equal(typeof refData.coverage.totalSites, 'number');
});
