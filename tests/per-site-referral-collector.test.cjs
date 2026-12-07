'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { openControlStore } = require('../deploy-service/control-store.cjs');
const { loadCredential } = require('../deploy-service/standalone-collector.cjs');
const { createStore } = require('../deploy-service/store.cjs');
const { createControlPlane } = require('../deploy-service/control-plane.cjs');

test('control-store updateProfile accepts referral field, safe referralRoute, and useMasterAccountFallback', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-cfg-'));
  const dbPath = path.join(dir, 'test.sqlite');
  const store = createStore({ filename: dbPath });
  const control = openControlStore({ filename: dbPath, store });
  try {
    const base = {
      recordId: 'A901',
      name: 'Test Airport',
      entryUrl: 'https://panel.example.com/',
      allowedHosts: ['panel.example.com'],
      fields: ['pricing'],
      enabled: true,
    };
    store.seedSites([{ id: 'A901', ...base }]);
    control.initializeProfiles([base]);

    const updated = control.updateProfile('A901', {
      expectedRevision: 1,
      actor: 'test',
      config: {
        ...base,
        fields: ['pricing', 'referral'],
        referralRoute: '/#/invites',
        useMasterAccountFallback: true,
      },
    });
    assert.deepEqual(updated.config.fields, ['pricing', 'referral']);
    assert.equal(updated.config.referralRoute, '/#/invites');
    assert.equal(updated.config.useMasterAccountFallback, true);

    assert.throws(() => control.updateProfile('A901', {
      expectedRevision: updated.revision,
      actor: 'test',
      config: { ...updated.config, referralRoute: '/withdraw' },
    }), /Invalid referralRoute/);

    assert.throws(() => control.updateProfile('A901', {
      expectedRevision: updated.revision,
      actor: 'test',
      config: { ...updated.config, useMasterAccountFallback: 'yes' },
    }), /Invalid useMasterAccountFallback/);
  } finally {
    control.close();
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('loadCredential falls back to vault.master only when useMasterAccountFallback is enabled', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cred-fallback-'));
  const credFile = path.join(dir, 'creds.json');
  fs.writeFileSync(credFile, JSON.stringify({
    master: { email: 'owner@example.com', password: 'master-pass-value' },
    accounts: [
      { name: 'RejectedSite', url: 'https://rejected.example.com/', email: 'owner@example.com', password: 'bad', pw_status: '密码错误' },
    ],
  }));

  try {
    const baseCfg = { recordId: 'A901', entryUrl: 'https://fresh.example.com/' };
    assert.equal(loadCredential(baseCfg, { credentialsFile: credFile }), null);

    const withFallback = loadCredential({ ...baseCfg, useMasterAccountFallback: true }, { credentialsFile: credFile });
    assert.deepEqual(withFallback, {
      origin: 'https://fresh.example.com',
      email: 'owner@example.com',
      password: 'master-pass-value',
    });

    // Must not override a site whose account match was explicitly rejected
    const rejectedCfg = { recordId: 'A902', entryUrl: 'https://rejected.example.com/', useMasterAccountFallback: true };
    assert.equal(loadCredential(rejectedCfg, { credentialsFile: credFile }), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('control-plane auto-admits verified same-origin referral from authorized_account_page capture', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-ref-'));
  const dbPath = path.join(dir, 'test.sqlite');
  const store = createStore({ filename: dbPath });
  const control = openControlStore({ filename: dbPath, store });
  const plane = createControlPlane({ store, control });

  try {
    const cfg = {
      recordId: 'A903',
      name: 'Demo Airport',
      entryUrl: 'https://demo.example.com/',
      allowedHosts: ['demo.example.com'],
      fields: ['pricing', 'referral'],
      referralRoute: '/#/invites',
      enabled: true,
    };
    store.seedSites([{ id: 'A903', ...cfg }]);
    control.initializeProfiles([cfg]);
    control.setControl({ engineEnabled: true, executionMode: 'standalone', actor: 'test' });
    control.enqueue({ siteId: 'A903', purpose: 'managed_collection', actor: 'test' });
    const lease = control.claimBridge({ worker: 'standalone_worker', siteId: 'A903', executionMode: 'standalone' });
    assert.ok(lease?.jobId && lease?.token);

    const refUrl = 'https://demo.example.com/#/register?code=MYCODE99';
    const result = plane.receive({
      jobId: lease.jobId,
      token: lease.token,
      observationBasis: 'standalone_browser',
      capabilities: { login: { status: 'session_observed' } },
      captures: [{
        url: 'https://demo.example.com/#/invites',
        body: `我的邀请\n邀请链接：${refUrl}\n退出登录`,
        observedAt: '2026-12-07T12:00:00Z',
        kind: 'authorized_account_page',
      }],
    });

    assert.equal(result.run.capabilities.referral.status, 'observed');
    const refs = store.listReferrals();
    assert.equal(refs.length, 1);
    assert.equal(refs[0].siteId, 'A903');
    assert.equal(refs[0].url, refUrl);
    assert.equal(refs[0].status, 'verified_user_referral');
  } finally {
    control.close();
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
