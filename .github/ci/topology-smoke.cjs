'use strict';
// Build/select local images before invoking this smoke. It never pulls, publishes
// a port, mounts real credentials/state, or grants runtime network egress.
const assert = require('node:assert/strict');
const {spawnSync} = require('node:child_process');
const {randomBytes} = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const [runtimeImage, collectorImage] = process.argv.slice(2);
assert(runtimeImage && collectorImage, 'Usage: node .github/ci/topology-smoke.cjs <local-runtime-image> <local-collector-image>');
const project = 'airport-ci-' + randomBytes(8).toString('hex');
const fixtures = fs.mkdtempSync(path.join(os.tmpdir(), project + '-'));
const root = path.resolve(__dirname, '../..');
const composeFiles = ['compose.three-services.yaml', 'compose.public-gateway.yaml']
  .map(file => path.join(root, 'deploy-service', file));

// This is executed *inside* Web's container. Fake DNS names are only Host
// headers; the request socket always stays on loopback.
async function verifyGateway() {
  const assert = require('node:assert/strict');
  const http = require('node:http');
  const fs = require('node:fs');
  const publicHost = process.env.PUBLIC_WEB_HOSTS;
  const adminHost = process.env.ADMIN_HOST;
  const apiHost = process.env.PUBLIC_API_HOST;
  const token = fs.readFileSync(process.env.ADMIN_TOKEN_FILE, 'utf8').trim();
  const request = (pathname, status, headers = {}, method = 'GET') => new Promise((resolve, reject) => {
    const req = http.request({hostname: '127.0.0.1', port: process.env.PORT, path: pathname, headers, method}, async res => {
      try {
        let body = '';
        res.setEncoding('utf8');
        for await (const chunk of res) body += chunk;
        assert.equal(res.statusCode, status, `${headers.host ?? 'loopback'} ${pathname}`);
        resolve({body, headers: res.headers});
      } catch (err) { reject(err); }
    });
    req.setTimeout(5000, () => req.destroy(new Error(`Timed out: ${pathname}`)));
    req.on('error', reject);
    req.end();
  });
  await request('/health', 200);
  await request('/ready', 200);
  const publicPage = await request('/', 200, {host: publicHost});
  assert.match(publicPage.body, /<script[^>]+src="[^\"]*index\.js"/);
  const catalogPath = '/api/catalog?scope=all&view=card&page=1&limit=1';
  const {items} = JSON.parse((await request(catalogPath, 200, {host: publicHost})).body);
  assert.equal(items.length, 1);
  assert.match(items[0].id, /^A\d{3}$/);
  await request('/api/airports/' + items[0].id, 200, {host: publicHost});
  const apiCatalog = await request(catalogPath, 200, {host: apiHost, origin: `https://${publicHost}`});
  assert.equal(apiCatalog.headers['access-control-allow-origin'], `https://${publicHost}`);
  await request(catalogPath, 405, {host: apiHost}, 'POST');
  await request('/api/admin/status', 404, {host: publicHost});
  await request('/api/admin/status', 404, {host: apiHost});
  await request('/api/admin/status', 401, {host: adminHost});
  await request('/api/admin/status?view=runtime', 200, {host: adminHost, authorization: 'Bearer ' + token});
  await request('/internal/measurement-worker', 404, {host: adminHost, authorization: 'Bearer ' + token});
}

let startAttempted = false;
let compose;
try {
  const write = (name, content, mode = 0o444) => {
    const filename = path.join(fixtures, name);
    fs.writeFileSync(filename, content, {mode});
    return filename;
  };
  const tokenFile = name => write(name, randomBytes(32).toString('base64url') + '\n');
  const measurementAuth = path.join(fixtures, 'measurement-auth');
  fs.mkdirSync(measurementAuth, {mode: 0o755});
  const env = {
    ...process.env,
    AIRPORTS_IMAGE: runtimeImage,
    AIRPORTS_STARTUP_MODE: 'local-seed',
    AIRPORTS_CI_RUNTIME_IMAGE: runtimeImage,
    AIRPORTS_CI_COLLECTOR_IMAGE: collectorImage,
    ADMIN_TOKEN_FILE: tokenFile('admin-token'),
    INTERNAL_TOKEN_FILE: tokenFile('internal-token'),
    PROXY_TOKEN_FILE: tokenFile('proxy-token'),
    WEBSITE_CREDENTIALS_FILE: write('website-credentials.json', '{}\n'),
    MEASUREMENT_AUTH_DIR: measurementAuth,
    MEASUREMENT_PROXY_CONFIG: write('proxy.json', '{}\n'),
    // Deliberately unavailable to measurement execution. Web collection stays paused.
    MIHOMO_BINARY_FILE: write('unconfigured-proxy', '#!/bin/sh\nexit 1\n', 0o555),
    MEASUREMENT_PROXY_PORT: '7890',
    PUBLIC_API_HOST: 'api.example.invalid',
    PUBLIC_WEB_HOSTS: 'public.example.invalid',
    ADMIN_HOST: 'admin.example.invalid',
    FRONTEND_ORIGIN: 'https://public.example.invalid',
  };
  const override = write('ci.override.yaml', `services:
  api:
    image: \${AIRPORTS_CI_RUNTIME_IMAGE}
    environment:
      AIRPORTS_STARTUP_MODE: local-seed
  collector:
    image: \${AIRPORTS_CI_COLLECTOR_IMAGE}
  web:
    image: \${AIRPORTS_CI_RUNTIME_IMAGE}
    ports: !reset []
networks:
  egress: {internal: true}
  ingress: {internal: true}
`);
  const args = ['compose', '--project-name', project, '--env-file', write('empty.env', ''),
    ...[...composeFiles, override].flatMap(file => ['-f', file])];
  compose = (command, {capture = false, input, timeout = 45000} = {}) => {
    const result = spawnSync('docker', [...args, ...command], {
      cwd: root, env, input, encoding: 'utf8', windowsHide: true, timeout,
      stdio: [input ? 'pipe' : 'ignore', capture ? 'pipe' : 'inherit', 'inherit'],
    });
    if (result.error) throw result.error;
    assert.equal(result.status, 0, `docker compose ${command.join(' ')} failed`);
    return result.stdout;
  };
  const config = JSON.parse(compose(['config', '--format', 'json'], {capture: true}));
  assert.deepEqual(Object.keys(config.services).sort(), ['api', 'collector', 'web']);
  for (const network of Object.values(config.networks)) {
    assert(network.internal && !network.external && network.name.startsWith(project), 'Expected an isolated CI network');
  }
  for (const volume of Object.values(config.volumes)) {
    assert(!volume.external && volume.name.startsWith(project), 'Expected a disposable CI volume');
  }
  for (const service of Object.values(config.services)) {
    assert.equal(service.pull_policy, 'never');
    assert(service.healthcheck?.test?.length && !service.healthcheck.disable && service.healthcheck.test[0] !== 'NONE',
      'Every role needs a real Compose healthcheck');
    assert(!service.ports?.length && !service.network_mode && !service.privileged, 'Expected an isolated service');
    for (const mount of service.volumes ?? []) {
      if (mount.type === 'volume') assert(Object.hasOwn(config.volumes, mount.source));
      else {
        const relative = path.relative(fixtures, mount.source);
        assert(mount.type === 'bind' && mount.read_only && relative && !relative.startsWith('..') && !path.isAbsolute(relative),
          'Only synthetic, read-only bind mounts are allowed');
      }
    }
  }
  startAttempted = true;
  compose(['up', '-d', '--no-build', '--pull', 'never', '--wait', '--wait-timeout', '180'], {timeout: 200000});
  const collector = JSON.parse(compose(['exec', '-T', 'collector', 'node', 'deploy-service/three-services/collector-healthcheck.cjs'], {capture: true}));
  assert.deepEqual(collector, {ready: true, activated: false, heartbeat: 'paused', browser: 'ready'});
  compose(['exec', '-T', 'web', 'node', '-'], {input:
    `(${verifyGateway})().catch(error => { console.error(error); process.exitCode = 1; });`});
  console.log('All three image roles are healthy; public, read-only API, and authenticated admin gateway checks passed.');
} catch (err) {
  if (startAttempted) {
    try { compose(['logs', '--no-color', '--tail', '80']); } catch {}
  }
  throw err;
} finally {
  try {
    if (startAttempted) compose(['down', '--volumes', '--remove-orphans', '--timeout', '5']);
  } finally {
    fs.rmSync(fixtures, {recursive: true, force: true});
  }
}
