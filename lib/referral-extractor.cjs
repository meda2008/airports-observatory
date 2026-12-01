'use strict';

const REF_URL_RE = /https:\/\/[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}(?:\/[^\s"'<>`)\]}]*)/g;
const REF_PARAM_RE = /(?:[?&#](?:code|aff|affid|affiliate|ref|referral|invite|invite_code)=([a-zA-Z0-9_-]{3,64}))/i;
const INVITE_PATH_RE = /\/(?:#\/)?(?:auth\/)?(?:register|signup|invite|aff)(?:[/?#]|$)/i;

function extractReferralUrls({body = '', siteOrigin = ''} = {}) {
  if (typeof body !== 'string' || !body.trim() || !siteOrigin) return [];
  let expectedOrigin;
  try {
    const u = new URL(siteOrigin);
    if (u.protocol !== 'https:') return [];
    expectedOrigin = u.origin;
  } catch {
    return [];
  }

  const matches = new Set();
  for (const m of body.matchAll(REF_URL_RE)) {
    const raw = m[0].replace(/[.,;!?]+$/, '');
    try {
      const u = new URL(raw);
      if (u.protocol !== 'https:' || u.username || u.password) continue;
      if (u.origin !== expectedOrigin) continue;
      if (REF_PARAM_RE.test(u.href) || (INVITE_PATH_RE.test(u.pathname + u.hash) && /[?&#][^=]+=[^&]+/.test(u.href))) {
        matches.add(u.href);
      }
    } catch {}
  }
  return [...matches];
}

function extractPrimaryReferralUrl({body = '', siteOrigin = ''} = {}) {
  const urls = extractReferralUrls({body, siteOrigin});
  return urls[0] || null;
}

module.exports = {extractReferralUrls, extractPrimaryReferralUrl};
