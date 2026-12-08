'use strict';

const PERIODS = [
  ['month_price', '月付'],
  ['quarter_price', '季付'],
  ['half_year_price', '半年付'],
  ['year_price', '年付'],
  ['two_year_price', '两年付'],
  ['three_year_price', '三年付'],
  ['onetime_price', '一次性']
];

function extract(s, { prior = {} } = {}) {
  if (!s?.evidenceId || !Number.isFinite(Date.parse(s.observedAt || s.capturedAt))) return null;
  if (s.metadata?.representation !== 'v2board_generic_native_plan_json') return null;
  let v;
  try { v = JSON.parse(s.body || s.text || ''); } catch { return null; }
  const rows = Array.isArray(v?.data) ? v.data : [];
  if (!rows.length || rows.length > 60) return null;
  const observedAt = s.observedAt || s.capturedAt;
  const plans = [];
  for (const r of rows) {
    if (r.show === 0 || typeof r.name !== 'string' || !r.name.trim()) continue;
    const baseName = r.name.trim();
    const quota = Number.isFinite(r.transfer_enable) && r.transfer_enable > 0 ? `${r.transfer_enable} GB/月（站方API）` : '官网未列明';
    for (const [field, period] of PERIODS) {
      if (!Number.isSafeInteger(r[field]) || r[field] <= 0) continue;
      plans.push({
        name: `${baseName} · ${period}`,
        productName: baseName,
        amount: r[field] / 100,
        amountBasis: 'original_billing_period_total',
        billingPeriod: period,
        currency: null,
        currencySymbol: '¥',
        currencyStatus: 'symbol_only_not_ISO_confirmed',
        quota,
        sourceIds: [s.evidenceId],
        sourceUrl: s.url,
        observedAt,
        checkoutVerified: false,
        priceStatus: 'advertised_not_checkout_verified'
      });
    }
  }
  if (!plans.length) return null;
  const core = prior.coreInfo || prior;
  const old = core.pricing || {};
  return {
    pricing: {
      ...old,
      status: 'advertised_not_checkout_verified',
      plans,
      observedAt,
      sourceIds: [s.evidenceId],
      checkoutVerified: false,
      limitation: '来自官网 V2Board 只读套餐接口；未下单或支付。'
    }
  };
}

module.exports = {
  recordIds: ['A032', 'A043', 'A152', 'A167'],
  fields: ['pricing'],
  supportsUrl: url => /\/api\/v1\/(?:guest|user)\/plan\/fetch$/.test(String(url || '')),
  extract
};
