'use strict';
const {test, before, after} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const {chromium} = require('../deploy-service/node_modules/playwright');
const {createServer} = require('../deploy-service/server.cjs');
const {openCatalogDb} = require('../deploy-service/catalog-db.cjs');

let browser, catalog, server, origin;
const observedAt = '2026-11-20T00:00:00Z';
const sourceIds = ['synthetic-source'];
const plan = (name, amount, billingPeriod) => ({name, amount, billingPeriod, currency: 'CNY', quota: '每月100GB', amountBasis: 'original_billing_period_total', observedAt, sourceIds});
const record = (id, name, plans, payment) => ({id, name, category: 'airport', primary: true, fields: {}, coreInfo: {website: {url: `https://${id.toLowerCase()}.invalid`}, pricing: {plans}, payment}});
const listen = (instance) => new Promise(resolve => instance.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${instance.address().port}`)));
const close = (instance) => new Promise(resolve => instance.close(resolve));

before(async () => {
  browser = await chromium.launch({headless: true});
  catalog = openCatalogDb({filename: ':memory:'});
  catalog.importRecords({records: [
    record('A001', 'Fixture Air', [plan('Monthly offer', 15, '月付'), plan('Annual offer', 120, '年付')], {status: 'observed', methods: ['Alipay', 'USDT（TRC20）'], sourceIds, observedAt}),
    record('A002', 'Prose Air', [plan('Monthly offer', 20, '月付')], {status: 'observed', methods: ['微信支付（不支持支付宝）'], summary: '不支持 USDT', sourceIds, observedAt}),
    record('A003', 'Unknown Air', [plan('Monthly offer', 25, '月付')], {status: 'not_confirmed', methods: ['支付宝', 'USDT'], sourceIds, observedAt}),
    record('A004', 'Unbacked Air', [plan('Monthly offer', 30, '月付')], {status: 'observed', methods: ['支付宝', 'USDT']})
  ]});
  server = createServer({catalogDb: catalog});
  origin = await listen(server);
});

after(async () => {
  await browser?.close();
  if (server) await close(server);
  catalog?.close();
});

async function newPage(t, options) {
  const page = await browser.newPage(options);
  page.setDefaultTimeout(6000);
  t.after(() => page.close());
  return page;
}

async function waitForFocus(page, selector) {
  await page.waitForFunction(s => document.activeElement?.matches(s), selector);
}

test('total and monthly winners differ, and comparison links keep the selected billing cycle', async (t) => {
  const page = await newPage(t);
  await page.goto(origin);
  const monthly = page.locator('.offer-row').filter({hasText: /Fixture Air.*Monthly offer/});
  const annual = page.locator('.offer-row').filter({hasText: /Fixture Air.*Annual offer/});
  await monthly.locator('.offer-toggle').click();
  await annual.locator('.offer-toggle').click();
  await page.locator('#open-plan-comparison').click();
  const dialog = page.getByRole('dialog', {name: '套餐对比'});
  const totalRow = dialog.getByRole('row').filter({has: page.getByRole('rowheader', {name: '套餐总价'})});
  const monthlyRow = dialog.getByRole('row').filter({has: page.getByRole('rowheader', {name: '月均费用'})});
  assert.match(await totalRow.getByRole('cell').nth(0).innerText(), /¥15.*最低总价/s);
  assert.doesNotMatch(await totalRow.getByRole('cell').nth(1).innerText(), /最低/);
  assert.doesNotMatch(await monthlyRow.getByRole('cell').nth(0).innerText(), /最低/);
  assert.match(await monthlyRow.getByRole('cell').nth(1).innerText(), /¥10.*最低月均/s);
  await dialog.getByRole('columnheader').filter({hasText: 'Annual offer'}).getByRole('link', {name: 'Fixture Air'}).press('Enter');
  await waitForFocus(page, '#detail-content h1');
  assert.equal(await page.getByLabel('计费周期').inputValue(), '年付');
  assert.match(await page.locator('.plan-table tbody').innerText(), /Annual offer/);
  assert.doesNotMatch(await page.locator('.plan-table tbody').innerText(), /Monthly offer/);
  await page.getByLabel('计费周期').selectOption('月付');
  await page.locator('#open-plan-comparison').click();
  await dialog.getByRole('link', {name: 'Fixture Air · Annual offer · 年付'}).press('Enter');
  await waitForFocus(page, '#detail-content h1');
  assert.equal(await dialog.isVisible(), false);
  assert.equal(await page.getByLabel('计费周期').inputValue(), '年付');
  await page.reload();
  await waitForFocus(page, '#detail-content h1');
  assert.equal(await page.getByLabel('计费周期').inputValue(), '年付');
});

test('payment filters require every named method in both public views', async (t) => {
  const page = await newPage(t);
  const paths = ['/api/search?view=plans', '/api/catalog?view=card'];
  for (const route of paths) {
    const ids = async (query) => {
      const response = await page.request.get(origin + route + '&' + new URLSearchParams({payment: query}));
      assert.equal(response.status(), 200);
      return [...new Set((await response.json()).items.map(item => item.id))];
    };
    assert.deepEqual(await ids('ＵＳＤＴ ／ 支付宝'), ['A001']);
    assert.deepEqual(await ids('微信'), ['A002']);
    assert.deepEqual(await ids('微信、USDT'), []);
    assert.deepEqual(await ids('支付'), []);
  }
  await page.goto(origin);
  const planPayment = page.locator('#plan-payment');
  assert.match(await planPayment.getAttribute('aria-describedby'), /plan-payment-hint/);
  assert.match(await page.locator('#plan-payment-hint').innerText(), /须全部有记录/);
  await planPayment.fill('USDT，支付宝');
  await Promise.all([
    page.waitForResponse(r => new URL(r.url()).searchParams.get('payment') === 'USDT，支付宝' && r.ok()),
    page.getByRole('button', {name: '查找套餐', exact: true}).click()
  ]);
  await page.waitForFunction(() => document.querySelectorAll('.offer-row').length === 2);
  assert.deepEqual(await page.locator('.offer-name').allTextContents(), ['Fixture Air', 'Fixture Air']);

  await page.locator('#catalog-nav').click();
  await page.locator('.service-card').first().waitFor();
  const catalogPayment = page.locator('#catalog-payment');
  assert.match(await catalogPayment.getAttribute('aria-describedby'), /catalog-payment-hint/);
  assert.match(await page.locator('#catalog-payment-hint').innerText(), /须全部有记录/);
  await catalogPayment.fill('支付宝；USDT');
  await Promise.all([
    page.waitForResponse(r => new URL(r.url()).searchParams.get('payment') === '支付宝；USDT' && r.ok()),
    page.getByRole('button', {name: '查找', exact: true}).click()
  ]);
  await page.waitForFunction(() => document.querySelectorAll('.service-card').length === 1);
  assert.deepEqual(await page.locator('.card-title').allTextContents(), ['Fixture Air']);
});

test('numeric filter controls use the same grammar and bounds as the search API', async (t) => {
  const page = await newPage(t);
  await page.goto(origin);
  await page.locator('.offer-name').first().waitFor();
  const searchRequests = [];
  page.on('request', request => {
    if (new URL(request.url()).pathname === '/api/search') searchRequests.push(request.url());
  });
  const submit = page.getByRole('button', {name: '查找套餐', exact: true});
  const inputs = {maxMonthly: page.locator('#monthly-budget'), minQuotaGB: page.locator('#monthly-quota')};
  for (const [key, values] of Object.entries({maxMonthly: ['1e2', '.5', '0.00', '1.234'], minQuotaGB: ['100000.01', '-1', '1e2', '0', '1.234']})) {
    for (const value of values) {
      const input = inputs[key];
      await input.fill(value);
      await submit.click();
      assert.equal(await input.evaluate(el => el.validity.valid), false, `${key}=${value}`);
      assert.equal(await input.evaluate(el => el === document.activeElement), true, `${key}=${value}`);
      const response = await page.request.get(origin + '/api/search?' + new URLSearchParams({view: 'plans', [key]: value}));
      assert.equal(response.status(), 400, `${key}=${value}`);
      await input.fill('');
    }
  }
  await inputs.maxMonthly.fill('015.00');
  for (const value of ['0.01', '100000']) {
    await inputs.minQuotaGB.fill(value);
    const [response] = await Promise.all([
      page.waitForResponse(r => new URL(r.url()).searchParams.get('minQuotaGB') === value),
      submit.click()
    ]);
    assert.equal(response.status(), 200);
    assert.equal(new URL(response.url()).searchParams.get('maxMonthly'), '015.00');
  }
  assert.equal(searchRequests.length, 2);
});

test('320px header stays inside the viewport, including the enabled comparison button', async (t) => {
  const page = await newPage(t, {viewport: {width: 320, height: 720}});
  await page.goto(origin);
  assert.equal(await page.locator('.main-nav').getByRole('link', {name: '选购专题'}).getAttribute('href'), '/guides');
  await page.locator('.offer-toggle').first().click();
  await page.evaluate(() => window.scrollTo(0, 0));
  const layout = () => page.evaluate(() => {
    const nav = document.querySelector('nav.main-nav');
    const controls = Array.from(document.querySelectorAll('.header .brand, .main-nav > *'));
    return {
      viewport: document.documentElement.clientWidth,
      pageWidth: document.documentElement.scrollWidth,
      navFits: nav.scrollWidth <= nav.clientWidth,
      controls: controls.map(element => {
        const {left, right, width, height} = element.getBoundingClientRect();
        return {left, right, width, height};
      })
    };
  });
  for (const navLink of [null, '#catalog-nav']) {
    if (navLink) {
      await page.locator(navLink).press('Enter');
      await page.locator('.service-card').first().waitFor();
    }
    const data = await layout();
    assert.equal(data.pageWidth, data.viewport);
    assert.equal(data.navFits, true);
    assert.equal(data.controls.length, 6);
    assert.ok(data.controls.every(r => r.left >= 0 && r.right <= data.viewport && r.width >= 24 && r.height >= 24), JSON.stringify(data.controls));
  }
});

test('keyboard focus follows offer and catalog detail navigation, and survives revealing all periods', async (t) => {
  const page = await newPage(t, {viewport: {width: 320, height: 720}});
  await page.goto(origin);
  const annual = page.locator('.offer-row').filter({hasText: /Fixture Air.*Annual offer/}).getByRole('link', {name: 'Fixture Air'});
  await annual.press('Enter');
  await waitForFocus(page, '#detail-content h1');
  const period = page.getByLabel('计费周期');
  assert.equal(await period.inputValue(), '年付');
  await page.getByRole('button', {name: '查看全部周期'}).press('Space');
  await waitForFocus(page, '.plans-heading h2');
  assert.equal(await period.inputValue(), '全部');
  assert.equal(await page.locator('.plan-table tbody tr').count(), 2);
  await page.keyboard.press('Tab');
  await waitForFocus(page, '.plans-heading select');
  await page.getByRole('link', {name: '← 返回套餐目录'}).press('Enter');
  assert.equal(await annual.evaluate(el => el === document.activeElement), true);

  await page.locator('#catalog-nav').press('Enter');
  const catalogLink = page.locator('.service-card').filter({hasText: 'Fixture Air'}).getByRole('link', {name: '查看套餐'});
  await catalogLink.press('Enter');
  await waitForFocus(page, '#detail-content h1');
  assert.equal(await period.inputValue(), '月付');
  await page.goBack();
  await page.waitForFunction(() => document.activeElement?.matches('.card-actions > a'));
  assert.equal(await catalogLink.evaluate(el => el === document.activeElement), true);
});

test('Amy screen is absent before a frame and after the next no-frame response', async (t) => {
  const publicDir = path.join(__dirname, '../deploy-service/public');
  let state = null;
  const assistance = http.createServer((req, res) => {
    if (req.url === '/api/admin/assistance/A016') {
      res.writeHead(200, {'Content-Type': 'application/json'}).end(JSON.stringify(state));
    } else if (req.url === '/api/admin/assistance-page' || req.url === '/api/admin/assistance-script') {
      const script = req.url.endsWith('-script');
      res.writeHead(200, {'Content-Type': script ? 'text/javascript; charset=utf-8' : 'text/html; charset=utf-8'}).end(fs.readFileSync(path.join(publicDir, script ? 'assistance.js' : 'assistance.html')));
    } else res.writeHead(404).end();
  });
  const url = await listen(assistance);
  t.after(() => close(assistance));
  const page = await newPage(t, {viewport: {width: 320, height: 720}});
  const image = (await page.screenshot({type: 'jpeg', clip: {x: 0, y: 0, width: 32, height: 32}})).toString('base64');
  await page.clock.install();
  await page.goto(url + '/api/admin/assistance-page');
  await page.getByText('尚未创建服务会话。').waitFor();
  const screen = page.locator('#screen');
  assert.equal(await screen.evaluate(img => getComputedStyle(img).display), 'none');
  assert.equal(await screen.getAttribute('src'), null);

  state = {id: 'synthetic', status: 'waiting', ack: 1, seq: 1, expiresAt: '2026-12-02T00:00:00Z', view: {image, frameSha256: 'synthetic-frame'}};
  await page.clock.runFor(3000);
  await page.waitForFunction(() => document.querySelector('#screen').naturalWidth === 32);
  assert.equal(await screen.isVisible(), true);

  state = {...state, view: null};
  await page.clock.runFor(3000);
  await screen.waitFor({state: 'hidden'});
  assert.equal(await screen.evaluate(img => getComputedStyle(img).display), 'none');
  assert.equal(await screen.getAttribute('src'), null);
});
