'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {createStore} = require('../deploy-service/store.cjs');
const {createServer} = require('../deploy-service/server.cjs');
const {createOpsAlerter, validateWebhookUrl, sanitizeAlertText} = require('../deploy-service/ops-alerts.cjs');

test('ops-alerts validates HTTPS-only URLs, redacts secrets, deduplicates within cooldown, and handles failures safely', async () => {
  assert.equal(validateWebhookUrl('http://insecure.example/hook'), null);
  assert.equal(validateWebhookUrl('https://user:pass@hook.example/path'), null);
  assert.equal(validateWebhookUrl('https://hooks.example.com/notify'), 'https://hooks.example.com/notify');

  assert.equal(
    sanitizeAlertText('email user@example.com token=secret123'),
    'email [redacted-email] token=[redacted]'
  );

  let now = 100000;
  const sentBodies = [];
  const alerter = createOpsAlerter({
    webhookUrl: 'https://hooks.example.com/notify',
    cooldownMs: 60000,
    now: () => now,
    fetchImpl: async (url, init) => {
      sentBodies.push({url, body: JSON.parse(init.body)});
      return {ok: true, status: 200};
    }
  });
  assert.equal(alerter.enabled, true);

  const first = await alerter.notify('pub_fail', {severity: 'critical', title: 'Fail', detail: 'token=abc'});
  assert.equal(first.sent, true);
  assert.equal(sentBodies.length, 1);
  assert.equal(sentBodies[0].body.detail, 'token=[redacted]');

  // Within cooldown -> suppressed
  now += 10000;
  const second = await alerter.notify('pub_fail', {severity: 'critical', title: 'Fail'});
  assert.equal(second.sent, false);
  assert.equal(second.reason, 'cooldown');
  assert.equal(sentBodies.length, 1);

  // After cooldown -> sent again
  now += 60000;
  const third = await alerter.notify('pub_fail', {severity: 'critical', title: 'Fail again'});
  assert.equal(third.sent, true);
  assert.equal(sentBodies.length, 2);

  // Network error swallowed safely
  const failingAlerter = createOpsAlerter({
    webhookUrl: 'https://hooks.example.com/notify',
    fetchImpl: async () => { throw new Error('ECONNREFUSED'); }
  });
  const res = await failingAlerter.notify('net_err', {title: 'Down'});
  assert.equal(res.sent, false);
  assert.equal(res.reason, 'network_error');
});

test('publication alerts reach only an isolated HTTPS fixture, including failure and cooldown branches', {timeout: 30000}, async t => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const https = require('node:https');
  const {spawnSync, execFile} = require('node:child_process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'publication-alert-fixture-'));
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  const key = path.join(dir, 'key.pem'), cert = path.join(dir, 'cert.pem'), config = path.join(dir, 'webhook-url');
  const opensslConf = path.join(dir, 'openssl.cnf');
  fs.writeFileSync(opensslConf, '[req]\ndistinguished_name=dn\n[dn]\n');
  const generated = spawnSync('openssl', ['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-config',opensslConf,'-subj','/CN=localhost',
    '-addext','subjectAltName=IP:127.0.0.1','-keyout',key,'-out',cert], {encoding:'utf8',timeout:10000});
  if (generated.error?.code === 'ENOENT') return t.skip('OpenSSL unavailable for isolated HTTPS fixture');
  assert.equal(generated.status, 0, generated.stderr);
  const received = [];
  const fixture = https.createServer({key:fs.readFileSync(key),cert:fs.readFileSync(cert)}, async (req,res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    received.push({path:req.url,method:req.method,authorization:req.headers.authorization,body:JSON.parse(Buffer.concat(chunks))});
    if (req.url === '/redirect') return res.writeHead(307, {location:'/must-not-follow'}).end();
    if (req.url === '/timeout') return;
    res.writeHead(204).end();
  });
  await new Promise(resolve => fixture.listen(0,'127.0.0.1',resolve));
  t.after(() => new Promise(resolve => {fixture.closeAllConnections();fixture.close(resolve);}));
  const base = 'https://127.0.0.1:' + fixture.address().port;
  fs.writeFileSync(config, base + '/alerts\n', {mode:0o600});
  async function exercise(dir, base, alertModule, apiModule) {
    const assert = require('node:assert/strict');
    const {configuredWebhook, createOpsAlerter} = require(alertModule);
    assert.equal(configuredWebhook(), base+'/alerts');
    assert.throws(() => configuredWebhook({OPS_ALERT_WEBHOOK_URL_FILE:'private-path', OPS_ALERT_WEBHOOK_URL:'conflicting'}), /choose_one/);
    assert.throws(() => configuredWebhook({OPS_ALERT_WEBHOOK_URL_FILE:'private-path'}, ()=>'http://127.0.0.1/'), /invalid_ops_alert_webhook_url/);
    assert.deepEqual(await createOpsAlerter({webhookUrl:''}).notify('disabled'), {sent:false,reason:'disabled'});
    assert.deepEqual(await createOpsAlerter({webhookUrl:base+'/redirect'}).notify('redirect'), {sent:false,status:307,reason:'receiver_rejected'});
    assert.deepEqual(await createOpsAlerter({webhookUrl:base+'/timeout',timeoutMs:200}).notify('timeout'), {sent:false,reason:'network_error'});
    const deliveries = [];
    const app = require(apiModule).createThreeServiceApi({filename:require('node:path').join(dir,'fixture.sqlite'),root:dir,
      adminToken:'test-alert-admin-123456789abcdef',internalToken:'test-alert-internal-abcdef987654321',
      opsAlertOptions:{fetchImpl:(...args)=>{const delivery=fetch(...args);deliveries.push(delivery);return delivery;}}});
    try {
      await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));
      const result=await app.publisher.tick();
      assert.equal(result.status,'failed');
      assert.equal(result.reason,'publication_sync_failed');
      await app.reconcilePublication(); // returned sync failure, suppressed by bootstrap cooldown
      app.publisher.tick=async()=>({status:'failed',reason:'publisher_heartbeat_failed',publicationResult:{status:'unchanged'}});
      await app.reconcilePublication();
      app.publisher.tick=async()=>{throw Error('do not send sensitive worker error');};
      await app.reconcilePublication();
      await app.reconcilePublication();
      await Promise.all(deliveries);
    } finally {await new Promise(resolve=>app.server.close(resolve));}
  }
  const env={...process.env,NODE_EXTRA_CA_CERTS:cert,OPS_ALERT_WEBHOOK_URL_FILE:config,OPS_ALERT_ALLOW_PRIVATE_WEBHOOK:'1'};
  delete env.OPS_ALERT_WEBHOOK_URL;
  await new Promise((resolve,reject)=>execFile(process.execPath,['-e',`(${exercise})(${[dir,base,require.resolve('../deploy-service/ops-alerts.cjs'),require.resolve('../deploy-service/three-service-api.cjs')].map(JSON.stringify).join(',')}).catch(error=>{console.error(error);process.exitCode=1;});`],
    {env,timeout:20000},(error,_stdout,stderr)=>error?reject(Error(stderr,{cause:error})):resolve()));
  assert.deepEqual(received.map(row=>row.path),['/redirect','/timeout','/alerts','/alerts','/alerts']);
  const alerts=received.filter(row=>row.path==='/alerts');
  assert.deepEqual(alerts.map(row=>row.body.key).sort(),['publication_sync_failed','publication_worker_unavailable','publisher_heartbeat_failed']);
  for(const {method,authorization,body} of alerts){
    assert.equal(method,'POST');assert.equal(authorization,undefined);assert.equal(body.detail,body.key);assert.equal(body.severity,'critical');
  }
});

test('POST /api/admin/review/batch approves multiple proposals with single publication sync and isolates stale conflicts', async (t) => {
  const store = createStore({filename: ':memory:'});
  t.after(() => store.close());
  store.seedSites([
    {id: 'A001', entryUrl: 'https://alpha.example', enabled: true},
    {id: 'A002', entryUrl: 'https://beta.example', enabled: true}
  ]);
  const ev1 = store.saveEvidence({siteId: 'A001', url: 'https://alpha.example/p', body: 'A1', kind: 'page', observedAt: '2026-11-20T00:00:00Z'});
  const ev2 = store.saveEvidence({siteId: 'A002', url: 'https://beta.example/p', body: 'A2', kind: 'page', observedAt: '2026-11-20T00:00:00Z'});
  const p1 = store.createProposal({siteId: 'A001', patch: {refund: {status: 'observed', summary: '3 天退款'}}, evidenceIds: [ev1.id], expectedRevision: 0});
  const p2 = store.createProposal({siteId: 'A002', patch: {refund: {status: 'observed', summary: '7 天退款'}}, evidenceIds: [ev2.id], expectedRevision: 0});

  let syncCalls = 0, failPublication = false;
  const server = createServer({
    store,
    adminToken: 'batch3-strong-admin-token-1234567890',
    syncPublication: async () => { syncCalls++; return failPublication ? {status: 'failed'} : {status: 'published', snapshotId: 'snap-batch'}; }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const headers = {Authorization: 'Bearer batch3-strong-admin-token-1234567890', 'Content-Type': 'application/json'};

  const res = await fetch(`${base}/api/admin/review/batch`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      approved: true,
      reviewer: 'ops-admin',
      items: [
        {id: p1.id, expectedRevision: 0},
        {id: p2.id, expectedRevision: 99} // stale revision -> should fail individually
      ]
    })
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.approvedCount, 1);
  assert.equal(body.failedCount, 1);
  assert.equal(body.results[0].ok, true);
  assert.equal(body.results[1].ok, false);
  assert.equal(syncCalls, 1);
  assert.equal(body.publication.status, 'published');
  assert.equal(body.rejectedCount, 0);
  const review=(approved,id,expectedRevision)=>fetch(`${base}/api/admin/review/batch`,{method:'POST',headers,body:JSON.stringify({approved,reviewer:'ops-admin',items:[{id,expectedRevision}]})}).then(res=>res.json());
  const rejected=await review(false,p2.id,0);
  assert.equal(rejected.successCount,1);
  assert.equal(rejected.rejectedCount,1);
  assert.equal(rejected.approvedCount,0);
  assert.equal(rejected.publication,null);
  assert.equal(syncCalls,1);
  failPublication=true;
  const p3=store.createProposal({siteId:'A002',patch:{refund:{status:'observed',summary:'Revised'}},evidenceIds:[ev2.id],expectedRevision:0});
  const saved=await review(true,p3.id,0);
  assert.equal(saved.approvedCount,1);
  assert.equal(saved.results[0].ok,true);
  assert.equal(saved.publication.status,'sync_failed');
  assert.equal(store.getProposal(p3.id).status,'approved');
});
