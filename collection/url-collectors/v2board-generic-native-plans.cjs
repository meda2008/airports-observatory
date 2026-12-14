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

const ISO_CURRENCIES = new Set(['CNY', 'USD', 'EUR', 'GBP', 'JPY', 'HKD', 'TWD']);

const PAYMENT_PATTERNS = [
  [/支付宝|alipay/i, '支付宝'],
  [/微信|wechat|wxpay/i, '微信支付'],
  [/usdt|trc20|erc20|bep20|crypto|加密货币|虚拟币/i, 'USDT'],
  [/stripe/i, 'Stripe'],
  [/paypal/i, 'PayPal'],
  [/apples*pay/i, 'Apple Pay'],
  [/银联|unionpay/i, '银联'],
  [/信用卡|visa|mastercard|银行卡/i, '银行卡']
];

const CLIENT_PATTERNS = [
  [/clashs*verge|clashs*meta|mihomo|clash/i, 'Clash / Mihomo'],
  [/shadowrocket|小火箭/i, 'Shadowrocket'],
  [/sing-?box/i, 'sing-box'],
  [/v2rayn|v2rayng|v2ray/i, 'V2Ray'],
  [/surge/i, 'Surge'],
  [/quantumults*x|圈s*x/i, 'Quantumult X'],
  [/stash/i, 'Stash'],
  [/loon/i, 'Loon'],
  [/nekobox|nekoray/i, 'NekoBox']
];

function findGuestConfigCurrency(observations = []) {
  for (const obs of observations || []) {
    if (obs?.metadata?.representation !== 'v2board_generic_native_guest_config_json') continue;
    try {
      const parsed = JSON.parse(obs.body || obs.text || '');
      const d = parsed?.data || {};
      const iso = typeof d.currency === 'string' && ISO_CURRENCIES.has(d.currency.trim().toUpperCase())
        ? d.currency.trim().toUpperCase()
        : null;
      const symbol = typeof d.currency_symbol === 'string' && d.currency_symbol.trim()
        ? d.currency_symbol.trim()
        : null;
      if (iso || symbol) return { currency: iso, currencySymbol: symbol };
    } catch {}
  }
  return { currency: null, currencySymbol: null };
}

function extractPlans(s, { prior = {}, observations = [] } = {}) {
  let v;
  try { v = JSON.parse(s.body || s.text || ''); } catch { return null; }
  const rows = Array.isArray(v?.data) ? v.data : [];
  if (!rows.length || rows.length > 60) return null;
  const observedAt = s.observedAt || s.capturedAt;
  const cfgCurrency = findGuestConfigCurrency(observations);
  const currency = cfgCurrency.currency || null;
  const currencySymbol = cfgCurrency.currencySymbol || '¥';
  const currencyStatus = currency ? 'iso_confirmed_by_api' : 'symbol_only_not_ISO_confirmed';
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
        currency,
        currencySymbol,
        currencyStatus,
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

function extractPaymentMethods(s, { prior = {} } = {}) {
  let v;
  try { v = JSON.parse(s.body || s.text || ''); } catch { return null; }
  const rows = Array.isArray(v?.data) ? v.data : [];
  if (!rows.length) return null;
  const methods = [];
  for (const row of rows) {
    const raw = [row?.name, row?.payment].filter((x) => typeof x === 'string' && x.trim()).join(' ');
    if (!raw) continue;
    let matched = false;
    for (const [re, label] of PAYMENT_PATTERNS) {
      if (re.test(raw)) {
        if (!methods.includes(label)) methods.push(label);
        matched = true;
      }
    }
    if (!matched && typeof row?.name === 'string' && row.name.trim() && row.name.trim().length <= 30) {
      const clean = row.name.trim();
      if (!methods.includes(clean)) methods.push(clean);
    }
  }
  if (!methods.length) return null;
  const observedAt = s.observedAt || s.capturedAt;
  const core = prior.coreInfo || prior;
  const old = core.payment || {};
  return {
    payment: {
      ...old,
      status: 'page_observed_unverified',
      evidenceLevel: 'api_observed_unverified',
      methods,
      summary: `站方只读支付接口列出：${methods.join(' / ')}（未建单或付款）。`,
      observedAt,
      sourceIds: [s.evidenceId],
      sourceUrl: s.url,
      checkoutVerified: false
    }
  };
}

function extractKnowledgeClients(s, { prior = {} } = {}) {
  let v;
  try { v = JSON.parse(s.body || s.text || ''); } catch { return null; }
  const text = JSON.stringify(v?.data || '');
  if (!text || text.length < 4) return null;
  const clients = [];
  for (const [re, label] of CLIENT_PATTERNS) {
    if (re.test(text) && !clients.includes(label)) clients.push(label);
  }
  if (!clients.length) return null;
  const observedAt = s.observedAt || s.capturedAt;
  const core = prior.coreInfo || prior;
  const old = core.compatibility || {};
  return {
    compatibility: {
      ...old,
      status: 'operator_statement_unverified',
      clients,
      summary: `站方使用文档提及客户端：${clients.join(' / ')}。`,
      observedAt,
      sourceIds: [s.evidenceId],
      sourceUrl: s.url
    }
  };
}

function extract(s, context = {}) {
  if (!s?.evidenceId || !Number.isFinite(Date.parse(s.observedAt || s.capturedAt))) return null;
  const rep = s.metadata?.representation;
  if (rep === 'v2board_generic_native_plan_json') return extractPlans(s, context);
  if (rep === 'v2board_generic_native_payment_methods_json') return extractPaymentMethods(s, context);
  if (rep === 'v2board_generic_native_knowledge_json') return extractKnowledgeClients(s, context);
  return null;
}

module.exports = {
  recordIds: ['A032', 'A043', 'A152', 'A167'],
  fields: ['pricing', 'payment', 'compatibility'],
  supportsUrl: url => /\/api\/v1\/(?:guest|user)\/(?:plan\/fetch|order\/getPaymentMethod|knowledge\/fetch|notice\/fetch|comm\/config)(?:\?|$)/.test(String(url || '')),
  extract
};
