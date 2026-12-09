'use strict';
const {buildConciseDisplay, normalizePaymentMethods, normalizeRefundDisplay, normalizeQuotaDisplay, normalizePeriodDisplay} = require('../lib/concise-display.cjs');

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeXml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function safeJsonLd(data) {
  return JSON.stringify(data).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026');
}

function parseConfiguredOrigin(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    const parsed = new URL(raw.trim());
    if ((parsed.protocol === 'https:' || parsed.protocol === 'http:') && !parsed.username && !parsed.password) {
      return parsed.origin;
    }
  } catch {}
  return null;
}

function requestOrigin(req, configuredOrigin = process.env.PUBLIC_ORIGIN, secure = Boolean(req?.socket?.encrypted)) {
  const fixed = parseConfiguredOrigin(configuredOrigin);
  if (fixed) return fixed;
  const host = String(req?.headers?.host || 'localhost').replace(/[^a-zA-Z0-9.:-]/g, '') || 'localhost';
  return `${secure ? 'https' : 'http'}://${host}`;
}

function formatPrice(plan) {
  if (!plan || !Number.isFinite(plan.amount)) return '暂无报价';
  const sym = {CNY: '¥', USD: '$', EUR: '€', GBP: '£', JPY: '¥', HKD: 'HK$', TWD: 'NT$'}[plan.currency] || plan.currencySymbol || '';
  const suffix = plan.amountBasis === 'advertised_starting_price_not_period_total' ? ' 起' : '';
  return `${sym}${plan.amount}${sym ? '' : ' ' + (plan.currency || '')}${suffix}`;
}

function conciseText(value) {
  return String(value ?? '')
    .replace(/\s*[（(](?:页面[^）)]*|原文[^）)]*|站方说明|详见条件|未明确[^）)]*|实际执行[^）)]*|原页面[^）)]*)[）)]/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function paymentLabel(payment) {
  const methods = normalizePaymentMethods(payment);
  return methods.length ? methods.join(' · ') : '无';
}

function refundLabel(refund) {
  return normalizeRefundDisplay(refund);
}

const SOCIAL_LINKS = [
  {name: 'X', handle: '@willi29230', url: 'https://x.com/willi29230'},
  {name: 'YouTube', handle: '@vigor-gpt', url: 'https://www.youtube.com/@vigor-gpt'},
  {name: 'TikTok', handle: '@meda.williams', url: 'https://www.tiktok.com/@meda.williams'}
];

function normalizeAdSenseClient(raw = process.env.GOOGLE_ADSENSE_CLIENT) {
  const val = String(raw || '').trim();
  return /^ca-pub-\d{10,20}$/.test(val) ? val : '';
}

function normalizeAdSenseSlot(raw) {
  const val = String(raw || '').trim();
  return /^\d{6,20}$/.test(val) ? val : '';
}

function renderAdsTxt({client = normalizeAdSenseClient()} = {}) {
  const safeClient = normalizeAdSenseClient(client);
  if (!safeClient) return '';
  const pubId = safeClient.replace(/^ca-/, '');
  return `google.com, ${pubId}, DIRECT, f08c47fec0942fa0\n`;
}

function renderAdSenseHeadTags(client = normalizeAdSenseClient()) {
  const safeClient = normalizeAdSenseClient(client);
  if (!safeClient) return '';
  return [
    `  <meta name="google-adsense-account" content="${safeClient}">`,
    `  <script async src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=${safeClient}" crossorigin="anonymous"></script>`
  ].join('\n');
}

function renderAdSenseUnit({client = normalizeAdSenseClient(), slot = '', label = '赞助广告'} = {}) {
  const safeClient = normalizeAdSenseClient(client);
  const safeSlot = normalizeAdSenseSlot(slot);
  if (!safeClient || !safeSlot) return '';
  return [
    `<aside class="ad-slot" aria-label="${escapeHtml(label)}">`,
    `  <ins class="adsbygoogle" style="display:block" data-ad-client="${safeClient}" data-ad-slot="${safeSlot}" data-ad-format="auto" data-full-width-responsive="true"></ins>`,
    `  <script>(adsbygoogle = window.adsbygoogle || []).push({});</script>`,
    `</aside>`
  ].join('\n');
}

function renderSocialLinksHtml() {
  return `<div class="footer-social" aria-label="关注我们">
        <a class="footer-social-link" href="https://x.com/willi29230" target="_blank" rel="noopener noreferrer" aria-label="X (@willi29230)"><svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true" fill="currentColor"><path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z"/></svg><span>X</span></a>
        <a class="footer-social-link" href="https://www.youtube.com/@vigor-gpt" target="_blank" rel="noopener noreferrer" aria-label="YouTube (@vigor-gpt)"><svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true" fill="currentColor"><path d="M23.498 6.186a3.016 3.016 0 0 0-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 0 0 .502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 0 0 2.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 0 0 2.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814zM9.545 15.568V8.432L15.818 12l-6.273 3.568z"/></svg><span>YouTube</span></a>
        <a class="footer-social-link" href="https://www.tiktok.com/@meda.williams" target="_blank" rel="noopener noreferrer" aria-label="TikTok (@meda.williams)"><svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true" fill="currentColor"><path d="M19.59 6.69a4.83 4.83 0 0 1-3.77-4.25V2h-3.45v13.67a2.89 2.89 0 0 1-2.88 2.5 2.89 2.89 0 0 1-2.89-2.89 2.89 2.89 0 0 1 2.89-2.89c.28 0 .54.04.79.1v-3.5a6.37 6.37 0 0 0-.79-.05A6.34 6.34 0 0 0 3.15 15a6.34 6.34 0 0 0 6.34 6.34 6.34 6.34 0 0 0 6.34-6.34V8.87a8.16 8.16 0 0 0 4.76 1.52v-3.4a4.85 4.85 0 0 1-1-.3z"/></svg><span>TikTok</span></a>
      </div>`;
}

function renderLayout({title, description, canonicalUrl, ogType = 'website', jsonLd = [], bodyHtml, adsenseClient = normalizeAdSenseClient(), adsenseSlot = process.env.GOOGLE_ADSENSE_SLOT_DETAIL}) {
  const ldTags = jsonLd
    .map((item) => `  <script type="application/ld+json">${safeJsonLd(item)}</script>`)
    .join('\n');
  const adsenseHead = renderAdSenseHeadTags(adsenseClient);
  const adsenseBlock = renderAdSenseUnit({client: adsenseClient, slot: adsenseSlot});
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${escapeHtml(title)}</title>
  <meta name="description" content="${escapeHtml(description)}">
  <link rel="canonical" href="${escapeHtml(canonicalUrl)}">
  <meta property="og:type" content="${escapeHtml(ogType)}">
  <meta property="og:site_name" content="航向 · 机场套餐目录与比价">
  <meta property="og:locale" content="zh_CN">
  <meta property="og:title" content="${escapeHtml(title)}">
  <meta property="og:description" content="${escapeHtml(description)}">
  <meta property="og:url" content="${escapeHtml(canonicalUrl)}">
  <meta name="twitter:card" content="summary">
  <meta name="twitter:title" content="${escapeHtml(title)}">
  <meta name="twitter:description" content="${escapeHtml(description)}">
  <link rel="stylesheet" href="/index.css">
${adsenseHead ? `${adsenseHead}
` : ''}${ldTags}
</head>
<body class="public-directory">
  <header class="header">
    <div class="header-inner">
      <a class="brand" href="/"><span class="directory-mark" aria-hidden="true"></span><span class="brand-title">航向</span></a>
      <nav aria-label="主导航" class="main-nav">
        <a href="/#compare">找套餐</a>
        <a href="/#catalog">机场列表</a>
        <a href="/guides">选购专题</a>
        <a href="/guides/under-20-cny">20元内推荐</a>
      </nav>
    </div>
  </header>
  <main class="detail-shell">
${bodyHtml}
${adsenseBlock ? `${adsenseBlock}
` : ''}  </main>
  <footer class="site-footer">
    <div class="footer-inner">
      <div class="footer-brand">
        <span class="brand-title">航向</span>
        <p>价格与条款以各站点实际结算页为准；部分入口含已披露的用户推荐链接。</p>
        <p><a href="/guides">全部选购专题</a> · <a href="/guides/established">老牌稳定</a> · <a href="/guides/fast">高速测速</a> · <a href="/guides/under-20-cny">20元内</a> · <a href="/guides/monthly">按月付费</a> · <a href="/guides/annual">便宜年付</a> · <a href="/guides/onetime">不限时按量</a> · <a href="/guides/multi-device">多设备</a> · <a href="/guides/refund">退款政策</a></p>
      </div>
      ${renderSocialLinksHtml()}
    </div>
  </footer>
</body>
</html>
`;
}

function renderAirportPage({record, link, origin, evidenceAsOf}) {
  const id = record.id;
  const name = record.name || '未命名机场';
  const canonicalUrl = `${origin}/airports/${encodeURIComponent(id)}`;
  const core = record.coreInfo || record;
  const disp = record.summary?.display || record.display || buildConciseDisplay(core, record.summary);
  const pricing = record.pricing || core.pricing || {};
  const plans = Array.isArray(pricing.plans) ? pricing.plans : [];
  const payText = disp.payment || paymentLabel(record.payment || core.payment);
  const refText = disp.refund || refundLabel(record.refund || core.refund);
  const asOf = (evidenceAsOf || record.updatedAt || pricing.observedAt || new Date().toISOString()).slice(0, 10);

  const validPricedPlans = plans.filter((p) => Number.isFinite(p?.amount) && p.amount > 0);
  const minPlan = validPricedPlans.slice().sort((a, b) => a.amount - b.amount)[0] || null;
  const minPriceLabel = minPlan ? `${formatPrice(minPlan)} / ${normalizePeriodDisplay(minPlan.billingPeriod)}` : '暂无报价';

  const year = asOf.slice(0, 4) || String(new Date().getFullYear());
  const summarySentence = `截至 ${asOf}，${name}共收录 ${plans.length} 款套餐，最低 ${minPriceLabel}；速度：${disp.speed || '无'}，稳定性：${disp.stability || '无'}；支付：${payText}；退款：${refText}。`;
  const title = `${name} 怎么样？${year} 套餐价格、速度稳定性与退款评测 · 航向`;
  const description = summarySentence.slice(0, 158);

  const isReferral = link?.type === 'verified_user_referral';
  const outboundHref = link?.url ? `/go/${encodeURIComponent(id)}` : '';
  const outboundRel = isReferral ? 'sponsored noopener noreferrer' : 'noopener noreferrer';

  const offers = validPricedPlans
    .filter((p) => p.currency)
    .slice(0, 20)
    .map((p) => ({
      '@type': 'Offer',
      name: p.name || '套餐',
      price: p.amount,
      priceCurrency: p.currency,
      availability: p.soldOut ? 'https://schema.org/OutOfStock' : 'https://schema.org/InStock',
      url: canonicalUrl
    }));

  const productLd = {
    '@context': 'https://schema.org',
    '@type': 'Product',
    name,
    sku: id,
    description: summarySentence,
    url: canonicalUrl,
    ...(offers.length
      ? {
          offers: {
            '@type': 'AggregateOffer',
            offerCount: offers.length,
            lowPrice: Math.min(...offers.map((o) => o.price)),
            highPrice: Math.max(...offers.map((o) => o.price)),
            priceCurrency: offers[0].priceCurrency,
            offers
          }
        }
      : {})
  };

  const airportFaqItems = [
    {
      q: `${name} 怎么样？速度和稳定性如何？`,
      a: `截至 ${asOf}，${name} 记录的测速表现为「${disp.speed || '暂无实测数据'}」，稳定性评估为「${disp.stability || '暂无记录'}」，可追溯运营历史为「${disp.operatingHistory || '暂无记录'}」。`
    },
    {
      q: `${name} 套餐多少钱？最低价格是多少？`,
      a: `截至 ${asOf}，${name} 已核验公开套餐共 ${plans.length} 款，最低标价为 ${minPriceLabel}（以官网实时结算页为准）。`
    },
    {
      q: `${name} 支持哪些支付方式？`,
      a: payText === '无' ? `${name} 暂未核实到公开支付方式记录，请以官网结算页为准。` : `${name} 当前记录支持的支付方式包括：${payText}。`
    },
    {
      q: `${name} 支持退款吗？退款政策是什么？`,
      a: refText === '无' ? `${name} 暂未核实到明确公开退款条款，购买前建议先查看官网服务条款或优先选择月付试用。` : `${name} 的公开退款条件为：${refText}。`
    }
  ];

  const faqLd = {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: airportFaqItems.map((item) => ({
      '@type': 'Question',
      name: item.q,
      acceptedAnswer: {'@type': 'Answer', text: item.a}
    }))
  };

  const breadcrumbLd = {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      {'@type': 'ListItem', position: 1, name: '首页', item: `${origin}/`},
      {'@type': 'ListItem', position: 2, name: '选购专题', item: `${origin}/guides`},
      {'@type': 'ListItem', position: 3, name, item: canonicalUrl}
    ]
  };

  const periods = [...new Set(plans.map((p) => p?.billingPeriod).filter(Boolean))];
  const candidatePeriod = record.summary?.price?.billingPeriod || minPlan?.billingPeriod || periods[0] || null;
  const primaryPeriod = candidatePeriod && periods.includes(candidatePeriod) ? candidatePeriod : null;
  const primaryPlans = primaryPeriod ? plans.filter((p) => p?.billingPeriod === primaryPeriod) : plans;
  const otherPlans = primaryPeriod ? plans.filter((p) => p?.billingPeriod !== primaryPeriod) : [];
  const primaryPeriodLabel = primaryPeriod ? normalizePeriodDisplay(primaryPeriod) : '';

  const renderPlanRows = (rows) =>
    rows.length
      ? rows
          .map((p) => {
            const periodLabel = p.concisePeriod || normalizePeriodDisplay(p.billingPeriod);
            const periodTag = periodLabel && periodLabel !== '无' ? `<small> / ${escapeHtml(periodLabel)}</small>` : '';
            const soldOutTag = p.soldOut ? '<small class="sold-out">售罄</small>' : '';
            return `            <tr>
              <td>${escapeHtml(p.name || '套餐')}${soldOutTag}</td>
              <td class="table-price">${escapeHtml(formatPrice(p))}${periodTag}</td>
              <td>${escapeHtml(p.conciseQuota || normalizeQuotaDisplay(p.quota))}</td>
              <td>${escapeHtml(Number.isFinite(p.maxDevices) && p.maxDevices > 0 ? p.maxDevices + '台' : (conciseText(p.deviceLimit) || '无'))}</td>
            </tr>`;
          })
          .join('\n')
      : '            <tr><td colspan="4" class="empty-state">无</td></tr>';

  const primaryRowsHtml = renderPlanRows(primaryPlans);
  const otherPlansHtml = otherPlans.length
    ? `
      <details class="detail-notes-collapse other-plans-collapse">
        <summary>查看其他周期套餐（${otherPlans.length} 组）</summary>
        <div class="table-wrap" tabindex="0" role="region" aria-label="其他周期套餐表">
          <table class="plan-table">
            <thead><tr><th scope="col">套餐</th><th scope="col">价格</th><th scope="col">流量</th><th scope="col">设备</th></tr></thead>
            <tbody>
${renderPlanRows(otherPlans)}
            </tbody>
          </table>
        </div>
      </details>`
    : '';
  const plansHeadingText =
    primaryPeriodLabel && otherPlans.length
      ? `套餐价格（${primaryPlans.length} 组 · ${primaryPeriodLabel}）`
      : `套餐价格（${plans.length} 组）`;

  const bodyHtml = `
    <div class="detail-nav">
      <a class="back-link" href="/#compare">← 返回首页比价</a>
      <a class="back-link" href="/#/airport/${encodeURIComponent(id)}">切换周期筛选视图</a>
    </div>
    <section class="detail-top">
      <div class="detail-head-bar">
        <div>
          <div class="detail-badges"><span class="record-scope-tag">更新于 ${escapeHtml(asOf)}</span></div>
          <h1>${escapeHtml(name)}</h1>
        </div>
        <div class="detail-action-group">
          ${outboundHref ? `<a class="button" href="${escapeHtml(outboundHref)}" target="_blank" rel="${outboundRel}">${isReferral ? '推荐直达官网 ↗' : '访问官网 ↗'}</a>` : '<span class="button-disabled">无入口</span>'}
          ${isReferral ? '<small class="affiliate-note">推荐链接</small>' : ''}
        </div>
      </div>
      <p class="detail-price">${escapeHtml(minPriceLabel)}</p>
    </section>
    <section class="key-facts">
      <div class="key-fact"><h2>速度</h2><p>${escapeHtml(disp.speed || '无')}</p></div>
      <div class="key-fact"><h2>稳定性</h2><p>${escapeHtml(disp.stability || '无')}</p></div>
      <div class="key-fact"><h2>运营历史</h2><p>${escapeHtml(disp.operatingHistory || '无')}</p></div>
      <div class="key-fact"><h2>支付方式</h2><p>${escapeHtml(payText)}</p></div>
      <div class="key-fact"><h2>退款条件</h2><p>${escapeHtml(refText)}</p></div>
    </section>
    <section class="plans-section">
      <div class="plans-heading"><h2>${escapeHtml(plansHeadingText)}</h2></div>
      <div class="table-wrap" tabindex="0" role="region" aria-label="套餐价格表">
        <table class="plan-table">
          <thead><tr><th scope="col">套餐</th><th scope="col">价格</th><th scope="col">流量</th><th scope="col">设备</th></tr></thead>
          <tbody>
${primaryRowsHtml}
          </tbody>
        </table>
      </div>${otherPlansHtml}
    </section>
${renderFaqSectionHtml(`${name} 常见问题`, airportFaqItems)}
${renderGuideLinksNav()}`;

  return renderLayout({title, description, canonicalUrl, ogType: 'product', jsonLd: [productLd, faqLd, breadcrumbLd], bodyHtml});
}

const GUIDES = {
  'under-10-cny': {
    slug: 'under-10-cny',
    shortLabel: '10元内入门',
    title: '10 元以内入门高性价比机场推荐与比价榜单',
    description: '汇总月均预算 10 元人民币以内的已复核机场套餐，跨币种统一折算人民币，适合轻度日常与备用线路选购。',
    mode: 'search',
    query: {view: 'plans', currency: 'ALL', maxMonthly: '10', criterion: 'value', page: '1'}
  },
  'under-20-cny': {
    slug: 'under-20-cny',
    shortLabel: '20元内推荐',
    title: '20 元以内高性价比机场推荐与比价榜单',
    description: '汇总月均预算 20 元人民币以内的已复核机场套餐，跨币种统一折算人民币，支持按月均与每 GB 费用对比。',
    mode: 'search',
    query: {view: 'plans', currency: 'ALL', maxMonthly: '20', criterion: 'value', page: '1'}
  },
  monthly: {
    slug: 'monthly',
    shortLabel: '按月付费',
    title: '支持按月付费（低试错成本）的机场套餐对比',
    description: '筛选提供月付周期的已复核机场套餐，跨币种折算人民币按价格排序，降低首次购买的年付锁定期风险。',
    mode: 'search',
    query: {view: 'plans', currency: 'ALL', monthlyOnly: '1', criterion: 'cheap', page: '1'}
  },
  'high-traffic': {
    slug: 'high-traffic',
    shortLabel: '500GB+大流量',
    title: '500GB 以上大流量机场套餐推荐与对比',
    description: '精选每月 500GB 以上大流量机场套餐，跨币种折算人民币同台对比月均价与每 GB 单价。',
    mode: 'search',
    query: {view: 'plans', currency: 'ALL', minQuotaGB: '500', criterion: 'value', page: '1'}
  },
  onetime: {
    slug: 'onetime',
    shortLabel: '不限时按量包',
    title: '不限时按量流量包机场套餐汇总与对比',
    description: '汇总提供一次性流量包、不限时按量计费的已复核机场套餐，适合低频使用或作为主力机场的长期备用。',
    mode: 'onetime'
  },
  alipay: {
    slug: 'alipay',
    shortLabel: '支付宝付款',
    title: '支持支付宝付款的机场套餐汇总与对比',
    description: '筛选支持支付宝付款的已复核机场套餐，透明对比周期标价、流量额度、每 GB 成本与退款政策。',
    mode: 'search',
    query: {view: 'plans', currency: 'ALL', payment: '支付宝', criterion: 'cheap', page: '1'}
  },
  wechat: {
    slug: 'wechat',
    shortLabel: '微信支付',
    title: '支持微信支付的机场套餐汇总与对比',
    description: '筛选支持微信支付的已复核机场套餐，跨币种折算人民币同台对比价格、流量额度与退款政策。',
    mode: 'search',
    query: {view: 'plans', currency: 'ALL', payment: '微信', criterion: 'cheap', page: '1'}
  },
  usdt: {
    slug: 'usdt',
    shortLabel: 'USDT 付款',
    title: '支持 USDT 加密货币付款的机场套餐汇总',
    description: '筛选支持 USDT 等加密货币结算的已复核机场套餐，透明展示公开标价、流量额度与退款说明。',
    mode: 'search',
    query: {view: 'plans', currency: 'ALL', payment: 'USDT', criterion: 'cheap', page: '1'}
  },
  refund: {
    slug: 'refund',
    shortLabel: '有条件退款',
    title: '公开说明有条件退款政策的机场汇总与对比',
    description: '筛选在公开条款中明示可申请退款条件（如时限或流量阈值内退款）的已复核机场，并原文展示退款前提。',
    mode: 'refund'
  },
  established: {
    slug: 'established',
    shortLabel: '老牌稳定',
    title: '老牌稳定机场推荐与运营历史对比榜单',
    description: '筛选可追溯运营历史较长或长期稳定性表现良好的已复核机场，对比运营年份、速度记录与入门套餐价格，降低新站跑路风险。',
    mode: 'established'
  },
  fast: {
    slug: 'fast',
    shortLabel: '高速测速',
    title: '高速机场测速表现与套餐价格对比榜单',
    description: '汇总已记录实测高速表现（100 Mbps 以上）的机场套餐，同台对比测速数值、稳定性、流量额度与参考价格。',
    mode: 'fast'
  },
  'multi-device': {
    slug: 'multi-device',
    shortLabel: '多设备共享',
    title: '支持多设备/不限设备同时在线的机场套餐对比',
    description: '筛选支持 5 台以上或不限设备数同时在线的已复核机场套餐，适合电脑、手机、平板多端或家庭共享场景。',
    mode: 'multi-device'
  },
  'under-50-cny': {
    slug: 'under-50-cny',
    shortLabel: '50元内进阶',
    title: '50 元以内中高端稳定机场套餐推荐与比价',
    description: '汇总月均预算 50 元人民币以内的已复核机场套餐，兼顾大流量、多端支持与稳定性，适合主力日常与远程办公。',
    mode: 'search',
    query: {view: 'plans', currency: 'ALL', maxMonthly: '50', criterion: 'value', page: '1'}
  },
  annual: {
    slug: 'annual',
    shortLabel: '便宜年付',
    title: '高性价比年付机场套餐汇总与折合月均对比',
    description: '筛选提供年付周期的已复核机场套餐，透明对比年付总价、折合月均费用与流量额度，方便已试用满意后锁定优惠。',
    mode: 'annual'
  }
};

function renderFaqSectionHtml(heading, faqItems = []) {
  if (!Array.isArray(faqItems) || !faqItems.length) return '';
  const itemsHtml = faqItems
    .map(
      (item) => `        <details class="detail-notes-collapse faq-item">
          <summary>${escapeHtml(item.q)}</summary>
          <p class="faq-answer">${escapeHtml(item.a)}</p>
        </details>`
    )
    .join('\n');
  return `    <section class="plans-section seo-faq" aria-label="${escapeHtml(heading)}">
      <div class="plans-heading"><h2>${escapeHtml(heading)}</h2></div>
      <div class="faq-list">
${itemsHtml}
      </div>
    </section>`;
}

function parseSpeedMbps(speedText) {
  const s = String(speedText || '');
  const m = s.match(/(\d+(?:\.\d+)?)\s*Gbps/i);
  if (m) return Number(m[1]) * 1000;
  const m2 = s.match(/(\d+(?:\.\d+)?)\s*Mbps/i);
  if (m2) return Number(m2[1]);
  return NaN;
}

function parseStartYear(historyText) {
  const m = String(historyText || '').match(/(20\d{2})/);
  return m ? Number(m[1]) : NaN;
}

function collectEstablishedItems(catalogItems = [], outboundFn, verifiedReferralLinks = []) {
  const rows = [];
  for (const record of catalogItems) {
    const core = record.coreInfo || record;
    const disp = record.summary?.display || record.display || buildConciseDisplay(core, record.summary);
    const startYear = parseStartYear(disp.operatingHistory);
    const isStable = disp.stability === '稳定';
    if (!(Number.isFinite(startYear) && startYear <= 2023) && !isStable) continue;
    const plans = (core.pricing?.plans || []).filter((p) => Number.isFinite(p?.amount) && p.amount > 0 && p.soldOut !== true && p.purchasable !== false && !p.addon);
    const minPlan = plans.slice().sort((a, b) => a.amount - b.amount)[0] || null;
    const link = outboundFn ? outboundFn(record, verifiedReferralLinks) : null;
    rows.push({
      id: record.id,
      name: record.name || record.id,
      startYear: Number.isFinite(startYear) ? startYear : 9999,
      operatingHistory: disp.operatingHistory || '无',
      stability: disp.stability || '无',
      speed: disp.speed || '无',
      paymentSummary: disp.payment || paymentLabel(core.payment),
      plan: minPlan,
      link
    });
  }
  rows.sort((a, b) => a.startYear - b.startYear || (a.stability === '稳定' ? 0 : 1) - (b.stability === '稳定' ? 0 : 1) || (a.plan?.amount ?? 1e9) - (b.plan?.amount ?? 1e9));
  return rows;
}

function extractSpeedRecord(core, disp) {
  const directMbps = parseSpeedMbps(disp?.speed);
  if (Number.isFinite(directMbps) && directMbps >= 100) {
    return {mbps: directMbps, label: disp.speed, verified: true};
  }
  const speedObj = core?.speed;
  if (!speedObj || typeof speedObj !== 'object') return null;
  const candidates = [];
  const pushFrom = (arr, verified) => {
    if (!Array.isArray(arr)) return;
    for (const item of arr) {
      const nums = [item?.downloadMbps, item?.medianMbps, item?.valueMbps, item?.advertisedSpeedMbps].filter((n) => Number.isFinite(n) && n >= 100);
      if (nums.length) {
        candidates.push({mbps: Math.max(...nums), verified});
      } else {
        const text = `${item?.summary || ''} ${item?.quote || ''} ${item?.valueText || ''}`;
        const m = parseSpeedMbps(text);
        if (Number.isFinite(m) && m >= 100) candidates.push({mbps: m, verified});
      }
    }
  };
  pushFrom(speedObj.verifiedReports, true);
  pushFrom(speedObj.speedTestReports, true);
  pushFrom(speedObj.externalReports, false);
  pushFrom(speedObj.advertised, false);
  if (!candidates.length) return null;
  candidates.sort((a, b) => (a.verified === b.verified ? b.mbps - a.mbps : a.verified ? -1 : 1));
  const best = candidates[0];
  return {mbps: best.mbps, label: best.verified ? `${Math.round(best.mbps)} Mbps` : `${Math.round(best.mbps)} Mbps（公开标称）`, verified: best.verified};
}

function collectFastItems(catalogItems = [], outboundFn, verifiedReferralLinks = []) {
  const rows = [];
  for (const record of catalogItems) {
    const core = record.coreInfo || record;
    const disp = record.summary?.display || record.display || buildConciseDisplay(core, record.summary);
    const speedRec = extractSpeedRecord(core, disp);
    if (!speedRec) continue;
    const plans = (core.pricing?.plans || []).filter((p) => Number.isFinite(p?.amount) && p.amount > 0 && p.soldOut !== true && p.purchasable !== false && !p.addon);
    const minPlan = plans.slice().sort((a, b) => a.amount - b.amount)[0] || null;
    const link = outboundFn ? outboundFn(record, verifiedReferralLinks) : null;
    rows.push({
      id: record.id,
      name: record.name || record.id,
      mbps: speedRec.mbps,
      verified: speedRec.verified,
      speed: speedRec.label,
      stability: disp.stability || '无',
      operatingHistory: disp.operatingHistory || '无',
      paymentSummary: disp.payment || paymentLabel(core.payment),
      plan: minPlan,
      link
    });
  }
  rows.sort((a, b) => (a.verified === b.verified ? b.mbps - a.mbps : a.verified ? -1 : 1) || (a.plan?.amount ?? 1e9) - (b.plan?.amount ?? 1e9));
  return rows;
}

function collectMultiDeviceItems(catalogItems = [], outboundFn, verifiedReferralLinks = []) {
  const rows = [];
  for (const record of catalogItems) {
    const core = record.coreInfo || record;
    const plans = (core.pricing?.plans || []).filter((p) => Number.isFinite(p?.amount) && p.amount > 0 && p.soldOut !== true && p.purchasable !== false && !p.addon);
    const paySummary = paymentLabel(core.payment);
    const link = outboundFn ? outboundFn(record, verifiedReferralLinks) : null;
    for (const plan of plans) {
      const devRaw = plan.maxDevices ?? plan.deviceLimit ?? '';
      const devStr = String(devRaw).trim();
      const numDev = typeof devRaw === 'number' ? devRaw : (devStr.match(/(\d+)/) ? Number(devStr.match(/(\d+)/)[1]) : NaN);
      const isUnlimited = /(不限|无限|unlimited)/i.test(devStr);
      if (!isUnlimited && !(Number.isFinite(numDev) && numDev >= 5)) continue;
      rows.push({
        id: record.id,
        name: record.name || record.id,
        plan,
        deviceLabel: isUnlimited ? '不限' : `${numDev} 台`,
        paymentSummary: paySummary,
        link
      });
    }
  }
  rows.sort((a, b) => a.plan.amount - b.plan.amount || String(a.id).localeCompare(String(b.id)));
  return rows;
}

function collectAnnualItems(catalogItems = [], outboundFn, verifiedReferralLinks = []) {
  const rows = [];
  for (const record of catalogItems) {
    const core = record.coreInfo || record;
    const plans = (core.pricing?.plans || []).filter((p) => Number.isFinite(p?.amount) && p.amount > 0 && p.soldOut !== true && p.purchasable !== false && !p.addon);
    const paySummary = paymentLabel(core.payment);
    const link = outboundFn ? outboundFn(record, verifiedReferralLinks) : null;
    for (const plan of plans) {
      const bp = String(plan.billingPeriod || '');
      if (!/(年付|年|year|annual)/i.test(bp) || /半年/.test(bp)) continue;
      rows.push({
        id: record.id,
        name: record.name || record.id,
        plan,
        paymentSummary: paySummary,
        link
      });
    }
  }
  rows.sort((a, b) => a.plan.amount - b.plan.amount || String(a.id).localeCompare(String(b.id)));
  return rows;
}

function buildGuideFaqs(def, {asOf, totalCount}) {
  return [
    {
      q: `${def.title} 的排序和数据来源是什么？`,
      a: `本专题榜单截至 ${asOf} 共筛选出 ${totalCount} 条已复核记录，所有价格、流量、支付与退款条款均来自各服务商公开页面核验，不收取推广费干预排名。`
    },
    {
      q: `首次选择${def.shortLabel}机场时有哪些避坑建议？`,
      a: '建议优先对比单月折算成本与流量额度，首次购买尽量选择月付或低额周期验证线路质量，同时点击机场名称查看退款条件与历史运营记录。'
    },
    {
      q: '专题里的套餐价格和官网不一致怎么办？',
      a: '航向会定期自动更新公开报价，但部分服务商可能临时调整促销或汇率，实际价格请以点击直达后的官网实时结算页为准。'
    }
  ];
}

function renderGuideLinksNav(currentSlug = '') {
  const links = Object.values(GUIDES)
    .filter((g) => g.slug !== currentSlug)
    .map((g) => `<a class="chip guide-chip" href="/guides/${escapeHtml(g.slug)}">${escapeHtml(g.shortLabel)}</a>`)
    .join('\n        ');
  return `    <section class="plans-section" aria-label="更多选购专题">
      <div class="plans-heading"><h2>更多选购专题</h2></div>
      <div class="guide-chips-row">
        ${links}
      </div>
    </section>`;
}

function collectOnetimeItems(catalogItems = [], outboundFn, verifiedReferralLinks = []) {
  const rows = [];
  for (const record of catalogItems) {
    const plans = record?.coreInfo?.pricing?.plans || [];
    const link = outboundFn ? outboundFn(record, verifiedReferralLinks) : null;
    const paySummary = paymentLabel(record?.coreInfo?.payment);
    for (const plan of plans) {
      if (!Number.isFinite(plan?.amount) || plan.amount <= 0) continue;
      if (plan.soldOut === true || plan.purchasable === false || plan.addon) continue;
      const bp = String(plan.billingPeriod || '');
      const nm = String(plan.name || '');
      if (!/(一次性|不限时|按量|onetime|one[- ]?time)/i.test(`${bp} ${nm}`)) continue;
      if (/(年付|月付|季付|半年)/.test(bp) && !/不限时/.test(`${bp} ${nm}`)) continue;
      rows.push({
        id: record.id,
        name: record.name || record.id,
        plan,
        paymentSummary: paySummary,
        link
      });
    }
  }
  rows.sort((a, b) => a.plan.amount - b.plan.amount || String(a.id).localeCompare(String(b.id)));
  return rows;
}

function collectRefundItems(catalogItems = [], outboundFn, verifiedReferralLinks = []) {
  const rows = [];
  for (const record of catalogItems) {
    const refund = record?.coreInfo?.refund;
    if (!refund || refund.status === 'not_confirmed') continue;
    const summary = String(refund.summary || '').trim();
    if (!summary) continue;
    if (/(不提供任何.*退款|不支持退款|概不退款|明确不提供.*退款|一经售出.*不退|所有商品.*不退)/.test(summary)) continue;
    if (!/(可申请.*退款|支持.*退款|按比例退款|原路退款|全额退款|(\d+|[一二三七十]+)(天|日|小时)内.*退)/.test(summary)) continue;
    const plans = (record?.coreInfo?.pricing?.plans || []).filter((p) => Number.isFinite(p?.amount) && p.amount > 0 && p.soldOut !== true && p.purchasable !== false && !p.addon);
    const minPlan = plans.slice().sort((a, b) => a.amount - b.amount)[0] || null;
    const link = outboundFn ? outboundFn(record, verifiedReferralLinks) : null;
    rows.push({
      id: record.id,
      name: record.name || record.id,
      plan: minPlan,
      paymentSummary: paymentLabel(record?.coreInfo?.payment),
      refundSummary: summary,
      link
    });
  }
  rows.sort((a, b) => (a.plan?.amount ?? 1e9) - (b.plan?.amount ?? 1e9) || String(a.id).localeCompare(String(b.id)));
  return rows;
}

function renderGuidesIndexPage({origin, evidenceAsOf}) {
  const asOf = String(evidenceAsOf || new Date().toISOString()).slice(0, 10);
  const canonicalUrl = `${origin}/guides`;
  const allGuides = Object.values(GUIDES);
  const title = '机场选购专题榜单大全 · 航向';
  const description = '按预算、月付、不限时按量包、大流量、支付宝/微信/USDT 与退款政策分类整理的已复核机场比价专题。';

  const collectionLd = {
    '@context': 'https://schema.org',
    '@type': 'CollectionPage',
    name: title,
    description,
    url: canonicalUrl,
    mainEntity: {
      '@type': 'ItemList',
      numberOfItems: allGuides.length,
      itemListElement: allGuides.map((g, idx) => ({
        '@type': 'ListItem',
        position: idx + 1,
        name: g.title,
        url: `${origin}/guides/${g.slug}`
      }))
    }
  };

  const cardsHtml = allGuides
    .map(
      (g) => `      <article class="key-fact">
        <h2><a href="/guides/${escapeHtml(g.slug)}">${escapeHtml(g.title)}</a></h2>
        <p>${escapeHtml(g.description)}</p>
        <p><a class="button" href="/guides/${escapeHtml(g.slug)}">查看榜单 →</a></p>
      </article>`
    )
    .join('\n');

  const bodyHtml = `
    <div class="detail-nav">
      <a class="back-link" href="/#compare">← 返回交互式筛选</a>
    </div>
    <section class="detail-top">
      <div class="detail-badges"><span class="record-scope-tag">选购专题目录 · 更新于 ${escapeHtml(asOf)}</span></div>
      <h1>机场选购专题榜单</h1>
      <p class="detail-price">共 ${allGuides.length} 个高频选购场景专题</p>
      <p>${escapeHtml(description)}</p>
    </section>
    <section class="key-facts" aria-label="专题列表">
${cardsHtml}
    </section>`;

  return renderLayout({title, description, canonicalUrl, jsonLd: [collectionLd], bodyHtml});
}

function renderGuidePage({slug, searchEngine, catalogItems = [], outboundFn, verifiedReferralLinks = [], origin, evidenceAsOf}) {
  const def = GUIDES[slug];
  if (!def) return null;

  let items = [];
  let totalCount = 0;
  let resultEvidenceAsOf = evidenceAsOf;

  if (def.mode === 'onetime') {
    const matched = collectOnetimeItems(catalogItems, outboundFn, verifiedReferralLinks);
    totalCount = matched.length;
    items = matched.slice(0, 25);
  } else if (def.mode === 'refund') {
    const matched = collectRefundItems(catalogItems, outboundFn, verifiedReferralLinks);
    totalCount = matched.length;
    items = matched.slice(0, 25);
  } else if (def.mode === 'established') {
    const matched = collectEstablishedItems(catalogItems, outboundFn, verifiedReferralLinks);
    totalCount = matched.length;
    items = matched.slice(0, 25);
  } else if (def.mode === 'fast') {
    const matched = collectFastItems(catalogItems, outboundFn, verifiedReferralLinks);
    totalCount = matched.length;
    items = matched.slice(0, 25);
  } else if (def.mode === 'multi-device') {
    const matched = collectMultiDeviceItems(catalogItems, outboundFn, verifiedReferralLinks);
    totalCount = matched.length;
    items = matched.slice(0, 25);
  } else if (def.mode === 'annual') {
    const matched = collectAnnualItems(catalogItems, outboundFn, verifiedReferralLinks);
    totalCount = matched.length;
    items = matched.slice(0, 25);
  } else {
    const result = searchEngine.search(def.query);
    items = Array.isArray(result.items) ? result.items.slice(0, 20) : [];
    totalCount = result.total ?? items.length;
    resultEvidenceAsOf = evidenceAsOf || result.evidenceAsOf;
  }

  const asOf = (resultEvidenceAsOf || new Date().toISOString()).slice(0, 10);
  const year = asOf.slice(0, 4) || String(new Date().getFullYear());
  const datedTitle = def.title.startsWith(year) ? def.title : `${year} ${def.title}`;
  const canonicalUrl = `${origin}/guides/${def.slug}`;
  const guideFaqs = buildGuideFaqs(def, {asOf, totalCount});
  const guideFaqLd = {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: guideFaqs.map((item) => ({
      '@type': 'Question',
      name: item.q,
      acceptedAnswer: {'@type': 'Answer', text: item.a}
    }))
  };
  const guideBreadcrumbLd = {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      {'@type': 'ListItem', position: 1, name: '首页', item: `${origin}/`},
      {'@type': 'ListItem', position: 2, name: '选购专题', item: `${origin}/guides`},
      {'@type': 'ListItem', position: 3, name: def.shortLabel, item: canonicalUrl}
    ]
  };

  const itemListLd = {
    '@context': 'https://schema.org',
    '@type': 'ItemList',
    name: def.title,
    description: def.description,
    url: canonicalUrl,
    numberOfItems: items.length,
    itemListElement: items.map((item, idx) => ({
      '@type': 'ListItem',
      position: idx + 1,
      name: `${item.name}${item.plan?.name ? ' · ' + item.plan.name : ''}`,
      url: `${origin}/airports/${encodeURIComponent(item.id)}`
    }))
  };

  let tableHeadHtml;
  let rowsHtml;

  if (def.mode === 'refund') {
    tableHeadHtml = '<tr><th scope="col">机场</th><th scope="col">参考最低标价</th><th scope="col">支付方式</th><th scope="col">公开退款条款摘要</th><th scope="col">直达</th></tr>';
    rowsHtml = items.length
      ? items
          .map((item) => {
            const isRef = item.link?.type === 'verified_user_referral';
            const rel = isRef ? 'sponsored noopener noreferrer' : 'noopener noreferrer';
            const priceText = item.plan ? `${formatPrice(item.plan)} / ${item.plan.billingPeriod || '周期'}` : '详见详情页';
            return `            <tr>
              <td><a class="offer-name" href="/airports/${encodeURIComponent(item.id)}">${escapeHtml(item.name)}</a></td>
              <td class="table-price">${escapeHtml(priceText)}</td>
              <td>${escapeHtml(item.paymentSummary || '无')}</td>
              <td>${escapeHtml(normalizeRefundDisplay(null, item.refundSummary))}</td>
              <td><a class="button offer-visit" href="/go/${encodeURIComponent(item.id)}" target="_blank" rel="${rel}">${isRef ? '推荐直达 ↗' : '官网 ↗'}</a></td>
            </tr>`;
          })
          .join('\n')
      : '            <tr><td colspan="5">当前快照暂无符合条件的机场。</td></tr>';
  } else if (def.mode === 'established' || def.mode === 'fast') {
    tableHeadHtml = '<tr><th scope="col">机场</th><th scope="col">运营历史</th><th scope="col">速度</th><th scope="col">稳定性</th><th scope="col">参考最低标价</th><th scope="col">直达</th></tr>';
    rowsHtml = items.length
      ? items
          .map((item) => {
            const isRef = item.link?.type === 'verified_user_referral';
            const rel = isRef ? 'sponsored noopener noreferrer' : 'noopener noreferrer';
            const priceText = item.plan ? `${formatPrice(item.plan)} / ${normalizePeriodDisplay(item.plan.billingPeriod)}` : '详见详情页';
            return `            <tr>
              <td><a class="offer-name" href="/airports/${encodeURIComponent(item.id)}">${escapeHtml(item.name)}</a></td>
              <td>${escapeHtml(item.operatingHistory || '无')}</td>
              <td>${escapeHtml(item.speed || '无')}</td>
              <td>${escapeHtml(item.stability || '无')}</td>
              <td class="table-price">${escapeHtml(priceText)}</td>
              <td><a class="button offer-visit" href="/go/${encodeURIComponent(item.id)}" target="_blank" rel="${rel}">${isRef ? '推荐直达 ↗' : '官网 ↗'}</a></td>
            </tr>`;
          })
          .join('\n')
      : '            <tr><td colspan="6">当前快照暂无符合条件的机场。</td></tr>';
  } else if (def.mode === 'multi-device') {
    tableHeadHtml = '<tr><th scope="col">机场与套餐</th><th scope="col">标价</th><th scope="col">设备数</th><th scope="col">流量</th><th scope="col">支付方式</th><th scope="col">直达</th></tr>';
    rowsHtml = items.length
      ? items
          .map((item) => {
            const isRef = item.link?.type === 'verified_user_referral';
            const rel = isRef ? 'sponsored noopener noreferrer' : 'noopener noreferrer';
            return `            <tr>
              <td><a class="offer-name" href="/airports/${encodeURIComponent(item.id)}">${escapeHtml(item.name)}</a><small class="guide-plan-sub">${escapeHtml(conciseText(item.plan?.name || ''))}</small></td>
              <td class="table-price">${escapeHtml(formatPrice(item.plan))}<small>${escapeHtml(normalizePeriodDisplay(item.plan?.billingPeriod || ''))}</small></td>
              <td>${escapeHtml(item.deviceLabel)}</td>
              <td>${escapeHtml(normalizeQuotaDisplay(item.plan?.quota))}</td>
              <td>${escapeHtml(item.paymentSummary || '无')}</td>
              <td><a class="button offer-visit" href="/go/${encodeURIComponent(item.id)}" target="_blank" rel="${rel}">${isRef ? '推荐直达 ↗' : '官网 ↗'}</a></td>
            </tr>`;
          })
          .join('\n')
      : '            <tr><td colspan="6">当前快照暂无符合条件的套餐。</td></tr>';
  } else if (def.mode === 'annual') {
    tableHeadHtml = '<tr><th scope="col">机场与年付套餐</th><th scope="col">年付标价</th><th scope="col">折合月均</th><th scope="col">流量</th><th scope="col">支付方式</th><th scope="col">直达</th></tr>';
    rowsHtml = items.length
      ? items
          .map((item) => {
            const isRef = item.link?.type === 'verified_user_referral';
            const rel = isRef ? 'sponsored noopener noreferrer' : 'noopener noreferrer';
            const monthlyApprox = Number.isFinite(item.plan?.amount) ? `${formatPrice({...item.plan, amount: Number((item.plan.amount / 12).toFixed(1))})}/月` : '—';
            return `            <tr>
              <td><a class="offer-name" href="/airports/${encodeURIComponent(item.id)}">${escapeHtml(item.name)}</a><small class="guide-plan-sub">${escapeHtml(conciseText(item.plan?.name || ''))}</small></td>
              <td class="table-price">${escapeHtml(formatPrice(item.plan))}</td>
              <td>${escapeHtml(monthlyApprox)}</td>
              <td>${escapeHtml(normalizeQuotaDisplay(item.plan?.quota))}</td>
              <td>${escapeHtml(item.paymentSummary || '无')}</td>
              <td><a class="button offer-visit" href="/go/${encodeURIComponent(item.id)}" target="_blank" rel="${rel}">${isRef ? '推荐直达 ↗' : '官网 ↗'}</a></td>
            </tr>`;
          })
          .join('\n')
      : '            <tr><td colspan="6">当前快照暂无符合条件的年付套餐。</td></tr>';
  } else if (def.mode === 'onetime') {
    tableHeadHtml = '<tr><th scope="col">机场与流量包</th><th scope="col">标价</th><th scope="col">计费周期说明</th><th scope="col">流量额度</th><th scope="col">支付方式</th><th scope="col">直达</th></tr>';
    rowsHtml = items.length
      ? items
          .map((item) => {
            const isRef = item.link?.type === 'verified_user_referral';
            const rel = isRef ? 'sponsored noopener noreferrer' : 'noopener noreferrer';
            return `            <tr>
              <td><a class="offer-name" href="/airports/${encodeURIComponent(item.id)}">${escapeHtml(item.name)}</a><small class="guide-plan-sub">${escapeHtml(conciseText(item.plan?.name || ''))}</small></td>
              <td class="table-price">${escapeHtml(formatPrice(item.plan))}</td>
              <td>${escapeHtml(normalizePeriodDisplay(item.plan?.billingPeriod || '一次性'))}</td>
              <td>${escapeHtml(normalizeQuotaDisplay(item.plan?.quota))}</td>
              <td>${escapeHtml(item.paymentSummary || '无')}</td>
              <td><a class="button offer-visit" href="/go/${encodeURIComponent(item.id)}" target="_blank" rel="${rel}">${isRef ? '推荐直达 ↗' : '官网 ↗'}</a></td>
            </tr>`;
          })
          .join('\n')
      : '            <tr><td colspan="6">当前快照暂无符合条件的按量流量包。</td></tr>';
  } else {
    tableHeadHtml = '<tr><th scope="col">机场与套餐</th><th scope="col">标价（折合月均）</th><th scope="col">流量</th><th scope="col">每 GB</th><th scope="col">支付方式</th><th scope="col">直达</th></tr>';
    rowsHtml = items.length
      ? items
          .map((item) => {
            const isRef = item.link?.type === 'verified_user_referral';
            const rel = isRef ? 'sponsored noopener noreferrer' : 'noopener noreferrer';
            const monthlyCny = Number.isFinite(item.comparison?.monthlyAmount) ? `¥${item.comparison.monthlyAmount.toFixed(1)}/月` : '—';
            const perGb = Number.isFinite(item.unitPrices?.costPerGB) ? `${item.unitPrices.costPerGB.toFixed(3)}` : '—';
            return `            <tr>
              <td><a class="offer-name" href="/airports/${encodeURIComponent(item.id)}">${escapeHtml(item.name)}</a><small class="guide-plan-sub">${escapeHtml(conciseText(item.plan?.name || ''))}</small></td>
              <td class="table-price">${escapeHtml(formatPrice(item.plan))}<small>${escapeHtml(item.plan?.billingPeriod || '')} · 约 ${escapeHtml(monthlyCny)}</small></td>
              <td>${escapeHtml(item.display?.quota || normalizeQuotaDisplay(item.plan?.quota))}</td>
              <td>${escapeHtml(perGb)}</td>
              <td>${escapeHtml(item.display?.payment || '无')}</td>
              <td><a class="button offer-visit" href="/go/${encodeURIComponent(item.id)}" target="_blank" rel="${rel}">${isRef ? '推荐直达 ↗' : '官网 ↗'}</a></td>
            </tr>`;
          })
          .join('\n')
      : '            <tr><td colspan="6">当前快照暂无符合条件的套餐。</td></tr>';
  }

  const bodyHtml = `
    <div class="detail-nav">
      <a class="back-link" href="/guides">← 全部选购专题</a>
      <a class="back-link" href="/#compare">返回交互式筛选</a>
    </div>
    <section class="detail-top">
      <div class="detail-badges"><span class="record-scope-tag">专题比价榜单 · 更新于 ${escapeHtml(asOf)}</span></div>
      <h1>${escapeHtml(datedTitle)}</h1>
      <p class="detail-price">共匹配 ${escapeHtml(totalCount)} ${['refund', 'established', 'fast'].includes(def.mode) ? '家已复核机场' : '款已复核套餐'}</p>
      <p>${escapeHtml(def.description)}</p>
    </section>
    <section class="plans-section">
      <div class="table-wrap" tabindex="0" role="region" aria-label="${escapeHtml(datedTitle)}">
        <table class="plan-table">
          <thead>${tableHeadHtml}</thead>
          <tbody>
${rowsHtml}
          </tbody>
        </table>
      </div>
    </section>
${renderFaqSectionHtml('常见选购问题', guideFaqs)}
${renderGuideLinksNav(def.slug)}`;

  return renderLayout({title: `${datedTitle} · 航向`, description: def.description, canonicalUrl, jsonLd: [itemListLd, guideFaqLd, guideBreadcrumbLd], bodyHtml});
}

function renderRobotsTxt({origin}) {
  return [
    'User-agent: *',
    'Allow: /',
    'Allow: /airports/',
    'Allow: /guides',
    'Allow: /guides/',
    'Allow: /llms.txt',
    'Disallow: /console',
    'Disallow: /api/',
    'Disallow: /go/',
    'Disallow: /internal/',
    'Disallow: /assistance',
    '',
    `Sitemap: ${origin}/sitemap.xml`,
    ''
  ].join('\n');
}

function renderSitemapXml({origin, items = [], lastmod}) {
  const dateStr = String(lastmod || new Date().toISOString()).slice(0, 10);
  const urls = [
    {loc: `${origin}/`, changefreq: 'daily', priority: '1.0'},
    {loc: `${origin}/guides`, changefreq: 'daily', priority: '0.95'},
    ...Object.keys(GUIDES).map((slug) => ({loc: `${origin}/guides/${slug}`, changefreq: 'daily', priority: '0.9'})),
    ...items
      .filter((r) => /^A\d{3}$/.test(r?.id || ''))
      .map((r) => ({loc: `${origin}/airports/${encodeURIComponent(r.id)}`, changefreq: 'weekly', priority: '0.8'}))
  ];
  const entries = urls
    .map(
      (u) =>
        `  <url>\n    <loc>${escapeXml(u.loc)}</loc>\n    <lastmod>${escapeXml(dateStr)}</lastmod>\n    <changefreq>${u.changefreq}</changefreq>\n    <priority>${u.priority}</priority>\n  </url>`
    )
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${entries}\n</urlset>\n`;
}

function renderLlmsTxt({origin, items = [], evidenceAsOf}) {
  const asOf = String(evidenceAsOf || new Date().toISOString()).slice(0, 10);
  const lines = [
    '# 航向 · Airports Observatory',
    '',
    '> 专注于机场（代理服务）公开标价核验、流量折算对比、支付方式与退款条款透明展示的独立比价目录。',
    '',
    `- 快照更新时间: ${asOf}`,
    `- 收录主目录机场数: ${items.length}`,
    '- 数据口径: 仅展示来源可追溯的公开页面标价；按自然月折算月均，跨币种按静态参考汇率折算为 CNY 排序；未知或未核实字段明确保留，不收推广费干预排名。',
    '',
    '## 核心页面与选购专题',
    `- [交互式套餐比价首页](${origin}/)`,
    `- [全部机场选购专题榜单](${origin}/guides)`,
    ...Object.values(GUIDES).map((g) => `- [${g.title}](${origin}/guides/${g.slug})`),
    '',
    '## 已收录机场详情页（部分示例）',
    ...items.slice(0, 50).map((r) => `- [${r.name || '机场详情'}](${origin}/airports/${encodeURIComponent(r.id)})`),
    ''
  ];
  return lines.join('\n');
}

module.exports = {
  GUIDES,
  requestOrigin,
  renderAirportPage,
  renderGuidesIndexPage,
  renderGuidePage,
  renderRobotsTxt,
  renderSitemapXml,
  renderLlmsTxt,
  SOCIAL_LINKS,
  normalizeAdSenseClient,
  normalizeAdSenseSlot,
  renderAdsTxt,
  renderAdSenseHeadTags,
  renderAdSenseUnit
};
