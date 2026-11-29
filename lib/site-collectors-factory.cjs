'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {BaseSiteCollector, HostRateLimiter} = require('./base-site-collector.cjs');

const V2BOARD_GUEST_APIS = Object.freeze([
  '/api/v1/guest/comm/config',
  '/api/v1/guest/plan/fetch'
]);

class GenericSiteCollector extends BaseSiteCollector {
  getGuestApiPaths() {
    const custom = super.getGuestApiPaths();
    if (custom.length) return custom;
    // Safe read-only fallback for sites whose profile adapter is still 'generic' but run V2Board/XBoard SPA
    return V2BOARD_GUEST_APIS;
  }
}

class V2BoardSiteCollector extends BaseSiteCollector {
  getGuestApiPaths() {
    const custom = super.getGuestApiPaths();
    return custom.length ? custom : V2BOARD_GUEST_APIS;
  }

  getPublicFallbackPaths(missingFields = []) {
    return [...new Set([...super.getPublicFallbackPaths(missingFields), '/#/plan', '/#/knowledge'])];
  }

  rankLink(link) {
    const text = `${link.url || ''} ${link.label || ''}`;
    if (/plan|shop|购买订阅|套餐/i.test(text)) return 14;
    if (/knowledge|文档|帮助|tos|terms|privacy/i.test(text)) return 10;
    if (/profile|wallet/i.test(text)) return 5;
    return super.rankLink(link);
  }
}

class WhmcsSiteCollector extends BaseSiteCollector {
  getPublicFallbackPaths(missingFields = []) {
    return [...new Set([...super.getPublicFallbackPaths(missingFields), '/cart.php', '/knowledgebase', '/announcements'])];
  }

  rankLink(link) {
    const text = `${link.url || ''} ${link.label || ''}`;
    if (/store|cart\.php\?gid|套餐/i.test(text)) return 14;
    if (/terms|privacy|knowledgebase|tos|refund/i.test(text)) return 10;
    return super.rankLink(link);
  }
}

class DocumentSiteCollector extends BaseSiteCollector {
  rankLink(link) {
    const text = `${link.url || ''} ${link.label || ''}`;
    if (/privacy|refund|tos|terms|退款|隐私|条款/i.test(text)) return 14;
    return super.rankLink(link);
  }
}

class FlyBitSiteCollector extends BaseSiteCollector {
  rankLink(link) {
    const text = `${link.url || ''} ${link.label || ''}`;
    if (/knowledge|help|wallet|知识|余额/i.test(text)) return 14;
    return super.rankLink(link);
  }
}

const ADAPTER_CLASSES = Object.freeze({
  generic: GenericSiteCollector,
  v2board: V2BoardSiteCollector,
  whmcs: WhmcsSiteCollector,
  document_site: DocumentSiteCollector,
  flybit: FlyBitSiteCollector
});

const customSiteClasses = new Map();

function registerSiteCollector(siteId, Subclass) {
  if (!/^A\d{3}$/.test(siteId)) throw new Error(`invalid_site_id: ${siteId}`);
  if (typeof Subclass !== 'function' || !(Subclass.prototype instanceof BaseSiteCollector)) {
    throw new Error(`collector_must_extend_BaseSiteCollector: ${siteId}`);
  }
  customSiteClasses.set(siteId, Subclass);
}

function resolveSiteCollectorClass(profile, {root = path.resolve(__dirname, '..')} = {}) {
  const config = profile?.config || profile || {};
  const siteId = config.recordId || profile?.siteId;
  if (siteId && customSiteClasses.has(siteId)) return customSiteClasses.get(siteId);
  if (siteId && /^A\d{3}$/.test(siteId)) {
    const customFile = path.join(root, 'collection/site-collectors/custom', `${siteId}.cjs`);
    if (fs.existsSync(customFile)) {
      const mod = require(customFile);
      const Cls = typeof mod === 'function' ? mod : mod?.default || mod?.SiteCollector;
      if (typeof Cls === 'function' && Cls.prototype instanceof BaseSiteCollector) {
        customSiteClasses.set(siteId, Cls);
        return Cls;
      }
    }
  }
  return ADAPTER_CLASSES[config.adapter] || GenericSiteCollector;
}

function createSiteCollector(profile, options = {}) {
  const Cls = resolveSiteCollectorClass(profile, options);
  return new Cls(profile, options);
}

function loadConfiguredCollectors({root = path.resolve(__dirname, '..'), enabledOnly = true, ...runtimeOptions} = {}) {
  const {loadProfiles} = require(path.join(root, 'deploy-service/profile-registry.cjs'));
  const profiles = loadProfiles({root});
  const sharedLimiter = runtimeOptions.rateLimiter || new HostRateLimiter({clock: runtimeOptions.clock, sleepImpl: runtimeOptions.sleepImpl});
  return profiles
    .filter((p) => !enabledOnly || p.config?.enabled === true)
    .map((p) => createSiteCollector(p, {root, rateLimiter: sharedLimiter, ...runtimeOptions}));
}

module.exports = {
  BaseSiteCollector,
  GenericSiteCollector,
  V2BoardSiteCollector,
  WhmcsSiteCollector,
  DocumentSiteCollector,
  FlyBitSiteCollector,
  ADAPTER_CLASSES,
  registerSiteCollector,
  resolveSiteCollectorClass,
  createSiteCollector,
  loadConfiguredCollectors
};
