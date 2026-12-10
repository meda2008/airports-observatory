'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {makeNeedsSearch,comparison,planUnitPrices,resolveRecordPlanCurrency,outbound}=require('../lib/needs-search.cjs');
const plan={name:'SYNTHETIC',amount:120,currency:'CNY',billingPeriod:'年付',amountBasis:'original_billing_period_total',quota:'每月100GB',sourceIds:['synthetic'],observedAt:'2026-11-01T00:00:00Z'};
const record=(id,p=plan)=>({id,name:id,officialUrl:'https://example.com/',coreInfo:{pricing:{plans:[p]}}});
test('deterministic needs parsing applies text intent and bounded monthly budgets',()=>{const s=makeNeedsSearch({rawExport:()=>({catalog:[record('A001'),record('A002',{...plan,amount:360})]})});const r=s.search({needs:'我想要便宜的，每月20元以内',criterion:'value'});assert.equal(r.criterion,'cheap');assert.deepEqual(r.items.map(i=>i.id),['A001']);assert.ok(r.limitations[0].includes('20 CNY'));assert.equal(s.search({needs:'性价比高，月预算20'}).criterion,'value');assert.equal(s.search({needs:'月预算20',maxMonthly:'5'}).items.length,0);assert.equal(s.search({needs:'稳定'}).status,'abstain');assert.equal(s.search({needs:'速度快'}).status,'abstain');});
test('unsupported, negated, conflicting and partial needs never masquerade as fulfilled',()=>{const s=makeNeedsSearch({rawExport:()=>({catalog:[record('A001')]})});for(const needs of ['解锁Netflix','便宜，支持游戏','不需要便宜','稳定且便宜','月预算0','每月20元以上']){const r=s.search({needs});assert.equal(r.status,'unparsed_needs',needs);assert.equal(r.items.length,0);assert.ok(r.reason.includes('未完整解析'));}assert.equal(s.search({needs:'每月20元以内',currency:'USD'}).status,'unparsed_needs');assert.throws(()=>s.search({needs:'a'.repeat(301)}));assert.equal(s.search({criterion:'value',maxMonthly:'20'}).items.length,1);});
test('calendar annual arithmetic uses independent expected 10 per month and 0.1 per GB',()=>{assert.equal(comparison(plan,'CNY').monthlyAmount,10);assert.equal(comparison(plan,'CNY').costPerGB,0.1);});
test('ambiguous or noncomparable prices cannot enter ranking',()=>{for(const change of [{currency:null},{amount:NaN},{amount:-1},{amountBasis:'advertised_starting_price_not_period_total'},{billingPeriod:'31天'},{soldOut:true},{addon:{name:'extra'}},{additionalCharges:{amount:1}},{sourceIds:[]},{observedAt:null}])assert.equal(comparison({...plan,...change},'CNY'),null);assert.equal(comparison(plan,'USD'),null);});
test('one-off, unlimited, conflicting or ambiguous quotas never become monthly GB denominators',()=>{
 for(const quota of ['100GB','总量100GB','无限流量','UI月流量59GB；正文60GB/月（数值冲突，未裁定实际配额）','定制待咨询；100GB为卡片显示，实际配额未确认'])assert.equal(comparison({...plan,quota},'CNY').costPerGB,null);
 assert.equal(comparison({...plan,quota:'每月100G'},'CNY').costPerGB,0.1);
 assert.equal(comparison({...plan,quota:'100 GiB/月'},'CNY').costPerGB,0.1);
 assert.equal(comparison({...plan,quota:'每月1TB'},'CNY').costPerGB,10/1024);
});
test('annotated explicit monthly and one-off GB quotas compute costPerGB',()=>{
 assert.equal(comparison({...plan,quota:'每月 60 GB（站方说明）'},'CNY').costPerGB,120/(12*60));
 assert.equal(comparison({...plan,quota:'每月 200GB 流量'},'CNY').costPerGB,120/(12*200));
 assert.equal(planUnitPrices({...plan,billingPeriod:'一次性（不限时）',quota:'总共 300GB 流量（有效期一年）'}).costPerGB,120/300);
 assert.equal(planUnitPrices({...plan,billingPeriod:'一次性（不限时）',quota:'200GB 不限时'}).costPerGB,120/200);
});
test('display unit prices use original periods, explicit days and qualified quotas',()=>{
 const annual=planUnitPrices(plan);
 assert.equal(annual.dailyAmount,120/365);
 assert.equal(annual.dayBasis,'365_day_year');
 assert.equal(annual.costPerGB,120/1200);
 const fixed=planUnitPrices({...plan,billingPeriod:'月付（31天）',quota:'每31天200GB'});
 assert.equal(fixed.dailyAmount,120/31);
 assert.equal(fixed.dayBasis,'explicit_days');
 assert.equal(fixed.costPerGB,.6);
 assert.equal(planUnitPrices({...plan,billingPeriod:'三年付'}).dailyAmount,120/1095);
 assert.equal(planUnitPrices({...plan,quota:'200GB',quotaReset:'不按每月重置'}).costPerGB,null);
 assert.equal(planUnitPrices({...plan,quota:'每月100G'}).costPerGB,0.1);
 const total=planUnitPrices({...plan,billingPeriod:'一次性（不限时）',quota:'总流量200GB'});
 assert.equal(total.dailyAmount,null);
 assert.equal(total.costPerGB,.6);
 assert.equal(planUnitPrices({...plan,currency:null}),null);
 const symbol=planUnitPrices({...plan,currency:null,currencySymbol:'¥'});
 assert.deepEqual([symbol.currency,symbol.currencySymbol],[null,'¥']);
 assert.equal(comparison({...plan,currency:null,currencySymbol:'¥'},'CNY'),null);
 assert.equal(planUnitPrices({...plan,priceStatus:'not_confirmed'}),null);
});
test('search selects cheapest plan per service and respects budget without using legacy',()=>{const a=record('A001');a.coreInfo.pricing.plans.push({...plan,amount:60});const s=makeNeedsSearch({rawExport:()=>({catalog:[a,record('A002',{...plan,amount:24})]})});assert.deepEqual(s.search().items.map(i=>i.id),['A002','A001']);assert.equal(s.search({maxMonthly:'3'}).items.length,1);assert.equal(s.search({criterion:'speed'}).status,'abstain');assert.equal(s.search({criterion:'stability'}).items.length,0);assert.throws(()=>s.search({currency:['CNY']}));assert.throws(()=>s.search({maxMonthly:'Infinity'}));});
test('payment search requires all named methods, with evidence and no prose or partial matches', () => {
 const service = makeNeedsSearch({rawExport: () => ({catalog: [
  {...record('A001'), coreInfo: {pricing: {plans: [plan]}, payment: {status: 'observed', methods: ['Alipay', 'USDT（TRC20）'], sourceIds: ['synthetic']}}},
  {...record('A002'), coreInfo: {pricing: {plans: [plan]}, payment: {status: 'observed', methods: ['微信支付（不支持支付宝）'], summary: '不支持 USDT', sourceIds: ['synthetic']}}},
  {...record('A003'), coreInfo: {pricing: {plans: [plan]}, payment: {status: 'not_confirmed', methods: ['支付宝', 'USDT'], sourceIds: ['synthetic']}}},
  {...record('A004'), coreInfo: {pricing: {plans: [plan]}, payment: {status: 'observed', methods: ['支付宝', 'USDT'], sourceIds: []}}},
  {...record('A005'), coreInfo: {pricing: {plans: [plan]}, payment: {status: 'observed', methods: ['支付宝', 'USDT'], sourceIds: ['synthetic'], evidenceLevel: 'unknown'}}},
  {...record('A006'), coreInfo: {pricing: {plans: [plan]}, payment: {status: 'authenticated_payment_options_not_transaction_verified', methods: ['支付宝 / 微信'], sourceIds: ['synthetic']}}}
 ]})});
 for (const view of [{}, {view: 'plans'}]) {
  const ids = (payment) => service.search({...view, payment}).items.map(item => item.id);
  assert.deepEqual(ids('  ＵＳＤＴ ／ 支付宝  '), ['A001']);
  assert.deepEqual(ids('支付宝，微信'), ['A006']);
  assert.deepEqual(ids('微信'), ['A002', 'A006']);
  assert.deepEqual(ids('USDT、微信'), []);
  assert.deepEqual(ids('支付'), []);
  assert.deepEqual(ids(''), ['A001', 'A002', 'A003', 'A004', 'A005', 'A006']);
  assert.throws(() => ids('A'.repeat(81)), /支付方式筛选过长/);
 }
 const items = service.search({view: 'plans'}).items;
 assert.deepEqual(items.slice(2, 5).map(item => item.paymentSummary), [null, null, null]);
});

test('only sourced user-owned same-origin verified referrals are used and disclosed',()=>{const r=record('A001'),ref={recordId:'A001',status:'verified_user_referral',owner:'user',sourceIds:['synthetic'],verifiedAt:'2026-11-01',disclosure:'测试推荐利益披露',url:'https://example.com/register?ref=synthetic'};assert.equal(outbound(r,[]).type,'official_fallback');assert.equal(outbound(r,[ref]).url,ref.url);for(const change of [{owner:'third-party'},{status:'unknown'},{sourceIds:[]},{url:'javascript:alert(1)'},{url:'https://evil.example/'},{disclosure:''}])assert.equal(outbound(r,[{...ref,...change}]).type,'official_fallback');});
test('real catalog offers remain advertised, source backed, and no referral is invented',()=>{const service=require('../lib/catalog-service.cjs').makeCatalogService(),result=makeNeedsSearch(service).search();assert.ok(result.items.length);for(const item of result.items){assert.equal(item.comparison.checkoutVerified,false);assert.ok(item.plan.sourceIds.length);assert.notEqual(item.link.type,'verified_user_referral');}});

test('plan view paginates individual sourced offers and filters by plan name and monthly billing', () => {
 const first=record('A001');
 first.coreInfo.pricing.plans.push(...Array.from({length:12},(_,index)=>({
  ...plan,name:`Monthly ${index}`,billingPeriod:'月付',amount:15+index
 })));
 const search=makeNeedsSearch({rawExport:()=>({catalog:[first]})}).search;
 assert.equal(search().items.length,1);
 const page=search({view:'plans',page:'9'});
 assert.deepEqual([page.page,page.pages,page.total,page.items.length],[2,2,13,1]);
 assert.equal(page.items[0].planKey,'A001-12');
 const filtered=search({view:'plans',monthlyOnly:'1',q:'Monthly 0',maxMonthly:'15'});
 assert.equal(filtered.total,1);
 assert.equal(filtered.items[0].unitPrices.dailyAmount,15/(365/12));
 assert.equal(search({view:'plans',monthlyOnly:'1',maxMonthly:'10'}).total,0);
 assert.equal(search({view:'plans',criterion:'speed'}).status,'abstain');
 assert.throws(()=>search({view:'plans',page:'0'}));
 assert.throws(()=>search({monthlyOnly:'1'}));
});

test('quarterly decimal price exactly at the cap qualifies in both views',()=>{
 const quarterly={...plan,billingPeriod:'每季'};
 const s=makeNeedsSearch({rawExport:()=>({catalog:[
  record('A001',{...quarterly,amount:0.27}),
  record('A002',{...quarterly,amount:0.270001}),
  record('A003',{...quarterly,amount:0.27,currency:'USD'})
 ]})});
 for(const view of [{},{view:'plans'}]){
  for(const cap of [{maxMonthly:'0.09'},{needs:'每月0.09元以内'}]){
   const result=s.search({...view,...cap});
   assert.deepEqual(result.items.map(item=>item.id),['A001']);
   assert.equal(result.items[0].comparison.monthlyAmount,0.27/3);
   assert.equal(result.items[0].comparison.formula,'0.27 / 3');
  }
  assert.equal(s.search({...view,maxMonthly:'0.08'}).items.length,0);
  assert.deepEqual(s.search({...view,maxMonthly:'0.09',currency:'USD'}).items.map(item=>item.id),['A003']);
 }
});

test('extended quota formats (G/GiB/TB, multi-cycle fixed days, period totals, annual rates) compute accurate costPerGB',()=>{
 assert.equal(planUnitPrices({...plan,billingPeriod:'月卡',quota:'50G/月（原文，计量基数未确认）'}).costPerGB,120/50);
 assert.equal(planUnitPrices({...plan,billingPeriod:'季卡',quota:'200G/月（原文，计量基数未确认）'}).costPerGB,120/600);
 assert.equal(planUnitPrices({...plan,billingPeriod:'31天',quota:'每31天500G'}).costPerGB,120/500);
 assert.equal(planUnitPrices({...plan,billingPeriod:'186天',quota:'每31天500G'}).costPerGB,120/3000);
 assert.equal(planUnitPrices({...plan,billingPeriod:'372天',quota:'每31天500G'}).costPerGB,120/6000);
 assert.equal(planUnitPrices({...plan,billingPeriod:'季付 / 93 天',quota:'300 GB',quotaReset:'按当前周期卡片原始流量记录；分配及重置规则未明确，不换算为月流量。'}).costPerGB,120/300);
 assert.equal(planUnitPrices({...plan,billingPeriod:'月付',quota:'1TB/月'}).costPerGB,120/1024);
 assert.equal(planUnitPrices({...plan,billingPeriod:'180天',quota:'页面称包含1TB，未明确月重置，保留原单位。'}).costPerGB,120/1024);
 assert.equal(planUnitPrices({...plan,billingPeriod:'每年',quota:'200 GB总量／一年'}).costPerGB,120/200);
 assert.equal(planUnitPrices({...plan,billingPeriod:'两年付',quota:'100G/年（不是100G/月）'}).costPerGB,120/200);
 assert.equal(planUnitPrices({...plan,billingPeriod:'月付',quota:'无限流量（30天）'}).costPerGB,null);
 assert.equal(planUnitPrices({...plan,billingPeriod:'年',quota:'UI月流量59GB；正文60GB/月（数值冲突，未裁定实际配额）'}).costPerGB,null);
});

test('record-aware currency resolution and sibling-tier quota disambiguation preserve strict standalone boundaries',()=>{
 const base={amountBasis:'original_billing_period_total',sourceIds:['synthetic'],observedAt:'2026-11-01T00:00:00Z'};
 const symPlan={...base,name:'Tier A · 季付',amount:15,currency:null,currencySymbol:'¥',billingPeriod:'季付',quota:'1T'};
 const monthPlan={...base,name:'Tier A · 月付',amount:5,currency:'CNY',billingPeriod:'月付',quota:'1T'};
 const rec={id:'A900',name:'Rec',officialUrl:'https://example.com/',coreInfo:{pricing:{plans:[monthPlan,symPlan]},payment:{status:'observed',methods:['支付宝'],sourceIds:['synthetic']}}};
 // Standalone without record stays null
 assert.equal(comparison(symPlan,'CNY'),null);
 assert.equal(planUnitPrices(symPlan).costPerGB,null);
 // With record evidence, ¥ resolves to CNY and sibling tier disambiguates 1T as monthly (3*1024 GB)
 assert.equal(resolveRecordPlanCurrency(symPlan,rec),'CNY');
 assert.equal(comparison(symPlan,'CNY',{record:rec}).costPerGB,5/1024);
 assert.equal(planUnitPrices(symPlan,rec.coreInfo.pricing.plans).costPerGB,15/(3*1024));
 // JPY mention blocks ¥ -> CNY resolution
 const jpyRec={...rec,coreInfo:{...rec.coreInfo,pricing:{plans:[{...symPlan,currency:null}],summary:'日元结算'}}};
 assert.equal(resolveRecordPlanCurrency(symPlan,jpyRec),null);
 // Scaling-quota sibling tier (period total): 150 GiB/mo -> 2000 GiB/yr
 const dlerM={...base,name:'Pass Iron',amount:20,currency:'CNY',billingPeriod:'月付',quota:'150 GiB'};
 const dlerY={...base,name:'Pass Iron',amount:192,currency:'CNY',billingPeriod:'年付',quota:'2000 GiB'};
 assert.equal(planUnitPrices(dlerY,[dlerM,dlerY]).costPerGB,192/2000);
});
