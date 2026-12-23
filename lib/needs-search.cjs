'use strict';
const {QueryError,safeUrl}=require('./catalog-service.cjs');
const {normalizePaymentMethods,normalizeRefundDisplay,normalizeQuotaDisplay,normalizePeriodDisplay}=require('./concise-display.cjs');
const {VALID_IP_TYPES,VALID_UNLOCKS,VALID_LINE_TYPES,extractCapabilities,matchesCapabilityFilter}=require('./capability-tags.cjs');
const PERIODS={'每月':1,'每年':12,'半年':6,'每季':3,'月付':1,'月':1,'1个月':1,'季付':3,'季度':3,'半年付':6,'年付':12,'年':12,'月卡':1,'季卡':3,'半年卡':6,'年卡':12,'二年付':24,'两年付':24,'三年付':36};
const DISPLAY_PERIODS={...PERIODS,'月卡':1,'季卡':3,'半年卡':6,'年卡':12,'二年付':24,'两年付':24,'三年付':36};
const CURRENCIES=['CNY','USD','EUR','GBP','JPY','HKD','TWD'];
const FX_TO_CNY={CNY:1,USD:7.25,EUR:7.85,GBP:9.2,HKD:0.93,TWD:0.225,JPY:0.048};
const CURRENCY_SYMBOLS=['¥','￥','$','US$','HK$','NT$','€','£','円'];
const DAYS_PER_YEAR=365;
const UNLIMITED_QUOTA_RE=/不限流量|无限流量|流量不限|unlimited/i;
const EXCLUDED_QUOTA_RE=/数值冲突|冲突未解|未裁定实际配额|不用\d+GB计算|实际配额未确认|实际额度未确认|不代表实际额度|定制待咨询|按量\s*(?:CN¥|¥|\$)/i;
const NEG_MONTHLY_RESET_RE=/(?:不按|不是|非|不推定|不假定|待核.{0,3}|不换算为|未明确|未见|不把[^，。；]{0,12}当|每月不重置|不重置|到期清零)[^，。；]{0,12}(?:每月|按月|月重置|月流量|月度重置)/;
const POS_MONTHLY_RESET_RE=/每月|按月|每\s*30\s*[天日]/;
const PERIOD_TOTAL_RESET_RE=/按当前周期卡片原始流量记录|有效期内不重置|周期\/一次性流量|一次性到账|不按自然月自动重置|以所选周期为单位|全年总量|年总量|流量不重置/;
const ONE_TIME_PERIOD_RE=/^(?:一次性|不限时)(?:$|\s|[（(])/;
function toGB(value,unit){
 const n=positiveNumber(value);
 if(n===null)return null;
 const u=String(unit||'').toUpperCase();
 return u==='TB'||u==='TIB'||u==='T'?n*1024:n;
}
function cleanQuotaText(raw){
 return typeof raw==='string'?raw.replace(/[（(][^）)]*[）)]/g,'').replace(/(?<=(?:GiB|GB|TiB|TB|G|T))\s*(?:使用)?流量/gi,'').trim():'';
}
function monthlyQuota(plan){
 const raw=typeof plan?.quota==='string'?plan.quota.trim():'';
 if(!raw||UNLIMITED_QUOTA_RE.test(raw)||EXCLUDED_QUOTA_RE.test(raw))return null;
 const q=cleanQuotaText(raw),r=plan.quotaReset||'';
 let m=
  q.match(/^(?:每月|每个月)\s*(\d+(?:\.\d+)?)\s*(GiB|GB|TiB|TB|G|T)(?![A-Za-z])$/i)||
  q.match(/^(\d+(?:\.\d+)?)\s*(GiB|GB|TiB|TB|G|T)(?![A-Za-z])\s*[/／]\s*每?月$/i)||
  q.match(/^每\s*30\s*[天日]\s*(?:重置流量为|刷新流量为|提供|可用)?\s*(\d+(?:\.\d+)?)\s*(GiB|GB|TiB|TB|G|T)(?![A-Za-z])$/i)||
  q.match(/^(\d+(?:\.\d+)?)\s*(GiB|GB|TiB|TB|G|T)(?![A-Za-z])\s*[/／]\s*30\s*[天日]$/i)||
  q.match(/^(?:每月|每个月)\s*(\d+(?:\.\d+)?)\s*(GiB|GB|TiB|TB|G|T)(?![A-Za-z])\s*[；;]/i)||
  q.match(/^UI月流量\s*[:：]?\s*(\d+(?:\.\d+)?)\s*(GiB|GB|TiB|TB|G|T)(?![A-Za-z])\s*[；;]/i)||
  q.match(/详情(?:每月|每个月)\s*(\d+(?:\.\d+)?)\s*(GiB|GB|TiB|TB|G|T)(?![A-Za-z])/i)||
  q.match(/^(?:【[^】]+】)?(?:月付|季付|半年付|年付)[-－]\s*(\d+(?:\.\d+)?)\s*(GiB|GB|TiB|TB|G|T)(?![A-Za-z])\s*[；;]/i)||
  q.match(/^新人\s*(\d+(?:\.\d+)?)\s*(GiB|GB|TiB|TB|G|T)(?![A-Za-z])\s*体验套餐\s*[；;]/i);
 if(m)return toGB(m[1],m[2]);
 if(POS_MONTHLY_RESET_RE.test(r)&&!NEG_MONTHLY_RESET_RE.test(r)){
  m=q.match(/^(\d+(?:\.\d+)?)\s*(GiB|GB|TiB|TB|G|T)(?![A-Za-z])$/i);
  if(m)return toGB(m[1],m[2]);
 }
 const name=typeof plan?.name==='string'?plan.name:'';
 const nm=name.match(/(\d+(?:\.\d+)?)\s*(GiB|GB|TiB|TB|G|T)(?![A-Za-z])\s*[/／]\s*每?月/i);
 if(nm&&/^(\d+(?:\.\d+)?)\s*(GiB|GB|TiB|TB|G|T)(?![A-Za-z])$/i.test(q))return toGB(nm[1],nm[2]);
 return null;
}
function positiveNumber(value){const n=Number(value);return Number.isFinite(n)&&n>0?n:null;}
function hasComparablePrice(plan){
 return Number.isFinite(plan?.amount)&&plan.amount>0&&plan.amountBasis==='original_billing_period_total'&&Array.isArray(plan.sourceIds)&&plan.sourceIds.length&&Number.isFinite(Date.parse(plan.observedAt))&&!plan.addon&&plan.soldOut!==true&&plan.purchasable!==false&&!plan.additionalCharges&&plan.priceStatus!=='not_confirmed';
}
function duration(label){
 const period=typeof label==='string'?label.normalize('NFKC').trim():'';
 const monthsFor=text=>Object.hasOwn(DISPLAY_PERIODS,text)?DISPLAY_PERIODS[text]:positiveNumber(/^(\d+)\s*个月$/.exec(text)?.[1]);
 const fixed=/^(\d+)\s*[天日]$/.exec(period),annotated=/^(.+?)\s*(?:\/\s*(\d+)\s*[天日]|\(\s*(\d+)\s*[天日]\s*\))$/.exec(period);
 const days=positiveNumber(fixed?.[1]||(annotated&&monthsFor(annotated[1].trim())?(annotated[2]||annotated[3]):null));
 if(Number.isSafeInteger(days))return {billingDays:days,dayBasis:'explicit_days',months:annotated?monthsFor(annotated[1].trim()):null};
 const months=monthsFor(period);
 return Number.isSafeInteger(months)?{billingDays:months*DAYS_PER_YEAR/12,dayBasis:'365_day_year',months}:null;
}
function periodAllowanceGB(plan,term){
 const raw=typeof plan?.quota==='string'?plan.quota.trim():'';
 if(!raw||UNLIMITED_QUOTA_RE.test(raw)||EXCLUDED_QUOTA_RE.test(raw))return null;
 const q=cleanQuotaText(raw),r=plan.quotaReset||'';
 const totalMatch=
  q.match(/^(?:周期总量|套餐总量|总流量|总量|总共|本周期添加总量|添加总量)\s*[:：]?\s*(\d+(?:\.\d+)?)\s*(GiB|GB|TiB|TB|G|T)(?![A-Za-z])(?:[，,]?\s*到期清零)?$/i)||
  q.match(/^(\d+(?:\.\d+)?)\s*(GiB|GB|TiB|TB|G|T)(?![A-Za-z])\s*(?:不限时|一次性|周期流量)$/i)||
  q.match(/^(\d+(?:\.\d+)?)\s*(GiB|GB|TiB|TB|G|T)(?![A-Za-z])\s*[/／]\s*(?:所选周期总量|当前所选计费周期|整期|周期|\d+\s*[天日]整包(?:[；;]\s*到期清零)?)$/i)||
  q.match(/^(\d+(?:\.\d+)?)\s*(GiB|GB|TiB|TB|G|T)(?![A-Za-z])\s*不重置流量[，,]?\s*使用天数\s*\d+\s*[天日]$/i)||
  q.match(/^页面称包含\s*(\d+(?:\.\d+)?)\s*(GiB|GB|TiB|TB|G|T)(?![A-Za-z])/i)||
  q.match(/^(\d+(?:\.\d+)?)\s*(GiB|GB|TiB|TB|G|T)(?![A-Za-z])\s*总量\s*[/／]\s*一年$/i)||
  q.match(/^\d+\s*[天日][-－]\s*(\d+(?:\.\d+)?)\s*(GiB|GB|TiB|TB|G|T)(?![A-Za-z])\s*[；;]/i);
 if(totalMatch)return toGB(totalMatch[1],totalMatch[2]);
 const yearlyMatch=q.match(/^(\d+(?:\.\d+)?)\s*(GiB|GB|TiB|TB|G|T)(?![A-Za-z])\s*[/／]\s*年$/i);
 if(yearlyMatch&&term?.months&&term.months%12===0)return toGB(yearlyMatch[1],yearlyMatch[2])*(term.months/12);
 const fixedPrefix=q.match(/^每\s*(\d+)\s*[天日]\s*(?:重置流量为|刷新流量为)?\s*(\d+(?:\.\d+)?)\s*(GiB|GB|TiB|TB|G|T)(?![A-Za-z])$/i);
 const fixedSuffix=fixedPrefix?null:q.match(/^(\d+(?:\.\d+)?)\s*(GiB|GB|TiB|TB|G|T)(?![A-Za-z])\s*[/／]\s*(\d+)\s*[天日]$/i);
 if(fixedPrefix||fixedSuffix){
  const fixedDays=Number(fixedPrefix?fixedPrefix[1]:fixedSuffix[3]);
  const fixedGB=toGB(fixedPrefix?fixedPrefix[2]:fixedSuffix[1],fixedPrefix?fixedPrefix[3]:fixedSuffix[2]);
  if(fixedDays>0&&fixedGB){
   if(term?.dayBasis==='explicit_days'){
    if(term.billingDays===fixedDays)return fixedGB;
    if(term.billingDays%fixedDays===0)return fixedGB*(term.billingDays/fixedDays);
    const cycles=Math.round(term.billingDays/fixedDays);
    if(cycles>=1&&Math.abs(term.billingDays-cycles*fixedDays)<=cycles*1.5)return fixedGB*cycles;
   }
   if(term?.months&&fixedDays>=28&&fixedDays<=31)return fixedGB*term.months;
  }
 }
 const monthly=monthlyQuota(plan);
 if(monthly){
  if(term?.months)return monthly*term.months;
  if(term?.dayBasis==='explicit_days'&&term.billingDays>=28&&term.billingDays<=31)return monthly;
  if(term?.dayBasis==='explicit_days'&&term.billingDays%30===0)return monthly*(term.billingDays/30);
 }
 const plainMatch=q.match(/^(\d+(?:\.\d+)?)\s*(GiB|GB|TiB|TB|G|T)(?![A-Za-z])$/i);
 if(plainMatch){
  const gb=toGB(plainMatch[1],plainMatch[2]);
  if(term?.months===1||(term?.dayBasis==='explicit_days'&&term.billingDays<=35)||ONE_TIME_PERIOD_RE.test(String(plan.billingPeriod||'').trim()))return gb;
  if(PERIOD_TOTAL_RESET_RE.test(r)||/[（(][^）)]*(?:周期流量|整期|总量|\d+\s*[天日])[^）)]*[）)]/.test(raw))return gb;
 }
 return null;
}
function tierKey(name){
 return String(name||'').normalize('NFKC').replace(/\s*[·・\-－/]\s*(?:月付|季付|半年付|年付|两年付|二年付|三年付|每月|每季|半年|每年|月卡|季卡|半年卡|年卡|\d+\s*个月)\s*$/i,'').trim().toLowerCase();
}
function plainQuotaGB(raw){
 if(typeof raw!=='string')return null;
 const trimmed=raw.trim();
 if(!trimmed||UNLIMITED_QUOTA_RE.test(trimmed)||EXCLUDED_QUOTA_RE.test(trimmed))return null;
 const q=cleanQuotaText(trimmed);
 const m=q.match(/^(\d+(?:\.\d+)?)\s*(GiB|GB|TiB|TB|G|T)(?![A-Za-z])$/i);
 return m?toGB(m[1],m[2]):null;
}
function siblingQuotaInference(plan,term,siblingPlans){
 if(!Array.isArray(siblingPlans)||siblingPlans.length<2||!term?.months||term.months<=1||!(plan?.amount>0))return null;
 const q=plainQuotaGB(plan.quota);
 if(q===null)return null;
 const tk=tierKey(plan.name);
 if(!tk)return null;
 const sib=siblingPlans.find(s=>{
  if(!s||s===plan||!(s.amount>0)||tierKey(s.name)!==tk)return false;
  const st=duration(s.billingPeriod);
  return st?.months===1&&plainQuotaGB(s.quota)!==null;
 });
 if(!sib)return null;
 const q1=plainQuotaGB(sib.quota);
 if(q===q1&&plan.amount>=sib.amount*term.months*0.5)return {allowance:q*term.months,monthly:q};
 if(q>=q1*term.months*0.8&&q<=q1*term.months*1.5)return {allowance:q,monthly:q/term.months};
 return null;
}
function resolveRecordPlanCurrency(plan,record){
 if(CURRENCIES.includes(plan?.currency))return plan.currency;
 const sym=plan?.currencySymbol;
 if(!sym||!record)return null;
 const plans=record.coreInfo?.pricing?.plans||[];
 const pricingText=JSON.stringify(record.coreInfo?.pricing||{});
 if(sym==='¥'||sym==='￥'){
  if(plans.some(p=>p.currency==='JPY')||/日元|JPY|円/.test(pricingText))return null;
  const payText=evidencedPaymentMethods(record.coreInfo?.payment).join(',');
  if(plans.some(p=>p.currency==='CNY')||/支付宝|alipay|微信|wechat|银联/i.test(payText)||/人民币|CNY/.test(pricingText))return 'CNY';
 }
 if(sym==='$'){
  if(plans.some(p=>['HKD','TWD'].includes(p.currency))||/港币|HKD|新台币|TWD/.test(pricingText))return null;
  if(plans.some(p=>p.currency==='USD')||/\bUSD\b|美元/.test(pricingText))return 'USD';
 }
 return null;
}
function planUnitPrices(plan,siblingPlans){
 if(!hasComparablePrice(plan))return null;
 const currency=CURRENCIES.includes(plan.currency)?plan.currency:null;
 const symbol=CURRENCY_SYMBOLS.includes(plan.currencySymbol)?plan.currencySymbol:null;
 if(!currency&&!symbol)return null;
 const term=duration(plan.billingPeriod);
 const allowance=periodAllowanceGB(plan,term)??siblingQuotaInference(plan,term,siblingPlans)?.allowance??null;
 const dailyAmount=term?positiveNumber(plan.amount/term.billingDays):null;
 const costPerGB=allowance?positiveNumber(plan.amount/allowance):null;
 if(dailyAmount===null&&costPerGB===null)return null;
 return {currency,currencySymbol:currency?null:symbol,dailyAmount,costPerGB,billingDays:term?.billingDays??null,dayBasis:term?.dayBasis??null,quotaGB:allowance??null};
}
function comparison(plan,currency,options={}){
 const allCurrencies=currency==='ALL';
 const planCurrency=CURRENCIES.includes(plan?.currency)?plan.currency:resolveRecordPlanCurrency(plan,options?.record);
 if((!allCurrencies&&(!CURRENCIES.includes(currency)||planCurrency!==currency))||(allCurrencies&&!CURRENCIES.includes(planCurrency))||!hasComparablePrice(plan))return null;
 if(!Object.hasOwn(PERIODS,plan.billingPeriod))return null;
 const months=PERIODS[plan.billingPeriod];
 const fx=allCurrencies?FX_TO_CNY[planCurrency]:1;
 const siblingPlans=options?.siblingPlans||options?.record?.coreInfo?.pricing?.plans;
 const inferredMonthly=monthlyQuota(plan)??(months>1?siblingQuotaInference(plan,{months},siblingPlans)?.monthly??null:plainQuotaGB(plan.quota));
 const monthly=(plan.amount/months)*fx,quota=inferredMonthly;
 return {monthlyAmount:monthly,monthlyQuotaGB:quota,costPerGB:quota?monthly/quota:null,months,formula:allCurrencies?`${plan.amount} ${planCurrency} * ${fx} / ${months}`:`${plan.amount} / ${months}`,basis:allCurrencies?'reference_fx_cny_equivalent':'advertised_calendar_month_equivalent',checkoutVerified:false,...(allCurrencies?{fxRateToCNY:fx,referenceCurrency:'CNY'}:{}),...(planCurrency&&!plan.currency?{resolvedCurrency:planCurrency}:{})};
}
// Compare the decimal representations before dividing or rounding the display price.
function decimal(value){
 const [mantissa,exponent='0']=String(value).split('e');
 const [whole,fraction='']=mantissa.split('.');
 return {digits:BigInt(whole+fraction),scale:fraction.length-Number(exponent)};
}
function withinBudget(amount,months,budget){
 if(budget===null)return true;
 const price=decimal(amount),scale=Math.max(price.scale,budget.scale);
 return price.digits*10n**BigInt(scale-price.scale)<=budget.digits*BigInt(months)*10n**BigInt(scale-budget.scale);
}
const RECOVERY_PORTALS=(()=>{const m=new Map();try{for(const s of require('../collection/official-entry-recovery.json').sites)if(s.recordId&&s.verifiedPortal)m.set(s.recordId,s.verifiedPortal);}catch{}try{for(const s of require('../deploy-service/two-site-native-login.cjs').specs)if(s.recordId&&s.portal)m.set(s.recordId,s.portal);}catch{}try{for(const [k,v] of require('./referral-extractor.cjs').VERIFIED_PORTAL_OVERRIDES||[])m.set(k,v);}catch{}return m;})();
function outbound(record,links){
 let official=safeUrl(record.coreInfo?.website?.url||record.officialUrl);
 if(official){const clean=new URL(official);for(const k of [...clean.searchParams.keys()])if(/^(?:aff|affid|affiliate|ref|referral|invite|invite_code|code)$/i.test(k))clean.searchParams.delete(k);if(clean.hash.includes('?')){const[route,params]=clean.hash.split('?'),search=new URLSearchParams(params);for(const k of [...search.keys()])if(/^(?:aff|affid|affiliate|ref|referral|invite|invite_code|code)$/i.test(k))search.delete(k);clean.hash=route+(search.size?'?'+search:'');}official=clean.href;}
 const ref=links.find(v=>v.recordId===record.id&&v.status==='verified_user_referral'&&v.owner==='user'&&v.sourceIds?.length&&Number.isFinite(Date.parse(v.verifiedAt))&&typeof v.disclosure==='string'&&v.disclosure.trim());
 if(ref){try{const u=new URL(ref.url),portal=RECOVERY_PORTALS.get(record.id);if(u.protocol==='https:'&&!u.username&&!u.password&&((official&&u.origin===new URL(official).origin)||(portal&&u.origin===portal)))return {url:u.href,type:'verified_user_referral',label:'用户推荐链接',disclosure:ref.disclosure,verifiedAt:ref.verifiedAt,sourceIds:ref.sourceIds};}catch{}}
 return {url:official,type:official?'official_fallback':'unavailable',label:official?'查看留存入口':'暂无可核实入口',disclosure:'未配置已核实的用户推荐链接；入口不含本系统添加的推荐参数，归属与当前有效性请核对详情。'};
}
function parseNeeds(input=''){
 const text=input.normalize('NFKC').trim();if(text.length>300)throw new QueryError('需求文本最长300字');
 if(!text)return {status:'empty',criterion:null,budget:null,currency:null,unparsed:''};
 let rest=text,budget=null,currency=null;const budgets=[];
 rest=rest.replace(/(?:每月\s*(\d+(?:\.\d{1,2})?)\s*(?:元|人民币)\s*(?:以内|以下|之内)|月预算\s*(\d+(?:\.\d{1,2})?)\s*(?:元|人民币)?)/g,(match,a,b)=>{budgets.push(Number(a||b));if(/元|人民币/.test(match))currency='CNY';return ' ';});
 if(budgets.length)budget=Math.min(...budgets);
 const criteria=[];
 for(const [value,pattern]of [['value',/流量性价比|性价比/g],['cheap',/便宜|低价/g],['stability',/稳定性|稳定/g],['speed',/速度快|速度|网速快/g]])rest=rest.replace(pattern,()=>{criteria.push(value);return ' ';});
 rest=rest.replace(/我想要|我需要|帮我找|我想找|想要|需要|推荐|找个|一个|套餐|机场|服务|一点|一些|比较|更|的|高|好|请|和|且|又|，|。|、|,|\s/g,'');
 const unique=[...new Set(criteria)];const ambiguous=unique.length>1;
 return {status:rest||ambiguous||(!unique.length&&budget===null)||budget===0?'unparsed':'parsed',criterion:unique[0]||null,budget,currency,unparsed:rest,reason:ambiguous?'同时指定多个排序需求，请选择一个；速度和稳定性需实测证据。':rest?'含有暂不支持的需求片段：'+rest:budget===0?'月预算须大于零。':null};
}
const PAYMENT_SEPARATOR=/[\/,、;；]+/;
function paymentKey(method){
 const name=method.trim().toLowerCase();
 if(/^(?:wechat(?:\s*pay)?|微信(?:支付)?(?:-(?:xk|potota))?)$/.test(name))return '微信支付';
 if(/^(?:alipay(?: 2)?|支付宝(?:国际|4|p|-tp通道)?)$/.test(name))return '支付宝';
 if(/^usdt(?:[\s-]+(?:trc20(?:-p)?|erc20|bep20|bsc|polygon)|等加密货币)?$/.test(name))return 'usdt';
 return name;
}
function evidencedPaymentMethods(payment){
 // Reviewed collectors retain specific affirmative statuses for checkout, wallet, or operator statements.
 const status=payment?.status;
 if(typeof status!=='string'||!status.trim()||/^(?:not_|unknown|unobserved|unsupported|unavailable)/.test(status)||payment.evidenceLevel==='unknown'||
    !Array.isArray(payment.sourceIds)||!payment.sourceIds.some(id=>typeof id==='string'&&id.trim())||!Array.isArray(payment.methods))return [];
 return payment.methods.filter(method=>typeof method==='string'&&method.trim());
}
function paymentKeys(payment){
 // Parenthetical notes may name excluded or unverified methods; match only the method labels.
 return new Set(evidencedPaymentMethods(payment).flatMap(method=>method.normalize('NFKC').replace(/\([^)]*\)/g,'').split(PAYMENT_SEPARATOR).map(paymentKey).filter(Boolean)));
}
function parsePaymentFilter(value=''){
 const text=value.normalize('NFKC').trim();
 if(value.length>80||text.length>80)throw new QueryError('支付方式筛选过长');
 if(!text)return [];
 const keys=[...new Set(text.split(PAYMENT_SEPARATOR).map(paymentKey).filter(Boolean))];
 if(!keys.length)throw new QueryError('请输入支付方式名称');
 return keys;
}
function makeNeedsSearch(service,{verifiedReferralLinks=[]}={}){
 const rankings=new WeakMap();
 function offersFor(snapshot,currency,criterion){
  let byRanking=rankings.get(snapshot);
  if(!byRanking){byRanking=new Map();rankings.set(snapshot,byRanking);}
  const key=currency+'|'+criterion;
  if(byRanking.has(key))return byRanking.get(key);
  const offers=snapshot.catalog.flatMap(record=>{
   const recordText=[record.id,record.name,record.officialUrl].join(' ').normalize('NFKC').toLowerCase();
   return (record.coreInfo?.pricing?.plans||[]).flatMap((plan,index)=>{
    const rank=comparison(plan,currency,{record});
    if(!rank||(criterion==='value'&&rank.costPerGB===null))return [];
    return [{record,recordText,planText:String(plan.name||'').normalize('NFKC').toLowerCase(),plan,index,rank}];
   });
  });
  const metric=criterion==='value'?'costPerGB':'monthlyAmount';
  offers.sort((a,b)=>a.rank[metric]-b.rank[metric]||a.rank.monthlyAmount-b.rank.monthlyAmount||a.record.id.localeCompare(b.record.id));
  byRanking.set(key,offers);
  return offers;
 }
 return {search(query={},links=verifiedReferralLinks){
  for(const key of Object.keys(query))if(!['criterion','currency','q','maxMonthly','needs','view','monthlyOnly','page','minQuotaGB','payment','ipType','unlock','lineType'].includes(key)||typeof query[key]!=='string')throw new QueryError('无效搜索参数：'+key);
  const ipType=(query.ipType||'').trim(),unlock=(query.unlock||'').trim(),lineType=(query.lineType||'').trim();
  if(ipType&&!VALID_IP_TYPES.has(ipType))throw new QueryError('无效 IP 类型筛选');
  if(unlock&&!VALID_UNLOCKS.has(unlock))throw new QueryError('无效应用解锁筛选');
  if(lineType&&!VALID_LINE_TYPES.has(lineType))throw new QueryError('无效线路类型筛选');
  const capFilter={ipType,unlock,lineType};
  const hasCapFilter=Boolean(ipType||unlock||lineType);
  const capsByRecord=new Map();
  const capsOf=record=>{if(!capsByRecord.has(record))capsByRecord.set(record,extractCapabilities(record));return capsByRecord.get(record);};
  const matchesCaps=record=>!hasCapFilter||matchesCapabilityFilter(capsOf(record),capFilter);
  const planView=query.view==='plans';
  if((query.view!==undefined&&!planView)||(!planView&&(query.monthlyOnly!==undefined||query.page!==undefined)))throw new QueryError('无效搜索展示类型');
  if(query.monthlyOnly!==undefined&&query.monthlyOnly!=='1')throw new QueryError('无效月付筛选');
  const requestedPage=Number(query.page??1),limit=12;
  if(query.page!==undefined&&(!/^\d+$/.test(query.page)||requestedPage<1||requestedPage>100000))throw new QueryError('无效套餐页码');
  const parsed=parseNeeds(query.needs);const criterion=parsed.criterion||query.criterion||'cheap',currency=query.currency||parsed.currency||'CNY',q=(query.q||'').normalize('NFKC').trim().toLowerCase();
  if(!['cheap','value','speed','stability'].includes(criterion)||(currency!=='ALL'&&!CURRENCIES.includes(currency))||q.length>200)throw new QueryError('无效搜索条件');
  const manualBudget=query.maxMonthly?Number(query.maxMonthly):null;if(manualBudget!==null&&(!/^\d+(?:\.\d{1,2})?$/.test(query.maxMonthly)||!Number.isFinite(manualBudget)||manualBudget<=0))throw new QueryError('月均预算必须为正数，最多两位小数');
  const minQuotaGB=query.minQuotaGB?Number(query.minQuotaGB):null;if(minQuotaGB!==null&&(!/^\d+(?:\.\d{1,2})?$/.test(query.minQuotaGB)||!Number.isFinite(minQuotaGB)||minQuotaGB<=0||minQuotaGB>100000))throw new QueryError('最低月流量必须为正数且不超过 100000 GB，最多两位小数');
  const paymentFilter=parsePaymentFilter(query.payment),paymentsByRecord=new Map();
  const matchesPayment=record=>{
   if(!paymentFilter.length)return true;
   if(!paymentsByRecord.has(record))paymentsByRecord.set(record,paymentKeys(record.coreInfo?.payment));
   return paymentFilter.every(method=>paymentsByRecord.get(record).has(method));
  };
  const paymentSummaryOf=record=>evidencedPaymentMethods(record.coreInfo?.payment).join(' / ')||null;
  const refundSummaryOf=record=>{const r=record?.coreInfo?.refund;if(!r||r.status==='not_confirmed')return null;return typeof r.summary==='string'&&r.summary.trim()?r.summary.trim():null;};
  const budget=manualBudget===null?parsed.budget:parsed.budget===null?manualBudget:Math.min(manualBudget,parsed.budget);
  const decimalBudget=budget===null||!Number.isFinite(budget)?null:decimal(budget);
  const matches=text=>!q||text.normalize('NFKC').toLowerCase().includes(q);
  const exported=service.rawExport();
  const rows=planView?exported.catalog:exported.catalog.filter(r=>matches([r.id,r.name,r.officialUrl].join(' ')));
  const result={criterion,currency,maxMonthly:budget,status:'ranked_advertised_prices',items:[],excludedCount:0,evidenceAsOf:exported.evidenceAsOf??service.evidenceAsOf,limitations:['仅比较有来源的页面标价，不是结算价、服务质量或购买建议。','只比较同一币种、明确自然月周期；按天、起价、附加包、额外收费和售罄套餐不参与。','流量性价比纳入明确每月流量额度（含 G/GB/GiB/TB，按 1 TB = 1024 GB 折算）；一次性、不限流量与冲突/未确认配额不参与月度流量排序。','保留采集日期；历史页面标价可能已变更，需访问入口核对。']};
  if(currency==='ALL')result.limitations.unshift('跨币种按静态参考汇率折算为 CNY 排序，实际结算以各站点原币种为准。');
  if(planView)Object.assign(result,{page:1,pages:1,total:0,snapshotId:exported.snapshotId});
  const currencyConflict=Boolean(parsed.currency&&parsed.currency!==currency&&!(currency==='ALL'&&parsed.currency==='CNY'));if(parsed.status==='unparsed'||currencyConflict)return {...result,status:'unparsed_needs',reason:'需求未完整解析，未按该需求推荐结果。'+(currencyConflict?'文本币种与手动币种冲突。':parsed.reason||'请使用便宜、性价比、速度、稳定或明确月预算。'),excludedCount:rows.length};
  if(parsed.status==='parsed')result.limitations.unshift(`文本需求已解析为：${{cheap:'便宜',value:'流量性价比',speed:'速度',stability:'稳定性'}[criterion]}${budget===null?'':`，月均预算不超过 ${budget} ${currency}`}。文本排序优先于下拉框；同时填写预算时取较低上限。`);
  if(['speed','stability'].includes(criterion))return {...result,status:'abstain',reason:'没有经过统一网络、地区、时段和样本口径验证的可比实测，不提供速度或稳定性排名。',excludedCount:rows.length};
  if(planView){
   const matchingCounts=new Map();
   const offers=offersFor(exported,currency,criterion).filter(({record,recordText,planText,plan,rank})=>{
    if((currency==='ALL'?(budget!==null&&rank.monthlyAmount>budget):!withinBudget(plan.amount,rank.months,decimalBudget))||(query.monthlyOnly&&rank.months!==1)||(minQuotaGB!==null&&(rank.monthlyQuotaGB===null||rank.monthlyQuotaGB<minQuotaGB))||!matchesPayment(record)||!matchesCaps(record)||(q&&!recordText.includes(q)&&!planText.includes(q)))return false;
    matchingCounts.set(record.id,(matchingCounts.get(record.id)||0)+1);
    return true;
   });
   const total=offers.length,pages=Math.max(1,Math.ceil(total/limit)),page=Math.min(pages,requestedPage);
   const items=offers.slice((page-1)*limit,page*limit).map(({record,plan,index,rank})=>({
    id:record.id,name:record.name,plan,comparison:rank,matchingPlanCount:matchingCounts.get(record.id),
    planKey:record.id+'-'+index,unitPrices:planUnitPrices(plan,record.coreInfo?.pricing?.plans),link:outbound(record,links),
    paymentSummary:paymentSummaryOf(record),refundSummary:refundSummaryOf(record),
    capabilities:capsOf(record),
    display:{quota:plan.conciseQuota||normalizeQuotaDisplay(plan.quota),billingPeriod:plan.concisePeriod||normalizePeriodDisplay(plan.billingPeriod),payment:normalizePaymentMethods(record.coreInfo?.payment).join(' · ')||'无',refund:normalizeRefundDisplay(record.coreInfo?.refund)}
   }));
   return {...result,total,pages,page,items,excludedCount:rows.length-matchingCounts.size,status:total?result.status:'insufficient_evidence'};
  }
  const metric=v=>criterion==='value'?v.comparison.costPerGB:v.comparison.monthlyAmount;
  const compare=(a,b)=>metric(a)-metric(b)||a.comparison.monthlyAmount-b.comparison.monthlyAmount;
  for(const record of rows){
   const plans=(record.coreInfo?.pricing?.plans||[])
    .map(plan=>({plan,comparison:comparison(plan,currency,{record})}))
    .filter(v=>v.comparison&&(criterion!=='value'||v.comparison.costPerGB!==null)&&(currency==='ALL'?(budget===null||v.comparison.monthlyAmount<=budget):withinBudget(v.plan.amount,v.comparison.months,decimalBudget))&&(minQuotaGB===null||(v.comparison.monthlyQuotaGB!==null&&v.comparison.monthlyQuotaGB>=minQuotaGB))&&matchesPayment(record)&&matchesCaps(record));
   if(!plans.length){result.excludedCount++;continue;}
   const [{plan,comparison:rank}]=plans.sort(compare);
   result.items.push({id:record.id,name:record.name,plan,comparison:rank,matchingPlanCount:plans.length,unitPrices:planUnitPrices(plan,record.coreInfo?.pricing?.plans),capabilities:capsOf(record),link:outbound(record,links)});
  }
  result.items.sort((a,b)=>metric(a)-metric(b)||a.id.localeCompare(b.id));
  if(!result.items.length)result.status='insufficient_evidence';return result;
 }};
}
module.exports={makeNeedsSearch,comparison,monthlyQuota,planUnitPrices,resolveRecordPlanCurrency,outbound,parseNeeds,paymentKeys,parsePaymentFilter};
