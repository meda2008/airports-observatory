'use strict';
const $ = (s) => document.querySelector(s);
const $$ = (s) => Array.from(document.querySelectorAll(s));
const el = (tag, text, cls) => {
  const n = document.createElement(tag);
  if (text != null) n.textContent = text;
  if (cls) n.className = cls;
  return n;
};
const list = (v) => (Array.isArray(v) ? v : []);
const show = (v) => (v == null || v === '' ? '暂无数据' : typeof v === 'object' ? JSON.stringify(v) : String(v));
const DETAIL_HASH = /^#\/airport\/([^/?#]+)(?:\?([^#]*))?$/;

function detailHref(id, period) {
  const params = period ? '?' + new URLSearchParams({period}) : '';
  return '#/airport/' + encodeURIComponent(id || '') + params;
}

const plainLinkActivation = (event) => !event.defaultPrevented && !(event.button > 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey);

function rememberDetailLink(link, returnTarget = link) {
  link.addEventListener('click', (event) => {
    if (!plainLinkActivation(event)) return;
    if (DETAIL_HASH.test(location.hash)) return;
    detailReturn = {route: location.hash === '#catalog' ? '#catalog' : '#compare', target: returnTarget};
  });
}

function offerDetailLink(item, className, returnTarget) {
  const link = el('a', item.name || '未命名机场', className);
  link.href = detailHref(item.id, item.plan?.billingPeriod);
  link.setAttribute('aria-label', [link.textContent, item.plan?.name, item.plan?.billingPeriod].filter(Boolean).join(' · '));
  rememberDetailLink(link, returnTarget);
  return link;
}

function dateText(v) {
  return v ? String(v).replace('T', ' ').replace(/\.\d+Z$/, ' UTC') : '未知';
}

function shortDate(v) {
  return typeof v === 'string' && v.length >= 10 ? v.slice(0, 10) : '';
}

async function api(url, options = {}) {
  const r = await fetch(url, {
    cache: 'no-store',
    headers: {Accept: 'application/json'},
    signal: globalThis.AbortSignal?.timeout?.(15000),
    ...options
  });
  let d = null;
  if (typeof r.text === 'function') {
    const text = await r.text();
    if (text) {
      try {
        d = JSON.parse(text);
      } catch {
        if (r.status === 413) throw Error('请求内容过大，已被服务器拒绝（413）');
        if (r.status >= 500) throw Error(`服务暂时不可用（HTTP ${r.status}），请稍后重试`);
        throw Error(`服务器返回了非预期格式响应（HTTP ${r.status}）`);
      }
    }
  } else if (typeof r.json === 'function') {
    try {
      d = await r.json();
    } catch {
      throw Error(`服务器返回了非预期格式响应（HTTP ${r.status}）`);
    }
  }
  if (!r.ok) throw Error(d?.error || `加载失败（HTTP ${r.status}），请稍后重试`);
  if (!d || typeof d !== 'object') throw Error('服务器返回了空数据');
  return d;
}

function safeUrl(value) {
  try {
    const u = new URL(value);
    return ['http:', 'https:'].includes(u.protocol) && !u.username && !u.password ? u.href : null;
  } catch {
    return null;
  }
}

function outLink(url, label, sponsored, siteId) {
  const a = el('a', label);
  const valid = safeUrl(url);
  if (!valid) return el('span', '暂无入口', 'muted button-disabled');
  a.href = typeof siteId === 'string' && /^A\d{3}$/.test(siteId) ? '/go/' + siteId : valid;
  a.target = '_blank';
  a.rel = sponsored ? 'sponsored nofollow noopener noreferrer' : 'nofollow noopener noreferrer';
  return a;
}

function priceText(p) {
  if (!p || !Number.isFinite(p.amount)) return '暂无报价';
  const symbol = {CNY: '¥', USD: '$', EUR: '€', GBP: '£', JPY: '¥', HKD: 'HK$', TWD: 'NT$'}[p.currency] || p.currencySymbol || '';
  return (
    symbol +
    String(p.amount) +
    (symbol ? '' : ' ' + (p.currency || '')) +
    (p.amountBasis === 'advertised_starting_price_not_period_total' ? ' 起' : '')
  );
}

function preferredPricing(item) {
  const p = item?.presentation;
  return p?.kind === 'priced_related_record_preferred' && /^A\d{3}$/.test(p.preferredRecordId) && p.relationshipVerified === false
    ? p
    : null;
}

function relatedPriceNotice(p) {
  const box = el('section', null, 'related-price-notice');
  box.append(el('h2', '同名新站已有套餐'), el('p', p.message || ''));
  const a = el('a', '查看新站已有套餐 →', 'button');
  a.href = '#/airport/' + p.preferredRecordId;
  box.append(a);
  return box;
}

function currencyText(p) {
  return p?.currency
    ? {
        CNY: '人民币 CNY',
        USD: '美元 USD',
        EUR: '欧元 EUR',
        GBP: '英镑 GBP',
        JPY: '日元 JPY',
        HKD: '港币 HKD',
        TWD: '新台币 TWD'
      }[p.currency] || p.currency
    : '';
}

function planText(p) {
  return !p || !Number.isFinite(p.amount)
    ? '暂无报价'
    : priceText(p) + (currencyText(p) ? ' ' + currencyText(p) : '') + (p.concisePeriod || p.billingPeriod ? ' / ' + (p.concisePeriod || p.billingPeriod) : '');
}

function appendUnitPrices(container, prices) {
  if (!prices?.currency && !prices?.currencySymbol) return;
  for (const [label, key] of [
    ['每 GB', 'costPerGB'],
    ['日均', 'dailyAmount']
  ]) {
    const display = unitPriceText(prices, key);
    if (!display) continue;
    const isEstimate = key === 'dailyAmount' && prices.dayBasis === '365_day_year';
    const line = el('small', label + ' ' + display, 'unit-price');
    line.title = label === '每 GB' ? '按套餐标价和对应周期流量计算' : isEstimate ? '自然月按 365 天一年折算' : '按套餐写明的有效天数计算';
    container.append(line);
  }
}

function unitPriceText(prices, key) {
  const amount = prices?.[key];
  if (!Number.isFinite(amount) || amount <= 0 || (!prices.currency && !prices.currencySymbol)) return null;
  const display = priceText({...prices, amount: Number(Math.max(amount, 0.0001).toFixed(4))}).trim();
  const prefix = amount < 0.0001 ? '低于 ' : key === 'dailyAmount' && prices.dayBasis === '365_day_year' ? '约 ' : '';
  return prefix + display;
}

function appendLink(container, item) {
  const link = item?.link || {};
  const box = el('div', null, 'card-actions');
  const preferred = preferredPricing(item);
  const detail = el('a', preferred ? '查看新站套餐' : '查看套餐', 'button button-secondary');
  detail.href = detailHref(preferred?.preferredRecordId || item?.id, preferred ? null : item?.summary?.price?.billingPeriod);
  rememberDetailLink(detail);
  box.append(detail);
  const entry = outLink(link.url, '访问网站', link.type === 'verified_user_referral', item?.id);
  if (entry.tagName === 'A') entry.className = 'button';
  box.append(entry);
  container.append(box);
}

function metric(label, value) {
  const n = el('div', null, 'metric');
  const text = value || '无';
  const isMuted = !value || text === '无' || /暂无/.test(text);
  n.append(el('span', label), el('strong', text, isMuted ? 'muted' : ''));
  return n;
}

function networkText(value) {
  const parts = [
    ...new Set(
      String(value || '')
        .replace(/（(?:截图[^）]*|第三方自述|发布者自述|图注)）/g, '')
        .split(/[；;·]/)
        .map((v) => v.trim())
        .filter(Boolean)
    )
  ];
  return parts.filter((p) => !parts.some((q) => q !== p && p.length <= 4 && q.startsWith(p))).join(' · ');
}

function displayOf(item) {
  const d = item?.summary?.display || item?.display;
  if (d && typeof d === 'object') return d;
  const s = item?.summary || {};
  return {
    speed: '无',
    stability: '无',
    operatingHistory: '无',
    refund: s.refund ? conciseText(s.refund) : '无',
    paymentMethods: list(s.paymentMethods).map((m) => conciseText(m)).filter(Boolean),
    payment: list(s.paymentMethods).map((m) => conciseText(m)).filter(Boolean).join(' · ') || '无',
    quota: s.price?.quota ? conciseText(s.price.quota) : '无',
    billingPeriod: s.price?.billingPeriod || ''
  };
}

function overview(item) {
  const d = displayOf(item);
  const n = el('div', null, 'metrics');
  n.append(
    metric('速度', d.speed || '无'),
    metric('稳定性', d.stability || '无'),
    metric('运营历史', d.operatingHistory || '无')
  );
  return n;
}

function scrollableTable(table, label) {
  const wrap = el('div', null, 'table-wrap');
  wrap.tabIndex = 0;
  wrap.setAttribute('role', 'region');
  wrap.setAttribute('aria-label', label);
  wrap.append(table);
  return wrap;
}

function performanceNotes(s = {}) {
  const n = el('div', null, 'performance-notes');
  const safeS = s && typeof s === 'object' ? s : {};
  if (safeS.speedContext) {
    const c = safeS.speedContext;
    const text = [c.dateLabel || shortDate(c.testedAt), networkText(c.network), c.description].filter(Boolean).join(' · ');
    if (text) n.append(el('p', text));
  }
  if (safeS.historicalSpeedContext?.description) {
    n.append(el('p', '此前第三方材料：' + safeS.historicalSpeedContext.description));
  }
  if (safeS.historicalStabilityContext?.description) {
    n.append(el('p', '此前服务资料：' + safeS.historicalStabilityContext.description));
  }
  if (
    safeS.historicalVideoContext &&
    !['historical_youtube_player_snapshot', 'historical_streaming_playback_snapshot'].includes(safeS.speedContext?.kind)
  ) {
    const c = safeS.historicalVideoContext;
    const text = [shortDate(c.testedAt), c.description].filter(Boolean).join(' · ');
    if (text) n.append(el('p', text));
  }
  for (const c of [safeS.publisherPerformanceContext, safeS.reportedNodeRangeContext].filter(Boolean)) {
    if (safeS.speedContext?.kind !== c.kind) {
      const text = [c.dateLabel, c.description].filter(Boolean).join(' · ');
      if (text) n.append(el('p', text));
    }
  }
  if (safeS.speedContext?.regionalValues?.length) {
    const detail = el('details', null, 'historical-speeds');
    detail.append(el('summary', '历史地区测速（发布者均值）'));
    const table = el('table', null, 'plan-table');
    const head = el('tr');
    head.append(el('th', '地区'), el('th', '历史平均下载'));
    table.append(head);
    for (const v of safeS.speedContext.regionalValues) {
      const row = el('tr');
      row.append(el('td', v?.name || '未知'), el('td', (v?.valueMbps ?? '—') + ' Mbps'));
      table.append(row);
    }
    detail.append(table);
    n.append(detail);
  }
  if (safeS.latencyContext?.rows?.length) {
    const c = safeS.latencyContext;
    if (safeS.speedContext?.kind !== 'latency_reference') {
      const text = [c.dateLabel, c.description].filter(Boolean).join(' · ');
      if (text) n.append(el('p', text));
    }
    const detail = el('details', null, 'historical-latency');
    const title = '历史HTTPS延迟（地区典型p50）';
    detail.append(el('summary', title));
    const table = el('table', null, 'plan-table');
    const thead = el('thead');
    const head = el('tr');
    for (const label of ['网络', '地区', 'Cloudflare', 'Google', '合格/候选节点']) {
      const th = el('th', label);
      th.scope = 'col';
      head.append(th);
    }
    thead.append(head);
    const tbody = el('tbody');
    table.append(thead, tbody);
    for (const v of c.rows) {
      const row = el('tr');
      for (const text of [
        v?.network || '—',
        v?.region || '—',
        (v?.cloudflareTypicalMs ?? '—') + ' ms',
        (v?.googleTypicalMs ?? '—') + ' ms',
        (v?.qualifiedNodes ?? '—') + '/' + (v?.candidateNodes ?? '—')
      ]) {
        row.append(el('td', text));
      }
      tbody.append(row);
    }
    detail.append(scrollableTable(table, title));
    n.append(detail);
  }
  if (safeS.supplementaryImageContext) {
    const c = safeS.supplementaryImageContext;
    if (c.description) n.append(el('p', c.description));
    for (const r of list(c.reports)) {
      const text = [r?.testedAt, r?.reportedLocalTime, r?.publisherNetworkLabel].filter(Boolean).join(' · ');
      if (text) n.append(el('p', text));
    }
  }
  if (safeS.stabilityContext) {
    const c = safeS.stabilityContext;
    const prefix = shortDate(c.lastIssueAt) ? '历史事件时间 ' + shortDate(c.lastIssueAt) + ' · ' : '';
    if (prefix || c.description) n.append(el('p', prefix + (c.description || '')));
    for (const line of list(c.signalSummaries)) n.append(el('p', line));
  }
  if (safeS.historicalStatusContext?.round24ScopedStatus === true && safeS.stabilityContext?.kind !== safeS.historicalStatusContext.kind) {
    const c = safeS.historicalStatusContext;
    if (c.description) n.append(el('p', c.description));
    for (const line of list(c.signalSummaries)) n.append(el('p', line));
  }
  if (safeS.operatorHistoricalContext) {
    const c = safeS.operatorHistoricalContext;
    if (c.description) n.append(el('p', c.description));
    for (const line of list(c.signalSummaries)) n.append(el('p', line));
  }
  if (safeS.candidateIssueContext) {
    const c = safeS.candidateIssueContext;
    const dateLabel =
      typeof c.createdAt === 'string' && /^\d{4}-\d{2}-\d{2}(?:T|$)/.test(c.createdAt) ? c.createdAt.slice(0, 10) : '日期未注明';
    const metaParts = ['候选服务历史资料', c.candidateServiceName || null, '记录日期 ' + dateLabel].filter(Boolean);
    n.append(el('p', metaParts.join(' · ')));
    if (c.description) n.append(el('p', c.description));
    for (const line of list(c.signalSummaries)) n.append(el('p', line));
  }
  if (safeS.linkedChannelContext) {
    if (safeS.linkedChannelContext.description) n.append(el('p', safeS.linkedChannelContext.description));
    for (const line of list(safeS.linkedChannelContext.signalSummaries)) n.append(el('p', line));
  }
  if (safeS.operatingContext?.description) n.append(el('p', safeS.operatingContext.description));
  return n;
}

function catalogCard(item) {
  const s = item?.summary || {};
  const d = displayOf(item);
  const preferred = preferredPricing(item);
  const card = el('article', null, 'service-card');

  const topRow = el('div', null, 'card-header');
  const title = el('a', item?.name || '未命名机场', 'card-title');
  title.href = detailHref(item?.id, s.price?.billingPeriod);
  rememberDetailLink(title);
  topRow.append(title);
  card.append(topRow);

  const priceBlock = el('div', null, 'price-block');
  const price = el('p', null, 'price-preview');
  price.append(
    el('strong', preferred ? preferred.headline : priceText(s.price)),
    el('span', s.price && !preferred && (d.billingPeriod || s.price.billingPeriod) ? ' / ' + (d.billingPeriod || s.price.billingPeriod) : '')
  );
  priceBlock.append(price);
  if (s.price?.currency) {
    priceBlock.append(el('small', currencyText(s.price), 'currency-label'));
  }
  priceBlock.append(
    el('p', preferred ? '旧入口记录，请查看新站套餐' : (d.quota && d.quota !== '无' ? d.quota : '流量无'), 'quota')
  );
  if (!preferred && s.price?.unitPrices) {
    const units = el('div', null, 'unit-prices');
    appendUnitPrices(units, s.price.unitPrices);
    priceBlock.append(units);
  }
  card.append(priceBlock);

  card.append(overview(item));

  const payment = el('div', null, 'card-line');
  payment.append(el('span', '支付', 'line-label'), el('p', d.payment || '无', 'payment-text'));
  card.append(payment);

  const refund = el('div', null, 'card-line');
  refund.append(el('span', '退款', 'line-label'), el('p', d.refund || '无', 'refund-text'));
  card.append(refund);

  appendLink(card, item);
  return card;
}

function changeCard(i, showCurrentReports) {
  const card = el('article', '');
  card.append(el('h3', `${i.siteId} · 复核版本 ${i.revision}`), el('p', `写入时间：${i.reviewedAt || i.createdAt || '未知'}`));
  if (i.after?.website) {
    const w = i.after.website;
    card.append(
      el('h4', '入口核实'),
      el('p', `此前入口：${i.before?.website?.url || w.previousUrl || '未记录'}`),
      el('p', `当前入口：${w.url}`),
      el('p', w.basis || w.status),
      el('p', `页面采集：${w.observedAt || '未知'} · 来源：${(w.sourceIds || []).join('、')}`)
    );
    try {
      const u = new URL(w.url);
      if (u.protocol === 'https:' && !u.username && !u.password) {
        const a = el('a', '打开已核实可达的入口');
        a.href = u.href;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        card.append(a);
      }
    } catch {}
  }
  if (i.after?.payment?.orderCleanup) {
    const p = i.after.payment;
    const c = p.orderCleanup;
    card.append(
      el('h4', '临时订单清理状态'),
      el('p', `支付方式：${(p.methods || []).join('、') || '未知'} · 渠道采集：${p.observedAt || '未知'}`),
      el('p', `${c.cancellationVerified ? '已观察到取消状态' : '清理待确认'} · 清理核对：${c.checkedAt || '未知'}`),
      el('p', c.reason || c.status)
    );
  }
  if (i.after?.refund) {
    const r = i.after.refund;
    card.append(
      el('h4', r.status === 'not_confirmed' ? '退款条件 · 待确认' : '退款条件 · 站方声明'),
      el('p', r.summary || r.status),
      el('p', `采集：${r.observedAt || '未知'} · 实际执行${r.executionVerified === true ? '已验证' : '未验证'}`)
    );
    for (const q of r.policyStatements || []) {
      card.append(el('p', `原文：${q.quote}`));
      if (q.publishedAt) {
        card.append(
          el(
            'p',
            `帖文发布：${q.publishedAt} · 采集：${q.observedAt || '未知'} · 来源：${q.sourceUrl || '未知'} · ${q.scope || '适用范围待核'}`
          )
        );
      }
    }
    for (const condition of r.conditions || []) card.append(el('p', condition));
  }
  if (i.after?.privacy) {
    const v = i.after.privacy;
    card.append(
      el('h4', v.status === 'not_confirmed' ? '隐私资料 · 待确认' : '隐私资料 · 站方声明'),
      el('p', v.summary || v.status),
      el(
        'p',
        `页面更新：${v.pageUpdatedAt || '未标明'} · 采集：${v.observedAt || '未知'} · ${v.independentlyAudited === true ? '已有独立审计记录' : '未独立审计'}`
      ),
      el('p', `保留期限：${v.retentionPeriod || '未知'}`)
    );
    for (const line of v.conditions || []) card.append(el('p', line));
    if (v.sourceUrl) card.append(el('p', `来源：${v.sourceUrl}`));
  }
  if (i.after?.payment && !i.after.payment.statementObservations && !i.after.payment.orderCleanup) {
    const p = i.after.payment;
    card.append(
      el('h4', '支付方式 · 页面观察，未验证交易'),
      el('p', `具名渠道：${(p.methods || []).join('、') || '未知'}`),
      el('p', p.summary || p.status),
      el('p', `采集：${p.observedAt || '未知'} · 来源：${p.sourceUrl || (p.sourceIds || []).join('、') || '未绑定'}`)
    );
    for (const line of p.conditions || []) card.append(el('p', line));
  }
  if (showCurrentReports && i.after?.pricing?.plans?.length) {
    const pricing = i.after.pricing;
    const section = el('details', '');
    section.append(
      el('summary', `当前套餐报价：${pricing.plans.length} 组（展开查看）`),
      el('p', pricing.limitation || '页面标价；未验证实际付款。')
    );
    for (const p of pricing.plans) {
      section.append(
        el(
          'p',
          `${p.name} · ${p.currency || p.currencySymbol || '币种未知'} ${p.amount} / ${p.billingPeriod} · ${p.quota || '流量未确认'}`
        )
      );
      if (!p.currency) section.append(el('p', p.currencyReason || '币种未确认，不参与跨币种价格排名。'));
      for (const line of p.restrictions || []) section.append(el('p', line));
      section.append(el('p', `采集：${p.observedAt || '未知'} · 来源：${(p.sourceIds || []).join('、')}`));
    }
    card.append(section);
  }
  for (const [key, label] of [
    ['trial', '试用声明'],
    ['compatibility', '设备与客户端条件']
  ]) {
    if (i.after?.[key]) {
      const v = i.after[key];
      card.append(
        el('h4', label),
        el('p', v.summary || v.status),
        el('p', `页面更新：${v.pageUpdatedAt || '未标明'} · 采集：${v.observedAt || '未知'}`)
      );
      for (const line of v.conditions || v.requirements || []) card.append(el('p', line));
      if (key === 'trial') card.append(el('p', '试用资格、实际连接和执行效果未验证。'));
    }
  }
  if (i.after?.payment?.statementObservations) {
    const p = i.after.payment;
    const checkout = p.statementObservations.some((o) => o.checkoutObserved === true);
    card.append(el('h4', checkout ? '支付方式 · 订单页已观察' : '支付资料差异 · 未核实收银台'), el('p', p.summary));
    if (p.reason) card.append(el('p', p.reason));
    if (checkout) card.append(el('p', '已观察订单页渠道，未验证实际付款成功。'));
    for (const o of p.statementObservations) {
      card.append(
        el('p', `原文：${o.quote}`),
        el('p', `页面更新：${o.pageUpdatedAt || '未标明'} · 采集：${o.observedAt || '未知'} · 来源：${o.sourceUrl || (o.sourceIds || []).join('、')}`)
      );
    }
  }
  if (showCurrentReports) {
    for (const r of [...(i.after?.pricing?.externalReports || [])].sort((a, b) =>
      String(b.observedAt || '').localeCompare(String(a.observedAt || ''))
    )) {
      const section = el('section', '');
      section.append(
        el('h4', `${r.publisher} · 第三方报价，当前官网未核实`),
        el('p', r.summary),
        el('p', `页面发布：${r.publishedAt || '未知'} · 页面更新：${r.updatedAt || '未知'} · 采集：${r.observedAt || '未知'}`)
      );
      if (r.sourceUrl) {
        try {
          const u = new URL(r.sourceUrl);
          if (['http:', 'https:'].includes(u.protocol)) {
            const a = el('a', '第三方原文');
            a.href = u.href;
            a.target = '_blank';
            a.rel = 'noopener noreferrer';
            section.append(a);
          }
        } catch {}
      }
      section.append(el('p', r.identityLimitation || '归属未核实'), el('p', r.freshnessLimitation || '当前报价未核实'));
      const quote = el('details', '');
      quote.append(el('summary', '查看留存报价原文'), el('pre', r.quote));
      section.append(quote);
      card.append(section);
    }
  }
  const raw = el('details', '');
  raw.append(el('summary', '查看完整变更记录（包含此前版本）'), el('pre', JSON.stringify(i, null, 2)));
  card.append(raw);
  return card;
}

let catalogQuery = null;
let catalogView = null;
let catalogRequest = null;
let catalogMeta = '';
let searchSequence = 0;
let planView = null;
let planRequest = null;
let planRetry = null;
let planSnapshot = null;
const planSelection = new Map();
let visiblePlanToggles = [];
let detailView = null;
let detailBackRoute = '#catalog';
let detailReturn = null;
let observedSnapshot = null;
let pollingSnapshot = false;
let statsUnavailable = false;

function updatePaymentChips() {
  const current = ($('#catalog-form [name="payment"]')?.value || '').trim();
  for (const chip of $$('[data-payment]')) {
    const chipVal = chip.getAttribute('data-payment') || '';
    const active = chipVal === current || (chipVal === '微信支付' && current === '微信');
    chip.classList.toggle('chip-active', active);
  }
}

function statsPrimaryTotal(s) {
  if (Number.isFinite(s?.coverage?.pricing?.total)) return s.coverage.pricing.total;
  if (Number.isFinite(s?.counts?.primary)) return s.counts.primary;
  if (Number.isFinite(s?.coverage?.pricing?.materialAvailable)) {
    return s.coverage.pricing.materialAvailable + (Number(s.coverage.pricing.missing) || 0);
  }
  return null;
}

function applySnapshotMeta(data) {
  const asOf = shortDate(data?.sourceAsOf);
  if (asOf) {
    $('#snapshot-badge').textContent = `快照 ${asOf}`;
    $('#snapshot-badge').hidden = false;
  }
}

function updateCatalogMeta(text = catalogMeta) {
  catalogMeta = text;
  const meta = $('#catalog-meta');
  const next = [text, statsUnavailable ? '自动更新暂不可用' : ''].filter(Boolean).join(' · ');
  if (meta.textContent !== next) meta.textContent = next;
}

function loadError(view, error, hasContent) {
  const rawMessage = error?.message || '';
  const message = error?.name === 'TimeoutError'
    ? '加载超时，请重试'
    : /failed to fetch|networkerror|load failed/i.test(rawMessage)
      ? '无法连接数据服务，请检查服务是否已启动后重试'
      : rawMessage || '加载失败，请稍后重试';
  $(`#${view}-error`).hidden = false;
  $(`#${view}-error-message`).textContent = message + (hasContent ? '。继续显示上次成功加载的结果。' : '');
}

function catalogFormQuery() {
  const params = new URLSearchParams();
  for (const [k, v] of new FormData($('#catalog-form'))) {
    if (v) params.set(k, v);
  }
  params.set('page', '1');
  params.set('limit', '12');
  params.set('view', 'card');
  updatePaymentChips();
  return params;
}

async function loadCatalog(query = catalogQuery, {background = false} = {}) {
  if (!query || DETAIL_HASH.test(location.hash) || catalogRequest?.toString() === query.toString()) return;
  catalogQuery = catalogRequest = query;
  const isCurrent = () => catalogRequest === query && !DETAIL_HASH.test(location.hash);
  const snapshot = observedSnapshot;
  const options = background ? {priority: 'low'} : {};
  if (!catalogView) updateCatalogMeta('正在加载…');

  try {
    let params = query;
    let d = await api('/api/catalog?' + params, options);
    if (!isCurrent()) return;
    const lastPage = (data) => Math.max(1, Number(data.pages) || 1);
    // A new publication can shrink the total while a visitor is on a later page.
    if (Number(d.page) > lastPage(d) && d.total > 0) {
      params = new URLSearchParams(query);
      params.set('page', lastPage(d));
      d = await api('/api/catalog?' + params, options);
      if (!isCurrent()) return;
      if (Number(d.page) > lastPage(d) && d.total > 0) throw Error('目录页数已变动，请重试');
    }

    if (!Array.isArray(d.items) || !Number.isFinite(d.total)) throw Error('服务器返回了无效目录数据');
    const pages = lastPage(d);
    const page = Math.min(Number(d.page) || 1, pages);
    const cards = d.items.length ? d.items.map(catalogCard) : [el('p', '没有找到匹配的机场，试试调整筛选条件。', 'empty-state')];
    $('#catalog-results').replaceChildren(...cards);
    params.set('page', page);
    catalogQuery = params;
    catalogView = {query: params, page, pages, snapshotId: d.snapshotId ?? snapshot};
    $('#page-label').textContent = `第 ${page} / ${pages} 页`;
    $('#previous').disabled = page <= 1;
    $('#next').disabled = page >= pages;
    const catalogPagination = $('#catalog-pagination');
    if (catalogPagination) catalogPagination.hidden = d.total === 0;
    $('#catalog-error').hidden = true;

    const isUnfilteredPrimary = (params.get('scope') || 'primary') === 'primary' &&
      !['q', 'payment', 'price', 'refund'].some((key) => params.has(key));
    if (isUnfilteredPrimary && (!observedSnapshot || catalogView.snapshotId === observedSnapshot)) {
      const count = Number.isFinite(d.totalRecords) ? d.totalRecords : d.total;
      $('#stat-primary').textContent = `${count} 家`;
    }
    const asOf = shortDate(d.sourceAsOf);
    updateCatalogMeta(`${d.total} 个机场` + (asOf ? ` · 数据基准 ${asOf}` : ''));
    if (!observedSnapshot) applySnapshotMeta(d);
  } catch (e) {
    if (!isCurrent()) return;
    if (!catalogView) updateCatalogMeta('加载失败');
    loadError('catalog', e, Boolean(catalogView));
  } finally {
    if (catalogRequest === query) catalogRequest = null;
  }
}

function changeCatalogPage(offset) {
  if (!catalogView) return;
  const page = catalogView.page + offset;
  if (page < 1 || page > catalogView.pages) return;
  const query = new URLSearchParams(catalogView.query);
  query.set('page', page);
  return loadCatalog(query);
}

function conciseText(value) {
  return String(value || '')
    .replace(/\s*[（(](?:页面[^）)]*|原文[^）)]*|站方说明|详见条件|未明确[^）)]*|实际执行[^）)]*|原页面[^）)]*)[）)]/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function offerPrices(item, currency) {
  const plan = item.plan || {};
  const monthlyCurrency = item.comparison?.referenceCurrency || plan.currency || (currency === 'ALL' ? null : currency);
  const monthly = item.comparison?.monthlyAmount;
  const prices = item.unitPrices || {costPerGB: item.comparison?.costPerGB, currency: monthlyCurrency};
  const monthlyText = unitPriceText({monthlyAmount: monthly, currency: monthlyCurrency}, 'monthlyAmount');
  const converted = Boolean(plan.currency && monthlyCurrency && plan.currency !== monthlyCurrency);
  return {
    original: priceText(plan).trim(),
    period: plan.billingPeriod || '周期待确认',
    monthly: monthlyText ? `${converted ? '约 ' : ''}${monthlyText}` : '暂无数据',
    monthlyCurrency,
    converted,
    prices,
    perGB: unitPriceText(prices, 'costPerGB') || (/不限流量|无限流量|流量不限|unlimited/i.test(String(item.display?.quota || plan.quota || '')) ? '不限流量' : '暂无数据'),
    daily: unitPriceText(prices, 'dailyAmount') || '暂无数据'
  };
}

function offerMetric(label, value, note) {
  const box = el('dl', null, 'offer-metric');
  const amount = el('dd', value, value === '暂无数据' ? 'offer-unknown' : '');
  if (note) amount.append(el('small', note, 'offer-period'));
  box.append(el('dt', label), amount);
  return box;
}

function offerRow(item, currency) {
  const price = offerPrices(item, currency);
  const row = el('article', null, 'offer-row');
  const identity = el('div', null, 'offer-identity');
  const link = offerDetailLink(item, 'offer-name');
  identity.append(link, el('p', [conciseText(item.plan?.name), item.display?.quota && item.display.quota !== '无' ? item.display.quota : conciseText(item.plan?.quota)].filter(Boolean).join(' · ') || '流量无'));
  const capLabels = Array.isArray(item.capabilities?.labels) ? item.capabilities.labels.slice(0, 3) : [];
  if (capLabels.length) {
    const tagRow = el('div', null, 'cap-tags');
    const basisNote = item.capabilities?.sourceBadge === '含实测记录' ? '含部分实测及公开信息' : '依据官网公开宣称整理';
    for (const tag of capLabels) {
      const span = el('span', tag.label, `cap-tag cap-tag--${tag.group || 'ip'}`);
      span.title = basisNote;
      tagRow.append(span);
    }
    const basisPill = el('span', item.capabilities?.sourceBadge === '含实测记录' ? '含实测' : '官网宣称', 'cap-tag cap-tag--basis');
    basisPill.title = basisNote;
    tagRow.append(basisPill);
    identity.append(tagRow);
  }
  const showMonthly = price.monthly !== '暂无数据' && (item.comparison?.months !== 1 || price.converted);
  const periodNote = showMonthly ? `${price.period} · 月均 ${price.monthly}` : price.period;
  const total = offerMetric('套餐总价', price.original, periodNote);
  total.className += ' offer-total';
  const toggle = el('button', '加入对比', 'directory-button offer-toggle');
  toggle.type = 'button';
  const labelParts = [item.name, item.plan?.name];
  if (price.period && (!item.plan?.name || !price.period.startsWith(item.plan.name))) labelParts.push(price.period);
  labelParts.push('加入或移除对比');
  toggle.setAttribute('aria-label', labelParts.filter(Boolean).join(' · '));
  toggle.addEventListener('click', () => {
    if (planSelection.has(item.planKey)) planSelection.delete(item.planKey);
    else if (item.planKey && planSelection.size < 3) planSelection.set(item.planKey, {item, currency});
    updatePlanSelection();
  });
  visiblePlanToggles.push({button: toggle, row, key: item.planKey});
  const actions = el('div', null, 'offer-actions');
  if (item.link?.url) {
    const isRef = item.link.type === 'verified_user_referral';
    const visit = outLink(item.link.url, '前往官网 ↗', isRef, item.id);
    if (visit.tagName === 'A') {
      visit.className = 'button offer-visit';
      if (isRef && item.link.disclosure) visit.title = item.link.disclosure;
      actions.append(visit);
      if (isRef) actions.append(el('small', '含邀请返佣', 'affiliate-note'));
    }
  }
  actions.append(toggle);
  row.append(identity, total, offerMetric('每 GB', price.perGB), offerMetric('日均', price.daily), actions);
  return row;
}

function updatePlanSelection() {
  $('#plan-selection-count').textContent = planSelection.size + '/3';
  const compareTrigger = $('#open-plan-comparison');
  compareTrigger.disabled = planSelection.size === 0;
  compareTrigger.classList?.toggle('has-selection', planSelection.size > 0);
  for (const {button, row, key} of visiblePlanToggles) {
    const chosen = planSelection.has(key);
    button.textContent = chosen ? '已加入' : '加入对比';
    button.setAttribute('aria-pressed', String(chosen));
    button.disabled = !key || (!chosen && planSelection.size >= 3);
    row?.classList?.toggle('is-selected', chosen);
  }
}

function renderPlanComparison() {
  const dialog = $('#plan-comparison');
  if (!planSelection.size) {
    if (dialog.open) {
      dialog.close();
      const returnTarget = DETAIL_HASH.test(location.hash) ? '#detail-back'
        : location.hash === '#catalog' ? '#catalog-nav' : '#search [name="q"]';
      $(returnTarget).focus();
    }
    return;
  }
  const table = el('table', null, 'plan-compare-table');
  const header = el('thead');
  const titles = el('tr');
  const heading = el('th', '套餐');
  heading.scope = 'col';
  titles.append(heading);
  const offers = [...planSelection.values()].map(({item, currency}) => {
    const th = el('th');
    th.scope = 'col';
    if (item.id) {
      const providerLink = offerDetailLink(item, 'compare-provider-link', $('#open-plan-comparison'));
      providerLink.addEventListener('click', (event) => {
        if (!plainLinkActivation(event) || providerLink.hash !== location.hash) return;
        // A link to the current hash does not fire hashchange.
        event.preventDefault();
        dialog.close();
        const select = $('#detail-content .plans-heading select');
        if (select && Array.from(select.options).some(option => option.value === item.plan?.billingPeriod)) {
          select.value = item.plan.billingPeriod;
          select.dispatchEvent(new Event('change'));
        }
        $('#detail-content h1')?.focus();
      });
      th.append(providerLink);
    } else {
      th.textContent = item.name || '未命名机场';
    }
    const remove = el('button', '移除', 'directory-button compare-remove-btn');
    remove.type = 'button';
    remove.setAttribute('aria-label', '移除 ' + item.name + ' ' + (item.plan?.name || ''));
    remove.addEventListener('click', () => {
      planSelection.delete(item.planKey);
      updatePlanSelection();
      renderPlanComparison();
      if (dialog.open) $('#clear-plan-comparison').focus();
    });
    th.append(el('small', item.plan?.name || '套餐'), remove);
    titles.append(th);
    const offer = offerPrices(item, currency);
    const {prices} = offer;
    return {
      ...offer,
      quota: (item.display?.quota && item.display.quota !== '无' ? item.display.quota : conciseText(item.plan?.quota)) || '无',
      payment: item.display?.payment || conciseText(item.paymentSummary) || '无',
      refund: item.display?.refund || conciseText(item.refundSummary) || '无',
      id: item.id || null,
      link: item.link || null,
      totalCurrency: item.plan?.currency,
      totalNum: item.plan?.amount,
      monthlyNum: item.comparison?.monthlyAmount,
      perGBNum: Number.isFinite(prices?.costPerGB) && prices.costPerGB > 0 ? prices.costPerGB : null,
      dailyNum: Number.isFinite(prices?.dailyAmount) && prices.dailyAmount > 0 ? prices.dailyAmount : null
    };
  });
  const minVal = (key, getCurrency) => {
    const comparable = offers.filter((o) => Number.isFinite(o[key]) && o[key] > 0);
    const currencies = new Set(comparable.map(getCurrency));
    return comparable.length >= 2 && currencies.size === 1 && getCurrency(comparable[0])
      ? Math.min(...comparable.map((o) => o[key])) : null;
  };
  header.append(titles);
  const body = el('tbody');
  for (const [label, field, numKey, badge, getCurrency] of [
    ['套餐总价', 'original', 'totalNum', '最低总价', (o) => o.totalCurrency],
    ['月均费用', 'monthly', 'monthlyNum', '最低月均', (o) => o.monthlyCurrency],
    ['流量', 'quota'],
    ['每 GB', 'perGB', 'perGBNum', '最低', (o) => o.prices.currency],
    ['日均', 'daily', 'dailyNum', '最低', (o) => o.prices.currency],
    ['支付方式', 'payment'],
    ['退款说明', 'refund']
  ]) {
    const bestVal = numKey ? minVal(numKey, getCurrency) : null;
    const row = el('tr');
    const th = el('th', label);
    th.scope = 'row';
    row.append(th);
    for (const offer of offers) {
      const cell = el('td', offer[field]);
      if (bestVal !== null && numKey && offer[numKey] === bestVal) {
        cell.append(el('span', badge, 'compare-best'));
      }
      if (field === 'original') cell.append(el('small', [offer.period, offer.totalCurrency].filter(Boolean).join(' · ')));
      row.append(cell);
    }
    body.append(row);
  }
  const linkRow = el('tr');
  const linkTh = el('th', '直达入口');
  linkTh.scope = 'row';
  linkRow.append(linkTh);
  for (const offer of offers) {
    const cell = el('td');
    const isRef = offer.link?.type === 'verified_user_referral';
    const go = outLink(offer.link?.url, isRef ? '推荐直达 ↗' : '前往官网 ↗', isRef, offer.id);
    if (go.tagName === 'A') go.className = 'button offer-visit';
    cell.append(go);
    linkRow.append(cell);
  }
  body.append(linkRow);
  table.append(header, body);
  $('#plan-comparison-content').replaceChildren(table);
}

function validateSearchNumbers(form) {
  const budget = $('#monthly-budget');
  const quota = $('#monthly-quota');
  budget?.setCustomValidity(!Number.isFinite(Number(budget.value)) ? '请输入有限的月均预算。' : '');
  quota?.setCustomValidity(Number(quota.value) > 100000 ? '最低月流量不能超过 100000 GB。' : '');
  return form.reportValidity();
}

async function search(e, page = 1, submitted = null, {background = false} = {}) {
  e?.preventDefault();
  const form = $('#search');
  if (!submitted && !validateSearchNumbers(form)) return;
  const seq = ++searchSequence;
  const params = new URLSearchParams(submitted || {view: 'plans'});
  if (!submitted) {
    for (const [k, v] of new FormData(form)) {
      if (v) params.set(k, v);
    }
  }
  params.set('page', page);
  const snapshot = observedSnapshot;
  planRequest = seq;
  planRetry = null;
  const resultsBox = $('#results');
  const emptyBox = $('#plan-empty');
  if (!background || !planView) {
    $('#status').textContent = '正在查找…';
    resultsBox?.classList?.add('is-loading');
    resultsBox?.setAttribute?.('aria-busy', 'true');
    if (emptyBox) emptyBox.hidden = true;
    if (resultsBox && !planView && !resultsBox.children?.length) {
      const skels = Array.from({length: 4}, () => {
        const sk = el('div', null, 'skeleton-row');
        sk.setAttribute('aria-hidden', 'true');
        sk.append(el('span', null, 'sk-line sk-lg'), el('span', null, 'sk-line sk-md'), el('span', null, 'sk-line sk-sm'), el('span', null, 'sk-line sk-sm'), el('span', null, 'sk-pill'));
        return sk;
      });
      resultsBox.replaceChildren(...skels);
    }
  }
  try {
    const d = await api('/api/search?' + params, background ? {priority: 'low'} : {});
    if (seq !== searchSequence) return;
    const label = {cheap: '月均费用', value: '流量性价比', speed: '速度', stability: '稳定性'}[d.criterion];
    const total = Number.isFinite(d.total) ? d.total : list(d.items).length;
    const result = d.status === 'abstain' && label
      ? '暂无可比较的' + label + '实测数据。'
      : total ? total + ' 款套餐' : d.reason || '暂无符合条件的套餐。';
    const appliedBudget = label && Number.isFinite(d.maxMonthly) && d.status !== 'unparsed_needs'
      ? ` · 比较口径：${label} · 月均上限 ${d.maxMonthly} ${d.currency}`
      : '';
    $('#status').textContent = result + appliedBudget;
    const criterion = d.criterion || params.get('criterion') || 'cheap';
    for (const button of $$('[data-criterion]')) {
      button.setAttribute('aria-pressed', String(button.getAttribute('data-criterion') === criterion));
    }
    const currentPage = d.page || 1;
    const pages = d.pages || 1;
    const nextSnapshot = d.snapshotId ?? snapshot ?? observedSnapshot;
    if (planSnapshot && nextSnapshot !== planSnapshot) {
      planSelection.clear();
      renderPlanComparison();
    }
    $('#plan-pagination').hidden = pages < 2;
    $('#plan-page-label').textContent = '第 ' + currentPage + ' / ' + pages + ' 页';
    $('#plan-previous').disabled = currentPage <= 1;
    $('#plan-next').disabled = currentPage >= pages;
    visiblePlanToggles = [];
    const rows = list(d.items).map((item) => offerRow(item, d.currency || params.get('currency') || 'CNY'));
    resultsBox?.classList?.remove('is-loading');
    resultsBox?.setAttribute?.('aria-busy', 'false');
    $('#results').replaceChildren(...rows);
    if (emptyBox) {
      if (!rows.length) {
        const heading = d.status === 'abstain' && label
          ? `暂不提供「${label}」排序`
          : '未找到匹配的套餐';
        const desc = d.status === 'abstain'
          ? '当前尚未完成统一口径的可比实测，为避免误导不展示主观排名。你可以先按「月均费用」或「每 GB」浏览公开标价。'
          : (d.reason || '可以尝试放宽月均预算、切换币种，或重置筛选条件后重新查找。');
        const actions = el('div', null, 'plan-empty-actions');
        if (d.status === 'abstain') {
          const backBtn = el('button', '按月均费用浏览', 'directory-button');
          backBtn.type = 'button';
          backBtn.addEventListener('click', () => {
            $('#search [name="criterion"]').value = 'cheap';
            $('#search [name="needs"]').value = '';
            search();
          });
          actions.append(backBtn);
        } else {
          const resetBtn = el('button', '重置筛选条件', 'directory-button');
          resetBtn.type = 'button';
          resetBtn.addEventListener('click', () => $('#search-reset')?.click?.());
          actions.append(resetBtn);
        }
        emptyBox.replaceChildren(el('h3', heading), el('p', desc), actions);
        emptyBox.hidden = false;
      } else {
        emptyBox.hidden = true;
        emptyBox.replaceChildren();
      }
    }
    updatePlanSelection();
    planView = {page: currentPage, pages, params};
    planSnapshot = nextSnapshot;
  } catch (e) {
    if (seq === searchSequence) {
      planRetry = {page, params};
      resultsBox?.classList?.remove('is-loading');
      resultsBox?.setAttribute?.('aria-busy', 'false');
      if (resultsBox && !planView) resultsBox.replaceChildren();
      $('#status').textContent = e.name === 'TimeoutError' ? '查找超时，请重试' : e.message;
    }
  } finally {
    if (planRequest === seq) planRequest = null;
  }
}

function referencePrices(pricing) {
  const reports = list(pricing?.externalReports).filter(
    (r) => ['unverified_third_party_price', 'unverified_candidate_price'].includes(r?.status) && r?.officialCurrentPriceVerified === false
  );
  if (!reports.length) return null;
  const box = el('details', null, 'reference-prices');
  box.append(
    el(
      'summary',
      reports.some((r) => r.status === 'unverified_candidate_price')
        ? '候选站与第三方参考报价（归属未核，不代表当前官网价）'
        : '第三方参考报价（未核实，不代表当前官网价）'
    )
  );
  for (const r of [...reports].sort((a, b) => String(b.observedAt || '').localeCompare(String(a.observedAt || '')))) {
    const n = el('section', null, 'reference-item');
    n.append(
      el('h3', (r.status === 'unverified_candidate_price' ? '候选站报价 · 归属未核 · ' : '') + (r.publisher || '未核实来源')),
      el('p', r.summary || ''),
      el('p', '页面日期：' + (r.publishedAt || '未注明') + ' · 采集时间：' + dateText(r.observedAt)),
      outLink(r.sourceUrl, '查看报价来源', false),
      el('p', r.identityLimitation || '服务归属未核实'),
      el('p', r.freshnessLimitation || '当前在售价格未核实')
    );
    const quote = el('details');
    quote.append(el('summary', '留存原文'), el('pre', r.quote || ''));
    n.append(quote);
    box.append(n);
  }
  return box;
}

function planConditions(plan, pricing) {
  const hasSourcedPrice = Number.isFinite(plan.amount) && plan.amount >= 0 && plan.billingPeriod && list(plan.sourceIds).length;
  if (!hasSourcedPrice || pricing.status === 'not_confirmed' || plan.priceStatus === 'not_confirmed' ||
      plan.soldOut === true || plan.purchasable === false) return null;
  // The shared helper can include internal source IDs alongside the condition text.
  const publicPlan = JSON.parse(JSON.stringify(plan, (key, value) => key === 'sourceIds' ? undefined : value));
  const lines = globalThis.PlanConditions?.conditionLines(publicPlan);
  if (!lines?.length) return null;
  const details = el('details', null, 'plan-conditions');
  const notes = el('ul');
  notes.replaceChildren(...lines.map((line) => el('li', line)));
  details.append(el('summary', '套餐条件'), notes);
  return details;
}

function egressResults(rows) {
  const title = '出口 IP 实测';
  const section = el('section', null, 'performance-notes egress-results');
  section.append(el('h2', title));
  if (!list(rows).length) {
    section.append(el('p', rows === null ? '探测结果暂时无法读取。' : '暂无公开的节点出口探测结果。'));
    return section;
  }

  const regions = typeof Intl.DisplayNames === 'function' ? new Intl.DisplayNames(['zh-CN'], {type: 'region'}) : null;
  const region = (code) => regions?.of(code) || code;
  const table = el('table', null, 'plan-table egress-table');
  const header = el('thead');
  const headings = el('tr');
  const hasQuality = rows.some((r) => r && (r.ipQuality || r.unlocks));
  const cols = hasQuality ? ['节点', '出口 IP', 'IP 归属', 'IP 类型与解锁', '探测时间'] : ['节点', '出口 IP', 'IP 归属', '探测时间'];
  for (const label of cols) {
    const cell = el('th', label);
    cell.scope = 'col';
    headings.append(cell);
  }
  header.append(headings);
  const body = el('tbody');
  for (const row of rows) {
    const tr = el('tr');
    const node = el('th', row.nodeLabel);
    node.scope = 'row';
    if (row.declaredCountryCode) node.append(el('small', '标称 ' + region(row.declaredCountryCode)));

    const ip = el('td');
    if (row.status === 'observed') {
      ip.append(el('code', row.ip), el('small', 'IPv' + row.ipFamily));
      if (row.expectedIpMatch === false) ip.append(el('small', '与预期地址不符'));
    } else {
      ip.textContent = row.status === 'pending' ? '待探测' : '探测失败';
    }
    const location = el('td', row.countryCode ? region(row.countryCode) : '—');
    if (row.countryCode && row.declaredCountryCode) {
      location.append(el('small', row.countryCode === row.declaredCountryCode ? '与标称一致' : '与标称不符'));
    }
    const measuredAt = el('td', row.observedAt ? null : '—');
    if (row.observedAt) {
      const time = el('time', dateText(row.observedAt));
      time.dateTime = row.observedAt;
      measuredAt.append(time);
    }
    if (hasQuality) {
      const quality = el('td');
      const q = row.ipQuality;
      const u = row.unlocks;
      const qParts = [];
      if (q) {
        const tMap = {residential: '家宽/住宅', isp: 'ISP', hosting: '机房'};
        qParts.push(tMap[q.ipType] || '未知类型');
        if (q.isNative === true) qParts.push('原生IP');
        else if (q.isNative === false) qParts.push('广播IP');
        if (q.googleCaptcha === true) qParts.push('Google弹盾');
      }
      if (qParts.length) quality.append(el('span', qParts.join(' · ')));
      if (u) {
        const uParts = [];
        if (u.chatgpt === 'yes') uParts.push('ChatGPT');
        if (u.claude === 'yes') uParts.push('Claude');
        if (u.gemini === 'yes') uParts.push('Gemini');
        if (u.netflix === 'full') uParts.push('Netflix全');
        else if (u.netflix === 'originals') uParts.push('Netflix自制');
        if (u.disney === 'yes') uParts.push('Disney+');
        quality.append(el('small', uParts.length ? '解锁：' + uParts.join(' / ') : '解锁受限'));
      }
      if (!qParts.length && !u) quality.textContent = '—';
      tr.append(node, ip, location, quality, measuredAt);
    } else {
      tr.append(node, ip, location, measuredAt);
    }
    body.append(tr);
  }
  table.append(header, body);
  section.append(
    scrollableTable(table, title),
    el('p', '显示采集器通过各节点访问 Cloudflare 时的最近一次结果。IP 归属由 Cloudflare 估算。')
  );
  return section;
}

function renderDetail(item, billingPeriod, egress) {
  const safeItem = item && typeof item === 'object' ? item : {};
  const root = el('div');
  const top = el('section', null, 'detail-top');
  const s = safeItem.summary || {};
  const preferred = preferredPricing(safeItem);

  const headBar = el('div', null, 'detail-head-bar');
  const titleGroup = el('div', null, 'detail-title-group');
  const title = el('h1', safeItem.name || '未命名机场');
  title.tabIndex = -1;
  titleGroup.append(title);

  const actionGroup = el('div', null, 'detail-action-group');
  const visit = outLink(safeItem.link?.url, '访问网站', safeItem.link?.type === 'verified_user_referral', safeItem.id);
  if (visit.tagName === 'A') visit.className = 'button';
  actionGroup.append(visit);
  if (safeItem.link?.type === 'verified_user_referral') {
    actionGroup.append(el('small', '推荐链接', 'affiliate-note'));
  }
  headBar.append(titleGroup, actionGroup);

  top.append(
    headBar,
    el('p', s.price ? planText(s.price) : preferred ? preferred.headline : '暂无报价', 'detail-price'),
    overview(safeItem)
  );
  root.append(top);

  if (preferred) {
    top.append(el('small', preferred.legacyLabel || '', 'legacy-record-label'));
    root.append(relatedPriceNotice(preferred));
  }

  const notes = performanceNotes(s);
  if (notes.children.length) {
    const notesBox = el('details', null, 'detail-notes-collapse');
    notesBox.append(el('summary', '历史测速与说明'), notes);
    root.append(notesBox);
  }
  if (list(egress).length) {
    root.append(egressResults(egress));
  }

  const d = displayOf(safeItem);
  const facts = el('section', null, 'key-facts');
  const payBox = el('div', null, 'key-fact');
  payBox.append(el('h2', '支付方式'), el('p', d.payment || '无'));
  facts.append(payBox);
  const refBox = el('div', null, 'key-fact');
  refBox.append(el('h2', '退款条件'), el('p', d.refund || '无'));
  if (s.refund && s.refund !== d.refund && s.refund.length > 16) {
    const more = el('details', null, 'plan-conditions');
    more.append(el('summary', '查看条款说明'), el('p', s.refund));
    refBox.append(more);
  }
  facts.append(refBox);
  root.append(facts);

  const section = el('section', null, 'plans-section');
  const bar = el('div', null, 'plans-heading');
  const pricing = safeItem.pricing || {};
  const plans = list(pricing.plans);
  const plansTitle = el('h2', `套餐价格（${plans.length} 组）`);
  plansTitle.tabIndex = -1;
  bar.append(plansTitle);

  const label = el('label', '计费周期 ');
  const select = el('select');
  select.setAttribute('aria-label', '计费周期');
  const periods = [...new Set(plans.map((p) => p?.billingPeriod).filter(Boolean))];
  for (const period of ['全部', ...periods]) {
    const labelText = period.length > 14 ? period.slice(0, 13) + '…' : period;
    const o = el('option', labelText);
    o.value = period;
    if (labelText !== period) o.title = period;
    select.append(o);
  }
  const selectedPeriod = billingPeriod ?? s.price?.billingPeriod;
  select.value = periods.includes(selectedPeriod) ? selectedPeriod : '全部';
  label.append(select);
  bar.append(label);
  section.append(bar);

  const filterHint = el('div', null, 'plans-filter-hint');
  filterHint.hidden = true;
  section.append(filterHint);

  const table = el('table', null, 'plan-table');
  const thead = el('thead');
  const tr = el('tr');
  for (const label of ['套餐', '价格', '流量', '设备']) {
    const th = el('th', label);
    th.scope = 'col';
    tr.append(th);
  }
  thead.append(tr);
  const tbody = el('tbody');
  table.append(thead, tbody);

  const draw = () => {
    const shown = plans.filter((p) => p && (select.value === '全部' || p.billingPeriod === select.value));
    if (select.value !== '全部' && shown.length < plans.length) {
      const showAll = el('button', '查看全部周期', 'directory-button');
      showAll.type = 'button';
      showAll.addEventListener('click', () => {
        select.value = '全部';
        draw();
        plansTitle.focus();
      });
      filterHint.replaceChildren(
        el('span', `当前仅显示「${select.value}」的 ${shown.length} 组套餐（共 ${plans.length} 组）`),
        showAll
      );
      filterHint.hidden = false;
    } else {
      filterHint.hidden = true;
      filterHint.replaceChildren();
    }
    const rows = shown.map((p) => {
      const row = el('tr');
      const name = el('td', p.name || '套餐');
      if (p.soldOut === true) name.append(el('small', '售罄', 'sold-out'));
      const conditions = planConditions(p, pricing);
      if (conditions) name.append(conditions);
      const price = el('td', priceText(p), 'table-price');
      if (p.concisePeriod || p.billingPeriod) price.append(el('small', ' / ' + (p.concisePeriod || p.billingPeriod)));
      if (p.currency) price.append(el('small', currencyText(p), 'currency-label'));
      appendUnitPrices(price, p.unitPrices);
      row.append(
        name,
        price,
        el('td', p.conciseQuota || conciseText(p.quota) || '无'),
        el('td', Number.isFinite(p.maxDevices) && p.maxDevices > 0 ? p.maxDevices + '台' : conciseText(p.deviceLimit) || '无')
      );
      return row;
    });
    if (!rows.length) {
      const empty = el('td', '无', 'empty-state');
      empty.colSpan = 4;
      const row = el('tr');
      row.append(empty);
      rows.push(row);
    }
    tbody.replaceChildren(...rows);
  };
  select.addEventListener('change', draw);
  draw();

  section.append(scrollableTable(table, '套餐价格'));
  if (!preferred || plans.length) root.append(section);

  const references = referencePrices(safeItem.pricing);
  if (references) root.append(references);

  for (const r of list(safeItem.pricing?.relatedCandidates).filter(
    (r) => !preferred && /^A\d{3}$/.test(r?.recordId) && r.identityVerified === false && r.officialCurrentPriceVerified === false
  )) {
    const related = el('section', null, 'related-candidate-section');
    related.append(el('h2', '已收录的同名服务（归属待核）'));
    const a = el('a', (r.recordName || '同名服务') + ' · 查看已有套餐', 'button button-secondary');
    a.href = '#/airport/' + r.recordId;
    related.append(el('p', r.limitation || ''), a);
    root.append(related);
  }
  return root;
}

async function loadDetail(view, {background = false} = {}) {
  const isCurrent = () => view === detailView && view.hash === location.hash;
  if (!view || !isCurrent() || view.loading) return;
  view.loading = true;
  const snapshot = observedSnapshot;
  const content = $('#detail-content');
  if (!view.rendered) content.replaceChildren(el('p', '正在加载…', 'empty-state'));

  try {
    const d = await api('/api/airports/' + encodeURIComponent(view.id), background ? {priority: 'low'} : {});
    if (!isCurrent()) return;
    if (d.item?.id !== view.id) throw Error('未找到这个机场');
    const selector = '.plans-heading select';
    const previousSelect = view.rendered ? content.querySelector(selector) : null;
    const restoreFocus = previousSelect && document.activeElement === previousSelect;
    const root = renderDetail(d.item, previousSelect?.value ?? view.period, d.egress);
    const {scrollX, scrollY} = window;
    content.replaceChildren(root);
    $('#detail-error').hidden = true;
    if (view.rendered) {
      if (restoreFocus) root.querySelector(selector)?.focus({preventScroll: true});
      window.scrollTo({left: scrollX, top: scrollY, behavior: 'instant'});
    } else {
      $('#detail-content h1')?.focus({preventScroll: true});
    }
    view.rendered = true;
    view.failed = false;
    view.snapshotId = d.snapshotId ?? snapshot;
    document.title = (d.item.name || '机场详情') + ' · 航向';
    if (!observedSnapshot) applySnapshotMeta(d);
  } catch (e) {
    if (!isCurrent()) return;
    if (!view.rendered) content.replaceChildren();
    view.failed = true;
    loadError('detail', e, view.rendered);
  } finally {
    view.loading = false;
  }
}

function refreshVisibleView(options) {
  if (DETAIL_HASH.test(location.hash)) {
    if (detailView && (!detailView.rendered || detailView.failed || (observedSnapshot && detailView.snapshotId !== observedSnapshot))) {
      return loadDetail(detailView, options);
    }
    return;
  }
  if (location.hash !== '#catalog') {
    if (planRequest !== null) return;
    if (planRetry) return search(null, planRetry.page, planRetry.params, options);
    if (!planView) return search(null, 1, null, options);
    if (observedSnapshot && planSnapshot !== observedSnapshot) return search(null, planView.page, planView.params, options);
    return;
  }
  if (!catalogQuery) return loadCatalog(catalogFormQuery(), options);
  if (!catalogView || catalogQuery !== catalogView.query || (observedSnapshot && catalogView.snapshotId !== observedSnapshot)) {
    return loadCatalog(catalogQuery, options);
  }
}

function route() {
  const match = location.hash.match(DETAIL_HASH);
  const airportList = location.hash === '#catalog';
  $('#catalog').hidden = !airportList;
  $('#compare').hidden = airportList;
  $('#catalog-nav').setAttribute('aria-current', airportList ? 'page' : 'false');
  $('#plan-nav').setAttribute('aria-current', !match && !airportList ? 'page' : 'false');
  const dialog = $('#plan-comparison');
  if (dialog.open) dialog.close();
  $('#home').hidden = !!match;
  $('#detail').hidden = !match;
  if (!match) {
    detailBackRoute = airportList ? '#catalog' : '#compare';
    const wasInDetail = Boolean(detailView);
    detailView = null;
    document.title = '航向 · 2026 机场推荐与套餐价格透明比价评测（支持全币种折算）';
    if (wasInDetail) {
      const target = detailReturn?.route === detailBackRoute ? detailReturn.target : null;
      const heading = airportList ? $('#catalog-title') : $('#plan-list-title');
      (target?.isConnected && !target.disabled ? target : heading)?.focus();
    } else if (location.hash) {
      document.getElementById(location.hash.slice(1))?.scrollIntoView({behavior: 'auto'});
    }
    detailReturn = null;
    return refreshVisibleView();
  }

  $('#detail-back').href = detailBackRoute;
  $('#detail-back').textContent = detailBackRoute === '#catalog' ? '← 返回机场列表' : '← 返回套餐目录';

  let id;
  try {
    id = decodeURIComponent(match[1]);
  } catch {
    detailView = null;
    $('#detail-error').hidden = true;
    $('#detail-content').replaceChildren(el('p', '链接包含无效的编码字符', 'error'));
    return;
  }
  const period = new URLSearchParams(match[2]).get('period');
  if (detailView?.hash === location.hash) return refreshVisibleView();
  detailView = {id, period, hash: location.hash, rendered: false};
  $('#detail-error').hidden = true;
  window.scrollTo({top: 0, behavior: 'instant'});
  return loadDetail(detailView);
}

async function pollSnapshotChange(refresh = true) {
  if (document.hidden || pollingSnapshot) return;
  pollingSnapshot = true;
  try {
    const next = await api('/api/stats', {priority: 'low'});
    if (observedSnapshot && next.snapshotId && next.snapshotId !== observedSnapshot && next.snapshotId !== planSnapshot) {
      // Preserve user's active comparison basket across background snapshot refreshes
      updatePlanSelection();
    }
    observedSnapshot = next.snapshotId ?? observedSnapshot;
    const primaryTotal = statsPrimaryTotal(next);
    if (Number.isFinite(primaryTotal)) $('#stat-primary').textContent = `${primaryTotal} 家`;
    applySnapshotMeta(next);
    statsUnavailable = false;
  } catch {
    statsUnavailable = true;
  } finally {
    updateCatalogMeta();
    pollingSnapshot = false;
  }
  if (refresh && !document.hidden) await refreshVisibleView({background: true});
}

$('#search').addEventListener('submit', search);
for (const id of ['#monthly-budget', '#monthly-quota']) {
  $(id).addEventListener('input', (e) => e.target.setCustomValidity(''));
}
$('#search-reset')?.addEventListener('click', () => {
  clearScenarioChips();
  searchSequence++;
  planRequest = null;
  planRetry = null;
  planView = null;
  visiblePlanToggles = [];
  $('#search').reset();
  $('#search [name="criterion"]').value = 'cheap';
  return search();
});
for (const button of $$('[data-criterion]')) {
  button.addEventListener('click', () => {
    $('#search [name="criterion"]').value = button.getAttribute('data-criterion');
    $('#search [name="needs"]').value = '';
    return search();
  });
}
async function changePlanPage(offset) {
  if (!planView || planRequest !== null) return;
  const page = planView.page + offset;
  if (page < 1 || page > planView.pages) return;
  await search(null, page, planView.params);
  $('#plan-list-title').focus();
  $('#plan-list-title').scrollIntoView({behavior: 'auto'});
}
$('#plan-previous').addEventListener('click', () => changePlanPage(-1));
$('#plan-next').addEventListener('click', () => changePlanPage(1));
$('#open-plan-comparison').addEventListener('click', () => {
  if (!planSelection.size) return;
  renderPlanComparison();
  $('#plan-comparison').showModal();
});
$('#clear-plan-comparison').addEventListener('click', () => {
  planSelection.clear();
  updatePlanSelection();
  renderPlanComparison();
});
$('#catalog-form').addEventListener('submit', (e) => {
  e.preventDefault();
  return loadCatalog(catalogFormQuery());
});
$('#catalog-reset').addEventListener('click', () => {
  $('#catalog-form').reset();
  return loadCatalog(catalogFormQuery());
});
$('#catalog-retry').addEventListener('click', () => loadCatalog());
$('#detail-retry').addEventListener('click', () => loadDetail(detailView));
$('#previous').addEventListener('click', () => changeCatalogPage(-1));
$('#next').addEventListener('click', () => changeCatalogPage(1));
for (const chip of $$('[data-payment]')) {
  chip.addEventListener('click', () => {
    const paymentInput = $('#catalog-form [name="payment"]');
    if (paymentInput) {
      paymentInput.value = chip.getAttribute('data-payment') || '';
      return loadCatalog(catalogFormQuery());
    }
  });
}
const SCENARIO_PRESETS = {
  residential: {ipType: 'residential', unlock: '', lineType: '', criterion: 'cheap'},
  'ai-clean': {ipType: 'any_clean', unlock: 'ai', lineType: '', criterion: 'cheap'},
  'tiktok-clean': {ipType: 'any_clean', unlock: 'tiktok', lineType: '', criterion: 'cheap'},
  iepl: {ipType: '', unlock: '', lineType: 'iepl', criterion: 'cheap'}
};
function clearScenarioChips() {
  for (const b of $$('[data-scenario]')) b.setAttribute('aria-pressed', 'false');
}
for (const chip of $$('[data-scenario]')) {
  chip.addEventListener('click', () => {
    const key = chip.getAttribute('data-scenario') || '';
    const cfg = SCENARIO_PRESETS[key];
    if (!cfg) return;
    const wasActive = chip.getAttribute('aria-pressed') === 'true';
    clearScenarioChips();
    const setVal = (name, val) => { const f = $(`#search [name="${name}"]`); if (f) f.value = val; };
    setVal('needs', '');
    if (wasActive) {
      setVal('ipType', ''); setVal('unlock', ''); setVal('lineType', '');
    } else {
      chip.setAttribute('aria-pressed', 'true');
      setVal('ipType', cfg.ipType);
      setVal('unlock', cfg.unlock);
      setVal('lineType', cfg.lineType);
      setVal('criterion', cfg.criterion);
      setVal('currency', 'ALL');
      setVal('maxMonthly', '');
    }
    search();
  });
}
for (const name of ['ipType', 'unlock', 'lineType']) {
  $(`#search [name="${name}"]`)?.addEventListener('change', () => { clearScenarioChips(); search(); });
}
for (const chip of $$('[data-preset-needs]')) {
  chip.addEventListener('click', () => {
    clearScenarioChips();
    for (const n of ['ipType', 'unlock', 'lineType']) { const f = $(`#search [name="${n}"]`); if (f) f.value = ''; }
    const needsInput = $('#search [name="needs"]');
    const criterionSelect = $('#search [name="criterion"]');
    const currencySelect = $('#search [name="currency"]');
    const maxMonthlyInput = $('#search [name="maxMonthly"]');
    const preset = chip.getAttribute('data-preset-needs') || '';
    if (criterionSelect) {
      if (/性价比/.test(preset)) criterionSelect.value = 'value';
      else if (/便宜|低价/.test(preset)) criterionSelect.value = 'cheap';
      else if (/稳定/.test(preset)) criterionSelect.value = 'stability';
      else if (/速度/.test(preset)) criterionSelect.value = 'speed';
    }
    if (currencySelect) currencySelect.value = 'CNY';
    if (maxMonthlyInput) maxMonthlyInput.value = '';
    if (needsInput) {
      needsInput.value = preset;
      search();
    }
  });
}
window.addEventListener('hashchange', route);
route();
pollSnapshotChange(false);
if (typeof setInterval === 'function') {
  setInterval(pollSnapshotChange, 60000);
}

(function initShortcuts() {
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('keydown', (event) => {
      if (event.key !== '/' || event.ctrlKey || event.metaKey || event.altKey) return;
      const tag = document.activeElement?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      const target = $('#catalog') && !$('#catalog').hidden ? $('#catalog-form [name="q"]') : $('#search [name="q"]');
      if (target && typeof target.focus === 'function') {
        event.preventDefault();
        target.focus();
      }
    });
  }
})();

(function initAirportSubmission() {
  const form = $('#submit-airport-form');
  const status = $('#submit-airport-status');
  if (!form || !status) return;
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const btn = form.querySelector('button[type="submit"]');
    const data = Object.fromEntries(new FormData(form));
    if (btn) btn.disabled = true;
    status.textContent = '正在提交…';
    try {
      const res = await fetch('/api/submissions', {
        method: 'POST',
        headers: {'Content-Type': 'application/json', Accept: 'application/json'},
        body: JSON.stringify(data)
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || `提交失败（HTTP ${res.status}）`);
      if (body.duplicate) {
        status.textContent = body.existingSiteId
          ? '该域名已在目录中，无需重复提交。'
          : '该域名已提交过；如需补正，请填写更新后的入口或说明。';
      } else {
        status.textContent = '已提交成功，进入管理员审核候选池。';
        form.reset();
      }
    } catch (error) {
      status.textContent = error.message || '提交失败，请稍后重试';
    } finally {
      if (btn) btn.disabled = false;
    }
  });
})();
