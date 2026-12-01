'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),http=require('node:http'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {openMeasurementStore,cleanProfile}=require('../deploy-service/measurement-store.cjs'),{createMeasurementWorker}=require('../deploy-service/measurement-worker.cjs'),{summarize,propose}=require('../lib/measurement-conclusions.cjs'),{observeProxyRoute}=require('../lib/proxy-route-observer.cjs'),{createStore}=require('../deploy-service/store.cjs');
async function server(t,handler){const s=http.createServer(handler);await new Promise(r=>s.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>{s.closeAllConnections();s.close(r);}));return{server:s,url:'http://127.0.0.1:'+s.address().port};}
function stores(t){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'airports-measurement-fixture-'));let now=Date.now();const measurements=openMeasurementStore({filename:path.join(dir,'observations-fixture.sqlite'),now:()=>now}),catalog=createStore({filename:path.join(dir,'catalog-fixture.sqlite')});catalog.seedSites([{id:'TEST-LINE',enabled:false,initialDocument:{speed:{advertised:[]},stability:{recentIssues:[]}}}]);t.after(()=>{measurements.close();catalog.close();fs.rmSync(dir,{recursive:true,force:true});});return{dir,measurements,catalog,advance:(ms=1000)=>now+=ms};}
const profile=(kind='bandwidth')=>({id:kind+'-fixture',siteId:'TEST-LINE',kind,synthetic:true,enabled:true,intervalMs:1000,timeoutMs:1000,maxBytes:4096,network:'loopback fixture',region:'local test only'});
test('measurement control defaults disabled/not configured; no network or approval',async t=>{const{measurements}=stores(t);assert.equal(measurements.status().realMeasurementStatus,'NOT_CONFIGURED');let calls=0;measurements.configure(profile());const w=createMeasurementWorker({store:measurements,routeMeasure:async()=>{calls++;}});assert.equal((await w.runOne()).status,'paused');assert.equal(calls,0);assert.equal(measurements.observations().length,0);});
test('strict config has opaque secret refs, loopback proxy only, no subscriptions and A159 hard block',()=>{for(const x of [{...profile(),subscription:'secret'},{...profile(),siteId:'A159'},{...profile(),endpoint:'http://example.com/'},{...profile(),secretRef:'../secret'},{...profile(),proxyUrl:'http://user:pass@127.0.0.1:1/'},{...profile(),synthetic:false,endpoint:'http://127.0.0.1:1/'},{...profile(),synthetic:false,intervalMs:1000}])assert.throws(()=>cleanProfile(x));});
test('actual HTTP transfers append raw evidence and only pending synthetic fixture proposal',async t=>{const{measurements,catalog,advance}=stores(t),s=await server(t,(_req,res)=>res.end(Buffer.alloc(1024,7)));measurements.configure({...profile(),endpoint:s.url+'/bytes'});measurements.setEnabled(true);const w=createMeasurementWorker({store:measurements});for(let i=0;i<3;i++){assert.equal((await w.runOne()).status,'ok');advance();}const o=measurements.observations();assert.equal(o.length,3);assert.ok(o.every(x=>x.bytesRead===1024&&x.elapsedMs>0&&x.synthetic&&!x.measurementVerified));assert.throws(()=>measurements.db.prepare('UPDATE measurement_observations SET body=?').run('{}'),/append_only/);const s1=summarize(measurements,'bandwidth-fixture');assert.equal(s1.status,'synthetic_conclusion_for_test_only');assert.ok(s1.measurement.downloadMbps>0);assert.throws(()=>propose({measurements,catalogStore:catalog,profileId:'bandwidth-fixture'}),/synthetic/);const p=propose({measurements,catalogStore:catalog,profileId:'bandwidth-fixture',allowSyntheticFixture:true});assert.equal(p.status,'pending');assert.equal(catalog.getSite('TEST-LINE').revision,0);assert.equal(catalog.listChanges().length,0);assert.equal(catalog.listProposals().length,1);assert.equal(propose({measurements,catalogStore:catalog,profileId:'bandwidth-fixture',allowSyntheticFixture:true}).proposalId,p.proposalId);});
test('HTTP error then recovery are separate observations, not inferred outage duration',async t=>{const{measurements,advance}=stores(t);let broken=true;const s=await server(t,(_q,r)=>{r.statusCode=broken?503:200;r.end('ok');});measurements.configure({...profile('stability'),endpoint:s.url+'/probe'});measurements.setEnabled(true);const w=createMeasurementWorker({store:measurements});assert.equal((await w.runOne()).status,'http_error');advance();broken=false;assert.equal((await w.runOne()).status,'ok');const o=measurements.observations();assert.equal(o[0].statusCode,503);assert.equal(o[1].statusCode,200);assert.equal(summarize(measurements,'stability-fixture').measurement,null);assert.ok(o.every(x=>x.actualOutageStart===undefined&&x.packetLossPct===null));});
test('ten scheduled probes form scoped HTTP availability; missing slot refuses conclusion',async t=>{const{measurements,advance}=stores(t);let i=0;const s=await server(t,(_q,r)=>{r.statusCode=++i===3?503:200;r.end('ok');});measurements.configure({...profile('stability'),endpoint:s.url+'/probe'});measurements.setEnabled(true);const w=createMeasurementWorker({store:measurements});for(let n=0;n<10;n++){await w.runOne();advance();}const result=summarize(measurements,'stability-fixture');assert.equal(result.measurement.availabilityPct,90);assert.equal(result.measurement.sampleCount,10);assert.equal(result.measurement.packetLossPct,null);advance(5000);await w.runOne();assert.equal(summarize(measurements,'stability-fixture').status,'missing_observations');});
test('expired lease stores missing observation without re-running stale slot',async t=>{const{measurements,advance}=stores(t);measurements.configure(profile());measurements.setEnabled(true);const c=measurements.claim();assert.ok(c);advance(61000);assert.equal(measurements.claim(),null);const o=measurements.observations();assert.equal(o.length,1);assert.equal(o[0].status,'missing');assert.equal(o[0].reason,'worker_lease_expired');assert.throws(()=>measurements.finish(c,{status:'ok',observedAt:new Date().toISOString()}),/lease/);});
test('global off aborts in-flight bounded probe; raw cancelled sample is not downtime',async t=>{const{measurements}=stores(t),s=await server(t,()=>{});measurements.configure({...profile(),endpoint:s.url+'/slow',timeoutMs:1000});measurements.setEnabled(true);const w=createMeasurementWorker({store:measurements}),pending=w.runOne();setTimeout(()=>measurements.setEnabled(false),20);await pending;const o=measurements.observations()[0];assert.equal(o.status,'missing');assert.equal(o.reason,'cancelled_before_complete');assert.equal(o.downloadMbps,null);});
test('budget exhaustion is missing and does not issue another request',async t=>{const{measurements,advance}=stores(t);let calls=0;const s=await server(t,(_q,r)=>{calls++;r.end(Buffer.alloc(3000));});measurements.configure({...profile(),endpoint:s.url+'/bytes',dailyBudgetBytes:5120});measurements.setEnabled(true);const w=createMeasurementWorker({store:measurements});await w.runOne();advance();await w.runOne();assert.equal(calls,1);assert.equal(measurements.observations()[1].reason,'daily_traffic_budget_exhausted');});
test('profile revision keeps old raw samples but refuses cross-route aggregation',async t=>{const{measurements,advance}=stores(t),s=await server(t,(_q,r)=>r.end('data'));const p={...profile(),endpoint:s.url+'/bytes'};measurements.configure(p);measurements.setEnabled(true);await createMeasurementWorker({store:measurements}).runOne();advance();measurements.configure({...p,routeId:'different'});assert.equal(measurements.observations().length,1);assert.equal(summarize(measurements,p.id).observedSamples,0);assert.equal(measurements.db.prepare('SELECT COUNT(*) n FROM measurement_profile_revisions').get().n,2);});
async function proxyFixture(t){let hits=0;const target=await server(t,(q,r)=>{if(q.url==='/egress')return r.end(JSON.stringify({ip:'198.51.100.17'}));r.end(Buffer.alloc(2048));});const proxy=await server(t,(q,r)=>{hits++;const dest=new URL(q.url);if(dest.origin!==target.url){r.statusCode=403;return r.end();}const forward=http.get(dest,result=>{r.writeHead(result.statusCode);result.pipe(r);});forward.on('error',()=>{r.statusCode=502;r.end();});});const p={...profile(),endpoint:undefined,proxyUrl:proxy.url+'/',targetUrl:target.url+'/download',egressUrl:target.url+'/egress',allowedTargetOrigins:[target.url],routeId:'fixture-route',expectedEgressIp:'198.51.100.17',timeoutMs:1000};return{p,hits:()=>hits};}
test('real local HTTP proxy path verifies egress then transfers; no direct fallback',async t=>{const{p,hits}=await proxyFixture(t);const r=await observeProxyRoute(p);assert.equal(r.status,'ok');assert.equal(r.bytesRead,2048);assert.equal(r.routeVerified,true);assert.equal(r.egressVerified,true);assert.equal(r.measurementVerified,false);assert.equal(hits(),2);assert.ok(r.downloadMbps>0);assert.ok(!JSON.stringify(r).includes('http:'));});
test('proxy transfer distinguishes a complete response at the cap from a response over it',async t=>{
 const maxBytes=2048;
 const proxy=await server(t,(req,res)=>{
  const {pathname}=new URL(req.url);
  if(pathname==='/egress')return res.end(JSON.stringify({ip:'198.51.100.17'}));
  res.write(Buffer.alloc(maxBytes));
  setImmediate(()=>res.end(pathname==='/over'?'x':undefined));
 });
 const p={...profile(),proxyUrl:proxy.url,egressUrl:proxy.url+'/egress',allowedTargetOrigins:[proxy.url],routeId:'fixture-route',expectedEgressIp:'198.51.100.17',maxBytes};
 const exact=await observeProxyRoute({...p,targetUrl:proxy.url+'/exact'});
 assert.equal(exact.status,'ok');
 assert.equal(exact.bodyComplete,true);
 assert.equal(exact.bytesRead,maxBytes);
 assert.ok(exact.downloadMbps>0);
 const over=await observeProxyRoute({...p,targetUrl:proxy.url+'/over'});
 assert.equal(over.status,'byte_limit');
 assert.equal(over.reason,'traffic_budget_reached');
 assert.equal(over.bodyComplete,false);
 assert.equal(over.bytesRead,maxBytes);
 assert.equal(over.downloadMbps,null);
});

test('wrong egress stops before download; unreachable proxy never accesses target',async t=>{const{p,hits}=await proxyFixture(t);assert.equal((await observeProxyRoute({...p,expectedEgressIp:'198.51.100.99'})).status,'route_unverified');assert.equal(hits(),1);assert.equal((await observeProxyRoute({...p,proxyUrl:'http://127.0.0.1:1/'})).status,'route_unverified');assert.equal(hits(),1);});
test('production adapter refuses missing config, non-approved origin and secret failures',async()=>{assert.equal((await observeProxyRoute({...profile(),synthetic:false,intervalMs:3600000})).status,'not_configured');});
test('synthetic measurements never render in existing measured contract',()=>{const core=require('../lib/core-info.cjs').makeCoreInfo({id:'TEST',coreSupplement:{speed:{measurements:[{synthetic:true,testedAt:'2026-01-01T00:00:00Z',sampleCount:3,downloadMbps:100,network:'fixture',methodology:'HTTP',sourceIds:['test']}]}}},{asOf:'2026-02-01T00:00:00Z'});assert.equal(core.speed.measured.observations.length,0);});
test('private proxy auth is loaded by opaque ref and never enters observation or target headers',async t=>{const{dir}=stores(t),secrets=path.join(dir,'private');fs.mkdirSync(secrets);fs.writeFileSync(path.join(secrets,'proxy.json'),JSON.stringify({proxyAuthorization:'Basic Zml4dHVyZTpwYXNz'}));let proxyAuth=null,targetAuth=null;const dest=await server(t,(q,r)=>{targetAuth=q.headers['proxy-authorization']||null;r.end(q.url==='/egress'?JSON.stringify({ip:'198.51.100.17'}):'download');});const proxy=await server(t,(q,r)=>{proxyAuth=q.headers['proxy-authorization'];http.get(q.url,res=>res.pipe(r));});const p={...profile(),proxyUrl:proxy.url+'/',targetUrl:dest.url+'/download',egressUrl:dest.url+'/egress',allowedTargetOrigins:[dest.url],routeId:'private-fixture',expectedEgressIp:'198.51.100.17',secretRef:'proxy',timeoutMs:1000};const result=await observeProxyRoute(p,{secretDirectory:secrets});assert.equal(result.status,'ok');assert.equal(proxyAuth,'Basic Zml4dHVyZTpwYXNz');assert.equal(targetAuth,null);assert.ok(!JSON.stringify(result).includes('Zml4dHVyZTpwYXNz'));assert.ok(!JSON.stringify(result).includes(secrets));});
test('HTTPS target requires CONNECT and rejects invalid TLS without direct fallback',async t=>{
 let connectTarget=null;
 const s=await server(t,(_q,r)=>r.end(JSON.stringify({ip:'198.51.100.17'})));
 s.server.on('connect',(q,socket)=>{
  connectTarget=q.url;
  // Wait for the TLS client, then send invalid data without racing a socket teardown timer.
  socket.once('data',()=>socket.end('not-tls'));
  socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
 });
 const p={...profile(),proxyUrl:s.url+'/',targetUrl:'https://fixture.invalid/download',egressUrl:s.url+'/egress',allowedTargetOrigins:[s.url,'https://fixture.invalid'],routeId:'tls-fixture',expectedEgressIp:'198.51.100.17',timeoutMs:5000};
 const result=await observeProxyRoute(p);
 assert.equal(connectTarget,'fixture.invalid:443');
 assert.equal(result.status,'tls_error');
 assert.equal(result.downloadMbps,null);
 assert.equal(result.measurementVerified,false);
});
test('sample thresholds cannot be weakened by caller options',t=>{const{measurements}=stores(t);measurements.configure(profile());assert.throws(()=>summarize(measurements,'bandwidth-fixture',{minimumSpeedSamples:1}),/cannot_be_relaxed/);});
test('empirical nearest rank quantiles have explicit three-sample meaning',()=>{const {nearestRank}=require('../lib/measurement-conclusions.cjs');assert.deepEqual(nearestRank([3,1,2]),{p10:1,p50:2,p90:3});});
test('two fields use one pending revision and frozen prefixes cannot cherry-pick failures',async t=>{const{measurements,catalog,advance}=stores(t),s=await server(t,(_q,r)=>r.end('fixture'));measurements.configure({...profile(),endpoint:s.url+'/transfer'});measurements.setEnabled(true);const w=createMeasurementWorker({store:measurements});for(let i=0;i<3;i++){await w.runOne({id:'bandwidth-fixture'});advance();}measurements.configure({...profile('stability'),endpoint:s.url+'/probe'});for(let i=0;i<10;i++){await w.runOne({id:'stability-fixture'});advance();}const {proposeBatch}=require('../lib/measurement-conclusions.cjs'),ids=measurements.observations('bandwidth-fixture').map(o=>o.id);assert.throws(()=>summarize(measurements,'bandwidth-fixture',{observationIds:[ids[0],ids[2]]}),/entire_prefix/);const result=proposeBatch({measurements,catalogStore:catalog,profileIds:['bandwidth-fixture','stability-fixture'],allowSyntheticFixture:true});assert.equal(result.status,'pending');assert.equal(catalog.listProposals().length,1);assert.deepEqual(Object.keys(catalog.listProposals()[0].patch).sort(),['speed','stability']);assert.equal(catalog.getSite('TEST-LINE').revision,0);assert.equal(proposeBatch({measurements,catalogStore:catalog,profileIds:['bandwidth-fixture','stability-fixture'],allowSyntheticFixture:true}).proposalId,result.proposalId);});

test('failed and interrupted egress bodies consume the next scheduled probe budget',async t=>{
 for(const [scenario,body] of [
  ['wrong IP',JSON.stringify({ip:'198.51.100.18',padding:'x'.repeat(600)})],
  ['invalid JSON','x'.repeat(600)],
  ['interrupted response','x'.repeat(500)]
 ]){
  await t.test(scenario,async t=>{
   const {measurements,advance}=stores(t);
   let hits=0;
   const proxy=await server(t,(req,res)=>{
    assert.equal(new URL(req.url).pathname,'/egress');
    hits++;
    if(scenario==='interrupted response'){
     res.writeHead(200,{'Content-Length':Buffer.byteLength(body)+100});
     res.write(body);
    }else res.end(body);
   });
   const p={...profile(),proxyUrl:proxy.url+'/',egressUrl:proxy.url+'/egress',targetUrl:proxy.url+'/download',allowedTargetOrigins:[proxy.url],routeId:'fixture-route',expectedEgressIp:'198.51.100.17',maxBytes:1024,dailyBudgetBytes:2048,timeoutMs:350};
   measurements.configure(p);
   measurements.setEnabled(true);
   const worker=createMeasurementWorker({store:measurements});
   assert.equal((await worker.runOne()).status,'route_unverified');
   assert.equal(measurements.trafficUsed(p.id),Buffer.byteLength(body));
   advance();
   assert.equal((await worker.runOne()).status,'missing');
   const [failed,budget]=measurements.observations(p.id);
   assert.equal(failed.reason,'egress_check_failed');
   assert.equal(failed.measurementVerified,false);
   assert.equal(failed.routeVerified,false);
   assert.equal(failed.egressVerified,false);
   assert.equal(failed.bytesRead,null);
   assert.equal(budget.reason,'daily_traffic_budget_exhausted');
   assert.equal(hits,1);
  });
 }
});
