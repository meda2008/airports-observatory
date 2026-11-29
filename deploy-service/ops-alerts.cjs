'use strict';

function sanitizeAlertText(value) {
  return String(value || '')
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[redacted-email]')
    .replace(/((?:password|passwd|token|secret|authorization|cookie)\s*[=:：]\s*)(?:Bearer\s+)?[^\s,;]+/gi, '$1[redacted]')
    .slice(0, 500);
}

function validateWebhookUrl(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== 'https:' || u.username || u.password) return null;
    return u.href;
  } catch {
    return null;
  }
}

function createOpsAlerter({
  webhookUrl = process.env.OPS_ALERT_WEBHOOK_URL || '',
  cooldownMs = 15 * 60 * 1000,
  timeoutMs = 5000,
  fetchImpl = globalThis.fetch,
  now = () => Date.now()
} = {}) {
  const validUrl = validateWebhookUrl(webhookUrl);
  const lastSent = new Map();

  async function notify(key, {severity = 'warning', title = '', detail = ''} = {}) {
    if (!validUrl || typeof fetchImpl !== 'function' || !key) return {sent: false, reason: 'disabled'};
    const current = now();
    const prev = lastSent.get(key) || 0;
    if (current - prev < cooldownMs) return {sent: false, reason: 'cooldown'};
    lastSent.set(key, current);
    if (lastSent.size > 200) {
      const oldest = lastSent.keys().next().value;
      if (oldest) lastSent.delete(oldest);
    }
    const payload = {
      service: 'airports-observatory',
      key: String(key).slice(0, 100),
      severity: ['info', 'warning', 'critical'].includes(severity) ? severity : 'warning',
      title: sanitizeAlertText(title),
      detail: sanitizeAlertText(detail),
      timestamp: new Date(current).toISOString()
    };
    try {
      const res = await fetchImpl(validUrl, {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify(payload),
        signal: globalThis.AbortSignal?.timeout?.(timeoutMs)
      });
      return {sent: Boolean(res?.ok), status: res?.status ?? null};
    } catch {
      return {sent: false, reason: 'network_error'};
    }
  }

  return {enabled: Boolean(validUrl), notify};
}

module.exports = {createOpsAlerter, validateWebhookUrl, sanitizeAlertText};
