'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {extractCapabilities, matchesCapabilityFilter} = require('../lib/capability-tags.cjs');

test('extractCapabilities detects genuine IP, unlock, and line tags while rejecting false positives', () => {
  // False positive trap: domestic tester broadband + auditor "原生群链接" + "displayed" + negation
  const noisyRecord = {
    id: 'A002',
    name: 'NoisyTest',
    coreInfo: {
      website: {relationship: 'saved_account_login_succeeded_brand_displayed'},
      pricing: {plans: [{name: '基础月付', quote: '不支持原生 IP，不提供 ChatGPT 解锁'}]},
      speed: {
        externalReports: [{summary: '2026-08-07 湖南联通1000M家宽测速'}],
        advertised: []
      },
      stability: {
        linkedChannelReports: [{limitations: ['原生群链接，未采用住宅标签']}]
      }
    }
  };
  const noisyCaps = extractCapabilities(noisyRecord);
  assert.deepEqual(noisyCaps.ipTypes, []);
  assert.deepEqual(noisyCaps.unlocks, []);
  assert.deepEqual(noisyCaps.lineTypes, []);
  assert.equal(noisyCaps.sourceBadge, '公开宣称');

  // Genuine positive record
  const cleanRecord = {
    id: 'A015',
    name: 'CleanTest',
    coreInfo: {
      pricing: {plans: [{name: '高端 IEPL 专线', quote: '全节点原生 IP，提供美国住宅 IP 与独享 IP，支持 ChatGPT / Claude / Netflix / TikTok 解锁'}]},
      speed: {advertised: [{summary: 'BGP 入口 + IEPL 跨境专线'}]}
    }
  };
  const cleanCaps = extractCapabilities(cleanRecord);
  assert.ok(cleanCaps.ipTypes.includes('native'));
  assert.ok(cleanCaps.ipTypes.includes('residential'));
  assert.ok(cleanCaps.ipTypes.includes('dedicated'));
  assert.ok(cleanCaps.unlocks.includes('ai'));
  assert.ok(cleanCaps.unlocks.includes('streaming'));
  assert.ok(cleanCaps.unlocks.includes('tiktok'));
  assert.ok(cleanCaps.lineTypes.includes('iepl'));
  assert.ok(cleanCaps.lineTypes.includes('relay'));

  assert.equal(matchesCapabilityFilter(cleanCaps, {ipType: 'any_clean', unlock: 'ai', lineType: 'iepl'}), true);
  assert.equal(matchesCapabilityFilter(noisyCaps, {ipType: 'any_clean'}), false);
});


test('needs-search filters by ipType, unlock, lineType and exposes capabilities; seo-geo renders 3 new guides', () => {
  const {makeNeedsSearch} = require('../lib/needs-search.cjs');
  const seoGeo = require('../deploy-service/seo-geo.cjs');
  const now = '2026-12-23T00:00:00.000Z';
  const catalog = [
    {
      id: 'A001',
      name: 'CleanIEPL',
      officialUrl: 'https://a001.example/',
      coreInfo: {
        pricing: {
          plans: [{
            name: '精品 IEPL 专线月付',
            quote: '原生 IP + 美国住宅 IP + ChatGPT / TikTok 全解锁',
            amount: 30,
            currency: 'CNY',
            billingPeriod: '月付',
            quota: '200GB/月',
            amountBasis: 'original_billing_period_total',
            sourceIds: ['src-1'],
            observedAt: now
          }]
        }
      }
    },
    {
      id: 'A002',
      name: 'PlainBudget',
      officialUrl: 'https://a002.example/',
      coreInfo: {
        pricing: {
          plans: [{
            name: '普通入门月付',
            quote: '基础流量套餐',
            amount: 10,
            currency: 'CNY',
            billingPeriod: '月付',
            quota: '100GB/月',
            amountBasis: 'original_billing_period_total',
            sourceIds: ['src-2'],
            observedAt: now
          }]
        }
      }
    }
  ];
  const engine = makeNeedsSearch({evidenceAsOf: now, rawExport: () => ({catalog, evidenceAsOf: now, snapshotId: 'snap-1'})});

  const r1 = engine.search({view: 'plans', currency: 'ALL', ipType: 'residential', unlock: 'ai', lineType: 'iepl'});
  assert.equal(r1.total, 1);
  assert.equal(r1.items[0].id, 'A001');
  assert.ok(r1.items[0].capabilities.ipTypes.includes('residential'));
  assert.ok(r1.items[0].capabilities.lineTypes.includes('iepl'));

  const r2 = engine.search({view: 'plans', currency: 'ALL', ipType: 'any_clean'});
  assert.equal(r2.total, 1);
  assert.equal(r2.items[0].id, 'A001');

  assert.throws(() => engine.search({view: 'plans', ipType: 'invalid_val'}), /无效 IP 类型筛选/);

  for (const slug of ['native-ip', 'ai-unlock', 'iepl']) {
    assert.ok(Object.hasOwn(seoGeo.GUIDES, slug), `Missing guide ${slug}`);
    const html = seoGeo.renderGuidePage({slug, searchEngine: engine, catalogItems: catalog, origin: 'https://vpn.vigorai.top', evidenceAsOf: now});
    assert.ok(html.includes('CleanIEPL'), `Expected CleanIEPL in /guides/${slug}`);
    assert.ok(!html.includes('PlainBudget'), `Did not expect PlainBudget in /guides/${slug}`);
  }
});
