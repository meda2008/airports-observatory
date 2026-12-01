'use strict';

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

function requestOrigin(req) {
  const host = String(req?.headers?.host || 'localhost').replace(/[^a-zA-Z0-9.:-]/g, '') || 'localhost';
  const proto = req?.headers?.['x-forwarded-proto'] === 'https' || req?.socket?.encrypted ? 'https' : 'http';
  return `${proto}://${host}`;
}

function formatPrice(plan) {
  if (!plan || !Number.isFinite(plan.amount)) return '暂无报价';
  const sym = {CNY: '¥', USD: '$', EUR: '€', GBP: '£', JPY: '¥', HKD: 'HK$', TWD: 'NT$'}[plan.currency] || plan.currencySymbol || '';
  const suffix = plan.amountBasis === 'advertised_starting_price_not_period_total' ? ' 起' : '';
  return `${sym}${plan.amount}${sym ? '' : ' ' + (plan.currency || '')}${suffix}`;
}

function paymentLabel(payment) {
  if (!payment || payment.status === 'not_confirmed') return '待确认';
  if (Array.isArray(payment.methods) && payment.methods.length) return payment.methods.join(' / ');
  return payment.summary || '待确认';
}

function refundLabel(refund) {
  if (!refund || refund.status === 'not_confirmed') return '暂无退款说明';
  return refund.summary || '暂无退款说明';
}

function renderLayout({title, description, canonicalUrl, ogType = 'website', jsonLd = [], bodyHtml}) {
  const ldTags = jsonLd
    .map((item) => `  <script type="application/ld+json">${safeJsonLd(item)}</script>`)
    .join('\n');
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
${ldTags}
</head>
<body class="public-directory">
  <header class="header">
    <div class="header-inner">
      <a class="brand" href="/"><span class="directory-mark" aria-hidden="true"></span><span class="brand-title">航向</span></a>
      <nav aria-label="主导航" class="main-nav">
        <a href="/#compare">找套餐</a>
        <a href="/#catalog">机场列表</a>
        <a href="/guides/under-20-cny">20元内推荐</a>
        <a href="/guides/alipay">支付宝机场</a>
      </nav>
    </div>
  </header>
  <main class="detail-shell">
${bodyHtml}
  </main>
  <footer class="site-footer">
    <div class="footer-inner">
      <div class="footer-brand">
        <span class="brand-title">航向</span>
        <p>价格与条款以各站点实际结算页为准；部分入口含已披露的用户推荐链接。</p>
      </div>
    </div>
  </footer>
</body>
</html>
`;
}

function renderAirportPage({record, link, origin, evidenceAsOf}) {
  const id = record.id;
  const name = record.name || id;
  const canonicalUrl = `${origin}/airports/${encodeURIComponent(id)}`;
  const pricing = record.pricing || record.coreInfo?.pricing || {};
  const plans = Array.isArray(pricing.plans) ? pricing.plans : [];
  const payText = paymentLabel(record.payment || record.coreInfo?.payment);
  const refText = refundLabel(record.refund || record.coreInfo?.refund);
  const websiteUrl = record.website?.url || record.coreInfo?.website?.url || record.officialUrl || '';
  const asOf = (evidenceAsOf || record.updatedAt || pricing.observedAt || new Date().toISOString()).slice(0, 10);

  const validPricedPlans = plans.filter((p) => Number.isFinite(p?.amount) && p.amount > 0);
  const minPlan = validPricedPlans.slice().sort((a, b) => a.amount - b.amount)[0] || null;
  const minPriceLabel = minPlan ? `${formatPrice(minPlan)} / ${minPlan.billingPeriod || '周期'}` : '暂无公开标价';

  const summarySentence = `截至 ${asOf}，${name}（${id}）共收录 ${plans.length} 款公开套餐，最低标价 ${minPriceLabel}；支持支付方式：${payText}；退款政策：${refText}。`;
  const title = `${name}（${id}）套餐价格、支付方式与退款评测 · 航向`;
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
    name: `${name} 机场代理服务`,
    sku: id,
    description: summarySentence,
    url: canonicalUrl,
    ...(offers.length
      ? {
          offers: offers.length === 1 ? offers[0] : {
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

  const faqLd = {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: [
      {
        '@type': 'Question',
        name: `${name} 套餐多少钱？`,
        acceptedAnswer: {
          '@type': 'Answer',
          text: minPlan ? `${name} 当前收录套餐最低标价为 ${minPriceLabel}（共 ${plans.length} 款套餐）。` : `${name} 当前暂未确认公开套餐标价。`
        }
      },
      {
        '@type': 'Question',
        name: `${name} 支持哪些支付方式和退款条件？`,
        acceptedAnswer: {
          '@type': 'Answer',
          text: `支付方式：${payText}。退款说明：${refText}。`
        }
      }
    ]
  };

  const planRowsHtml = plans.length
    ? plans
        .map((p) => {
          const devices = p.maxDevices ?? p.deviceLimit;
          return `            <tr>
              <td>${escapeHtml(p.name || '标准套餐')}${p.soldOut ? '<span class="sold-out">售罄</span>' : ''}</td>
              <td class="table-price">${escapeHtml(formatPrice(p))}<small>${escapeHtml(p.currency || '')}</small></td>
              <td>${escapeHtml(p.billingPeriod || '周期待确认')}</td>
              <td>${escapeHtml(p.quota || '暂无数据')}</td>
              <td>${escapeHtml(devices != null ? `${devices} 台` : '未注明')}</td>
            </tr>`;
        })
        .join('\n')
    : '            <tr><td colspan="5">当前暂无已核实的公开套餐标价。</td></tr>';

  const bodyHtml = `
    <div class="detail-nav">
      <a class="back-link" href="/#compare">← 返回全站比价</a>
      <a class="back-link" href="/#/airport/${encodeURIComponent(id)}">打开交互详情视图 ↗</a>
    </div>
    <section class="detail-top">
      <div class="detail-head-bar">
        <div>
          <div class="detail-badges"><span class="record-badge">${escapeHtml(id)}</span><span class="record-scope-tag">公开核验档案 · ${escapeHtml(asOf)}</span></div>
          <h1>${escapeHtml(name)}</h1>
        </div>
        <div class="detail-action-group">
          ${outboundHref ? `<a class="button" href="${escapeHtml(outboundHref)}" target="_blank" rel="${outboundRel}">${isReferral ? '推荐直达官网 ↗' : '访问官网 ↗'}</a>` : '<span class="button-disabled">暂无可用入口</span>'}
          ${isReferral ? '<small class="affiliate-note">包含已披露的用户推荐链接</small>' : ''}
        </div>
      </div>
      <p class="detail-price">${escapeHtml(minPriceLabel)}</p>
      <p>${escapeHtml(summarySentence)}</p>
    </section>
    <section class="key-facts">
      <div class="key-fact"><h2>支付方式</h2><p>${escapeHtml(payText)}</p></div>
      <div class="key-fact"><h2>退款说明</h2><p>${escapeHtml(refText)}</p></div>
      ${websiteUrl ? `<div class="key-fact"><h2>收录入口域名</h2><p>${escapeHtml(websiteUrl)}</p></div>` : ''}
    </section>
    <section class="plans-section">
      <div class="plans-heading"><h2>公开套餐与标价明细</h2></div>
      <div class="table-wrap" tabindex="0" role="region" aria-label="套餐明细表">
        <table class="plan-table">
          <thead><tr><th scope="col">套餐</th><th scope="col">标价</th><th scope="col">周期</th><th scope="col">流量</th><th scope="col">设备数</th></tr></thead>
          <tbody>
${planRowsHtml}
          </tbody>
        </table>
      </div>
    </section>`;

  return renderLayout({title, description, canonicalUrl, ogType: 'product', jsonLd: [productLd, faqLd], bodyHtml});
}

const GUIDES = {
  'under-20-cny': {
    slug: 'under-20-cny',
    title: '20 元以内高性价比机场推荐与比价榜单',
    description: '汇总月均预算 20 元人民币以内的已复核机场套餐，跨币种统一折算人民币，支持按月均与每 GB 费用对比。',
    query: {view: 'plans', currency: 'ALL', maxMonthly: '20', criterion: 'value', page: '1'}
  },
  alipay: {
    slug: 'alipay',
    title: '支持支付宝付款的机场套餐汇总与对比',
    description: '筛选支持支付宝付款的已复核机场套餐，透明对比周期标价、流量额度、每 GB 成本与退款政策。',
    query: {view: 'plans', currency: 'ALL', payment: '支付宝', criterion: 'cheap', page: '1'}
  },
  'high-traffic': {
    slug: 'high-traffic',
    title: '500GB 以上大流量机场套餐推荐与对比',
    description: '精选每月 500GB 以上大流量机场套餐，跨币种折算人民币同台对比月均价与每 GB 单价。',
    query: {view: 'plans', currency: 'ALL', minQuotaGB: '500', criterion: 'value', page: '1'}
  }
};

function renderGuidePage({slug, searchEngine, origin, evidenceAsOf}) {
  const def = GUIDES[slug];
  if (!def) return null;
  const result = searchEngine.search(def.query);
  const items = Array.isArray(result.items) ? result.items.slice(0, 20) : [];
  const asOf = (evidenceAsOf || result.evidenceAsOf || new Date().toISOString()).slice(0, 10);
  const canonicalUrl = `${origin}/guides/${def.slug}`;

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
      name: `${item.name} · ${item.plan?.name || '套餐'}`,
      url: `${origin}/airports/${encodeURIComponent(item.id)}`
    }))
  };

  const rowsHtml = items.length
    ? items
        .map((item) => {
          const isRef = item.link?.type === 'verified_user_referral';
          const rel = isRef ? 'sponsored noopener noreferrer' : 'noopener noreferrer';
          const monthlyCny = Number.isFinite(item.comparison?.monthlyAmount) ? `¥${item.comparison.monthlyAmount.toFixed(1)}/月` : '—';
          const perGb = Number.isFinite(item.unitPrices?.costPerGB) ? `${item.unitPrices.costPerGB.toFixed(3)}` : '—';
          return `            <tr>
              <td><a class="offer-name" href="/airports/${encodeURIComponent(item.id)}">${escapeHtml(item.name)}</a><small>${escapeHtml(item.plan?.name || '')}</small></td>
              <td class="table-price">${escapeHtml(formatPrice(item.plan))}<small>${escapeHtml(item.plan?.billingPeriod || '')} · 约 ${escapeHtml(monthlyCny)}</small></td>
              <td>${escapeHtml(item.plan?.quota || '暂无数据')}</td>
              <td>${escapeHtml(perGb)}</td>
              <td>${escapeHtml(item.paymentSummary || '详见详情页')}</td>
              <td><a class="button offer-visit" href="/go/${encodeURIComponent(item.id)}" target="_blank" rel="${rel}">${isRef ? '推荐直达 ↗' : '官网 ↗'}</a></td>
            </tr>`;
        })
        .join('\n')
    : '            <tr><td colspan="6">当前快照暂无符合条件的套餐。</td></tr>';

  const bodyHtml = `
    <div class="detail-nav">
      <a class="back-link" href="/#compare">← 返回交互式筛选</a>
    </div>
    <section class="detail-top">
      <div class="detail-badges"><span class="record-scope-tag">专题比价榜单 · 更新于 ${escapeHtml(asOf)}</span></div>
      <h1>${escapeHtml(def.title)}</h1>
      <p class="detail-price">共匹配 ${escapeHtml(result.total ?? items.length)} 款已复核套餐</p>
      <p>${escapeHtml(def.description)}</p>
    </section>
    <section class="plans-section">
      <div class="table-wrap" tabindex="0" role="region" aria-label="${escapeHtml(def.title)}">
        <table class="plan-table">
          <thead><tr><th scope="col">机场与套餐</th><th scope="col">标价（折合月均）</th><th scope="col">流量</th><th scope="col">每 GB</th><th scope="col">支付方式</th><th scope="col">直达</th></tr></thead>
          <tbody>
${rowsHtml}
          </tbody>
        </table>
      </div>
    </section>`;

  return renderLayout({title: `${def.title} · 航向`, description: def.description, canonicalUrl, jsonLd: [itemListLd], bodyHtml});
}

function renderRobotsTxt({origin}) {
  return [
    'User-agent: *',
    'Allow: /',
    'Allow: /airports/',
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
    '## 核心页面',
    `- [交互式套餐比价首页](${origin}/)`,
    `- [20 元以内高性价比机场](${origin}/guides/under-20-cny)`,
    `- [支持支付宝的机场汇总](${origin}/guides/alipay)`,
    `- [500GB 以上大流量机场推荐](${origin}/guides/high-traffic)`,
    '',
    '## 已收录机场详情页（部分示例）',
    ...items.slice(0, 50).map((r) => `- [${r.name || r.id} (${r.id})](${origin}/airports/${encodeURIComponent(r.id)})`),
    ''
  ];
  return lines.join('\n');
}

module.exports = {
  GUIDES,
  requestOrigin,
  renderAirportPage,
  renderGuidePage,
  renderRobotsTxt,
  renderSitemapXml,
  renderLlmsTxt
};
