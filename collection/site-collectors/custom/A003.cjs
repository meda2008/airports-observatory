'use strict';
const {WhmcsSiteCollector} = require('../../../lib/site-collectors-factory.cjs');

const PERIOD_MAP = Object.freeze({
  '每月': '月付',
  '每季': '季付',
  '每半年': '半年付',
  '每年': '年付'
});

function parseImmTelecomCartText(text, {group = '', observedAt = new Date().toISOString(), sourceId = null} = {}) {
  const blocks = String(text || '')
    .split(/立即订购/)
    .map((chunk) => chunk.split(/\r?\n/).map((l) => l.trim()).filter(Boolean))
    .filter((lines) => lines.length >= 2);

  const plans = [];
  for (const lines of blocks) {
    const priceIndex = lines.findIndex((l) => /^￥\s*(\d+(?:\.\d{1,2})?)\s*CNY$/i.test(l));
    if (priceIndex < 1) continue;
    const priceMatch = lines[priceIndex].match(/^￥\s*(\d+(?:\.\d{1,2})?)\s*CNY$/i);
    const amount = Number(priceMatch[1]);
    if (!Number.isFinite(amount)) continue;

    const name = lines[0];
    const details = lines.slice(1, priceIndex);
    const rawPeriod = lines[priceIndex + 1] || '';
    const quota = details.find((l) => /流量/.test(l)) || null;
    const rate = details.find((l) => /Gbps|Mbps|速率/i.test(l)) || null;
    const device = details.find((l) => /IP|设备/i.test(l)) || null;
    const billingPeriod = PERIOD_MAP[rawPeriod] || (/有效期一年/.test(quota || '') ? '年付' : '周期待确认');
    const restrictions = details.filter((l) => l !== quota && l !== device);

    plans.push({
      name,
      group: group || (/^Basic\b/i.test(name) ? 'Basic' : /^Standard\b/i.test(name) ? 'Standard' : null),
      amount,
      amountBasis: 'original_billing_period_total',
      currency: 'CNY',
      currencySymbol: '￥',
      currencyStatus: 'confirmed_explicit_iso',
      billingPeriod,
      quota,
      advertisedRate: rate,
      deviceLimit: device,
      maxDevices: null,
      soldOut: false,
      restrictions,
      priceStatus: 'advertised_not_checkout_verified',
      checkoutVerified: false,
      observedAt,
      ...(sourceId ? {sourceIds: [sourceId]} : {})
    });
  }
  return plans;
}

class ImmTelecomSiteCollector extends WhmcsSiteCollector {
  getPublicFallbackPaths() {
    return ['/cart.php?gid=4', '/cart.php?gid=1'];
  }

  extractHints(snapshot, sourceId) {
    const base = super.extractHints(snapshot, sourceId);
    const parsed = parseImmTelecomCartText(snapshot.text, {
      observedAt: snapshot.capturedAt,
      sourceId
    });
    for (const p of parsed) {
      base.push({
        field: 'pricing',
        kind: 'whmcs_structured_plan',
        quote: `${p.name} · ￥${p.amount}CNY / ${p.billingPeriod} · ${p.quota || ''}`.trim(),
        sourceId,
        observedAt: snapshot.capturedAt,
        independentlyVerified: false,
        amount: p.amount,
        currency: p.currency,
        currencySymbol: p.currencySymbol,
        billingPeriod: p.billingPeriod,
        plan: p
      });
    }
    return base;
  }
}

module.exports = ImmTelecomSiteCollector;
module.exports.ImmTelecomSiteCollector = ImmTelecomSiteCollector;
module.exports.parseImmTelecomCartText = parseImmTelecomCartText;
