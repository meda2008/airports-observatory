'use strict';
const {planUnitPrices}=require('./needs-search.cjs');
// Concise customer-facing facts. No collection clocks, provenance or inferred scores.
const FALLBACK_AMOUNT_BASES=new Set(['advertised_starting_price_not_period_total','visible_default_option_total']);
function representativePlan(plans=[]){
 const valid=p=>Number.isFinite(p.amount)&&p.amount>0&&!p.addon&&p.soldOut!==true&&p.purchasable!==false;
 let eligible=plans.filter(p=>valid(p)&&p.amountBasis==='original_billing_period_total');
 if(!eligible.length)eligible=plans.filter(p=>valid(p)&&FALLBACK_AMOUNT_BASES.has(p.amountBasis));
 const first=eligible[0];if(!first)return null;
 return eligible.filter(p=>p.currency===first.currency&&p.currencySymbol===first.currencySymbol&&p.billingPeriod===first.billingPeriod).reduce((a,p)=>p.amount<a.amount?p:a,first);
}
function customerSummary(core={},facts=core){
 const originals=core.pricing?.plans||[],original=representativePlan(originals),selected=original?facts.pricing?.plans?.[originals.indexOf(original)]:null;
 const unitPrices=selected&&planUnitPrices(original,originals);
 return{price:selected?{name:selected.name,amount:selected.amount,...(selected.amountBasis==='advertised_starting_price_not_period_total'&&{amountBasis:selected.amountBasis}),currency:selected.currency||null,currencySymbol:selected.currencySymbol||null,billingPeriod:selected.billingPeriod,quota:selected.quota||null,...(unitPrices&&{unitPrices})}:null,paymentMethods:(facts.payment&&!(typeof facts.payment.status==='string'&&/^(?:not_|unknown|unobserved|unsupported|unavailable)/.test(facts.payment.status))&&facts.payment.evidenceLevel!=='unknown'&&Array.isArray(facts.payment.methods))?facts.payment.methods.filter(v=>typeof v==='string'&&v.trim()):[],refund:!facts.refund||['not_confirmed','unknown'].includes(facts.refund.status)?null:facts.refund.summary||null,...require('./performance-summary.cjs').performanceSummary(facts)};
}
module.exports={customerSummary,representativePlan};
