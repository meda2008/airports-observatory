'use strict';

// Do not strip generic business parameters such as `code` and `from`.
const REFERRAL_KEY = /^(?:aff|affid|affiliate|ref|referral|invite|invite_code)$/i;

function withoutReferralParameters(query) {
  return query.split('&').filter(part => {
    const key = new URLSearchParams(part).keys().next().value;
    return !REFERRAL_KEY.test(key ?? '');
  }).join('&');
}

function stripCandidateReferrals(url) {
  if (url.search) {
    const original = url.search.slice(1);
    const cleaned = withoutReferralParameters(original);
    if (cleaned !== original) url.search = cleaned;
  }
  const queryStart = url.hash.indexOf('?');
  if (queryStart !== -1) {
    const original = url.hash.slice(queryStart + 1);
    const cleaned = withoutReferralParameters(original);
    if (cleaned !== original) url.hash = url.hash.slice(0, queryStart) + (cleaned ? '?' + cleaned : '');
  }
  return url.href;
}

module.exports = {stripCandidateReferrals};
