'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),http=require('node:http');
const {createServer}=require('../deploy-service/server.cjs'),{createStore}=require('../deploy-service/store.cjs'),{openMeasurementStore}=require('../deploy-service/measurement-store.cjs');
async function setup(t){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'measurement-api-fixture-')),store=createStore({filename:path.join(dir,'catalog-fixture.sqlite')}),measurements=openMeasurementStore({filename:path.join(dir,'measurement-fixture.sqlite')});store.seedSites([{id:'A001',enabled:false,initialDocument:{operatingHistory:{historyStatements:[{id:'h',summary:'historic evidence',testedAt:'2025-01-01',sourceIds:['source']}]}}}]);const server=createServer({store,measurementStore:measurements,adminToken:'fixture-admin',serviceProvider:()=>({})});await new Promise(r=>server.listen(0,'127.0.0.1',r));const base='http://127.0.0.1:'+server.address().port;t.after(async()=>{server.closeAllConnections();await new Promise(r=>server.close(r));measurements.close();store.close();fs.rmSync(dir,{recursive:true,force:true});});return{base,store,measurements,request:async(route,body,auth=true)=>{const r=await fetch(base+route,{method:body?'POST':'GET',headers:{...(auth?{Authorization:'Bearer fixture-admin'}:{}),...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});return{status:r.status,body:await r.json()};}};}
test('public module readiness has no fabricated measurement or composite score',async t=>{const x=await setup(t),r=await x.request('/api/measurement-status',null,false);assert.equal(r.status,200);assert.equal(r.body.modules.lineMeasurement.status,'NOT_CONFIGURED');assert.equal(r.body.independentMeasurementConfigured,false);assert.equal(r.body.combinedScore,null);assert.equal(r.body.automaticApproval,false);});
test('measurement admin endpoints require existing authentication',async t=>{const x=await setup(t);for(const route of ['/api/admin/measurements','/api/admin/measurements/observations','/api/admin/measurements/timeline?siteId=A001'])assert.equal((await x.request(route,null,false)).status,401);});
test('authenticated status and historical timeline are read-only',async t=>{const x=await setup(t),before=x.store.getSite('A001');assert.equal((await x.request('/api/admin/measurements')).body.rawObservationCount,0);const r=await x.request('/api/admin/measurements/timeline?siteId=A001');assert.equal(r.status,200);assert.ok(Array.isArray(r.body.datedEntries));assert.deepEqual(x.store.getSite('A001'),before);});
test('production API rejects fixture/unknown fields/secrets and keeps control actor explicit',async t=>{const x=await setup(t);assert.equal((await x.request('/api/admin/measurements/control',{enabled:true})).status,400);assert.equal((await x.request('/api/admin/measurements/profile',{actor:'test',profile:{id:'fixture',siteId:'A001',kind:'bandwidth',synthetic:true}})).status,409);assert.equal((await x.request('/api/admin/measurements/profile',{actor:'test',profile:{id:'bad',siteId:'A001',kind:'bandwidth',password:'never-show-this'}})).status,409);assert.equal((await x.request('/api/admin/measurements')).body.configuredProfiles,0);assert.equal(x.store.listProposals().length,0);});
test('safe incomplete profile remains unconfigured, explicit enqueue is not execution',async t=>{const x=await setup(t);const created=await x.request('/api/admin/measurements/profile',{actor:'test',profile:{id:'line',siteId:'A001',kind:'bandwidth',enabled:false}});assert.equal(created.status,200);const enqueue=await x.request('/api/admin/measurements/request-run',{actor:'test',profileId:'line'});assert.equal(enqueue.body.status,'due_not_yet_executed');assert.equal((await x.request('/api/admin/measurements')).body.realMeasurementStatus,'ROUTE_CONFIGURATION_INCOMPLETE');assert.equal((await x.request('/api/admin/measurements/observations?profileId=line')).body.items.length,0);assert.equal((await x.request('/api/admin/measurements/propose',{actor:'test',profileId:'line'})).body.status,'refused');assert.equal(x.store.listProposals().length,0);});

test('legacy API cannot authorize the three-service collector',async t=>{
 const {request}=await setup(t);
 const result=await request('/api/admin/measurements/executor-handoff',{actor:'fixture-operator',expectedOwner:'legacy',previousExecutorStopped:true});
 assert.deepEqual(result,{status:409,body:{error:'measurement_collector_handoff_unavailable'}});
});

test('three-service collector runs only after an authenticated, paused and drained handoff',async t=>{
 const {createThreeServiceApi}=require('../deploy-service/three-service-api.cjs');
 const {openHttpMeasurementStore}=require('../deploy-service/measurement-worker-http.cjs');
 const {createMeasurementWorker}=require('../deploy-service/measurement-worker.cjs');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'measurement-handoff-fixture-'));
 const filename=path.join(dir,'fixture.sqlite');
 const adminToken='measurement-handoff-admin-fixture-strong-key';
 const internalToken='measurement-handoff-worker-fixture-strong-key';
 const previous=openMeasurementStore({filename,executorId:'docker-local'});
 let app;
 t.after(async()=>{
  if(app){app.server.closeAllConnections();await new Promise((resolve,reject)=>app.server.close(error=>error?reject(error):resolve()));}
  previous.close();
  fs.rmSync(dir,{recursive:true,force:true});
 });
 previous.setExecutor({owner:'docker-local',enabled:true});
 const profile={siteId:'A001',kind:'stability',synthetic:true,enabled:true};
 previous.configure({...profile,id:'previous-fixture'});
 previous.configure({...profile,id:'collector-fixture'});
 assert.equal(previous.enabled(),false);
 app=createThreeServiceApi({filename,adminToken,internalToken});
 await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));
 const baseUrl='http://127.0.0.1:'+app.server.address().port;
 const collectorStore=openHttpMeasurementStore({baseUrl,token:internalToken,outboxDirectory:null});
 const prefix='/api/admin/measurements';
 async function request(pathname,body,token=adminToken){
  const response=await fetch(baseUrl+pathname,{method:body?'POST':'GET',headers:{...(token?{Authorization:'Bearer '+token}:{}),...(body?{'Content-Type':'application/json'}:{})},body:body?JSON.stringify(body):undefined});
  return {status:response.status,body:await response.json()};
 }
 const route=prefix+'/executor-handoff';
 const handoff={actor:'fixture-operator',expectedOwner:'docker-local',previousExecutorStopped:true};
 const control=enabled=>request(prefix+'/control',{actor:handoff.actor,enabled});
 const conflict=error=>({status:409,body:{error}});
 assert.equal((await request(route,handoff,null)).status,401);
 assert.equal((await request(route,handoff,internalToken)).status,401);
 assert.equal((await request('/internal/measurement-worker',{method:'handoffToCollector',args:[handoff]},internalToken)).status,409);
 assert.equal((await request(route,{...handoff,actor:''})).status,400);
 assert.equal((await request(route,{...handoff,previousExecutorStopped:false})).status,400);
 assert.equal((await request(route,{...handoff,enabled:true})).status,400);
 assert.deepEqual(await control(true),conflict('measurement_collector_handoff_required'));
 assert.equal(previous.enabled(),false);
 assert.equal(await collectorStore.canExecute(),false);

 previous.setEnabled(true);
 const active=previous.claim({id:'previous-fixture'});
 assert.ok(active);
 assert.deepEqual(await request(route,handoff),conflict('measurement_sampling_must_be_paused'));
 assert.equal((await control(false)).body.enabled,false);
 assert.deepEqual(await request(route,handoff),conflict('measurement_executor_has_active_leases'));
 assert.equal(previous.executionStatus().owner,'docker-local');
 previous.finish(active,{status:'ok',observedAt:new Date().toISOString()});
 assert.deepEqual(await request(route,{...handoff,expectedOwner:'legacy'}),conflict('measurement_executor_owner_changed'));
 assert.deepEqual(await request(route,handoff),{status:200,body:{owner:'collector',enabled:true,executorId:'collector',canExecute:false}});
 assert.deepEqual(await request(route,handoff),conflict('measurement_executor_owner_changed'));
 assert.equal((await request(prefix)).body.enabled,false);
 assert.equal(await collectorStore.canExecute(),false);
 assert.equal(await collectorStore.claim({id:'collector-fixture'}),null);

 const resumed=await control(true);
 assert.equal(resumed.status,200);
 assert.equal(resumed.body.execution.canExecute,true);
 assert.equal(previous.canExecute(),false);
 assert.equal(previous.claim({id:'collector-fixture'}),null);
 let samples=0;
 const worker=createMeasurementWorker({store:collectorStore,routeMeasure:async()=>{samples++;return {status:'ok',bytesRead:32};}});
 assert.equal((await worker.runOne({id:'collector-fixture'})).status,'ok');
 assert.equal(samples,1);
 assert.equal(app.measurements.observations('collector-fixture').length,1);
});
