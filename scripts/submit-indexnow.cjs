'use strict';
const {resolveIndexNowKey} = require('../deploy-service/seo-geo.cjs');

async function submitIndexNow({
  origin = process.env.PUBLIC_ORIGIN || 'https://vpn.vigorai.top',
  key = resolveIndexNowKey(),
  endpoint = 'https://api.indexnow.org/indexnow',
  fetchImpl = globalThis.fetch
} = {}) {
  const cleanOrigin = origin.replace(/\/+$/, '');
  const host = new URL(cleanOrigin).host;
  const sitemapRes = await fetchImpl(`${cleanOrigin}/sitemap.xml`, {signal: AbortSignal.timeout(15000)});
  if (!sitemapRes.ok) throw Error(`Failed to fetch sitemap.xml: HTTP ${sitemapRes.status}`);
  const xml = await sitemapRes.text();
  const urls = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1].trim()).filter(Boolean);
  if (!urls.length) throw Error('No URLs found in sitemap.xml');

  const payload = {
    host,
    key,
    keyLocation: `${cleanOrigin}/${key}.txt`,
    urlList: urls
  };
  const res = await fetchImpl(endpoint, {
    method: 'POST',
    headers: {'content-type': 'application/json; charset=utf-8'},
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(20000)
  });
  const body = await res.text().catch(() => '');
  return {
    ok: res.status === 200 || res.status === 202,
    status: res.status,
    submittedCount: urls.length,
    keyLocation: payload.keyLocation,
    body: body.slice(0, 300)
  };
}

if (require.main === module) {
  submitIndexNow()
    .then((r) => {
      console.log(JSON.stringify(r, null, 2));
      if (!r.ok) process.exitCode = 1;
    })
    .catch((err) => {
      console.error(err?.message || String(err));
      process.exitCode = 1;
    });
}

module.exports = {submitIndexNow};
