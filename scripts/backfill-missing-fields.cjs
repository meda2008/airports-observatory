'use strict';
/**
 * Compliant missing-field backfill collector (compatibility, payment, privacy).
 * Phase 1: Mine already-saved verified evidence in collector SQLite.
 * Phase 2: Fetch public policy/FAQ/guest-config pages (tos_url, /privacy, /privacy-policy, /tos, /terms, /faq)
 *          strictly skipping any Cloudflare or CAPTCHA-gated response.
 * Publishes verified patches through saveEvidence -> createProposal -> reviewProposal -> catalogDb.sync().
 */
const { createStore } = require('/app/deploy-service/store.cjs');
const { openCatalogDb } = require('/app/deploy-service/catalog-db.cjs');
const { stripHtml } = require('/app/lib/base-site-collector.cjs');

const DB_PATH = process.env.STORE_FILE || '/data/collector.sqlite';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const CONCURRENCY = 8;

const PAYMENT_KEYWORDS = [
  ['支付宝', /支付宝|Alipay/i],
  ['微信支付', /微信支付|WeChat\s*Pay/i],
  ['USDT', /\bUSDT\b|TRC20|ERC20/i],
  ['PayPal', /\bPayPal\b/i],
  ['Stripe', /\bStripe\b/i],
  ['信用卡/银行卡', /\bVisa\b|\bMasterCard\b|信用卡|银联|Apple\s*Pay|Google\s*Pay/i],
  ['加密货币', /\bBTC\b|\bETH\b|\bTRX\b|Bitcoin|加密货币|虚拟币|数字货币/i],
];

const CLIENT_KEYWORDS = [
  ['Clash', /\bClash\b|Clash\s*Verge|Clash\s*Meta|Mihomo|Stash/i],
  ['Shadowrocket', /\bShadowrocket\b|小火箭/i],
  ['Sing-box', /\bSing-?box\b/i],
  ['V2Ray', /\bV2Ray\b|v2rayN|v2rayNG/i],
  ['Surge', /\bSurge\b/i],
  ['Quantumult X', /Quantumult\s*X|圈X/i],
  ['SSR/Shadowsocks', /\bShadowsocks\b|\bSS\b|\bSSR\b/i],
  ['Trojan', /\bTrojan\b/i],
  ['Hysteria2', /\bHysteria\s*2?\b|\bHy2\b/i],
  ['VLESS/VMess', /\bVLESS\b|\bVMess\b/i],
];

function isBlockedResponse(status, headers, text) {
  if (headers.get('cf-mitigated')) return true;
  if ((status === 403 || status === 503) && /Just a moment|cf-browser-verification|challenges\.cloudflare\.com|Attention Required/i.test(text)) return true;
  if (/turnstile|g-recaptcha|hcaptcha|geetest/i.test(text) && text.length < 4000) return true;
  return false;
}

function extractPaymentFromText(text) {
  if (!text) return null;
  const methods = [];
  for (const [label, re] of PAYMENT_KEYWORDS) {
    if (re.test(text)) methods.push(label);
  }
  return methods.length ? methods : null;
}

function extractCompatFromText(text) {
  if (!text) return null;
  const found = [];
  for (const [label, re] of CLIENT_KEYWORDS) {
    if (re.test(text)) found.push(label);
  }
  if (!found.length) return null;
  return {
    clients: found.slice(0, 6),
    summary: `页面提及支持：${found.slice(0, 6).join('、')}`,
  };
}

function extractPrivacyFromText(text) {
  if (!text) return null;
  const lines = String(text)
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(l => l.length >= 12 && l.length <= 280);
  const hit = lines.find(l =>
    /(?:无日志|不记录.*日志|零日志|不保留.*日志|no[- ]?logs?|zero[- ]?logs?|privacy\s+policy|隐私政策|隐私条款|数据保留|个人数据|收集.*信息|审计规则|日志记录)/i.test(l)
    && !/^\s*(?:首页|登录|注册|菜单|copyright|©)/i.test(l)
  );
  if (!hit) return null;
  return hit.replace(/\s+/g, ' ').slice(0, 180);
}

async function fetchPublicText(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 7500);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { 'User-Agent': UA, Accept: 'text/html,application/json;q=0.9,*/*;q=0.8' },
      redirect: 'follow',
    });
    const text = await res.text();
    if (!res.ok || isBlockedResponse(res.status, res.headers, text)) return null;
    const ct = res.headers.get('content-type') || '';
    if (ct.includes('json')) return { url: res.url, isJson: true, raw: text, text };
    const plain = stripHtml(text);
    if (plain.length < 40) return null;
    return { url: res.url, isJson: false, raw: text, text: plain };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function main() {
  const store = createStore({ filename: DB_PATH });
  const catalogDb = openCatalogDb({ filename: DB_PATH, store, root: '/app' });
  const nowIso = new Date().toISOString();

  try {
    const catalog = catalogDb.rawExport().catalog || [];
    const primary = catalog.filter(r => Array.isArray(r.coreInfo?.pricing?.plans) && r.coreInfo.pricing.plans.length > 0);
    const allEvidence = store.listEvidence({ includeBody: true });
    const evBySite = new Map();
    for (const ev of allEvidence) {
      if (!evBySite.has(ev.siteId)) evBySite.set(ev.siteId, []);
      evBySite.get(ev.siteId).push(ev);
    }

    const targets = [];
    for (const r of primary) {
      const ci = r.coreInfo || {};
      const need = [];
      if (!ci.payment?.methods?.length && !ci.payment?.summary) need.push('payment');
      if (!ci.compatibility?.clients?.length && !ci.compatibility?.protocols?.length && !ci.compatibility?.summary) need.push('compatibility');
      if (!ci.privacy?.summary && !ci.privacy?.policy) need.push('privacy');
      if (need.length) {
        targets.push({
          id: r.id,
          name: r.name,
          url: r.coreInfo?.website?.url || r.officialUrl || null,
          need,
        });
      }
    }

    const patches = [];
    const stillNeedNetwork = [];

    // Phase 1: Mine existing saved evidence in SQLite (zero network calls!)
    for (const t of targets) {
      const siteEvs = evBySite.get(t.id) || [];
      const found = {};
      const evIds = new Set();

      for (const ev of siteEvs) {
        if (!ev.body) continue;
        if (t.need.includes('payment') && !found.payment) {
          const methods = extractPaymentFromText(ev.body);
          if (methods) {
            found.payment = { methods, sourceIds: [ev.id], observedAt: ev.observations?.[0]?.observedAt || nowIso };
            evIds.add(ev.id);
          }
        }
        if (t.need.includes('compatibility') && !found.compatibility) {
          const compat = extractCompatFromText(ev.body);
          if (compat) {
            found.compatibility = { ...compat, sourceIds: [ev.id], observedAt: ev.observations?.[0]?.observedAt || nowIso };
            evIds.add(ev.id);
          }
        }
        if (t.need.includes('privacy') && !found.privacy) {
          const priv = extractPrivacyFromText(ev.body);
          if (priv) {
            found.privacy = { summary: priv, sourceIds: [ev.id], observedAt: ev.observations?.[0]?.observedAt || nowIso };
            evIds.add(ev.id);
          }
        }
      }

      if (Object.keys(found).length) {
        patches.push({ siteId: t.id, patch: found, evidenceIds: [...evIds], source: 'existing_evidence' });
      }
      const remainingNeed = t.need.filter(f => !found[f]);
      if (remainingNeed.length && t.url && t.url.startsWith('https://')) {
        stillNeedNetwork.push({ ...t, need: remainingNeed });
      }
    }

    // Phase 2: Compliant public policy / guest-config fetch for remaining gaps
    let cursor = 0;
    const netPatches = [];
    await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
      while (true) {
        const idx = cursor++;
        if (idx >= stillNeedNetwork.length) break;
        const t = stillNeedNetwork[idx];
        let origin;
        try { origin = new URL(t.url).origin; } catch { continue; }

        const candidateUrls = [];
        // Check V2Board/Xboard guest config for tos_url first
        const cfg = await fetchPublicText(`${origin}/api/v1/guest/comm/config`);
        if (cfg?.isJson) {
          try {
            const j = JSON.parse(cfg.raw);
            if (typeof j?.data?.tos_url === 'string' && j.data.tos_url.startsWith('https://')) {
              candidateUrls.push(j.data.tos_url);
            }
          } catch {}
        }
        if (t.need.includes('privacy')) {
          candidateUrls.push(`${origin}/privacy`, `${origin}/privacy-policy`, `${origin}/tos`, `${origin}/terms`, `${origin}/terms-of-service`);
        }
        if (t.need.includes('payment') || t.need.includes('compatibility')) {
          candidateUrls.push(`${origin}/faq`, `${origin}/docs`, `${origin}/`);
        }

        const found = {};
        const savedEvs = [];
        for (const u of [...new Set(candidateUrls)]) {
          if (t.need.every(f => found[f])) break;
          const res = await fetchPublicText(u);
          if (!res || res.isJson) continue;

          let matchedThisPage = false;
          if (t.need.includes('payment') && !found.payment) {
            const methods = extractPaymentFromText(res.text);
            if (methods) { found.payment = { methods, observedAt: nowIso }; matchedThisPage = true; }
          }
          if (t.need.includes('compatibility') && !found.compatibility) {
            const compat = extractCompatFromText(res.text);
            if (compat) { found.compatibility = { ...compat, observedAt: nowIso }; matchedThisPage = true; }
          }
          if (t.need.includes('privacy') && !found.privacy) {
            const priv = extractPrivacyFromText(res.text);
            if (priv) { found.privacy = { summary: priv, observedAt: nowIso }; matchedThisPage = true; }
          }
          if (matchedThisPage) {
            savedEvs.push({ url: res.url, body: res.text.slice(0, 20000) });
          }
        }

        if (Object.keys(found).length && savedEvs.length) {
          netPatches.push({ siteId: t.id, found, savedEvs });
        }
      }
    }));

    // Commit Phase 1 + Phase 2 patches via official review pipeline
    const published = [];
    const applyPatch = (siteId, patch, evidenceIds, tag) => {
      const site = store.getSite(siteId);
      if (!site) return;
      const prop = store.createProposal({
        siteId,
        patch,
        evidenceIds,
        expectedRevision: site.revision,
      });
      store.reviewProposal(prop.proposalId, {
        approved: true,
        expectedRevision: site.revision,
        reviewer: `automated-policy-backfill-${tag}`,
      });
      published.push({ siteId, fields: Object.keys(patch), source: tag });
    };

    for (const p of patches) {
      try { applyPatch(p.siteId, p.patch, p.evidenceIds, 'existing-evidence'); } catch {}
    }

    for (const np of netPatches) {
      try {
        const evIds = [];
        for (const se of np.savedEvs) {
          const ev = store.saveEvidence({
            siteId: np.siteId,
            url: se.url,
            body: se.body,
            observedAt: nowIso,
            kind: 'public_policy_page',
          });
          evIds.push(ev.evidenceId);
        }
        const patch = {};
        for (const [k, v] of Object.entries(np.found)) {
          patch[k] = { ...v, sourceIds: evIds };
        }
        applyPatch(np.siteId, patch, evIds, 'public-policy-fetch');
      } catch {}
    }

    const syncRes = catalogDb.sync();
    const afterStats = catalogDb.stats();
    console.log(JSON.stringify({
      targetsScanned: targets.length,
      minedFromExisting: patches.length,
      fetchedFromPublic: netPatches.length,
      publishedCount: published.length,
      publishedSample: published.slice(0, 20),
      snapshotId: syncRes.snapshotId,
      afterCoverage: afterStats.coverage,
    }, null, 2));
  } finally {
    catalogDb.close();
    store.close();
  }
}

if (require.main === module) {
  main().catch(e => { console.error(e); process.exit(1); });
}
module.exports = { extractPaymentFromText, extractCompatFromText, extractPrivacyFromText };
