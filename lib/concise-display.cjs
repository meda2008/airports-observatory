'use strict';

const VALID_STABILITY = new Set(['稳定', '不稳定', '无']);
const CN_NUM = {一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10, 十五: 15, 三十: 30};

function cleanParentheticals(text) {
  return String(text ?? '')
    .replace(/\s*[（(][^）)]*[）)]/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function formatNumber(n) {
  if (!Number.isFinite(n) || n <= 0) return null;
  const rounded = n >= 100 ? Math.round(n) : Number(n.toFixed(1));
  return String(rounded).replace(/\.0$/, '');
}

function formatMbps(n) {
  const num = formatNumber(n);
  return num ? `${num} Mbps` : null;
}

function formatMbpsRange(values) {
  const nums = values.filter((v) => Number.isFinite(v) && v > 0);
  if (!nums.length) return null;
  const min = Math.min(...nums);
  const max = Math.max(...nums);
  const minStr = formatNumber(min);
  const maxStr = formatNumber(max);
  if (!minStr || !maxStr) return null;
  return minStr === maxStr ? `${minStr} Mbps` : `${minStr}-${maxStr} Mbps`;
}

function validDateMs(v) {
  return typeof v === 'string' && Number.isFinite(Date.parse(v)) ? Date.parse(v) : -Infinity;
}

function normalizeSpeedUnit(unit) {
  const u = String(unit || '').toLowerCase();
  if (u === 'gbps') return 'Gbps';
  if (u === 'mbps') return 'Mbps';
  if (u === 'kbps') return 'Kbps';
  if (u === 'mb/s') return 'MB/s';
  return unit;
}

function extractSpeedFromString(text) {
  const str = String(text || '').trim();
  if (!str) return null;
  const range = str.match(/(\d+(?:\.\d+)?)\s*[-–~至]\s*(\d+(?:\.\d+)?)\s*(Gbps|Mbps|Kbps|MB\/s)/i);
  if (range) {
    const a = formatNumber(Number(range[1]));
    const b = formatNumber(Number(range[2]));
    const unit = normalizeSpeedUnit(range[3]);
    if (a && b) return a === b ? `${a} ${unit}` : `${a}-${b} ${unit}`;
  }
  const single = str.match(/(\d+(?:\.\d+)?)\s*(Gbps|Mbps|Kbps|MB\/s)/i);
  if (single) {
    const a = formatNumber(Number(single[1]));
    const unit = normalizeSpeedUnit(single[2]);
    if (a) return `${a} ${unit}`;
  }
  const res = str.match(/\b(4K|8K|2160p|1080p)\s*(60|30)?(?:fps)?\b/i);
  if (res) {
    return (res[1].toUpperCase() === '2160P' ? '4K' : res[1].toUpperCase()) + (res[2] || '');
  }
  return null;
}

function normalizeSpeedDisplay(speedField = null, perfSummary = null) {
  if (typeof speedField?.conciseDisplay === 'string' && speedField.conciseDisplay.trim()) {
    const pre = speedField.conciseDisplay.trim();
    if (pre === '无') return '无';
    const parsed = extractSpeedFromString(pre);
    if (parsed) return parsed;
  }

  // 1. Independent HTTP measurement P50
  const measurements = speedField?.measurements || speedField?.measured?.observations || [];
  const latestMeasured = measurements
    .filter((m) => m && m.synthetic !== true && Number.isFinite(m.downloadMbpsQuantiles?.p50) && m.downloadMbpsQuantiles.p50 > 0)
    .at(-1);
  if (latestMeasured) {
    const val = formatMbps(latestMeasured.downloadMbpsQuantiles.p50);
    if (val) return val;
  }

  // 2. Verified median reports
  const verified = (speedField?.verifiedReports || [])
    .filter((r) => r && Number.isFinite(r.valueMbps) && r.valueMbps > 0)
    .slice()
    .sort((a, b) => validDateMs(b.testedAt) - validDateMs(a.testedAt))[0];
  if (verified) {
    const val = formatMbps(verified.valueMbps);
    if (val) return val;
  }

  // 3. Single speed test reports
  const singleTest = (speedField?.speedTestReports || [])
    .filter((r) => r && Number.isFinite(r.valueMbps) && r.valueMbps > 0)
    .slice()
    .sort((a, b) => validDateMs(b.date || b.observedAt) - validDateMs(a.date || a.observedAt))[0];
  if (singleTest) {
    const val = formatMbps(singleTest.valueMbps);
    if (val) return val;
  }

  // 4. Publisher performance snapshots
  const pubSnap = (speedField?.publisherPerformanceSnapshots || [])
    .filter((r) => r && Number.isFinite(r.valueMbps) && r.valueMbps > 0)
    .slice()
    .sort((a, b) => validDateMs(b.observedAt) - validDateMs(a.observedAt))[0];
  if (pubSnap) {
    const val = formatMbps(pubSnap.valueMbps);
    if (val) return val;
  }

  // 5. Reported node ranges
  const nodeRange = (speedField?.reportedNodeRanges || [])
    .filter((r) => r && Number.isFinite(r.minMbps) && Number.isFinite(r.maxMbps) && r.maxMbps > 0)
    .slice()
    .sort((a, b) => validDateMs(b.observedAt) - validDateMs(a.observedAt))[0];
  if (nodeRange) {
    const val = formatMbpsRange([nodeRange.minMbps, nodeRange.maxMbps]);
    if (val) return val;
  }

  // 6. Regional download means
  const regional = (speedField?.regionalReports || [])
    .filter((r) => r && Array.isArray(r.regions) && r.regions.some((v) => Number.isFinite(v?.valueMbps) && v.valueMbps > 0))
    .slice()
    .sort((a, b) => validDateMs(b.testedAt) - validDateMs(a.testedAt))[0];
  if (regional) {
    const val = formatMbpsRange(regional.regions.map((v) => v?.valueMbps));
    if (val) return val;
  }

  // 7. Operator test reports
  const opTest = (speedField?.operatorTestReports || [])
    .filter((r) => r && Array.isArray(r.rows) && r.rows.some((v) => Number.isFinite(v?.valueMbps) && v.valueMbps > 0))
    .slice()
    .sort((a, b) => validDateMs(b.testedAt) - validDateMs(a.testedAt))[0];
  if (opTest) {
    const val = formatMbpsRange(opTest.rows.map((v) => v?.valueMbps));
    if (val) return val;
  }

  // 8. Video reports
  const video = (speedField?.videoReports || [])
    .filter((r) => r && ((Number.isFinite(r.valueKbps) && r.valueKbps > 0) || r.resolution || r.resolutionLabel))
    .slice()
    .sort((a, b) => validDateMs(b.testedAt) - validDateMs(a.testedAt))[0];
  if (video) {
    if (Number.isFinite(video.valueKbps) && video.valueKbps > 0) {
      return video.valueKbps >= 1000 ? formatMbps(video.valueKbps / 1000) : `${Math.round(video.valueKbps)} Kbps`;
    }
    const label = extractSpeedFromString(video.resolutionLabel || `${video.resolution || ''}${video.fps || ''}`);
    if (label) return label;
  }

  // 9. Fallback from performanceSummary context or string (strictly numeric speed only)
  if (perfSummary) {
    if (Number.isFinite(perfSummary.speedContext?.downloadMbpsQuantiles?.p50)) {
      const val = formatMbps(perfSummary.speedContext.downloadMbpsQuantiles.p50);
      if (val) return val;
    }
    if (Number.isFinite(perfSummary.speedContext?.valueMbps) && perfSummary.speedContext.valueMbps > 0) {
      const val = formatMbps(perfSummary.speedContext.valueMbps);
      if (val) return val;
    }
    if (Array.isArray(perfSummary.speedContext?.regionalValues) && perfSummary.speedContext.regionalValues.length) {
      const val = formatMbpsRange(perfSummary.speedContext.regionalValues.map((v) => v?.valueMbps));
      if (val) return val;
    }
    if (typeof perfSummary.speed === 'string') {
      const val = extractSpeedFromString(perfSummary.speed);
      if (val) return val;
    }
  }

  return '无';
}

function normalizeStabilityDisplay(stabilityField = null, perfSummary = null) {
  if (typeof stabilityField?.conciseDisplay === 'string' && VALID_STABILITY.has(stabilityField.conciseDisplay)) {
    return stabilityField.conciseDisplay;
  }

  // 1. Independent HTTP probe measurement
  const measurements = stabilityField?.measurements || stabilityField?.measured?.observations || [];
  const latestMeasured = measurements
    .filter((m) => m && m.synthetic !== true && Number.isFinite(m.availabilityPct))
    .at(-1);
  if (latestMeasured) {
    return latestMeasured.availabilityPct >= 95 ? '稳定' : '不稳定';
  }

  // 2. Reviewed issue signals (outages, degradation, problem feedback)
  const signals = (stabilityField?.reviewedIssueSignals || []).filter(
    (s) => s && s.currentCandidateOnly !== true && ['problem_feedback', 'operator_outage_statement', 'operator_degradation_statement'].includes(s.kind)
  );
  if (signals.length) return '不稳定';

  // 3. Operator status reports with numeric availability
  const opStatus = (stabilityField?.operatorStatusReports || [])
    .filter((r) => r && Number.isFinite(r.claimedAvailabilityPercent))
    .slice()
    .sort((a, b) => validDateMs(b.observedAt) - validDateMs(a.observedAt))[0];
  if (opStatus) {
    return opStatus.claimedAvailabilityPercent >= 95 ? '稳定' : '不稳定';
  }

  // 4. Third-party monitor reports with numeric availability
  const monitor = (stabilityField?.thirdPartyMonitorReports || [])
    .filter((r) => r && Number.isFinite(r.reportedAvailabilityPercent))
    .slice()
    .sort((a, b) => validDateMs(b.dataDate || b.observedAt) - validDateMs(a.dataDate || a.observedAt))[0];
  if (monitor) {
    return monitor.reportedAvailabilityPercent >= 95 ? '稳定' : '不稳定';
  }

  // 5. Third-party status reports with outage events
  const statusReports = (stabilityField?.thirdPartyStatusReports || []).filter(
    (r) => r && Array.isArray(r.events) && r.events.length > 0
  );
  if (statusReports.length) return '不稳定';

  // 6. Fallback from performanceSummary string
  if (typeof perfSummary?.stability === 'string' && perfSummary.stability.trim()) {
    const s = perfSummary.stability.trim();
    if (VALID_STABILITY.has(s)) return s;
    const pct = s.match(/(\d+(?:\.\d+)?)\s*%/);
    if (pct) return Number(pct[1]) >= 95 ? '稳定' : '不稳定';
    if (/问题|中断|降级|故障|异常|慢|不可用/.test(s)) return '不稳定';
    if (/暂无|未|非实测|保证条款|服务范围/.test(s)) return '无';
  }

  return '无';
}

function extractYear(value, maxYear) {
  if (typeof value === 'number' && Number.isInteger(value) && value >= 2000 && value <= maxYear) {
    return value;
  }
  if (typeof value === 'string') {
    const m = value.match(/\b(20\d{2})\b/);
    if (m) {
      const y = Number(m[1]);
      if (y >= 2000 && y <= maxYear) return y;
    }
  }
  return null;
}

function normalizeOperatingHistoryDisplay(historyField = null, perfSummary = null, now = Date.now()) {
  const currentYear = new Date(now).getUTCFullYear();
  if (typeof historyField?.conciseDisplay === 'string' && /^(?:20\d{2}年|无)$/.test(historyField.conciseDisplay)) {
    return historyField.conciseDisplay;
  }

  const years = [];
  const addYear = (val) => {
    const y = extractYear(val, currentYear);
    if (y !== null) years.push(y);
  };

  if (historyField && typeof historyField === 'object') {
    addYear(historyField.startYear);
    addYear(historyField.startDate);
    addYear(historyField.claimedFoundedAt);
    addYear(historyField.earliestEvidenceAt);
    for (const stmt of historyField.historyStatements || []) {
      if (!stmt || stmt.kind === 'current_candidate_service_message_date' || stmt.currentCandidateOnly === true) continue;
      addYear(stmt.date);
    }
    if (!years.length && historyField.continuousOperationVerified === true && Number.isFinite(historyField.yearsSinceStart) && historyField.yearsSinceStart >= 0) {
      const y = currentYear - Math.floor(historyField.yearsSinceStart);
      if (y >= 2000 && y <= currentYear) years.push(y);
    }
  }

  if (!years.length && perfSummary) {
    addYear(perfSummary.operatingContext?.date);
    addYear(perfSummary.operatingAge);
  }

  if (!years.length) return '无';
  return `${Math.min(...years)}年`;
}

function parseChineseOrArabicNumber(token) {
  if (!token) return null;
  if (/^\d+$/.test(token)) return Number(token);
  return CN_NUM[token] ?? null;
}

function normalizeRefundDisplay(refundField = null, summaryFallback = null) {
  if (typeof refundField?.conciseDisplay === 'string' && refundField.conciseDisplay.trim()) {
    return refundField.conciseDisplay.trim();
  }
  if (refundField && ['not_confirmed', 'unknown'].includes(refundField.status)) {
    return '无';
  }
  const raw = String(refundField?.summary || summaryFallback || '').trim();
  if (!raw) return '无';

  // Unconfirmed refund policy
  if (/退款条件未确认|未确认退款/.test(raw)) {
    return /联系.*客服/.test(raw) ? '联系客服' : '无';
  }

  // Explicitly suspended
  if (/暂停所有退款/.test(raw)) return '不支持退款';

  // Balance-only refund (no cash refund)
  const balanceOnly =
    /(?:仅退|只退|折算(?:到)?|退回|退至).{0,8}(?:账户)?余额|余额支付仅退账户余额/.test(raw) &&
    !/(?:原路退款|全额原路退款|原支付方式退款)/.test(raw);
  if (balanceOnly) return '仅退余额';

  // Explicit positive time-window refund (avoid matching negative "超过48小时不可退款")
  const hourMatch = raw.match(/(?:购买|下单|充值|开通|创建|付款)?(?:后|不超过)?\s*(\d+)\s*小时内[^。；;]{0,40}(?:可|支持|申请|工单)[^。；;]{0,16}退/);
  if (hourMatch && !/不可退|不退款|不支持退|不予退/.test(hourMatch[0])) {
    const h = Number(hourMatch[1]);
    if (h === 168) return '7天内可退';
    if (h === 72) return '3天内可退';
    if (h > 0 && h <= 168) return h % 24 === 0 && h >= 48 ? `${h / 24}天内可退` : `${h}小时内可退`;
  }
  if (/168\s*小时/.test(raw) && /(?:原路|退款)/.test(raw) && !/不支持退款|不提供任何/.test(raw)) {
    return '7天内可退';
  }

  const dayMatch = raw.match(/(?:购买|下单|充值|开通|创建|付款)?(?:后|不超过)?\s*(\d+|[一二两三四五六七八九十]+)\s*[天日]内?[^。；;]{0,36}(?:可|支持|申请)(?:[^。；;]{0,10}退|经客服申请)/);
  if (dayMatch && !/不可退|不退款|不支持退|不予退/.test(dayMatch[0])) {
    const d = parseChineseOrArabicNumber(dayMatch[1]);
    if (d && d > 0 && d <= 90) return `${d}天内可退`;
  }

  // Violation-only no-refund clauses (general refund policy unconfirmed)
  if (/(?:违规|违反上述规定)[^。]{0,24}(?:不予退款|不退款)/.test(raw) && !/全部产品|任何形式|购买后.*不退/.test(raw)) {
    return '违规不退';
  }

  // Subscription-change / upgrade overwrite no-refund (general purchase refund unconfirmed)
  if (/(?:更换订阅|订阅变更|旧订阅被新订阅覆盖)[^。]*不退款|剩余时长不退款/.test(raw) && !/全部产品|任何形式|一经购买.*不退/.test(raw)) {
    return '换订不退';
  }

  // Deposit-only no-refund
  if (/押金不予退还/.test(raw)) return '储值不退';

  // Usually non-refundable / prepaid non-refundable with exceptions
  if (/通常不退|预付费不退/.test(raw) && !/一经购买.*不退|不提供任何形式/.test(raw)) {
    return '通常不退';
  }

  // Ambiguous / unconfirmed general refund
  if (/一般主动退款资格.*未确认/.test(raw)) return '无';

  // Conditional refund (partial / full / fault)
  if (/(?:允许全额或部分退款|按比例退款|原路退款|全额退款|支持.*退款|可申请.*退款|退款申请)/.test(raw) && !/不支持|不提供|概不|不接受/.test(raw)) {
    return '有条件退款';
  }

  // Strict no-refund policies
  if (/(?:不支持|不提供|不接受|概不|无退款|不予退款|不予退还|一经售出.*不退|一经购买.*不退|购买后.*不.*退|开通后.*不.*退|原则上.*不.*退|一般不.*退|不可退|且不退款)/.test(raw)) {
    if (/故障.*(?:可|申请).{0,6}退|重大不可用故障|质量问题.*例外/.test(raw)) return '仅故障可退';
    return '不支持退款';
  }

  // Contact support
  if (/联系.*客服/.test(raw)) return '联系客服';

  const cleaned = cleanParentheticals(raw).replace(/[。！？!]+$/, '').trim();
  if (!cleaned) return '无';
  return cleaned.length <= 12 ? cleaned : cleaned.slice(0, 12) + '…';
}

function normalizeSinglePayment(raw) {
  const s = cleanParentheticals(raw).trim();
  if (!s) return [];
  const parts = s.split(/[\/、,，;；]+/).map((p) => p.trim()).filter(Boolean);
  const out = [];
  for (const p of parts) {
    const low = p.toLowerCase();
    if (/^(?:alipay|支付宝)/.test(low)) out.push('支付宝');
    else if (/^(?:wechat|微信)/.test(low)) out.push('微信');
    else if (/^(?:usdt|tether)/.test(low)) out.push('USDT');
    else if (/^(?:visa|mastercard|american express|amex|jcb|diners club|信用卡|银行卡)/.test(low)) out.push('银行卡');
    else if (/^(?:paypal)/.test(low)) out.push('PayPal');
    else if (/^(?:apple\s*pay)/.test(low)) out.push('Apple Pay');
    else if (/^(?:google\s*pay)/.test(low)) out.push('Google Pay');
    else if (/^(?:stripe)/.test(low)) out.push('Stripe');
    else if (/^(?:云闪付|银联|unionpay)/.test(low)) out.push('银联');
    else if (/^(?:站内账户余额|账户余额|余额支付|余额)/.test(low)) out.push('余额');
    else if (/^(?:tron|trx|btc|eth|bitcoin|crypto|数字货币|加密货币|虚拟币|部分数字资产)/.test(low)) out.push('加密货币');
    else if (p.length <= 12) out.push(p);
  }
  return out;
}

function normalizePaymentMethods(paymentField = null, rawMethods = null) {
  if (Array.isArray(paymentField?.conciseDisplay) && paymentField.conciseDisplay.length) {
    return paymentField.conciseDisplay;
  }
  const source = Array.isArray(rawMethods)
    ? rawMethods
    : Array.isArray(paymentField?.methods)
      ? paymentField.methods
      : [];
  if (!source.length) return [];
  if (paymentField && typeof paymentField.status === 'string' && /^(?:not_|unknown|unobserved|unsupported|unavailable)/.test(paymentField.status)) {
    return [];
  }
  const seen = new Set();
  const out = [];
  for (const item of source) {
    if (typeof item !== 'string') continue;
    for (const label of normalizeSinglePayment(item)) {
      if (!seen.has(label)) {
        seen.add(label);
        out.push(label);
      }
    }
  }
  return out.slice(0, 5);
}

function normalizeQuotaDisplay(quota) {
  const s = cleanParentheticals(quota);
  if (!s) return '无';
  if (/不限流量|无限流量|unlimited/i.test(s)) return '不限流量';
  const monthly = s.match(/^每月\s*(\d+(?:\.\d+)?)\s*(GB|TB|G|T)(?:\s*流量)?$/i)
    || s.match(/^(\d+(?:\.\d+)?)\s*(GB|TB|G|T)\s*[/／]\s*月$/i);
  if (monthly) {
    const unit = monthly[2].toUpperCase().replace(/^G$/, 'GB').replace(/^T$/, 'TB');
    return `${monthly[1]}${unit}/月`;
  }
  const onetime = s.match(/^(\d+(?:\.\d+)?)\s*(GB|TB|G|T)\s*(?:不限时|一次性)$/i);
  if (onetime) {
    const unit = onetime[2].toUpperCase().replace(/^G$/, 'GB').replace(/^T$/, 'TB');
    return `${onetime[1]}${unit} 不限时`;
  }
  const total = s.match(/^(?:周期总量|套餐总量|总流量|总量|总共)?\s*[:：]?\s*(\d+(?:\.\d+)?)\s*(GB|TB|G|T)(?:\s*流量)?$/i);
  if (total) {
    const unit = total[2].toUpperCase().replace(/^G$/, 'GB').replace(/^T$/, 'TB');
    return `${total[1]}${unit}`;
  }
  return s.length <= 16 ? s : s.slice(0, 16) + '…';
}

function normalizePeriodDisplay(period) {
  const s = cleanParentheticals(period);
  if (!s) return '待确认';
  if (/^(?:月付|每月|1个月|月卡|月|Monthly)$/i.test(s)) return '月付';
  if (/^(?:季付|每季|季度|3个月|季卡|Quarterly)$/i.test(s)) return '季付';
  if (/^(?:半年付|半年|6个月|半年卡|Semi-Annually)$/i.test(s)) return '半年';
  if (/^(?:年付|每年|12个月|年卡|年|Annually)$/i.test(s)) return '年付';
  if (/^(?:两年付|二年付|24个月|Biennially)$/i.test(s)) return '2年';
  if (/^(?:三年付|36个月|Triennially)$/i.test(s)) return '3年';
  if (/^(?:一次性|不限时|按量|One[- ]?Time|Lifetime)$/i.test(s)) return '一次性';
  return s.length <= 10 ? s : s.slice(0, 10) + '…';
}

function enrichCollectedPatch(patch, {prior = null, now = Date.now()} = {}) {
  if (!patch || typeof patch !== 'object') return patch;
  if (patch.speed && typeof patch.speed === 'object') {
    patch.speed = {
      ...patch.speed,
      conciseDisplay: normalizeSpeedDisplay(patch.speed)
    };
  }
  if (patch.stability && typeof patch.stability === 'object') {
    patch.stability = {
      ...patch.stability,
      conciseDisplay: normalizeStabilityDisplay(patch.stability)
    };
  }
  if (patch.operatingHistory && typeof patch.operatingHistory === 'object') {
    const mergedHistory = prior?.operatingHistory
      ? {
          ...prior.operatingHistory,
          ...patch.operatingHistory,
          historyStatements: [
            ...new Set([
              ...(prior.operatingHistory.historyStatements || []),
              ...(patch.operatingHistory.historyStatements || [])
            ])
          ]
        }
      : patch.operatingHistory;
    patch.operatingHistory = {
      ...patch.operatingHistory,
      conciseDisplay: normalizeOperatingHistoryDisplay(mergedHistory, null, now)
    };
  }
  if (patch.refund && typeof patch.refund === 'object') {
    patch.refund = {
      ...patch.refund,
      conciseDisplay: normalizeRefundDisplay(patch.refund)
    };
  }
  if (patch.payment && typeof patch.payment === 'object') {
    patch.payment = {
      ...patch.payment,
      conciseDisplay: normalizePaymentMethods(patch.payment)
    };
  }
  if (patch.pricing && Array.isArray(patch.pricing.plans)) {
    const priorPlans = new Set(Array.isArray(prior?.pricing?.plans) ? prior.pricing.plans : []);
    patch.pricing = {
      ...patch.pricing,
      plans: patch.pricing.plans.map((p) => {
        if (!p || typeof p !== 'object' || priorPlans.has(p)) return p;
        return {
          ...p,
          ...(p.quota ? {conciseQuota: normalizeQuotaDisplay(p.quota)} : {}),
          ...(p.billingPeriod ? {concisePeriod: normalizePeriodDisplay(p.billingPeriod)} : {})
        };
      })
    };
  }
  return patch;
}

function buildConciseDisplay(core = {}, perfSummary = null, now = Date.now()) {
  const safeCore = core && typeof core === 'object' ? core : {};
  const plan = perfSummary?.price || null;
  const paymentMethods = normalizePaymentMethods(safeCore.payment, perfSummary?.paymentMethods);
  return {
    speed: normalizeSpeedDisplay(safeCore.speed, perfSummary),
    stability: normalizeStabilityDisplay(safeCore.stability, perfSummary),
    operatingHistory: normalizeOperatingHistoryDisplay(safeCore.operatingHistory, perfSummary, now),
    refund: normalizeRefundDisplay(safeCore.refund, perfSummary?.refund),
    paymentMethods,
    payment: paymentMethods.length ? paymentMethods.join(' · ') : '无',
    quota: plan?.quota ? normalizeQuotaDisplay(plan.quota) : '无',
    billingPeriod: plan?.billingPeriod ? normalizePeriodDisplay(plan.billingPeriod) : '待确认'
  };
}

module.exports = {
  VALID_STABILITY,
  normalizeSpeedDisplay,
  normalizeStabilityDisplay,
  normalizeOperatingHistoryDisplay,
  normalizeRefundDisplay,
  normalizePaymentMethods,
  normalizeQuotaDisplay,
  normalizePeriodDisplay,
  enrichCollectedPatch,
  buildConciseDisplay
};
