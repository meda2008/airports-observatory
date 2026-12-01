'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const root = path.resolve(__dirname, '..');
test('replacement compose has exactly three isolated roles and a single business volume', () => {
  const compose = fs.readFileSync(path.join(root,'deploy-service/compose.three-services.yaml'),'utf8');
  const services = compose.split('services:\n')[1].split('\nvolumes:')[0];
  assert.deepEqual([...services.matchAll(/^  ([\w-]+):$/gm)].map(match => match[1]), ['api','collector','web']);
  const api = services.split('  api:')[1].split('\n  collector:')[0];
  const collector = services.split('  collector:')[1].split('\n  web:')[0];
  const web = services.split('  web:')[1];
  assert.match(api,/STORE_FILE: \/data\/airports\.sqlite/);
  assert.match(api,/MEASUREMENT_STORE_FILE: \/data\/airports\.sqlite/);
  assert.match(api,/- airports-data:\/data/);
  assert.match(api,/user: "1000:1000"/);
  assert.match(api,/SINGLE_DATABASE: "true"/);
  assert.match(api,/networks: \[backend\]/);
  assert.match(collector,/networks: \[backend, egress\]/);
  assert.match(web,/networks: \[backend, ingress\]/);
  const networks=compose.split('\nnetworks:\n')[1];
  assert.match(networks,/  backend:\n    internal: true/);
  assert.match(networks,/  ingress:\s*$/);
  assert.doesNotMatch(networks.split('  ingress:')[1],/internal: true/);
  assert.doesNotMatch(collector+web,/airports-data|sqlite|docker\.sock|network_mode/);
  assert.equal((services.match(/ports:/g)||[]).length,1);
  assert.match(web,/127\.0\.0\.1:\$\{WEB_PORT:-8081\}:8080/);
  assert.match(web,/PROXY_TOKEN_FILE: \/run\/secrets\/proxy-token/);
  assert.doesNotMatch(web,/ADMIN_TOKEN|INTERNAL_TOKEN|OPS_ALERT|env_file/);
  assert.match(collector,/- collector-state:\/collector-state/);
  assert.match(compose,/\nvolumes:\n  airports-data:\n  collector-state:\nnetworks:/);
  assert.equal((services.match(/pull_policy: never/g)||[]).length,3);
  assert.match(collector,/COLLECTOR_OUTBOX_DIR: \/collector-state\/outbox/);
  assert.doesNotMatch(collector,/COLLECTION_ENABLED:|MEASUREMENT_ENABLED:/);
  const mounts=[...services.matchAll(/      - type: bind\n([\s\S]*?)(?=      - type: bind|    depends_on:|    networks:)/g)];
  assert.equal(mounts.length,9);
  for(const mount of mounts){assert.match(mount[1],/read_only: true/);assert.match(mount[1],/create_host_path: false/);}
  assert.match(fs.readFileSync(path.join(root,'deploy-service/Dockerfile'),'utf8'),/COPY deploy-service\/three-services \/app\/deploy-service\/three-services/);
});

test('production locks restore mode and alerts require an explicit API-only egress overlay', () => {
  const read = file => fs.readFileSync(path.join(root, 'deploy-service', file), 'utf8');
  const base = read('compose.three-services.yaml');
  const gateway = read('compose.public-gateway.yaml');
  const alerts = read('compose.ops-alerts.yaml');
  assert.match(base,/AIRPORTS_STARTUP_MODE: \$\{AIRPORTS_STARTUP_MODE:-restore\}/);
  assert.match(gateway,/AIRPORTS_STARTUP_MODE: restore/);
  assert.doesNotMatch(base+gateway,/OPS_ALERT_WEBHOOK|ops-alert-egress/);
  assert.match(alerts,/services:\n  api:\n[\s\S]*OPS_ALERT_WEBHOOK_URL_FILE: \/run\/secrets\/ops-alert-webhook-url/);
  assert.doesNotMatch(alerts,/^  (?:collector|web):|ports:/m);
  assert.match(alerts,/source: \$\{OPS_ALERT_WEBHOOK_URL_FILE:\?/);
  assert.match(alerts,/read_only: true\n        bind: \{create_host_path: false\}/);
  assert.match(alerts,/ops-alert-egress:\n    external: true\n    name: \$\{OPS_ALERT_EGRESS_NETWORK:\?/);
});

test('both images carry runtime browser helpers but not the checkout-only workflow or a fallback bundle', () => {
  const read = file => fs.readFileSync(path.join(root, file), 'utf8');
  const copies = read('deploy-service/Dockerfile').split(/\r?\n/).filter(line => line.startsWith('COPY '));
  const helpers = ['challenge', 'knowledge-browser', 'native-read-link', 'passive-access-wait', 'verification-actions', 'visible-document'].map(name => `collection/${name}.mjs`);
  for (const helper of helpers) assert.equal(copies.filter(line => line.split(' ').includes(helper)).length, 2, helper);
  assert.equal(copies.filter(line => line.startsWith('COPY deploy-service/seed/manifest.json ')).length, 2);
  assert(!copies.some(line => /collection\/\*\.mjs|workflow\.mjs|catalog-bundle\.json\.gz|^COPY deploy-service\/seed /.test(line)));
  for (const file of ['.dockerignore', 'deploy-service/Dockerfile.dockerignore']) {
    const rules = read(file).split(/\r?\n/);
    for (const helper of helpers) assert(rules.includes('!' + helper), helper);
    for (const glob of ['!collection/*.mjs', '!collection/workflow.mjs', '!deploy-service/seed/**', '!deploy-service/seed/catalog-bundle.json.gz']) assert(!rules.includes(glob), glob);
  }
});

// The caller builds a local image. The test never pulls, publishes ports,
// mounts host files, starts a collector loop, or accesses external sites.
test('optional image smoke checks entrypoints and legacy receipt storage without network or host state', {skip: !process.env.D04_TEST_IMAGE}, () => {
  async function verify() {
    const assert = require('node:assert/strict');
    const fs = require('node:fs');
    const {randomBytes} = require('node:crypto');
    const {spawn, spawnSync} = require('node:child_process');
    const {setTimeout: sleep} = require('node:timers/promises');
    for (const excluded of ['/app/collection/workflow.mjs', '/app/deploy-service/seed/catalog-bundle.json.gz', '/app/work']) {
      assert.equal(fs.existsSync(excluded), false, excluded);
    }
    for (const helper of ['challenge', 'knowledge-browser', 'native-read-link', 'passive-access-wait', 'verification-actions', 'visible-document']) {
      await import(`file:///app/collection/${helper}.mjs`);
    }
    assert.throws(() => fs.accessSync('/app', fs.constants.W_OK));
    const tokenFiles = {ADMIN_TOKEN_FILE: '/data/admin-token', INTERNAL_TOKEN_FILE: '/data/internal-token'};
    for (const tokenFile of Object.values(tokenFiles)) fs.writeFileSync(tokenFile, randomBytes(32).toString('base64url'), {mode: 0o600});
    const apiOrigin = 'http://127.0.0.1:18080';
    const webOrigin = 'http://127.0.0.1:18081';
    const env = {...process.env, HOST: '127.0.0.1'};
    const start = (entry, config) => spawn(process.execPath, [entry], {env: {...env, ...config}, stdio: 'inherit'});
    async function waitFor(url, child) {
      const deadline = Date.now() + 50000;
      while (Date.now() < deadline) {
        assert.equal(child.exitCode, null, `${url} exited ${child.exitCode}`);
        assert.equal(child.signalCode, null, `${url} received ${child.signalCode}`);
        const response = await fetch(url, {signal: AbortSignal.timeout(1000)}).catch(() => null);
        await response?.body?.cancel();
        if (response?.ok) return;
        await sleep(250);
      }
      assert.fail(`Timed out waiting for ${url}`);
    }
    const api = start('deploy-service/three-service-api.cjs', {...tokenFiles, PORT: '18080', STORE_FILE: '/data/new-api.sqlite', AIRPORTS_STARTUP_MODE: 'local-seed'});
    let web;
    try {
      await waitFor(apiOrigin + '/ready', api);
      web = start('deploy-service/three-services/web.cjs', {PORT: '18081', API_ORIGIN: apiOrigin});
      await waitFor(webOrigin + '/health', web);
      assert.equal((await fetch(webOrigin + '/')).status, 200);
      const catalog = await fetch(webOrigin + '/api/catalog?scope=all&view=card&page=1&limit=1');
      assert.equal(catalog.status, 200);
      const {items} = await catalog.json();
      assert.equal(items.length, 1);
      assert.equal((await fetch(webOrigin + '/api/airports/' + items[0].id)).status, 200);
      assert.equal((await fetch(webOrigin + '/api/changes?page=1&limit=50')).status, 200);
      assert.equal((await fetch(webOrigin + '/internal/measurement-worker')).status, 404);
    } finally {
      web?.kill();
      api.kill();
    }
    const output = '/data/standalone-receipts';
    const legacy = spawnSync(process.execPath, ['deploy-service/standalone-worker.cjs', '--once'], {
      env: {...env, STORE_FILE: '/data/new-legacy.sqlite', STANDALONE_OUTPUT_DIR: output}, encoding: 'utf8', timeout: 20000
    });
    assert.equal(legacy.status, 0, legacy.stderr);
    fs.writeFileSync(output + '/synthetic-receipt.json', '{}', {flag: 'wx'});
    assert.equal(fs.readFileSync(output + '/synthetic-receipt.json', 'utf8'), '{}');
  }
  const result = spawnSync('docker', ['run', '-i', '--rm', '--pull=never', '--network=none', '--read-only',
    '--tmpfs', '/tmp:mode=1777', '--tmpfs', '/data:uid=1000,gid=1000,mode=0700', '--entrypoint', 'node', process.env.D04_TEST_IMAGE, '-'], {
    cwd: root, input: `(${verify})().catch(error => { console.error(error); process.exitCode = 1; });`, encoding: 'utf8', windowsHide: true, timeout: 130000
  });
  assert.equal(result.status, 0, result.error?.message || result.stdout + result.stderr);
});
