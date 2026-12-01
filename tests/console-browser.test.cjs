'use strict';
const {test, before, after} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {chromium} = require('../deploy-service/node_modules/playwright');
const {createServer} = require('../deploy-service/server.cjs');
const {createWebServer} = require('../deploy-service/three-services/web.cjs');
const {createStore} = require('../deploy-service/store.cjs');
const {openControlStore} = require('../deploy-service/control-store.cjs');
const {openCatalogDb} = require('../deploy-service/catalog-db.cjs');

const token = 'console-browser-fixture-token-not-a-real-secret';
const reviewer = '浏览器复核员';
const listen = server => new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`)));
const close = server => new Promise(resolve => server.close(resolve));
let browser;
before(async () => { browser = await chromium.launch({headless: true}); });
after(async () => { await browser?.close(); });

async function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-browser-'));
  const filename = path.join(dir, 'fixture.sqlite');
  const store = createStore({filename}), control = openControlStore({filename, store});
  const catalog = openCatalogDb({filename, store});
  const profiles = ['A001', 'A002'].map((recordId, i) => {
    const domain = `collector${i + 1}.example.org`;
    return {recordId, name: `Fixture ${i + 1}`, entryUrl: `https://${domain}/`, allowedHosts: [domain], enabled: true, maxPages: 2, refreshIntervalMs: 86400000, fields: ['compatibility']};
  });
  store.seedSites(profiles);
  control.initializeProfiles(profiles);
  catalog.importRecords({records: profiles.map(p => ({id: p.recordId, name: p.name, category: 'airport', primary: true, fields: {}, coreInfo: {website: {url: p.entryUrl}, compatibility: {summary: 'Fixture published baseline'}}}))});
  let failPublication = true;
  const api = createServer({store, controlStore: control, catalogDb: catalog, adminToken: token, syncPublication: () => {
    if (failPublication) throw new Error('simulated publisher failure');
    return {status: 'unchanged'};
  }});
  const web = createWebServer({upstream: await listen(api), gatewayOptions: {}});
  const origin = await listen(web), page = await browser.newPage();
  page.setDefaultTimeout(7000);
  t.after(async () => {
    await page.close();
    await close(web); await close(api);
    catalog.close(); control.close(); store.close();
    fs.rmSync(dir, {recursive: true, force: true});
  });
  const navigate = () => page.goto(origin + '/console');
  const login = async () => {
    await page.locator('#token').fill(token);
    await page.locator('#reviewer').fill(reviewer);
    await page.locator('#login').click();
    await page.locator('#collector-detail').waitFor({state: 'visible'});
    await page.waitForFunction(() => !document.querySelector('#disconnect').disabled);
  };
  const refresh = async () => {
    await Promise.all([page.waitForResponse(r => r.url().endsWith('/api/admin/collection/status?page=1&checkpointPage=1') && r.ok()), page.locator('#refresh').click()]);
    await page.getByText('状态已更新。配置草稿保留；任务进度以实际运行记录为准。').waitFor();
  };
  return {page, origin, navigate, login, refresh, store, control, allowPublication: () => { failPublication = false; }};
}

async function waitText(page, selector, text) {
  await page.waitForFunction(({selector, text}) => document.querySelector(selector)?.textContent.includes(text), {selector, text});
}

test('A06 candidate paging recovers from an empty last page; draft discard requires an explicit choice', async t => {
  const {page, store, navigate, login} = await setup(t);
  for (let i = 0; i < 51; i++) store.submitCandidate({name: 'Candidate ' + i, url: `https://submission-${i}.example.org/`, note: 'private submission note'});
  await navigate(); await login();
  await page.locator('#candidate-panel summary').click();
  await page.locator('#candidate-list-btn').click();
  await page.waitForFunction(() => document.querySelectorAll('#candidate-results article').length === 50);
  assert.equal(await page.locator('#candidates-previous').isDisabled(), true);
  await page.locator('#candidates-next').click();
  await waitText(page, '#candidates-page', '第 2 页');
  assert.equal(await page.locator('#candidate-results article').count(), 1);
  assert.equal(await page.locator('#candidates-next').isDisabled(), true);
  await page.getByRole('button', {name: '忽略拒绝'}).click();
  await waitText(page, '#candidates-page', '第 1 页');
  assert.equal(await page.locator('#candidate-results article').count(), 50);
  assert.equal(await page.locator('#candidates-next').isDisabled(), true);

  const entry = page.locator('#config-entry'), reset = page.locator('#reset-config');
  await entry.fill('https://collector1.example.org/unsaved');
  await reset.click();
  const dialog = page.getByRole('dialog', {name: '丢弃未保存的配置？'});
  await dialog.waitFor();
  assert.equal(await page.evaluate(() => document.activeElement?.textContent), '保留草稿');
  await page.keyboard.press('Escape');
  await dialog.waitFor({state: 'hidden'});
  assert.match(await entry.inputValue(), /unsaved/);
  assert.equal(await page.evaluate(() => document.activeElement.id), 'reset-config');
  await reset.click(); await dialog.getByRole('button', {name: '丢弃并继续'}).click();
  await page.waitForFunction(() => document.querySelector('#config-entry').value === 'https://collector1.example.org/');
  await entry.fill('https://collector1.example.org/unsaved-again');
  await page.getByRole('button', {name: /Fixture 2/}).click();
  await dialog.getByRole('button', {name: '保留草稿'}).click();
  assert.match(await entry.inputValue(), /unsaved-again/);
  await page.getByRole('button', {name: /Fixture 2/}).click();
  await dialog.getByRole('button', {name: '丢弃并继续'}).click();
  await waitText(page, '#collector-name', 'Fixture 2');
  assert.equal(await entry.inputValue(), 'https://collector2.example.org/');
});

test('A08 cookie sign-in survives reload; logout clears private DOM and fences delayed candidate responses', async t => {
  const {page, store, origin, navigate, login} = await setup(t);
  store.submitCandidate({name: 'Private candidate', url: 'https://candidate.example.org/', note: 'private submission note'});
  const apiRequests = [];
  page.on('request', req => { if (req.url().includes('/api/admin/')) apiRequests.push(req); });
  await navigate();
  assert.equal(await page.locator('#workspace').isHidden(), true);
  assert.equal((await page.request.get(origin + '/api/admin/collectors')).status(), 401);
  await page.locator('#token').fill('incorrect-token');
  await page.locator('#reviewer').fill(reviewer);
  await page.locator('#login').click();
  await waitText(page, '#admin-status', '登录失败');
  assert.equal(await page.locator('#token').inputValue(), '');
  await login();
  assert.equal(await page.locator('#token').inputValue(), '');
  assert.ok((await page.context().cookies(origin + '/api/admin/')).some(cookie => cookie.httpOnly && cookie.sameSite === 'Strict'));
  assert.deepEqual(await page.evaluate(() => [document.cookie, localStorage.length, sessionStorage.length]), ['', 0, 0]);
  assert.ok(apiRequests.every(req => !req.headers().authorization));
  assert.equal((await page.request.post(origin + '/api/admin/auth/logout', {headers: {origin: 'https://unrelated.example.org'}, data: {}})).status(), 403);
  assert.equal((await page.request.get(origin + '/api/admin/auth/session')).status(), 200);
  await page.reload();
  await waitText(page, '#session-reviewer', reviewer);
  await page.locator('#candidate-panel summary').click();
  await page.locator('#candidate-list-btn').click();
  await waitText(page, '#candidate-results', 'private submission note');
  await page.locator('#site-search').fill('private search');
  await page.locator('summary').filter({hasText: '自有推荐链接管理'}).click();
  await page.locator('#referral [name="url"]').fill('https://collector1.example.org/ref?private=yes');
  await page.locator('#config-entry').fill('https://collector1.example.org/unsaved');
  let release, reached;
  const held = new Promise(resolve => { release = resolve; }), routed = new Promise(resolve => { reached = resolve; });
  await page.route('**/api/admin/candidates?**', async route => {
    const response = await route.fetch(); reached(); await held;
    await route.fulfill({response});
  });
  await page.locator('#candidate-list-btn').click(); await routed;
  await page.locator('#disconnect').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', {name: '丢弃并继续'}).click();
  await waitText(page, '#admin-status', '已退出');
  const staleResponse = page.waitForResponse(r => r.url().includes('/api/admin/candidates?'));
  release(); await staleResponse;
  assert.equal((await page.request.get(origin + '/api/admin/auth/session')).status(), 401);
  assert.equal(await page.locator('#workspace').isHidden(), true);
  for (const id of ['session-reviewer', 'candidate-results', 'referral-results', 'jobs', 'database', 'events', 'proposals']) assert.equal(await page.locator('#' + id).textContent(), '');
  for (const selector of ['#reviewer', '#site-search', '#config-entry', '#config-advanced', '#referral [name="url"]']) assert.equal(await page.locator(selector).inputValue(), '');
  assert.equal(await page.locator('#candidates-page').textContent(), '第 1 页');
  assert.equal(await page.locator('a[href="/public-directory"]').count(), 3);
});

test('A08 an unauthorized management refresh also clears the active console', async t => {
  const {page, origin, navigate, login} = await setup(t);
  await navigate(); await login();
  assert.equal((await page.request.post(origin + '/api/admin/auth/logout', {headers: {origin}, data: {}})).status(), 200);
  await page.locator('#refresh').click();
  await waitText(page, '#request-errors', '登录会话已失效');
  assert.equal(await page.locator('#workspace').isHidden(), true);
  assert.equal(await page.locator('#events').textContent(), '');
  assert.equal(await page.locator('#collector-list').textContent(), '');
});

test('A10 browser batch receipt lists saved and failed proposals separately from failed publication', async t => {
  const {page, origin, navigate, login, store, allowPublication} = await setup(t);
  const evidence = store.saveEvidence({siteId: 'A001', body: 'Synthetic fixture', url: 'https://collector1.example.org/', observedAt: new Date().toISOString()});
  const proposals = ['Proposed A', 'Proposed B'].map(summary => store.createProposal({siteId: 'A001', expectedRevision: 0, evidenceIds: [evidence.id], patch: {compatibility: {summary}}}));
  await navigate(); await login();
  const batch = page.locator('#batch-approve-proposals');
  assert.equal(await batch.isDisabled(), true);
  for (const proposal of proposals) {
    const card = page.locator('#proposals article').filter({hasText: proposal.id});
    await card.getByRole('button', {name: '查看旧值与新值'}).click();
    await card.getByText('Fixture published baseline', {exact: false}).first().waitFor();
  }
  const receipt = page.waitForResponse(r => r.url() === origin + '/api/admin/review/batch');
  await batch.click();
  const response = await receipt, data = await response.json();
  assert.equal(response.status(), 200);
  const saved = data.results.find(r => r.ok), failed = data.results.find(r => !r.ok);
  assert.ok(saved && failed);
  const panel = page.getByRole('region', {name: '批量复核结果'});
  await panel.getByText('已保存 1 条（批准 1 条，拒绝 0 条），失败 1 条。', {exact: false}).waitFor();
  assert.match(await panel.innerText(), new RegExp(`${saved.id}：复核已保存`));
  assert.ok((await panel.innerText()).includes(`${failed.id}：复核失败 · ${failed.error}`));
  assert.match(await panel.innerText(), /复核已保存但未发布/);
  assert.match(await page.locator('#request-errors').innerText(), /未发布/);
  allowPublication();
  await page.locator('#sync').click();
  await waitText(page, '#admin-status', '现存资料同步已完成');
  assert.equal(await page.locator('#request-errors').isHidden(), true);
  assert.equal(await panel.isVisible(), true);
});

test('B01 runtime distinguishes paused, mismatch, unknown, and site-scoped workers', async t => {
  const {page, store, control, navigate, login, refresh} = await setup(t);
  await navigate(); await login();
  const runtime = '.runtime-card';
  await waitText(page, runtime, '已暂停');
  control.setControl({engineEnabled: true, executionMode: 'standalone'});
  store.setServiceHeartbeat('iab_runner', {status: 'connected', details: {runnerName: 'fixture-iab'}});
  await refresh();
  await waitText(page, runtime, '执行端模式不匹配');
  store.setServiceHeartbeat('standalone_collector', {status: 'connected', details: {runnerName: 'fixture-standalone'}});
  await refresh();
  await waitText(page, runtime, '范围未知');
  store.setServiceHeartbeat('standalone_collector', {status: 'connected', details: {runnerName: 'fixture-standalone', siteId: 'A001'}});
  await refresh();
  const text = await page.locator(runtime).innerText();
  assert.match(text, /standalone.*仅限 A001/s);
  assert.match(text, /不会消费整个队列/);
});
