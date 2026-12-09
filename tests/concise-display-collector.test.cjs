'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {
  VALID_STABILITY,
  normalizeSpeedDisplay,
  normalizeStabilityDisplay,
  normalizeOperatingHistoryDisplay,
  normalizeRefundDisplay,
  normalizePaymentMethods,
  normalizeQuotaDisplay,
  normalizePeriodDisplay,
  enrichCollectedPatch,
  buildConciseDisplay
} = require('../lib/concise-display.cjs');
const {validateProposal} = require('../deploy-service/extractor.cjs');
const {openCatalogDb} = require('../deploy-service/catalog-db.cjs');
const {publicFacts} = require('../deploy-service/server.cjs');
const seoGeo = require('../deploy-service/seo-geo.cjs');

test('speed normalization outputs only the speed value or 无', () => {
  assert.equal(normalizeSpeedDisplay({measurements: [{downloadMbpsQuantiles: {p50: 120.4}}]}), '120 Mbps');
  assert.equal(normalizeSpeedDisplay({measurements: [{downloadMbpsQuantiles: {p50: 16.39}}]}), '16.4 Mbps');
  assert.equal(normalizeSpeedDisplay({verifiedReports: [{valueMbps: 305, testedAt: '2026-10-01'}]}), '305 Mbps');
  assert.equal(normalizeSpeedDisplay({reportedNodeRanges: [{minMbps: 80, maxMbps: 240, observedAt: '2026-10-01'}]}), '80-240 Mbps');
  assert.equal(normalizeSpeedDisplay({regionalReports: [{testedAt: '2026-10-01', regions: [{name: '香港', valueMbps: 500}, {name: '日本', valueMbps: 200}]}]}), '200-500 Mbps');
  assert.equal(normalizeSpeedDisplay({videoReports: [{testedAt: '2026-10-01', valueKbps: 85000}]}), '85 Mbps');
  assert.equal(normalizeSpeedDisplay({videoReports: [{testedAt: '2026-10-01', resolutionLabel: '4K 60fps'}]}), '4K60');
  assert.equal(normalizeSpeedDisplay({}, {speed: '18.5 Mbps（历史评测）'}), '18.5 Mbps');
  assert.equal(normalizeSpeedDisplay({}, {speed: '暂无实测'}), '无');
  assert.equal(normalizeSpeedDisplay({}, {speed: '有历史测速图'}), '无');
  assert.equal(normalizeSpeedDisplay({}, {speed: '有历史延迟测试'}), '无');
  assert.equal(normalizeSpeedDisplay(null), '无');
});

test('stability normalization strictly maps to 稳定 / 不稳定 / 无', () => {
  const cases = [
    [{measurements: [{availabilityPct: 99.5}]}, null, '稳定'],
    [{measurements: [{availabilityPct: 95}]}, null, '稳定'],
    [{measurements: [{availabilityPct: 88.2}]}, null, '不稳定'],
    [{reviewedIssueSignals: [{kind: 'operator_outage_statement', createdAt: '2026-10-01'}]}, null, '不稳定'],
    [{reviewedIssueSignals: [{kind: 'problem_feedback', currentCandidateOnly: true}]}, null, '无'],
    [{operatorStatusReports: [{claimedAvailabilityPercent: 98.4, observedAt: '2026-10-01'}]}, null, '稳定'],
    [{operatorStatusReports: [{claimedAvailabilityPercent: 86.77, observedAt: '2026-10-01'}]}, null, '不稳定'],
    [{thirdPartyMonitorReports: [{reportedAvailabilityPercent: 99.1, dataDate: '2026-10-01'}]}, null, '稳定'],
    [{operatorSlaClaims: [{kind: 'operator_sla_claim', targetAvailabilityPercent: 99.9, measurementVerified: false}]}, null, '无'],
    [null, {stability: '有历史中断记录'}, '不稳定'],
    [null, {stability: '有服务保证条款（非实测）'}, '无'],
    [null, {stability: '暂无实测'}, '无']
  ];
  for (const [field, summary, expected] of cases) {
    const out = normalizeStabilityDisplay(field, summary);
    assert.ok(VALID_STABILITY.has(out), `Unexpected stability output: ${out}`);
    assert.equal(out, expected);
  }
});

test('operating history normalization outputs earliest year only or 无', () => {
  const now = Date.parse('2026-12-08T00:00:00Z');
  assert.equal(
    normalizeOperatingHistoryDisplay(
      {
        earliestEvidenceAt: '2024-05-01',
        historyStatements: [
          {kind: 'operator_policy_date', date: '2022-03-10'},
          {kind: 'operator_operating_since_claim', date: '2019'},
          {kind: 'current_candidate_service_message_date', date: '2015-01-01'}
        ]
      },
      null,
      now
    ),
    '2019年'
  );
  assert.equal(normalizeOperatingHistoryDisplay({continuousOperationVerified: true, yearsSinceStart: 6}, null, now), '2020年');
  assert.equal(normalizeOperatingHistoryDisplay({}, {operatingAge: '站方称2018年起服务'}, now), '2018年');
  assert.equal(normalizeOperatingHistoryDisplay({}, {operatingAge: '暂无数据'}, now), '无');
});

test('refund, payment, quota, and period normalizers produce concise labels', () => {
  assert.equal(normalizeRefundDisplay({status: 'not_confirmed', summary: '不退款'}), '无');
  assert.equal(normalizeRefundDisplay({status: 'observed', summary: '目前公开可读的TOS称不提供任何形式退款，付款即同意'}), '不支持退款');
  assert.equal(normalizeRefundDisplay({status: 'observed', summary: '余额支付仅退账户余额，充值金额不可提现'}), '仅退余额');
  assert.equal(normalizeRefundDisplay({status: 'observed', summary: '站方FAQ称充值24小时内、已用流量不超过3GB，可工单申请原路退款'}), '24小时内可退');
  assert.equal(normalizeRefundDisplay({status: 'observed', summary: '站方称下单7天内可经客服申请，PayPal每笔收5美元手续费'}), '7天内可退');
  assert.equal(normalizeRefundDisplay({status: 'observed', summary: '服务条款称除服务本身出现重大不可用故障外，原则上不接受个人原因退款'}), '仅故障可退');
  assert.equal(normalizeRefundDisplay({status: 'observed', summary: '公开条款仅明确违规可导致暂停或终止服务且不予退款'}), '违规不退');
  assert.equal(normalizeRefundDisplay({status: 'observed', summary: '协议区分到账户余额与原支付方式退款，并允许全额或部分退款'}), '有条件退款');
  assert.equal(normalizeRefundDisplay({status: 'observed', summary: '退款条件未确认。请联系人工客服'}), '联系客服');

  assert.deepEqual(
    normalizePaymentMethods({
      status: 'observed',
      methods: ['Alipay', '支付宝（可见图标）', '微信支付（与支付宝同一图标选项）', 'USDT (TRC20)', 'USDT (BSC)', 'Visa', 'MasterCard']
    }),
    ['支付宝', '微信', 'USDT', '银行卡']
  );

  assert.equal(normalizeQuotaDisplay('每月 100 GB 流量（原页面标称）'), '100GB/月');
  assert.equal(normalizeQuotaDisplay('500 GB 不限时'), '500GB 不限时');
  assert.equal(normalizePeriodDisplay('1个月'), '月付');
  assert.equal(normalizePeriodDisplay('半年付'), '半年');
});

test('collector extractor attaches conciseDisplay directly in collector patch and survives publicFacts', () => {
  const source = {
    body: '本服务不提供任何形式退款，支持支付宝与USDT（TRC20）付款。月付套餐每月 200 GB 流量。',
    observedAt: '2026-12-08T00:00:00Z',
    evidenceId: 'ev-concise-1'
  };
  const patch = validateProposal(
    {
      facts: [
        {field: 'refund', value: {status: 'stated_terms_not_execution_verified', summary: '本服务不提供任何形式退款'}, evidenceIndex: 0, quote: '本服务不提供任何形式退款'},
        {field: 'payment', value: {status: 'observed', methods: ['支付宝', 'USDT（TRC20）']}, evidenceIndex: 0, quote: '支持支付宝与USDT（TRC20）付款'},
        {field: 'pricing', value: {plans: [{name: '入门版', amount: 15, currency: 'CNY', billingPeriod: '1个月', quota: '每月 200 GB 流量'}]}, evidenceIndex: 0, quote: '月付套餐每月 200 GB 流量'}
      ]
    },
    [source]
  );
  assert.equal(patch.refund.conciseDisplay, '不支持退款');
  assert.deepEqual(patch.payment.conciseDisplay, ['支付宝', 'USDT']);
  assert.equal(patch.pricing.plans[0].conciseQuota, '200GB/月');
  assert.equal(patch.pricing.plans[0].concisePeriod, '月付');

  enrichCollectedPatch(patch);
  const pub = publicFacts(patch);
  assert.equal(pub.refund.conciseDisplay, '不支持退款');
  assert.deepEqual(pub.payment.conciseDisplay, ['支付宝', 'USDT']);
  assert.equal(pub.pricing.plans[0].conciseQuota, '200GB/月');
  assert.equal(pub.pricing.plans[0].concisePeriod, '月付');
});

test('catalogDb, frontend rendering, and SSR pages hide visible record IDs and render collector concise display', () => {
  const db = openCatalogDb({filename: ':memory:'});
  const observedAt = '2026-12-08T00:00:00Z';
  const sourceIds = ['ev-test-1'];
  db.importRecords({
    records: [
      {
        id: 'A001',
        name: '极简测试机场',
        category: 'airport',
        primary: true,
        fields: {},
        coreInfo: {
          website: {url: 'https://minimal.invalid/'},
          pricing: {
            plans: [
              {name: '标准月付', amount: 15, currency: 'CNY', billingPeriod: '1个月', quota: '每月 100 GB 流量', amountBasis: 'original_billing_period_total', observedAt, sourceIds}
            ]
          },
          payment: {status: 'observed', methods: ['Alipay', 'USDT（TRC20）'], observedAt, sourceIds},
          refund: {status: 'observed', summary: '目前公开可读的TOS称不提供任何形式退款，付款即同意', observedAt, sourceIds},
          speed: {verifiedReports: [{valueMbps: 240, testedAt: '2026-10-01', literalChecked: true, sourceIds, metric: 'download_median', statistic: 'median', independentMeasurement: false, identityQualification: 'same_named_no_known_conflict'}]},
          stability: {measurements: [{availabilityPct: 99.2, synthetic: false}]},
          operatingHistory: {earliestEvidenceAt: '2021-06-01'}
        }
      }
    ]
  });

  const cardItem = db.list({view: 'card'}).items[0];
  assert.equal(cardItem.summary.display.speed, '240 Mbps');
  assert.equal(cardItem.summary.display.stability, '稳定');
  assert.equal(cardItem.summary.display.operatingHistory, '2021年');
  assert.equal(cardItem.summary.display.refund, '不支持退款');
  assert.equal(cardItem.summary.display.payment, '支付宝 · USDT');
  assert.equal(cardItem.summary.display.quota, '100GB/月');
  assert.equal(cardItem.summary.display.billingPeriod, '月付');

  const searchItem = db.search({view: 'plans'}).items[0];
  assert.equal(searchItem.display.quota, '100GB/月');
  assert.equal(searchItem.display.payment, '支付宝 · USDT');
  assert.equal(searchItem.display.refund, '不支持退款');

  // Verify SSR airport page hides visible A001 badge/title while keeping canonical/outbound URLs
  const detailItem = db.detail('A001', {facts: publicFacts}).item;
  const html = seoGeo.renderAirportPage({record: detailItem, link: detailItem.link, origin: 'https://example.com', evidenceAsOf: observedAt});
  assert.doesNotMatch(html, /class="record-badge"/);
  assert.doesNotMatch(html, /极简测试机场（A001）/);
  assert.match(html, /240 Mbps/);
  assert.match(html, /<h2>稳定性<\/h2><p>稳定<\/p>/);
  assert.match(html, /<h2>运营历史<\/h2><p>2021年<\/p>/);
  assert.match(html, /<h2>退款条件<\/h2><p>不支持退款<\/p>/);
  assert.match(html, /href="\/go\/A001"/);

  // Verify frontend catalogCard & renderDetail do not visibly render record-badge
  const indexJs = fs.readFileSync(path.join(__dirname, '../deploy-service/public/index.js'), 'utf8');
  assert.doesNotMatch(indexJs, /class.*record-badge|'record-badge'/);

  db.close();
});

function renderDetailInVm(item) {
  const vm = require('node:vm');
  const make = (tag) => ({
    tag,
    tagName: String(tag || '').toUpperCase(),
    textContent: '',
    children: [],
    append(...n) { this.children.push(...n); },
    replaceChildren(...n) { this.children = n; },
    setAttribute() {},
    addEventListener() {},
    value: ''
  });
  const ctx = {URL, URLSearchParams, document: {createElement: make}};
  vm.createContext(ctx);
  const js = fs.readFileSync(path.join(__dirname, '../deploy-service/public/index.js'), 'utf8').split("$('#search').addEventListener")[0];
  vm.runInContext(js + ';this.renderDetail=renderDetail;', ctx);
  return ctx.renderDetail(item);
}
const flattenNode = (n) => (n && typeof n === 'object' ? [n.textContent || '', ...(n.children || []).flatMap(flattenNode)].join('\n') : String(n || ''));

test('detail page declutters notes, omits empty egress and 币种待确认, and uses 无 for empty plan rows', () => {
  const ctx = {renderDetail: renderDetailInVm};
  const minimal = ctx.renderDetail({
    id: 'A001',
    name: '极简详情机场',
    primary: true,
    summary: {
      display: {
        speed: '无',
        stability: '无',
        operatingHistory: '无',
        refund: '无',
        payment: '无',
        quota: '无',
        billingPeriod: ''
      }
    },
    pricing: {plans: []},
    link: {}
  });
  const flatMinimal = flattenNode(minimal);
  assert.ok(!flatMinimal.includes('主目录'), 'should not show 主目录 badge');
  assert.ok(!flatMinimal.includes('补充记录'), 'should not show 补充记录 badge');
  assert.ok(!flatMinimal.includes('出口 IP 实测'), 'should omit empty egress section');
  assert.ok(!flatMinimal.includes('历史测速与说明'), 'should omit empty notes section');
  assert.ok(!flatMinimal.includes('周期待确认'), 'should not show 周期待确认');
  assert.ok(flatMinimal.includes('无'), 'empty plan table should show 无');

  const withNotesAndSymbolOnly = ctx.renderDetail({
    id: 'A002',
    name: '符号计价机场',
    summary: {
      price: {
        name: '基础版',
        amount: 20,
        currency: null,
        currencySymbol: '¥',
        billingPeriod: '',
        unitPrices: {currency: null, currencySymbol: '¥', costPerGB: 0.2, dailyAmount: 0.66, dayBasis: '365_day_year'}
      },
      speedContext: {description: '历史参考测速说明'}
    },
    pricing: {
      plans: [{
        name: '基础版',
        amount: 20,
        currency: null,
        currencySymbol: '¥',
        billingPeriod: '',
        unitPrices: {currency: null, currencySymbol: '¥', costPerGB: 0.2, dailyAmount: 0.66, dayBasis: '365_day_year'}
      }]
    },
    link: {}
  });
  const flatNotes = flattenNode(withNotesAndSymbolOnly);
  assert.ok(!flatNotes.includes('币种待确认'), 'should never show 币种待确认');
  assert.ok(!flatNotes.includes('周期待确认'), 'should never show 周期待确认');
  assert.ok(flatNotes.includes('历史测速与说明'), 'verbose notes should be wrapped in collapsible details');
});

test('refund normalizer classifies live subscription-change, usually-nonrefundable, and quality-exception clauses without ellipsis', () => {
  assert.equal(
    normalizeRefundDisplay({
      status: 'stated_terms_not_execution_verified',
      summary: '当前官网客户端的订阅变更弹窗写明：旧订阅被新订阅覆盖，剩余时长不退款，新订阅立即生效。仅适用于更换订阅，普通购买退款政策仍未知。'
    }),
    '换订不退'
  );
  assert.equal(
    normalizeRefundDisplay({
      status: 'stated_terms_not_execution_verified',
      summary: '当前Forest取消政策3.3称按条款取消时通常不退已付/预付费，先排除3.2无故终止，又称Forest终止时所有预付费不退，适用范围存在内在冲突。普通用户主动退款的期限、金额和流程未说明。'
    }),
    '通常不退'
  );
  assert.equal(
    normalizeRefundDisplay({
      status: 'stated_terms_not_execution_verified',
      summary: '当前帮助FAQ称一经购买均不退款；同次读取的ToS 8.4仍保留普遍且可复现质量问题的例外，页面适用优先级未明确。'
    }),
    '仅故障可退'
  );
});

test('HSTS header is configured in Caddyfile and emitted by web gateway on HTTPS / admin requests only', () => {
  const {securityHeadersFor, HSTS_HEADER_VALUE} = require('../deploy-service/three-services/web.cjs');
  const caddy = fs.readFileSync(path.join(__dirname, '../deploy-service/Caddyfile'), 'utf8');
  assert.match(caddy, /Strict-Transport-Security "max-age=31536000; includeSubDomains"/);

  const plainHttp = securityHeadersFor({headers: {}, socket: {encrypted: false}}, null, null);
  assert.equal(plainHttp['strict-transport-security'], undefined);

  const forwardedHttps = securityHeadersFor({headers: {'x-forwarded-proto': 'https'}, socket: {encrypted: false}}, null, null);
  assert.equal(forwardedHttps['strict-transport-security'], HSTS_HEADER_VALUE);

  const adminHttps = securityHeadersFor({headers: {}, socket: {encrypted: false}}, {admin: true}, null);
  assert.equal(adminHttps['strict-transport-security'], HSTS_HEADER_VALUE);
});
