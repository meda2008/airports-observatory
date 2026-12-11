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
  const trimmed = body.trim();
  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed);
      const codes = Array.isArray(parsed?.data?.codes)
        ? parsed.data.codes
        : Array.isArray(parsed?.inviteFetch?.data?.codes)
          ? parsed.inviteFetch.data.codes
          : [];
      for (const item of codes) {
        const code = typeof item === 'string' ? item.trim() : typeof item?.code === 'string' ? item.code.trim() : '';
        if (/^[a-zA-Z0-9_-]{3,64}$/.test(code)) {
          matches.add(`${expectedOrigin}/#/register?code=${code}`);
        }
      }
      const singleCode = typeof parsed?.data?.invite_code === 'string' ? parsed.data.invite_code.trim() : typeof parsed?.invite_code === 'string' ? parsed.invite_code.trim() : '';
      if (/^[a-zA-Z0-9_-]{3,64}$/.test(singleCode)) {
        matches.add(`${expectedOrigin}/#/register?code=${singleCode}`);
      }
    } catch {}
  }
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

const VERIFIED_PORTAL_OVERRIDES = new Map([
  ['A001', 'https://invite.wgetcloud.ltd'],
  ['A005', 'https://nicecloud.cyou'],
  ['A011', 'https://hutaohome.com'],
  ['A037', 'https://czosj51p.cf101-shandian.cc'],
  ['A038', 'https://linkcube.org'],
  ['A042', 'https://ncdn1.sntp.uk'],
  ['A046', 'https://cylink.go443.pro'],
  ['A077', 'https://eggtart.pro'],
  ['A158', 'https://wfsdaz.twilightttt.sbs'],
  ['A164', 'https://rfadteb.invisibleattt.sbs'],
  ['A167', 'https://wfsdaz.twilightttt.sbs'],
  ['A176', 'https://shop.starpro.one'],
  ['A180', 'https://x.yinyun365.com'],
  ['A182', 'https://s.gtnb.net'],
  ['A196', 'https://ccount.biubiu.club'],
  ['A216', 'https://w1.feihouyun.com']
]);

module.exports = {extractReferralUrls, extractPrimaryReferralUrl, VERIFIED_PORTAL_OVERRIDES};
