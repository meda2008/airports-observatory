'use strict';
const {buildConciseDisplay, normalizePaymentMethods, normalizeRefundDisplay, normalizeQuotaDisplay, normalizePeriodDisplay} = require('../lib/concise-display.cjs');
const {extractCapabilities} = require('../lib/capability-tags.cjs');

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
  return JSON.stringify(data).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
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

const DEFAULT_INDEXNOW_KEY = 'f4c8a9e2b7d14036a5e8c2f91b6d4a73';

function resolveIndexNowKey(raw = process.env.INDEXNOW_KEY) {
  const val = String(raw || '').trim();
  return /^[a-f0-9]{32}$/i.test(val) ? val.toLowerCase() : DEFAULT_INDEXNOW_KEY;
}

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
  <link rel="icon" type="image/svg+xml" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='8' fill='%232563eb'/%3E%3Cpath d='M9 22l7-14 7 14-7-4-7 4z' fill='%23fff'/%3E%3C/svg%3E">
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
  <script src="/theme-toggle.js"></script>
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
        <a href="/methodology">数据口径</a>
        <button id="theme-toggle" class="theme-toggle" type="button" aria-label="切换明暗主题" title="切换明暗主题">深色</button>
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
        <p><a href="/guides">全部选购专题</a> · <a href="/guides/native-ip">原生/家宽IP</a> · <a href="/guides/ai-unlock">AI/ChatGPT解锁</a> · <a href="/guides/iepl">IEPL专线</a> · <a href="/guides/established">老牌稳定</a> · <a href="/guides/fast">高速测速</a> · <a href="/guides/under-10-cny">10元内</a> · <a href="/guides/under-20-cny">20元内</a> · <a href="/guides/under-50-cny">50元内</a> · <a href="/guides/high-traffic">大流量</a> · <a href="/guides/monthly">按月付费</a> · <a href="/guides/annual">便宜年付</a> · <a href="/guides/onetime">不限时按量</a> · <a href="/guides/multi-device">多设备</a> · <a href="/guides/alipay">支付宝</a> · <a href="/guides/wechat">微信支付</a> · <a href="/guides/usdt">USDT</a> · <a href="/guides/refund">退款政策</a> · <a href="/methodology">数据口径</a> · <a href="/privacy">隐私政策</a> · <a href="/terms">免责声明</a> · <a href="/contact">联系我们</a></p>
      </div>
      ${renderSocialLinksHtml()}
    </div>
  </footer>
</body>
</html>
`;
}

const FX_REF_TO_CNY = {CNY: 1, USD: 7.25, EUR: 7.85, GBP: 9.2, HKD: 0.93, TWD: 0.225, JPY: 0.048};
const SYM_TO_CUR = {'¥': 'CNY', '￥': 'CNY', '$': 'USD', 'US$': 'USD', 'HK$': 'HKD', 'NT$': 'TWD', '€': 'EUR', '£': 'GBP'};
const PERIOD_TO_MONTHS = {月付: 1, 季付: 3, 半年付: 6, 半年: 6, 年付: 12, 两年付: 24, 三年付: 36};

function inferPlanCurrency(plan) {
  if (plan?.currency && FX_REF_TO_CNY[plan.currency]) return plan.currency;
  const sym = String(plan?.currencySymbol || '').trim();
  return SYM_TO_CUR[sym] || null;
}

function planCnyAmount(plan) {
  if (!plan || !Number.isFinite(plan.amount) || plan.amount <= 0) return Infinity;
  const cur = inferPlanCurrency(plan);
  const fx = (cur && FX_REF_TO_CNY[cur]) || 1;
  return plan.amount * fx;
}

function estimatePlanMonthlyCny(plan) {
  if (!plan || !Number.isFinite(plan.amount) || plan.amount <= 0) return NaN;
  const cur = inferPlanCurrency(plan) || 'CNY';
  const fx = FX_REF_TO_CNY[cur] || 1;
  const bp = String(plan.billingPeriod || '').trim();
  const months = PERIOD_TO_MONTHS[bp] || (/年/.test(bp) && !/半年/.test(bp) ? 12 : /半年/.test(bp) ? 6 : /季/.test(bp) ? 3 : 1);
  return (plan.amount * fx) / months;
}

function findSimilarAirports(record, catalogItems = [], limit = 4) {
  if (!Array.isArray(catalogItems) || !catalogItems.length) return [];
  const selfPlans = (record?.pricing?.plans || record?.coreInfo?.pricing?.plans || []).filter((p) => Number.isFinite(p?.amount) && p.amount > 0 && !p.soldOut && !p.addon);
  const selfMonthly = selfPlans.length ? Math.min(...selfPlans.map(estimatePlanMonthlyCny).filter(Number.isFinite)) : NaN;
  const selfName = String(record?.name || '').trim().toLowerCase();
  const seenNames = new Set([selfName]);
  const candidates = [];

  for (const item of catalogItems) {
    if (!item || item.id === record.id || !/^A\d{3}$/.test(item.id || '')) continue;
    const itemName = String(item.name || '').trim();
    if (!itemName || seenNames.has(itemName.toLowerCase())) continue;
    const plans = (item?.coreInfo?.pricing?.plans || item?.pricing?.plans || []).filter((p) => Number.isFinite(p?.amount) && p.amount > 0 && !p.soldOut && !p.addon);
    if (!plans.length) continue;
    const minPlan = plans.slice().sort((a, b) => estimatePlanMonthlyCny(a) - estimatePlanMonthlyCny(b))[0];
    const monthlyCny = estimatePlanMonthlyCny(minPlan);
    if (!Number.isFinite(monthlyCny)) continue;
    const diff = Number.isFinite(selfMonthly) ? Math.abs(monthlyCny - selfMonthly) : monthlyCny;
    seenNames.add(itemName.toLowerCase());
    candidates.push({
      id: item.id,
      name: itemName,
      monthlyCny,
      minPriceLabel: `${formatPrice(minPlan)} / ${normalizePeriodDisplay(minPlan.billingPeriod)}`,
      planCount: plans.length,
      diff
    });
  }
  candidates.sort((a, b) => a.diff - b.diff || String(a.id).localeCompare(String(b.id)));
  return candidates.slice(0, limit);
}

function renderAnswerBricksHtml(bricks = [], ariaLabel = '核心结论速览') {
  if (!Array.isArray(bricks) || !bricks.length) return '';
  const blocks = bricks
    .map(
      (b) => `      <article class="geo-brick">
        <h2>${escapeHtml(b.q)}</h2>
        <p class="geo-brick-lead">${escapeHtml(b.lead)}</p>
        ${Array.isArray(b.params) && b.params.length ? `<ul class="geo-params">\n${b.params.map((p) => `          <li>${escapeHtml(p)}</li>`).join('\n')}\n        </ul>` : ''}
      </article>`
    )
    .join('\n');
  return `    <section class="plans-section geo-bricks" aria-label="${escapeHtml(ariaLabel)}">
${blocks}
    </section>`;
}

function renderRelatedAirportsHtml(similarAirports = [], currentName = '') {
  if (!Array.isArray(similarAirports) || !similarAirports.length) return '';
  const cards = similarAirports
    .map(
      (a) => `        <a class="related-airport-card" href="/airports/${encodeURIComponent(a.id)}">
          <strong>${escapeHtml(a.name)}</strong>
          <span>最低 ${escapeHtml(a.minPriceLabel)} · 收录 ${escapeHtml(a.planCount)} 款套餐</span>
        </a>`
    )
    .join('\n');
  return `    <section class="plans-section related-airports-section" aria-label="同价位替代方案">
      <div class="plans-heading"><h2>和 ${escapeHtml(currentName)} 同价位的替代机场对比</h2></div>
      <div class="related-airports-grid">
${cards}
      </div>
    </section>`;
}

function buildEditorialVerificationReview({
  name,
  asOf,
  origin,
  summarySentence,
  plans,
  validPricedPlans,
  minPriceLabel,
  payText,
  refText,
  disp,
  deviceValues,
  deviceSummary
}) {
  const hasVal = (v) => Boolean(v && v !== '无');
  const checks = [
    {
      ok: validPricedPlans.length > 0,
      pos: `已核验 ${plans.length} 款公开套餐（最低 ${minPriceLabel}）`,
      neg: '暂缺可比价的公开套餐报价'
    },
    {
      ok: hasVal(payText),
      pos: `公开支持支付方式：${payText}`,
      neg: '暂未核实公开支付方式'
    },
    {
      ok: hasVal(refText),
      pos: `已披露退款条件：${refText}`,
      neg: '暂未公开明确退款政策'
    },
    {
      ok: hasVal(disp.operatingHistory),
      pos: `可追溯运营历史：${disp.operatingHistory}`,
      neg: '暂缺可追溯运营历史记录'
    },
    {
      ok: hasVal(disp.compatibility) || deviceValues.length > 0,
      pos: `设备与客户端信息已披露（${deviceSummary}）`,
      neg: '暂未明确标注客户端兼容或设备数限制'
    },
    {
      ok: hasVal(disp.privacy),
      pos: '已披露公开隐私或 Cookie 声明',
      neg: '暂缺公开隐私与日志声明'
    },
    {
      ok: hasVal(disp.speed),
      pos: `已收录测速记录：${disp.speed}`,
      neg: '暂缺独立测速记录'
    },
    {
      ok: hasVal(disp.stability),
      pos: `已收录稳定性评估：${disp.stability}`,
      neg: '暂缺长期稳定性观测'
    }
  ];

  const totalDimensions = checks.length;
  const verifiedCount = checks.filter((c) => c.ok).length;
  const ratingValue = Number((1 + (verifiedCount / totalDimensions) * 4).toFixed(1));
  const positiveNotes = checks.filter((c) => c.ok).map((c) => c.pos).slice(0, 4);
  const negativeNotes = checks.filter((c) => !c.ok).map((c) => c.neg).slice(0, 4);

  const review = {
    '@type': 'Review',
    name: `${name} 公开信息核验评估`,
    author: {
      '@type': 'Organization',
      name: '航向 · Airports Observatory',
      url: `${origin}/methodology`
    },
    datePublished: asOf,
    reviewBody: `${summarySentence}（航向公开信息核验评分 ${ratingValue.toFixed(1)}/5.0，已核验 ${verifiedCount}/${totalDimensions} 项公开维度。）`,
    reviewRating: {
      '@type': 'Rating',
      ratingValue,
      bestRating: 5,
      worstRating: 1
    },
    ...(positiveNotes.length
      ? {
          positiveNotes: {
            '@type': 'ItemList',
            itemListElement: positiveNotes.map((text, idx) => ({
              '@type': 'ListItem',
              position: idx + 1,
              name: text
            }))
          }
        }
      : {}),
    ...(negativeNotes.length
      ? {
          negativeNotes: {
            '@type': 'ItemList',
            itemListElement: negativeNotes.map((text, idx) => ({
              '@type': 'ListItem',
              position: idx + 1,
              name: text
            }))
          }
        }
      : {})
  };

  const aggregateRating = {
    '@type': 'AggregateRating',
    ratingValue,
    bestRating: 5,
    worstRating: 1,
    reviewCount: 1
  };

  return { verifiedCount, totalDimensions, ratingValue, review, aggregateRating };
}

function renderAirportPage({record, catalogItems = [], link, origin, evidenceAsOf}) {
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
  const minPlan = validPricedPlans.slice().sort((a, b) => planCnyAmount(a) - planCnyAmount(b))[0] || null;
  const minPriceLabel = minPlan ? `${formatPrice(minPlan)} / ${normalizePeriodDisplay(minPlan.billingPeriod)}` : '暂无报价';
  const minMonthlyCny = validPricedPlans.length ? Math.min(...validPricedPlans.map(estimatePlanMonthlyCny).filter(Number.isFinite)) : NaN;
  const periodLabels = [...new Set(validPricedPlans.map((p) => normalizePeriodDisplay(p.billingPeriod)).filter((x) => x && x !== '无'))];
  const deviceValues = validPricedPlans
    .map((p) => (Number.isFinite(p.maxDevices) && p.maxDevices > 0 ? `${p.maxDevices} 台` : conciseText(p.deviceLimit)))
    .filter((v) => v && v !== '无');
  const deviceSummary = deviceValues.length ? [...new Set(deviceValues)].slice(0, 3).join(' / ') : '未明确标明设备上限';
  const similarAirports = findSimilarAirports(record, catalogItems, 4);

  const year = asOf.slice(0, 4) || String(new Date().getFullYear());
  const summarySentence = `截至 ${asOf}，${name}共收录 ${plans.length} 款套餐，最低 ${minPriceLabel}；速度：${disp.speed || '无'}，稳定性：${disp.stability || '无'}；支付：${payText}；退款：${refText}。`;
  const title = `${name} 怎么样？${year} 套餐价格、速度稳定性与退款评测 · 航向`;
  const description = summarySentence.slice(0, 158);

  const isReferral = link?.type === 'verified_user_referral';
  const outboundHref = link?.url ? `/go/${encodeURIComponent(id)}` : '';
  const outboundRel = isReferral ? 'sponsored nofollow noopener noreferrer' : 'nofollow noopener noreferrer';

  const offers = validPricedPlans
    .map((p) => ({p, cur: inferPlanCurrency(p)}))
    .filter(({cur}) => Boolean(cur))
    .slice(0, 20)
    .map(({p, cur}) => ({
      '@type': 'Offer',
      name: p.name || '套餐',
      price: p.amount,
      priceCurrency: cur,
      availability: p.soldOut ? 'https://schema.org/OutOfStock' : 'https://schema.org/InStock',
      url: canonicalUrl
    }));

  const editorial = buildEditorialVerificationReview({
    name,
    asOf,
    origin,
    summarySentence,
    plans,
    validPricedPlans,
    minPriceLabel,
    payText,
    refText,
    disp,
    deviceValues,
    deviceSummary
  });

  const primaryOfferCurrency = offers.length
    ? Object.entries(
        offers.reduce((acc, o) => {
          acc[o.priceCurrency] = (acc[o.priceCurrency] || 0) + 1;
          return acc;
        }, {})
      ).sort((a, b) => b[1] - a[1])[0][0]
    : null;
  const currencyMatchedOffers = primaryOfferCurrency
    ? offers.filter((o) => o.priceCurrency === primaryOfferCurrency)
    : [];

  const productLd = {
    '@context': 'https://schema.org',
    '@type': 'Product',
    name,
    sku: id,
    description: summarySentence,
    url: canonicalUrl,
    ...(currencyMatchedOffers.length
      ? {
          offers: {
            '@type': 'AggregateOffer',
            offerCount: currencyMatchedOffers.length,
            lowPrice: Math.min(...currencyMatchedOffers.map((o) => o.price)),
            highPrice: Math.max(...currencyMatchedOffers.map((o) => o.price)),
            priceCurrency: primaryOfferCurrency,
            offers: currencyMatchedOffers
          }
        }
      : {})
  };

  const airportAnswerBricks = [
    {
      q: `${name} ${year} 年套餐多少钱？入门门槛高吗？`,
      lead: minPlan
        ? `${name} 截至 ${asOf} 共有 ${plans.length} 款公开核验套餐，最低入门标价为 ${minPriceLabel}${Number.isFinite(minMonthlyCny) ? `（折合月均约 ¥${minMonthlyCny.toFixed(1)}）` : ''}，支持 ${periodLabels.length ? periodLabels.join('、') : '常规周期'}。`
        : `${name} 截至 ${asOf} 暂未核实到可公开比价的标价套餐，建议直接前往官网确认当前在售方案与价格。`,
      params: [
        `核验套餐数量：${plans.length} 款（在售可比价 ${validPricedPlans.length} 款）`,
        `最低标价周期：${minPriceLabel}`,
        `数据核验日期：${asOf}（采集自公开页面，结算价以官网为准）`
      ]
    },
    {
      q: `${name} 速度和稳定性怎么样？支持哪些支付与退款？`,
      lead: `${name} 当前核验的支付方式为「${payText}」，公开退款条件为「${refText}」，速度记录「${disp.speed || '暂无实测'}」，稳定性评估「${disp.stability || '暂无记录'}」。`,
      params: [
        `支付渠道：${payText}`,
        `退款政策：${refText}`,
        `设备数限制：${deviceSummary}`
      ]
    }
  ];

  const airportFaqItems = [
    {
      q: `${name} 怎么样？速度和稳定性如何？`,
      a: `截至 ${asOf}，${name} 记录的测速表现为「${disp.speed || '暂无实测数据'}」，稳定性评估为「${disp.stability || '暂无记录'}」，可追溯运营历史为「${disp.operatingHistory || '暂无记录'}」。建议首次购买优先选择短期周期实际测试本地晚高峰表现。`
    },
    {
      q: `${name} 套餐多少钱？最低价格是多少？`,
      a: `截至 ${asOf}，${name} 已核验公开套餐共 ${plans.length} 款，最低标价为 ${minPriceLabel}${Number.isFinite(minMonthlyCny) ? `（折合月均约 ¥${minMonthlyCny.toFixed(1)}）` : ''}，最终结算价以官网实时页面为准。`
    },
    {
      q: `${name} 支持哪些支付方式？`,
      a: payText === '无' ? `${name} 暂未核实到公开支付方式记录，请以官网结算页为准。` : `${name} 当前记录支持的支付方式包括：${payText}。付款前建议确认是否产生额外手续费。`
    },
    {
      q: `${name} 支持退款吗？退款政策是什么？`,
      a: refText === '无' ? `${name} 暂未核实到明确公开退款条款，购买前建议先查看官网服务条款或优先选择月付试用。` : `${name} 的公开退款条件为：${refText}。`
    },
    {
      q: `${name} 支持几台设备同时在线？`,
      a: `截至 ${asOf}，${name} 套餐公开标注的设备限制为：${deviceSummary}。若需手机、电脑、平板多端共享，建议核对具体套餐栏中的设备数上限。`
    },
    {
      q: `${name} 买月付、年付还是按量包更划算？`,
      a: `${name} 当前收录的计费周期包括「${periodLabels.length ? periodLabels.join('、') : '以官网为准'}」。首次使用建议先选月付或低额周期验证线路稳定性，确认满足日常流量需求后再考虑季付或年付以降低单月成本。`
    },
    {
      q: `和 ${name} 同价位的替代机场有哪些？`,
      a: similarAirports.length
        ? `按截至 ${asOf} 的最低月均参考价匹配，与 ${name} 处于相近价位带的已核验机场包括：${similarAirports.map((a) => `${a.name}（最低 ${a.minPriceLabel}）`).join('、')}，可在页面下方横向对比。`
        : `可在航向首页交互式比价工具或选购专题榜单中，按预算、月流量与支付方式筛选与 ${name} 相近的替代方案。`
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
          ${outboundHref ? `<a class="button" href="${escapeHtml(outboundHref)}" target="_blank" rel="${outboundRel}">前往官网 ↗</a>` : '<span class="button-disabled">无入口</span>'}
          ${isReferral ? '<small class="affiliate-note">含邀请返佣</small>' : ''}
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
      <div class="key-fact"><h2>IP / 线路 / 解锁</h2><p>${(() => {
        const caps = extractCapabilities(record);
        return caps.labels.length
          ? `${caps.labels.map((l) => escapeHtml(l.label)).join(' · ')} <small class="muted">（${escapeHtml(caps.sourceBadge)}）</small>`
          : '未明确标明（以官网最新说明为准）';
      })()}</p></div>
      <div class="key-fact"><h2>公开资料完整度</h2><p>已核验 ${editorial.verifiedCount} / ${editorial.totalDimensions} 项公开维度（非主观质量打分）</p></div>
    </section>
${renderAnswerBricksHtml(airportAnswerBricks, `${name} 核心结论`)}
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
${(() => {
  const egress = Array.isArray(core?.egressResults) ? core.egressResults : Array.isArray(record?.egressResults) ? record.egressResults : [];
  if (!egress.length) return '';
  const ipTypeLabel = (q) => {
    if (!q) return '—';
    const base = q.ipType === 'residential' ? '家宽/住宅' : q.ipType === 'isp' ? 'ISP' : q.ipType === 'hosting' ? '机房' : '未知';
    const tags = [base];
    if (q.isNative === true) tags.push('原生');
    else if (q.isNative === false) tags.push('广播');
    if (q.googleCaptcha === true) tags.push('Google弹盾');
    return tags.join(' · ');
  };
  const unlockLabel = (u) => {
    if (!u) return '—';
    const parts = [];
    if (u.chatgpt === 'yes') parts.push('ChatGPT');
    if (u.claude === 'yes') parts.push('Claude');
    if (u.gemini === 'yes') parts.push('Gemini');
    if (u.netflix === 'full') parts.push('Netflix全解锁');
    else if (u.netflix === 'originals') parts.push('Netflix自制');
    if (u.disney === 'yes') parts.push('Disney+');
    return parts.length ? parts.join(' / ') : '受限';
  };
  const hasRich = egress.some((e) => e?.ipQuality || e?.unlocks);
  const rows = egress.slice(0, 12).map((e) => {
    const nodeName = e.nodeLabel || e.nodeName || e.label || '节点';
    const declared = e.declaredCountryCode || e.declaredCountry || '—';
    const actual = e.countryCode || e.actualCountry || e.country || '—';
    const matched = typeof e.matched === 'boolean'
      ? e.matched
      : (e.declaredCountryCode && e.countryCode ? e.declaredCountryCode === e.countryCode : null);
    const matchText = matched === true ? '一致' : matched === false ? '不一致' : (e.status === 'failed' ? '探测失败' : '待核验');
    return `            <tr>
              <td>${escapeHtml(nodeName)}</td>
              <td>${escapeHtml(declared)}</td>
              <td>${escapeHtml(actual)}</td>
              <td>${escapeHtml(matchText)}</td>${hasRich ? `
              <td>${escapeHtml(ipTypeLabel(e.ipQuality))}</td>
              <td>${escapeHtml(unlockLabel(e.unlocks))}</td>` : ''}
            </tr>`;
  }).join('\n');
  return `    <section class="plans-section">
      <div class="plans-heading"><h2>出口 IP 实测记录（${egress.length} 组）</h2></div>
      <div class="table-wrap" tabindex="0" role="region" aria-label="出口IP实测表">
        <table class="plan-table">
          <thead><tr><th scope="col">节点</th><th scope="col">标称地区</th><th scope="col">实测出口地区</th><th scope="col">一致性</th>${hasRich ? '<th scope="col">IP 类型 / 纯净度</th><th scope="col">AI / 流媒体解锁</th>' : ''}</tr></thead>
          <tbody>
${rows}
          </tbody>
        </table>
      </div>
    </section>\n`;
})()}${renderRelatedAirportsHtml(similarAirports, name)}
${renderFaqSectionHtml(`${name} 常见问题`, airportFaqItems)}
${renderGuideLinksNav()}`;

  return renderLayout({title, description, canonicalUrl, ogType: 'product', jsonLd: [productLd, faqLd, breadcrumbLd], bodyHtml, adsenseSlot: ''});
}

const GUIDES = {
  'native-ip': {
    slug: 'native-ip',
    shortLabel: '原生/家宽IP',
    title: '原生 IP / 住宅家宽 / 独享静态 IP 机场推荐与比价榜单',
    description: '汇总公开宣称提供原生 IP、住宅/家宽 ISP 或独享静态 IP 节点的已核验机场套餐，适合 ChatGPT/Claude 防降智、TikTok 与跨境业务场景，跨币种折算人民币排序。',
    mode: 'search',
    query: {view: 'plans', currency: 'ALL', ipType: 'any_clean', criterion: 'cheap', page: '1'}
  },
  'ai-unlock': {
    slug: 'ai-unlock',
    shortLabel: 'AI/ChatGPT解锁',
    title: '支持 ChatGPT / Claude / AI 工具稳定解锁的机场套餐对比',
    description: '筛选公开说明支持 OpenAI ChatGPT、Claude 或 Gemini 等 AI 服务解锁的已核验机场套餐，透明对比月均价、流量额度与支付退款条款。',
    mode: 'search',
    query: {view: 'plans', currency: 'ALL', unlock: 'ai', criterion: 'cheap', page: '1'}
  },
  iepl: {
    slug: 'iepl',
    shortLabel: 'IEPL专线',
    title: 'IEPL / IPLC 跨境专线高稳定机场套餐汇总与比价',
    description: '精选公开标注采用 IEPL / IPLC 跨境内网专线的已核验机场套餐，重点服务晚高峰低延迟办公、远程开发与 4K 流媒体需求。',
    mode: 'search',
    query: {view: 'plans', currency: 'ALL', lineType: 'iepl', criterion: 'cheap', page: '1'}
  },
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
  },
  'iepl-vs-transit': {
    slug: 'iepl-vs-transit',
    shortLabel: 'IEPL专线vs中转',
    category: 'informational',
    title: 'IEPL / IPLC 专线机场与中转、直连线路有什么区别？怎么选？',
    description: '拆解 IEPL/IPLC 内网专线、BGP 公网中转与海外直连三类机场线路在晚高峰延迟、丢包率、价格区间与适用场景上的核心差异。',
    mode: 'article',
    relatedSlugs: ['fast', 'established', 'under-50-cny', 'under-20-cny'],
    bricks: [
      {
        q: 'IEPL / IPLC 专线机场和普通中转机场有什么核心区别？',
        lead: 'IEPL 与 IPLC 专线通过运营商内网跨境传输，不经过公网国际出口拥堵节点，晚高峰延迟与丢包率通常明显低于普通公网中转和海外直连。',
        params: [
          '传输路径：专线走点对点内网通道；中转经国内 BGP 入口转发公网；直连由本地宽带直出海外。',
          '常见月均价位：入门中转常见 ¥10–25/月；主流专线机场常见 ¥20–60/月（以各站实时报价为准）。',
          '典型短板：专线单 GB 成本更高且入口带宽受限；直连受本地运营商晚高峰 QoS 影响大。'
        ]
      },
      {
        q: '什么场景值得多花预算买 IEPL / IPLC 专线？',
        lead: '如果你需要晚高峰稳定视频会议、远程 SSH/开发、4K 流媒体或低抖动游戏加速，专线机场的体验提升最直观；轻度网页浏览选高性价比中转即可。',
        params: [
          '重度办公/开发：优先考察晚高峰稳定性与多入口冗余，避免单一入口故障导致断连。',
          '轻度日常/备用：20 元内中转或按量流量包即可满足，性价比更高。',
          '验证方式：切勿只看宣传页“全专线”标签，建议先买月付或试用包在晚 20:00–23:00 实测。'
        ]
      },
      {
        q: '如何辨别机场宣传的“专线”是否名副其实？',
        lead: '普通用户可通过晚高峰单线程测速、延迟抖动和路由追踪交叉判断：真专线通常具备国内入口低延迟且晚高峰波动小，而非仅靠单一测速图佐证。',
        params: [
          '对比时段：分别在白天（10:00）与晚高峰（21:30）测试同一香港/日本节点的延迟与吞吐。',
          '核对条款：查看是否标注倍率（部分专线节点会按 1.5x–3x 计费流量）。',
          '交叉参考：结合航向目录的公开报价、退款条款与历史稳定性记录综合筛选。'
        ]
      }
    ],
    faqs: [
      {q: 'IEPL 和 IPLC 专线有什么区别？', a: '两者都属于跨境以太网/内网专线。IPLC 偏向传统二层点对点专线，IEPL 基于以太网封装、带宽调度更灵活，对终端用户而言核心体验差异很小，关键看服务商的入口冗余与带宽超售控制。'},
      {q: '中转机场一定比专线慢吗？', a: '不一定。高质量 BGP 多线中转在非极端拥堵时段也能跑满百兆以上宽带，只是在晚高峰或国际出口波动期，丢包和延迟抖动通常比内网专线更明显。'},
      {q: '直连机场为什么特别便宜？适合长期当主力吗？', a: '直连省去了国内入口服务器和跨境专线租用成本，因此价格常低至 ¥5–10/月；但遇运营商跨网限速或晚高峰拥堵时波动大，更适合作为低成本备用线路。'},
      {q: '为什么有的专线节点会标注 2x 或 3x 倍率？', a: '因为专线跨境带宽采购成本高，部分服务商通过流量倍率平衡成本：2x 倍率代表消耗 1GB 实际流量会扣除 2GB 套餐额度，选购时应计入真实每 GB 成本。'},
      {q: '新手第一次买应该直接上高端专线吗？', a: '建议先在航向「按月付费」或「20元内推荐」榜单选一家支持月付的线路验证实际需求，确有晚高峰高稳定要求再升级至 50 元内进阶或专线套餐。'},
      {q: '专线机场是否一定不会断连？', a: '没有任何代理服务能保证永不断连。专线也可能因入口维护或机房切换出现短时中断，因此主力办公用户通常建议搭配一家不限时按量包作为冗余备份。'}
    ]
  },
  'onetime-vs-monthly': {
    slug: 'onetime-vs-monthly',
    shortLabel: '按量包vs包月',
    category: 'informational',
    title: '不限时按量流量包和包月套餐怎么选？哪种更划算？',
    description: '按月均流量消耗、使用频次与备用需求对比不限时按量包与包月/年付套餐的真实单价，给出清晰盈亏平衡点。',
    mode: 'article',
    relatedSlugs: ['onetime', 'monthly', 'under-10-cny', 'high-traffic'],
    bricks: [
      {
        q: '不限时按量流量包和包月套餐哪个更省钱？',
        lead: '当你的月均实际流量低于 30–50GB 或仅作备用线路时，不限时按量包通常更划算；每月稳定消耗 100GB 以上时，包月或季付的每 GB 单价显著更低。',
        params: [
          '低频/备用场景（月耗 <30GB）：按量包不过期，可跨半年甚至一年使用，避免月付浪费。',
          '日常主力场景（月耗 100–500GB）：包月套餐折合每 GB 往往仅 ¥0.05–0.20，远低于按量包。',
          '组合策略：1 家主力包月 + 1 家低价不限时按量包备用，兼顾成本与不断网冗余。'
        ]
      },
      {
        q: '买不限时按量包有哪些容易忽略的隐性风险？',
        lead: '不限时流量包最大的隐性风险是“服务商存续周期”与“节点倍率消耗”：一次性买过大流量包若遇站点停运或高倍率节点，剩余额度将无法兑现。',
        params: [
          '控制单次投入：按量包建议优先选 100GB–300GB 小额档位，避免一次性囤积上千元流量。',
          '核对有效期说明：确认条款中是否真为“不限时/用完为止”，还是带有“一年有效期”。',
          '检查重置与设备数：部分按量包对同时在线设备数或可用节点分组有限制。'
        ]
      }
    ],
    faqs: [
      {q: '怎么估算自己每月需要多少代理流量？', a: '纯网页与文字 AI 工具每月通常消耗 10–30GB；日常刷 1080P 视频约 50–150GB；高频 4K 流媒体、大文件同步或多设备共享通常需要 300–500GB 以上。'},
      {q: '按量包用完后可以叠加购买吗？', a: '多数 V2Board / XBoard 面板支持重复购买重置或叠加流量，但部分站点重新下单会覆盖旧套餐剩余流量，购买前请务必确认面板提示。'},
      {q: '包月和年付差价大，第一次应该直接买年付吗？', a: '不建议。无论年付折扣多大，首次接触某家服务商都应先买 1 个月或低额周期验证晚高峰速度与稳定性，满意后再切年付。'},
      {q: '按量流量包支持退款吗？', a: '大多数服务商对一次性按量包不支持退款，或在流量消耗极低（如 <5GB）且 24 小时内才允许申请，可在航向「有条件退款」专题提前核对条款。'},
      {q: '在哪里可以直接对比所有不限时按量包价格？', a: '可直接访问航向的「不限时按量流量包」专题页（/guides/onetime），同台对比各站已核验按量包的标价、流量额度与支付方式。'},
      {q: '主力机场偶尔维护时怎么防止断网？', a: '最稳妥的做法是常备一个 ¥10–30 的不限时按量包并在客户端中作为备用订阅，主力线路维护时一键切换即可。'}
    ]
  },
  'avoid-runaway': {
    slug: 'avoid-runaway',
    shortLabel: '防跑路避坑指南',
    category: 'informational',
    title: '2026 机场防跑路避坑指南：如何判断稳定性与退款风险？',
    description: '总结选择机场时的 5 个可核查风控指标：计费周期风险、公开退款条款、价格异常预警、支付渠道特征与多线备份原则。',
    mode: 'article',
    relatedSlugs: ['established', 'monthly', 'refund', 'under-20-cny'],
    bricks: [
      {
        q: '如何尽量避开容易跑路的高风险机场？',
        lead: '控制单次预付周期、核查可追溯运营时长并警惕远低于成本的永久/超低价年付促销，是普通用户降低踩雷损失最直接的三道防线。',
        params: [
          '周期风控：新站一律只选月付，绝不轻信“永久会员”或超低价三年付。',
          '价格常识：远低于带宽成本却宣称“无限流量全专线”的促销往往伴随严重超售。',
          '条款透明度：优先关注公开标明套餐细节、设备限制与退款规则的服务商。'
        ]
      },
      {
        q: '购买前在航向目录里应该重点核对哪 4 项数据？',
        lead: '建议依次核对「是否支持月付」「公开退款条件」「支付渠道」与「同价位替代方案」，不要仅凭单一最低价下单。',
        params: [
          '退款条款：区分“明确不支持退款”与“时限/流量阈值内可申请退款”。',
          '支付方式：优先选择自己熟悉且手续费透明的渠道，核对结算页最终金额。',
          '核验日期：关注航向详情页顶部“更新于 YYYY-MM-DD”标签，并以官网实时页为准。'
        ]
      }
    ],
    faqs: [
      {q: '“永久套餐”或“终身不限流量”靠谱吗？', a: '风险极高。代理服务持续产生服务器与带宽月度硬成本，一次性买断缺乏可持续现金流支撑，历史上跑路案例高度集中在此类促销。'},
      {q: '老牌机场就一定不会出问题吗？', a: '老牌机场通常在运维经验与抗波动能力上更具优势，但仍可能遭遇线路调整或域名更换，因此同样建议按需分期续费并保留备用线路。'},
      {q: '机场官网打不开了是不是就跑路了？', a: '未必。很多服务商会因域名被屏蔽而定期更换发布页或用户面板域名；建议保存官方发布页或频道通知，不要仅依赖单一旧域名。'},
      {q: '航向目录是否会收推广费把高风险机场排到前面？', a: '不会。航向明确披露部分入口包含维护者推荐链接，但所有排序仅基于公开标价、月均折算与每 GB 单价算法，推荐收益不参与排名或数据判断。'},
      {q: '如何查看哪些机场公开写明了可退款条件？', a: '可直接查看航向「有条件退款」专题（/guides/refund），页面汇总了公开条款中明示退款前提的服务商并展示原文摘要。'},
      {q: '如果买完发现当地网络连不上怎么办？', a: '先排查本地时间同步、客户端内核版本（如 Mihomo/Sing-box）与订阅更新状态，再提交工单询问是否提供切换入口或按条款申请退款。'}
    ]
  },
  'protocols-clients': {
    slug: 'protocols-clients',
    shortLabel: '客户端与协议指南',
    category: 'informational',
    title: 'Clash、Shadowrocket、Sing-box 与 VLESS / Trojan / Hysteria2 怎么选？',
    description: '梳理 Windows、macOS、iOS、Android 主流代理客户端生态与 Shadowsocks、Trojan、VLESS、Hysteria2 协议适用特点。',
    mode: 'article',
    relatedSlugs: ['multi-device', 'fast', 'under-20-cny', 'monthly'],
    bricks: [
      {
        q: '不同设备应该优先选择哪款代理客户端？',
        lead: 'Windows 与 macOS 主流推荐 Clash Verge Rev / Mihomo Party；iOS 最常用 Shadowrocket 或 Stash；Android 推荐 Clash Meta for Android 或 FlClash。',
        params: [
          '桌面端（Win/Mac/Linux）：Clash Verge Rev（Mihomo 内核），兼容主流订阅与新协议。',
          'iOS / iPadOS：Shadowrocket（需外区 Apple ID）或 Stash，导入订阅最省心。',
          '跨平台统一：Sing-box / FlClash 支持多端一致配置，适合进阶分流需求。'
        ]
      },
      {
        q: 'Shadowsocks、Trojan、VLESS 和 Hysteria2 协议有什么区别？',
        lead: 'Shadowsocks 与 Trojan 兼容性最广、几乎所有老旧客户端均支持；VLESS 与 Hysteria2 在高丢包弱网和抗干扰场景表现突出，需要新版 Mihomo/Sing-box 内核。',
        params: [
          'Shadowsocks (SS/SS2022)：加密开销低、省电，专线机场最常见。',
          'Trojan / VLESS (Reality)：伪装 TLS 流量特征，直连和中转抗干扰能力强。',
          'Hysteria2 (QUIC/UDP)：弱网提速明显，但部分运营商对 UDP 限速时可能不如 TCP 稳定。'
        ]
      }
    ],
    faqs: [
      {q: '原版 Clash for Windows 停更后还能用吗？', a: '不建议继续使用旧版停更客户端，部分新机场的 Hysteria2、VLESS Reality 或 SS2022 节点在旧内核下会无法解析，建议迁移至基于 Mihomo 内核的 Clash Verge Rev。'},
      {q: '订阅导入后节点全红或超时怎么办？', a: '先检查系统时间是否准确（误差超过 1 分钟会导致 TLS/VMess 握手失败），再确认是否关闭了冲突的系统代理或其他 VPN 软件。'},
      {q: '一个机场套餐可以在手机和电脑同时用吗？', a: '取决于套餐的“设备数限制”。多数机场支持 3–5 台设备或不限设备（仅限个人合理使用），可在航向「多设备共享」专题（/guides/multi-device）筛选。'},
      {q: 'Hysteria2 一定比 Shadowsocks 快吗？', a: '在跨国丢包较高的直连线路上 Hysteria2 提速显著；但在低丢包的内网专线（IEPL）上，Shadowsocks 或 Trojan 往往更稳、延迟更平滑且更省电。'},
      {q: '机场订阅链接可以分享给朋友一起用吗？', a: '多数服务商禁止多人共享账号，触发多 IP 并发审计可能被限速或封号；家庭多端使用建议明确选择标明设备上限或支持共享的套餐。'},
      {q: '买了机场后还需要自己搭建服务器吗？', a: '不需要。机场服务商已维护好各地区节点与订阅地址，你只需安装客户端并导入订阅链接即可使用。'}
    ]
  },
  'airport-vs-vpn': {
    slug: 'airport-vs-vpn',
    shortLabel: '机场vs传统VPN',
    category: 'informational',
    title: '机场代理和传统商业 VPN（ExpressVPN / NordVPN）有什么区别？',
    description: '从传输协议、跨境连通率、分流灵活度、价格区间与隐私合规维度，客观对比机场代理与传统海外商业 VPN。',
    mode: 'article',
    relatedSlugs: ['under-20-cny', 'established', 'monthly', 'refund'],
    bricks: [
      {
        q: '在国内网络环境下，机场代理和传统商业 VPN 哪个更好用？',
        lead: '面向跨境加速与分流需求，机场代理在连通率、晚高峰速度与按规则分流（国内外自动分流）上普遍优于传统海外商业 VPN；后者则更侧重全球隐私合规与多国 IP 覆盖。',
        params: [
          '连通与速度：机场普遍使用国内中转或 IEPL 专线，延迟低；多数传统 VPN 走直连易受阻断。',
          '分流体验：机场配合 Clash/Shadowrocket 可精细按域名分流，不影响国内网站与银行 App。',
          '价格门槛：机场入门月付常见 ¥10–30/月；传统 VPN 按月订阅多在 $10–13/月（年付折后 $3–5/月）。'
        ]
      },
      {
        q: '什么情况应该选传统商业 VPN，而不是机场？',
        lead: '如果你身处海外、需要严格的第三方无日志审计报告、企业合规背书或覆盖 80+ 国家的冷门 IP，传统商业 VPN 更合适。',
        params: [
          '隐私审计：头部商业 VPN 通常提供公开的独立安全审计报告与明确公司注册实体。',
          '开箱即用：传统 VPN 拥有官方全平台一键客户端，无需手动配置订阅与分流规则。',
          '退款保障：传统商业 VPN 普遍提供 30 天无理由退款，而机场大多为无退款或有条件退款。'
        ]
      }
    ],
    faqs: [
      {q: '为什么很多人说机场比传统 VPN 速度快很多？', a: '因为机场普遍部署了国内 BGP 中转或 IEPL/IPLC 跨境专线，绕开了晚高峰拥堵的公网国际出口，而多数传统 VPN 仅提供海外直连节点。'},
      {q: '机场安全吗？会不会记录浏览记录？', a: 'HTTPS 网站本身已端到端加密，机场通常只能看到你访问的域名和流量大小而非页面明文；但与经过独立审计的大厂 VPN 不同，个人/小型机场的隐私合规约束较弱，涉及敏感金融或机密业务需谨慎。'},
      {q: '机场可以在国内和海外同时无缝访问网站吗？', a: '可以。借助 Clash、Shadowrocket 等客户端的规则分流（Rule 模式），国内流量直连、海外流量走代理，无需频繁手动开关。'},
      {q: '新手不知道选哪家机场怎么开始对比？', a: '可先进入航向首页交互式筛选器，按你的月预算（如 20 元内）、所需流量和支付方式（支付宝/微信）筛选已核验套餐。'},
      {q: '使用机场需要安装特殊软件吗？', a: '需要安装通用的代理客户端（如 Clash Verge Rev、Shadowrocket），导入服务商提供的订阅链接后即可选择节点连接。'},
      {q: '传统商业 VPN 的 30 天退款在机场行业常见吗？', a: '不常见。机场行业因带宽成本与防滥用原因，大多不提供无条件退款，部分站点提供 24 小时或低流量阈值内的有条件退款，可在 /guides/refund 查看。'}
    ]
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
    const minPlan = plans.slice().sort((a, b) => planCnyAmount(a) - planCnyAmount(b))[0] || null;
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
  rows.sort((a, b) => a.startYear - b.startYear || (a.stability === '稳定' ? 0 : 1) - (b.stability === '稳定' ? 0 : 1) || planCnyAmount(a.plan) - planCnyAmount(b.plan));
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
    const minPlan = plans.slice().sort((a, b) => planCnyAmount(a) - planCnyAmount(b))[0] || null;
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
  rows.sort((a, b) => (a.verified === b.verified ? b.mbps - a.mbps : a.verified ? -1 : 1) || planCnyAmount(a.plan) - planCnyAmount(b.plan));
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
  rows.sort((a, b) => planCnyAmount(a.plan) - planCnyAmount(b.plan) || String(a.id).localeCompare(String(b.id)));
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
  rows.sort((a, b) => planCnyAmount(a.plan) - planCnyAmount(b.plan) || String(a.id).localeCompare(String(b.id)));
  return rows;
}

function buildGuideFaqs(def, {asOf, totalCount, topItem = null}) {
  const topLine = topItem
    ? `截至 ${asOf}，本专题按当前口径排在首位的已核验方案为 ${topItem.name}${topItem.plan?.name ? `（${conciseText(topItem.plan.name)}，标价 ${formatPrice(topItem.plan)}）` : ''}，完整榜单可在上方表格对比。`
    : `本专题截至 ${asOf} 共匹配 ${totalCount} 条已复核记录，可在上方表格按价格、流量与支付方式横向比较。`;
  return [
    {
      q: `${def.title} 的排序和数据来源是什么？`,
      a: `本专题榜单截至 ${asOf} 共筛选出 ${totalCount} 条已复核记录，所有价格、流量、支付与退款条款均来自各服务商公开页面核验，不收取推广费干预排名。详见 /methodology 数据口径说明。`
    },
    {
      q: `当前${def.shortLabel}榜单里门槛最低或排在前面的是哪家？`,
      a: topLine
    },
    {
      q: `首次选择${def.shortLabel}机场时有哪些避坑建议？`,
      a: '建议优先对比单月折算成本与流量额度，首次购买尽量选择月付或低额周期在晚高峰实测本地线路质量，同时点击机场名称查看退款条件与历史运营记录。'
    },
    {
      q: '跨币种（USD / HKD / CNY）套餐是如何同台比价的？',
      a: '航向按统一静态参考汇率将美元、港币、欧元等外币套餐折算为人民币月均价进行排序（如 1 USD ≈ 7.25 CNY），实际扣款币种与实时汇率以各服务商官网结算页为准。'
    },
    {
      q: '专题里的套餐价格和官网不一致怎么办？',
      a: '航向会定期自动更新公开报价并标注核验日期，但部分服务商可能临时调整促销、汇率或下架旧套餐，实际价格与库存请以点击直达后的官网实时结算页为准。'
    },
    {
      q: '航向页面上的“推荐直达”按钮会影响榜单排名吗？',
      a: '不会。部分入口包含维护者本人的用户推荐链接并已明示披露，但排序完全由公开标价、月均折算或每 GB 单价算法决定，是否绑定推荐链接不参与排序加权。'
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
  rows.sort((a, b) => planCnyAmount(a.plan) - planCnyAmount(b.plan) || String(a.id).localeCompare(String(b.id)));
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
    const minPlan = plans.slice().sort((a, b) => planCnyAmount(a) - planCnyAmount(b))[0] || null;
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
  rows.sort((a, b) => planCnyAmount(a.plan) - planCnyAmount(b.plan) || String(a.id).localeCompare(String(b.id)));
  return rows;
}

function renderGuidesIndexPage({origin, evidenceAsOf}) {
  const asOf = String(evidenceAsOf || new Date().toISOString()).slice(0, 10);
  const canonicalUrl = `${origin}/guides`;
  const allGuides = Object.values(GUIDES);
  const commercialGuides = allGuides.filter((g) => g.mode !== 'article');
  const infoGuides = allGuides.filter((g) => g.mode === 'article');
  const title = '机场选购专题榜单与科普指南大全 · 航向';
  const description = '按预算、月付、不限时按量包、大流量、支付宝/微信/USDT 与退款政策分类整理的已复核机场比价专题，以及 IEPL 专线、协议客户端与防跑路避坑科普。';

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

  const renderCards = (list, cta) =>
    list
      .map(
        (g) => `      <article class="key-fact">
        <h2><a href="/guides/${escapeHtml(g.slug)}">${escapeHtml(g.title)}</a></h2>
        <p>${escapeHtml(g.description)}</p>
        <p><a class="button" href="/guides/${escapeHtml(g.slug)}">${escapeHtml(cta)}</a></p>
      </article>`
      )
      .join('\n');

  const bodyHtml = `
    <div class="detail-nav">
      <a class="back-link" href="/#compare">← 返回交互式筛选</a>
      <a class="back-link" href="/methodology">查看数据口径与核验方法 →</a>
    </div>
    <section class="detail-top">
      <div class="detail-badges"><span class="record-scope-tag">选购专题目录 · 更新于 ${escapeHtml(asOf)}</span></div>
      <h1>机场选购专题榜单与避坑指南</h1>
      <p class="detail-price">共 ${commercialGuides.length} 个实测比价榜单 · ${infoGuides.length} 篇选购科普指南</p>
      <p>${escapeHtml(description)}</p>
    </section>
    <section class="plans-section" aria-label="比价榜单专题">
      <div class="plans-heading"><h2>高频比价榜单（按预算 / 周期 / 支付 / 退款）</h2></div>
      <div class="key-facts">
${renderCards(commercialGuides, '查看榜单 →')}
      </div>
    </section>
    <section class="plans-section" aria-label="选购科普与避坑指南">
      <div class="plans-heading"><h2>选购科普与防跑路避坑指南</h2></div>
      <div class="key-facts">
${renderCards(infoGuides, '阅读指南 →')}
      </div>
    </section>`;

  return renderLayout({title, description, canonicalUrl, jsonLd: [collectionLd], bodyHtml});
}

function renderArticleGuidePage({def, catalogItems = [], origin, evidenceAsOf}) {
  const asOf = String(evidenceAsOf || new Date().toISOString()).slice(0, 10);
  const canonicalUrl = `${origin}/guides/${def.slug}`;
  const totalAirports = catalogItems.length;
  const totalPlans = catalogItems.reduce((sum, r) => sum + ((r?.coreInfo?.pricing?.plans || r?.pricing?.plans || []).length), 0);
  const faqs = Array.isArray(def.faqs) ? def.faqs : [];

  const articleLd = {
    '@context': 'https://schema.org',
    '@type': 'Article',
    headline: def.title,
    description: def.description,
    dateModified: asOf,
    datePublished: asOf,
    inLanguage: 'zh-CN',
    mainEntityOfPage: canonicalUrl,
    author: {'@type': 'Organization', name: '航向 · Airports Observatory', url: `${origin}/methodology`},
    publisher: {'@type': 'Organization', name: '航向 · Airports Observatory', url: `${origin}/`}
  };
  const faqLd = {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: faqs.map((item) => ({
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
      {'@type': 'ListItem', position: 3, name: def.shortLabel, item: canonicalUrl}
    ]
  };

  const relatedCommercial = (def.relatedSlugs || [])
    .map((s) => GUIDES[s])
    .filter(Boolean)
    .map(
      (g) => `        <a class="related-airport-card" href="/guides/${escapeHtml(g.slug)}">
          <strong>${escapeHtml(g.shortLabel)}</strong>
          <span>${escapeHtml(g.title)}</span>
        </a>`
    )
    .join('\n');

  const bodyHtml = `
    <div class="detail-nav">
      <a class="back-link" href="/guides">← 全部选购专题</a>
      <a class="back-link" href="/methodology">数据口径与核验说明</a>
    </div>
    <section class="detail-top">
      <div class="detail-badges"><span class="record-scope-tag">选购科普指南 · 更新于 ${escapeHtml(asOf)} · 基于 ${escapeHtml(totalAirports)} 家机场 / ${escapeHtml(totalPlans)} 款套餐口径</span></div>
      <h1>${escapeHtml(def.title)}</h1>
      <p>${escapeHtml(def.description)}</p>
    </section>
${renderAnswerBricksHtml(def.bricks || [], `${def.shortLabel} 核心结论`)}
    ${relatedCommercial ? `<section class="plans-section related-airports-section" aria-label="相关实时比价榜单">
      <div class="plans-heading"><h2>延伸对比：查看对应实时比价榜单</h2></div>
      <div class="related-airports-grid">
${relatedCommercial}
      </div>
    </section>` : ''}
${renderFaqSectionHtml(`${def.shortLabel} 常见问题`, faqs)}
${renderGuideLinksNav(def.slug)}`;

  return renderLayout({title: `${def.title} · 航向`, description: def.description, canonicalUrl, ogType: 'article', jsonLd: [articleLd, faqLd, breadcrumbLd], bodyHtml});
}

function renderMethodologyPage({origin, items = [], evidenceAsOf}) {
  const asOf = String(evidenceAsOf || new Date().toISOString()).slice(0, 10);
  const canonicalUrl = `${origin}/methodology`;
  const title = '数据口径、核验方法与返佣披露 · 航向';
  const description = '说明航向（Airports Observatory）的公开套餐采集流程、跨币种静态参考汇率折算规则、退款条款摘录口径与推荐链接独立披露原则。';
  const totalAirports = items.length;
  const totalPlans = items.reduce((sum, r) => sum + ((r?.coreInfo?.pricing?.plans || r?.pricing?.plans || []).length), 0);
  const pricedAirports = items.filter((r) => (r?.coreInfo?.pricing?.plans || r?.pricing?.plans || []).some((p) => Number.isFinite(p?.amount) && p.amount > 0)).length;

  const orgLd = {
    '@context': 'https://schema.org',
    '@type': 'Organization',
    name: '航向 · Airports Observatory',
    url: `${origin}/`,
    sameAs: SOCIAL_LINKS.map((s) => s.url)
  };
  const datasetLd = {
    '@context': 'https://schema.org',
    '@type': 'Dataset',
    name: '航向机场公开套餐与条款比价数据集',
    description,
    url: canonicalUrl,
    dateModified: asOf,
    inLanguage: 'zh-CN',
    creator: {'@type': 'Organization', name: '航向 · Airports Observatory', url: `${origin}/`}
  };
  const breadcrumbLd = {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      {'@type': 'ListItem', position: 1, name: '首页', item: `${origin}/`},
      {'@type': 'ListItem', position: 2, name: '数据口径与方法论', item: canonicalUrl}
    ]
  };

  const bricks = [
    {
      q: '航向的机场套餐价格与条款数据是怎么采集和核验的？',
      lead: `截至 ${asOf}，航向主目录共收录 ${totalAirports} 家机场（含 ${pricedAirports} 家已核验报价站点、${totalPlans} 款公开套餐），所有数据均来自自动化采集器读取官方公开页面并经规则复核入库。`,
      params: [
        '来源可追溯：每条标价、支付方式与退款说明均保留采集日期与原始页面证据摘要。',
        '未知即留白：对未公开标明或无法核实的字段明确显示“无”或“暂无记录”，不靠主观猜测补齐。',
        '时效提醒：服务商可能随时调价或下架套餐，最终金额请以点击直达后的官网结算页为准。'
      ]
    },
    {
      q: '不同币种（人民币、美元、港币等）如何折算成统一月均价排序？',
      lead: '航向在跨币种比价模式下采用公开透明的静态参考汇率将所有自然月周期套餐折算为人民币月均价，并同步计算每 GB 参考单价，确保不同币种站点可公平同台对比。',
      params: [
        '静态参考汇率：CNY=1、USD≈7.25、EUR≈7.85、GBP≈9.20、HKD≈0.93、TWD≈0.225、JPY≈0.048。',
        '排除口径：按天起价、售罄套餐、附加流量包与无法确认周期的条目不参与月均排序。',
        '每 GB 成本：仅对明确标注每月 GB 额度的套餐计算，避免将一次性总量误算为月流量。'
      ]
    },
    {
      q: '页面上的“推荐直达”链接会影响排名或评测结论吗？',
      lead: '不会。航向在详情页与榜单中对包含维护者用户推荐码的入口统一标注“推荐直达”及 sponsored 属性，推荐收益完全不参与排序算法、价格计算或稳定性评估。',
      params: [
        '排序唯一依据：按用户所选的月均价格、每 GB 性价比、运营时长或公开条款条件纯算法排序。',
        '直达透明：/go/ 跳转仅用于路由至已核验官网或用户推荐注册页，无第三方广告劫持。',
        '独立维护：不接受任何机场服务商付费置顶、删差评或定制榜单。'
      ]
    }
  ];

  const bodyHtml = `
    <div class="detail-nav">
      <a class="back-link" href="/#compare">← 返回首页比价</a>
      <a class="back-link" href="/guides">浏览全部选购专题 →</a>
    </div>
    <section class="detail-top">
      <div class="detail-badges"><span class="record-scope-tag">E-E-A-T 数据透明度说明 · 更新于 ${escapeHtml(asOf)}</span></div>
      <h1>数据口径、核验方法与返佣披露</h1>
      <p class="detail-price">当前快照：${escapeHtml(totalAirports)} 家目录机场 · ${escapeHtml(pricedAirports)} 家有价核验 · ${escapeHtml(totalPlans)} 款套餐</p>
      <p>${escapeHtml(description)}</p>
    </section>
${renderAnswerBricksHtml(bricks, '数据口径与核验方法')}
${renderGuideLinksNav()}`;

  return renderLayout({title, description, canonicalUrl, jsonLd: [orgLd, datasetLd, breadcrumbLd], bodyHtml});
}

function renderGuidePage({slug, searchEngine, catalogItems = [], outboundFn, verifiedReferralLinks = [], origin, evidenceAsOf}) {
  const def = GUIDES[slug];
  if (!def) return null;
  if (def.mode === 'article') {
    return renderArticleGuidePage({def, catalogItems, origin, evidenceAsOf});
  }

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
  const topItem = items[0] || null;
  const guideFaqs = buildGuideFaqs(def, {asOf, totalCount, topItem});
  const guideAnswerBricks = [
    {
      q: `${year} 年${def.shortLabel}机场怎么选更划算？`,
      lead: topItem
        ? `截至 ${asOf}，航向共筛选出 ${totalCount} 条符合「${def.shortLabel}」条件的已核验记录，当前排在首位的是 ${topItem.name}${topItem.plan ? `（${formatPrice(topItem.plan)}）` : ''}，建议结合下方流量、周期与退款条款横向对比。`
        : `截至 ${asOf}，本专题共匹配 ${totalCount} 条已核验记录，所有数据均按统一口径折算，不收取推广费干预排序。`,
      params: [
        `符合条件数量：${totalCount} ${['refund', 'established', 'fast'].includes(def.mode) ? '家已复核机场' : '款已复核套餐'}`,
        `核验日期：${asOf}（跨币种按静态参考汇率折算为 CNY）`,
        '避坑建议：首次入手优先选月付或低额周期验证晚高峰质量，满意后再考虑长周期。'
      ]
    }
  ];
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
            const rel = isRef ? 'sponsored nofollow noopener noreferrer' : 'nofollow noopener noreferrer';
            const priceText = item.plan ? `${formatPrice(item.plan)} / ${item.plan.billingPeriod || '周期'}` : '详见详情页';
            return `            <tr>
              <td><a class="offer-name" href="/airports/${encodeURIComponent(item.id)}">${escapeHtml(item.name)}</a></td>
              <td class="table-price">${escapeHtml(priceText)}</td>
              <td>${escapeHtml(item.paymentSummary || '无')}</td>
              <td>${escapeHtml(normalizeRefundDisplay(null, item.refundSummary))}</td>
              <td>${item.link?.url ? `<a class="button offer-visit" href="/go/${encodeURIComponent(item.id)}" target="_blank" rel="${rel}">前往官网 ↗</a>${isRef ? '<small class="affiliate-note">含返佣</small>' : ''}` : '<span class="button-disabled">无入口</span>'}</td>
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
            const rel = isRef ? 'sponsored nofollow noopener noreferrer' : 'nofollow noopener noreferrer';
            const priceText = item.plan ? `${formatPrice(item.plan)} / ${normalizePeriodDisplay(item.plan.billingPeriod)}` : '详见详情页';
            return `            <tr>
              <td><a class="offer-name" href="/airports/${encodeURIComponent(item.id)}">${escapeHtml(item.name)}</a></td>
              <td>${escapeHtml(item.operatingHistory || '无')}</td>
              <td>${escapeHtml(item.speed || '无')}</td>
              <td>${escapeHtml(item.stability || '无')}</td>
              <td class="table-price">${escapeHtml(priceText)}</td>
              <td>${item.link?.url ? `<a class="button offer-visit" href="/go/${encodeURIComponent(item.id)}" target="_blank" rel="${rel}">前往官网 ↗</a>${isRef ? '<small class="affiliate-note">含返佣</small>' : ''}` : '<span class="button-disabled">无入口</span>'}</td>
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
            const rel = isRef ? 'sponsored nofollow noopener noreferrer' : 'nofollow noopener noreferrer';
            return `            <tr>
              <td><a class="offer-name" href="/airports/${encodeURIComponent(item.id)}">${escapeHtml(item.name)}</a><small class="guide-plan-sub">${escapeHtml(conciseText(item.plan?.name || ''))}</small></td>
              <td class="table-price">${escapeHtml(formatPrice(item.plan))}<small>${escapeHtml(normalizePeriodDisplay(item.plan?.billingPeriod || ''))}</small></td>
              <td>${escapeHtml(item.deviceLabel)}</td>
              <td>${escapeHtml(normalizeQuotaDisplay(item.plan?.quota))}</td>
              <td>${escapeHtml(item.paymentSummary || '无')}</td>
              <td>${item.link?.url ? `<a class="button offer-visit" href="/go/${encodeURIComponent(item.id)}" target="_blank" rel="${rel}">前往官网 ↗</a>${isRef ? '<small class="affiliate-note">含返佣</small>' : ''}` : '<span class="button-disabled">无入口</span>'}</td>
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
            const rel = isRef ? 'sponsored nofollow noopener noreferrer' : 'nofollow noopener noreferrer';
            const monthlyApprox = Number.isFinite(item.plan?.amount) ? `${formatPrice({...item.plan, amount: Number((item.plan.amount / 12).toFixed(1))})}/月` : '—';
            return `            <tr>
              <td><a class="offer-name" href="/airports/${encodeURIComponent(item.id)}">${escapeHtml(item.name)}</a><small class="guide-plan-sub">${escapeHtml(conciseText(item.plan?.name || ''))}</small></td>
              <td class="table-price">${escapeHtml(formatPrice(item.plan))}</td>
              <td>${escapeHtml(monthlyApprox)}</td>
              <td>${escapeHtml(normalizeQuotaDisplay(item.plan?.quota))}</td>
              <td>${escapeHtml(item.paymentSummary || '无')}</td>
              <td>${item.link?.url ? `<a class="button offer-visit" href="/go/${encodeURIComponent(item.id)}" target="_blank" rel="${rel}">前往官网 ↗</a>${isRef ? '<small class="affiliate-note">含返佣</small>' : ''}` : '<span class="button-disabled">无入口</span>'}</td>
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
            const rel = isRef ? 'sponsored nofollow noopener noreferrer' : 'nofollow noopener noreferrer';
            return `            <tr>
              <td><a class="offer-name" href="/airports/${encodeURIComponent(item.id)}">${escapeHtml(item.name)}</a><small class="guide-plan-sub">${escapeHtml(conciseText(item.plan?.name || ''))}</small></td>
              <td class="table-price">${escapeHtml(formatPrice(item.plan))}</td>
              <td>${escapeHtml(normalizePeriodDisplay(item.plan?.billingPeriod || '一次性'))}</td>
              <td>${escapeHtml(normalizeQuotaDisplay(item.plan?.quota))}</td>
              <td>${escapeHtml(item.paymentSummary || '无')}</td>
              <td>${item.link?.url ? `<a class="button offer-visit" href="/go/${encodeURIComponent(item.id)}" target="_blank" rel="${rel}">前往官网 ↗</a>${isRef ? '<small class="affiliate-note">含返佣</small>' : ''}` : '<span class="button-disabled">无入口</span>'}</td>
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
            const rel = isRef ? 'sponsored nofollow noopener noreferrer' : 'nofollow noopener noreferrer';
            const monthlyCny = Number.isFinite(item.comparison?.monthlyAmount) ? `¥${item.comparison.monthlyAmount.toFixed(1)}/月` : '—';
            const perGb = Number.isFinite(item.unitPrices?.costPerGB) ? `¥${item.unitPrices.costPerGB.toFixed(3)}/GB` : '—';
            return `            <tr>
              <td><a class="offer-name" href="/airports/${encodeURIComponent(item.id)}">${escapeHtml(item.name)}</a><small class="guide-plan-sub">${escapeHtml(conciseText(item.plan?.name || ''))}</small></td>
              <td class="table-price">${escapeHtml(formatPrice(item.plan))}<small>${escapeHtml(item.plan?.billingPeriod || '')} · 约 ${escapeHtml(monthlyCny)}</small></td>
              <td>${escapeHtml(item.display?.quota || normalizeQuotaDisplay(item.plan?.quota))}</td>
              <td>${escapeHtml(perGb)}</td>
              <td>${escapeHtml(item.display?.payment || '无')}</td>
              <td>${item.link?.url ? `<a class="button offer-visit" href="/go/${encodeURIComponent(item.id)}" target="_blank" rel="${rel}">前往官网 ↗</a>${isRef ? '<small class="affiliate-note">含返佣</small>' : ''}` : '<span class="button-disabled">无入口</span>'}</td>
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
${renderAnswerBricksHtml(guideAnswerBricks, `${def.shortLabel} 选购结论`)}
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

  return renderLayout({title: `${datedTitle} · 航向`, description: def.description, canonicalUrl, jsonLd: [itemListLd, guideFaqLd, guideBreadcrumbLd], bodyHtml, adsenseSlot: ''});
}

function renderCompliancePage({page, origin, evidenceAsOf}) {
  const asOf = String(evidenceAsOf || new Date().toISOString()).slice(0, 10);
  const defs = {
    privacy: {
      slug: 'privacy',
      title: '隐私政策与 Cookie 声明 · 航向',
      heading: '隐私政策与 Cookie 声明',
      description: '说明航向（vpn.vigorai.top）如何处理访问日志、本地偏好设置、Google AdSense 第三方广告 Cookie 与外部跳转链接。',
      bricks: [
        {
          q: '航向会收集您的个人注册信息或付款信息吗？',
          lead: '不会。航向是免注册的公开比价与信息目录网站，不要求用户创建账号，也不直接处理任何套餐下单或付款流程。',
          params: [
            '本地存储：仅在您的浏览器 localStorage 保存明暗主题偏好，不上传至服务器。',
            '外链点击计数：点击 /go/ 跳转链接时仅记录匿名聚合点击次数，不关联个人身份或第三方账户。',
            '投稿表单：如您主动提交新站点收录申请，仅保存您填写的站点名称、公开 HTTPS 网址与补充说明。'
          ]
        },
        {
          q: '本站如何使用 Google AdSense 广告与第三方 Cookie？',
          lead: '本站使用 Google AdSense 展示广告。Google 及其广告合作伙伴可能使用 Cookie 根据您此前访问本站或其他网站的记录向您展示相关广告。',
          params: [
            '管理或退出个性化广告：您可随时访问 Google 广告设置（https://adssettings.google.com/）关闭个性化广告。',
            '第三方广告退出工具：亦可访问 https://www.aboutads.info/choices/ 管理第三方供应商的 Cookie 偏好。',
            'Google 隐私政策详情请参阅：https://policies.google.com/technologies/ads'
          ]
        },
        {
          q: '点击跳转到第三方服务商网站后的隐私归属？',
          lead: '当您通过本站链接访问第三方服务商官网时，您的浏览、注册与付款行为将受该第三方网站的隐私政策约束，本站无法获取您在第三方站点的账户数据。',
          params: [
            '安全建议：访问第三方网站前请核对 HTTPS 域名与服务条款。',
            '政策更新日期：本隐私政策最后更新于 ' + asOf + '，如有变更将在本页公布。'
          ]
        }
      ]
    },
    terms: {
      slug: 'terms',
      title: '免责声明与使用条款 · 航向',
      heading: '免责声明与使用条款',
      description: '说明航向（vpn.vigorai.top）的中立信息目录定位、公开标价时效边界、合规使用提示与用户推荐链接披露条款。',
      bricks: [
        {
          q: '航向是否提供、销售或运营任何网络代理服务？',
          lead: '不提供。航向（Airports Observatory）仅作为独立第三方信息目录与技术参数整理平台，不自营、不代售、不提供任何网络代理节点或订阅服务。',
          params: [
            '合规提示：本站收录信息仅供跨境开发、学术研究、外贸办公等合法合规网络需求参考，使用者须严格遵守所在国家与地区的法律法规。',
            '非购买建议：页面展示的标价、流量与条款摘要不构成投资或消费担保，购买决策请以服务商实时官网条款为准。'
          ]
        },
        {
          q: '页面标价、退款条款与官网存在差异如何处理？',
          lead: '本站通过定期核验公开页面记录标价与条款并标注更新日期，但第三方服务商可能随时调价、下架套餐或修改条款，实际结算均以对方官网为准。',
          params: [
            '汇率口径：跨币种排序采用静态参考汇率折算为人民币，不代表实时银行结算汇率。',
            '纠错机制：如发现过时报价、失效域名或条款变更，欢迎通过 /contact 联系我们核实更正。'
          ]
        },
        {
          q: '推荐使用链接（Affiliate / Referral）披露声明',
          lead: '部分“推荐直达”按钮包含维护者本人的用户推荐链接并标注 rel="sponsored"，通过该链接注册或消费可能为维护者带来返佣，但不增加您的任何费用，也不影响排名。',
          params: [
            '独立排序：所有比价排序严格由价格、流量或客观条件算法生成，不接受付费置顶或删改客观记录。',
            '条款生效日期：最后更新于 ' + asOf + '。'
          ]
        }
      ]
    },
    contact: {
      slug: 'contact',
      title: '关于我们与联系方式 · 航向',
      heading: '关于我们与联系方式',
      description: '了解航向（Airports Observatory）的独立维护理念，获取数据纠错、下架申诉与商务/合规联系渠道。',
      bricks: [
        {
          q: '航向是谁？为什么做这个公开透明比价目录？',
          lead: '航向（Airports Observatory）是由独立开发者维护的网络服务公开标价与条款目录，旨在用可核验的统一口径替代不透明的软文榜单。',
          params: [
            '透明口径：完整采集、汇率折算与审核原则请查看 /methodology。',
            '持续更新：所有目录条目均保留最近核验日期，未知项明确保留不臆测。'
          ]
        },
        {
          q: '如何联系我们进行数据纠错、权利申诉或合作咨询？',
          lead: '如您发现页面价格过时、链接失效，或作为站点运营方需要申请信息更正或移除，可通过以下公开社交渠道或首页收录表单与我们联系。',
          params: [
            'X（Twitter）：https://x.com/willi29230',
            'YouTube：https://www.youtube.com/@vigor-gpt',
            'TikTok：https://www.tiktok.com/@meda.williams',
            '响应时效：收到有效的公开页面更正依据后，我们通常在 1–3 个工作日内核验并更新。'
          ]
        }
      ]
    }
  };
  const def = defs[page];
  if (!def) return null;
  const canonicalUrl = `${origin}/${def.slug}`;
  const breadcrumbLd = {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      {'@type': 'ListItem', position: 1, name: '首页', item: `${origin}/`},
      {'@type': 'ListItem', position: 2, name: def.heading, item: canonicalUrl}
    ]
  };
  const bodyHtml = `
    <div class="detail-nav">
      <a class="back-link" href="/#compare">← 返回首页比价</a>
      <a class="back-link" href="/methodology">数据口径与方法论 →</a>
    </div>
    <section class="detail-top">
      <div class="detail-badges"><span class="record-scope-tag">站点声明与合规信息 · 更新于 ${escapeHtml(asOf)}</span></div>
      <h1>${escapeHtml(def.heading)}</h1>
      <p>${escapeHtml(def.description)}</p>
    </section>
${renderAnswerBricksHtml(def.bricks, def.heading)}
${renderGuideLinksNav()}`;
  return renderLayout({title: def.title, description: def.description, canonicalUrl, jsonLd: [breadcrumbLd], bodyHtml});
}

function renderRobotsTxt({origin}) {
  return [
    'User-agent: *',
    'Allow: /',
    'Allow: /airports/',
    'Allow: /guides',
    'Allow: /guides/',
    'Allow: /methodology',
    'Allow: /privacy',
    'Allow: /terms',
    'Allow: /contact',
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
    {loc: `${origin}/methodology`, changefreq: 'weekly', priority: '0.85'},
    {loc: `${origin}/privacy`, changefreq: 'monthly', priority: '0.5'},
    {loc: `${origin}/terms`, changefreq: 'monthly', priority: '0.5'},
    {loc: `${origin}/contact`, changefreq: 'monthly', priority: '0.5'},
    ...Object.keys(GUIDES).map((slug) => ({loc: `${origin}/guides/${slug}`, changefreq: 'daily', priority: '0.9'})),
    ...items
      .filter((r) => /^A\d{3}$/.test(r?.id || ''))
      .map((r) => {
        const recDate = String(r.updatedAt || r.pricing?.observedAt || r.coreInfo?.pricing?.observedAt || dateStr).slice(0, 10);
        const safeRecDate = /^\d{4}-\d{2}-\d{2}$/.test(recDate) ? recDate : dateStr;
        return {loc: `${origin}/airports/${encodeURIComponent(r.id)}`, lastmod: safeRecDate, changefreq: 'weekly', priority: '0.8'};
      })
  ];
  const entries = urls
    .map(
      (u) =>
        `  <url>\n    <loc>${escapeXml(u.loc)}</loc>\n    <lastmod>${escapeXml(u.lastmod || dateStr)}</lastmod>\n    <changefreq>${u.changefreq}</changefreq>\n    <priority>${u.priority}</priority>\n  </url>`
    )
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${entries}\n</urlset>\n`;
}

function renderLlmsTxt({origin, items = [], evidenceAsOf}) {
  const asOf = String(evidenceAsOf || new Date().toISOString()).slice(0, 10);
  const commercialGuides = Object.values(GUIDES).filter((g) => g.mode !== 'article');
  const infoGuides = Object.values(GUIDES).filter((g) => g.mode === 'article');
  const lines = [
    '# 航向 · Airports Observatory',
    '',
    '> 专注于机场（代理服务）公开标价核验、流量折算对比、支付方式与退款条款透明展示的独立比价目录。',
    '',
    `- 快照更新时间: ${asOf}`,
    `- 收录主目录机场数: ${items.length}`,
    `- 数据口径与核验方法: ${origin}/methodology`,
    '- 数据口径: 仅展示来源可追溯的公开页面标价；按自然月折算月均，跨币种按静态参考汇率折算为 CNY 排序；未知或未核实字段明确保留，不收推广费干预排名。',
    '',
    '## 核心页面与比价专题',
    `- [交互式套餐比价首页](${origin}/)`,
    `- [全部机场选购专题榜单](${origin}/guides)`,
    `- [数据口径、核验方法与返佣披露](${origin}/methodology)`,
    ...commercialGuides.map((g) => `- [${g.title}](${origin}/guides/${g.slug})`),
    '',
    '## 选购科普与避坑指南',
    ...infoGuides.map((g) => `- [${g.title}](${origin}/guides/${g.slug})`),
    '',
    '## 已收录机场详情页（部分示例）',
    ...items.slice(0, 50).map((r) => `- [${r.name || '机场详情'}](${origin}/airports/${encodeURIComponent(r.id)})`),
    ''
  ];
  return lines.join('\n');
}

module.exports = {
  GUIDES,
  DEFAULT_INDEXNOW_KEY,
  resolveIndexNowKey,
  requestOrigin,
  safeJsonLd,
  renderAirportPage,
  renderGuidesIndexPage,
  renderGuidePage,
  renderMethodologyPage,
  renderCompliancePage,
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
