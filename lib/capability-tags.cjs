'use strict';

const NEGATION_PREFIX_RE = /(?:不支持|不提供|无|不含|并非|不是|未确认|未验证|未采用|不保证|不推断|禁止|无法|没有|暂无|非)\s*$/;
const DOMESTIC_TESTER_ISP_RE = /(?:湖南|广东|北京|上海|浙江|江苏|四川|湖北|福建|山东|河南|河北|安徽|江西|广西|陕西|辽宁|吉林|黑龙江|云南|重庆|天津|山西|电信|联通|移动|广电)\s*\d*\s*[MmGg]?\s*家宽/g;

const IP_TYPE_RULES = [
  {
    key: 'residential',
    label: '住宅/家宽 IP',
    re: /(?:(?:美国|日本|香港|台湾|新加坡|英国|韩国|德国|加拿大|澳大利亚|夏威夷|洛杉矶|硅谷|海外|双\s*ISP|单\s*ISP|静态|动态|独享|真实|纯净)?(?:住宅|家宽)\s*(?:IP|节点|线路|专线)?|(?:Residential|Home\s*Broadband)\s*IP|\b(?:双|单)?ISP\s*(?:IP|节点|住宅|属性))/gi
  },
  {
    key: 'native',
    label: '原生 IP',
    re: /(?:原生\s*IP|原生节点|原生解锁|本土原生|海外原生|Native\s*IP)/gi
  },
  {
    key: 'dedicated',
    label: '独享/静态 IP',
    re: /(?:独享\s*IP|静态\s*(?:独享)?\s*IP|独立\s*IP|Dedicated\s*IP|Static\s*IP)/gi
  }
];

const UNLOCK_RULES = [
  {
    key: 'ai',
    label: 'AI / ChatGPT',
    re: /(?:ChatGPT|OpenAI|Claude|Gemini|Copilot|AI\s*解锁|解锁\s*AI|全解锁)/gi
  },
  {
    key: 'streaming',
    label: '流媒体解锁',
    re: /(?:Netflix|Disney\+?|流媒体(?:全)?解锁|解锁(?:全部)?流媒体|流媒体|奈飞|迪士尼|HBO\s*Max|Hulu|YouTube\s*Premium)/gi
  },
  {
    key: 'tiktok',
    label: 'TikTok',
    re: /(?:TikTok|抖音国际版)/gi
  }
];

const LINE_TYPE_RULES = [
  {
    key: 'iepl',
    label: 'IEPL/IPLC 专线',
    re: /(?:\bIEPL\b|\bIPLC\b|内网专线|跨境专线|金融专线|国际专线|深港专线|沪日专线|京德专线|精品专线|基础专线|高端专线|高速专线|全专线|游戏专线|专线服务|专线节点|专线机场)/gi
  },
  {
    key: 'relay',
    label: 'BGP 中转',
    re: /(?:\bBGP\b|公网中转|内网中转|国内中转|中转线路|中转节点|三网中转|隧道中转|Anycast)/gi
  },
  {
    key: 'direct',
    label: '直连/优化线路',
    re: /(?:直连线路|直连节点|海外直连|三网直连|CN2\s*GIA|CMIN2|AS9929|CU9929)/gi
  }
];

const VALID_IP_TYPES = new Set(['native', 'residential', 'dedicated', 'any_clean']);
const VALID_UNLOCKS = new Set(['ai', 'streaming', 'tiktok']);
const VALID_LINE_TYPES = new Set(['iepl', 'relay', 'direct']);

function collectProductTexts(record, plan = null) {
  const texts = [];
  const push = (v) => {
    if (typeof v === 'string' && v.trim()) texts.push(v);
  };
  const core = record?.coreInfo || record || {};

  if (plan) {
    push(plan.name);
    push(plan.productName);
    push(plan.quote);
    push(plan.description);
    if (Array.isArray(plan.features)) plan.features.forEach(push);
  } else {
    const plans = core.pricing?.plans || [];
    for (const p of plans) {
      push(p?.name);
      push(p?.productName);
      push(p?.quote);
      push(p?.description);
      if (Array.isArray(p?.features)) p.features.forEach(push);
    }
  }

  const speed = core.speed || {};
  for (const item of speed.advertised || []) {
    push(item?.summary);
    push(item?.quote);
    push(item?.valueText);
  }
  for (const item of speed.operatorMeasuredClaims || []) {
    push(item?.quote);
    push(item?.summary);
    for (const rel of item?.relatedStatements || []) push(rel?.quote);
  }
  for (const item of speed.videoReports || []) {
    for (const row of item?.rows || []) {
      push(row?.nodeLabel);
      push(row?.imageLabel);
    }
  }
  for (const item of speed.historicalClaims || []) {
    push(item?.summary);
    push(item?.quote);
  }
  return texts;
}

function hasPositiveMatch(texts, re) {
  for (const raw of texts) {
    const cleaned = raw.replace(DOMESTIC_TESTER_ISP_RE, ' ');
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(cleaned)) !== null) {
      const prefix = cleaned.slice(Math.max(0, m.index - 14), m.index);
      if (!NEGATION_PREFIX_RE.test(prefix)) return true;
    }
  }
  return false;
}

function extractCapabilities(record, {plan = null, egress = null} = {}) {
  const texts = collectProductTexts(record, plan);
  const ipTypes = [];
  const unlocks = [];
  const lineTypes = [];

  for (const rule of IP_TYPE_RULES) {
    if (hasPositiveMatch(texts, rule.re)) ipTypes.push(rule.key);
  }
  for (const rule of UNLOCK_RULES) {
    if (hasPositiveMatch(texts, rule.re)) unlocks.push(rule.key);
  }
  for (const rule of LINE_TYPE_RULES) {
    if (hasPositiveMatch(texts, rule.re)) lineTypes.push(rule.key);
  }

  const egressRows = Array.isArray(egress)
    ? egress
    : Array.isArray(record?.egress)
      ? record.egress
      : Array.isArray(record?.egressResults)
        ? record.egressResults
        : Array.isArray(record?.coreInfo?.egressResults)
          ? record.coreInfo.egressResults
          : [];
  const observedEgress = egressRows.filter((row) => row && (row.status === 'observed' || row.ipQuality || row.unlocks));
  let nativeNodes = 0;
  let residentialNodes = 0;
  let aiUnlockedNodes = 0;
  let streamingUnlockedNodes = 0;
  for (const row of observedEgress) {
    if (row.ipQuality?.ipType === 'residential') {
      residentialNodes += 1;
      if (!ipTypes.includes('residential')) ipTypes.push('residential');
    }
    if (row.ipQuality?.isNative === true) {
      nativeNodes += 1;
      if (!ipTypes.includes('native')) ipTypes.push('native');
    }
    if (row.unlocks && (row.unlocks.chatgpt === 'yes' || row.unlocks.claude === 'yes' || row.unlocks.gemini === 'yes')) {
      aiUnlockedNodes += 1;
      if (!unlocks.includes('ai')) unlocks.push('ai');
    }
    if (row.unlocks && (row.unlocks.netflix === 'full' || row.unlocks.disney === 'yes')) {
      streamingUnlockedNodes += 1;
      if (!unlocks.includes('streaming')) unlocks.push('streaming');
    }
  }

  const labels = [
    ...IP_TYPE_RULES.filter((r) => ipTypes.includes(r.key)).map((r) => ({group: 'ip', key: r.key, label: r.label})),
    ...LINE_TYPE_RULES.filter((r) => lineTypes.includes(r.key)).map((r) => ({group: 'line', key: r.key, label: r.label})),
    ...UNLOCK_RULES.filter((r) => unlocks.includes(r.key)).map((r) => ({group: 'unlock', key: r.key, label: r.label}))
  ];

  const stabilityStatus = record?.coreInfo?.stability?.status || record?.stability?.status || 'not_measured';
  const measured =
    stabilityStatus === 'scoped_measurements_available' ||
    stabilityStatus === 'scoped_measurements_only' ||
    stabilityStatus === 'measured' ||
    observedEgress.length > 0;

  return {
    ipTypes,
    unlocks,
    lineTypes,
    labels,
    sourceBasis: measured ? 'verified_and_advertised' : 'advertised_claim',
    sourceBadge: measured ? '含实测记录' : '公开宣称',
    ...(observedEgress.length > 0
      ? {
          verifiedSummary: {
            observedNodes: observedEgress.length,
            nativeNodes,
            residentialNodes,
            aiUnlockedNodes,
            streamingUnlockedNodes
          }
        }
      : {})
  };
}

function matchesCapabilityFilter(caps, {ipType = '', unlock = '', lineType = ''} = {}) {
  if (ipType) {
    if (ipType === 'any_clean') {
      if (!caps.ipTypes.length) return false;
    } else if (!caps.ipTypes.includes(ipType)) {
      return false;
    }
  }
  if (unlock && !caps.unlocks.includes(unlock)) return false;
  if (lineType && !caps.lineTypes.includes(lineType)) return false;
  return true;
}

module.exports = {
  IP_TYPE_RULES,
  UNLOCK_RULES,
  LINE_TYPE_RULES,
  VALID_IP_TYPES,
  VALID_UNLOCKS,
  VALID_LINE_TYPES,
  extractCapabilities,
  matchesCapabilityFilter
};
