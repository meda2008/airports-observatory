'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const gmail = require('../deploy-service/gmail-readonly-code.cjs');

test('gmail-readonly-code exposes safe resolveConfiguredMailbox and hasSiteBinding helpers', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gmail-gen-'));
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  const file = path.join(dir, 'gmail-readonly.json');
  const mailbox = 'ops-collector@custom-domain.example';
  const origin = 'https://portal.example.org';
  fs.writeFileSync(
    file,
    JSON.stringify({
      mailbox,
      client_type: 'desktop_pkce',
      client_id: 'demo.apps.googleusercontent.com',
      refresh_token: 'synthetic-refresh',
      scopes: ['https://www.googleapis.com/auth/gmail.readonly'],
      services: {
        A041: {
          origin,
          allowedSenders: ['noreply@portal.example.org'],
          subjectIncludes: '登录验证码',
          codeDigits: 6,
          maxAgeSeconds: 300
        }
      }
    })
  );

  assert.equal(gmail.resolveConfiguredMailbox(file), mailbox);
  assert.equal(gmail.hasSiteBinding('A041', file), true);
  assert.equal(gmail.hasSiteBinding('A999', file), false);
});

test('referral collection is enabled on authenticated site-collectors and collect-referrals has no hardcoded 20261205 path', () => {
  const scDir = path.join(__dirname, '../collection/site-collectors');
  const files = fs.readdirSync(scDir).filter((f) => /^A\d{3}\.json$/.test(f));
  const withReferral = files.filter((f) => {
    const d = JSON.parse(fs.readFileSync(path.join(scDir, f), 'utf8'));
    return Array.isArray(d.fields) && d.fields.includes('referral');
  });
  assert.ok(withReferral.length >= 10, `expected >= 10 site-collectors with referral field, got ${withReferral.length}`);

  const scriptSrc = fs.readFileSync(path.join(__dirname, '../scripts/collect-referrals.cjs'), 'utf8');
  assert.doesNotMatch(scriptSrc, /20261205/);
  assert.match(scriptSrc, /gmail-readonly-code\.cjs/);
});

test('console UI includes non-secret auth status and human-verification checkpoint filter', () => {
  const html = fs.readFileSync(path.join(__dirname, '../deploy-service/public/console.html'), 'utf8');
  const js = fs.readFileSync(path.join(__dirname, '../deploy-service/public/console.js'), 'utf8');
  assert.match(html, /id="collector-auth-status"/);
  assert.match(html, /id="checkpoint-type-filter"/);
  assert.match(html, /需人工过检/);
  assert.match(js, /checkpointCategory/);
  assert.match(js, /authStatus/);
});
