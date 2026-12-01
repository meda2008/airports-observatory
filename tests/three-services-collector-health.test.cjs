'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{healthy,checkWebCollector,probeBrowser,collectorStatus}=require('../deploy-service/three-services/collector-healthcheck.cjs');
const defaults={probe:async()=>true,readFile:()=> 'x'.repeat(64),baseUrl:'http://api:8080'};
test('paused measurement controls are healthy without enabling any work',async()=>{
 assert(await healthy({...defaults,fetchImpl:async(url,o)=>{assert.equal(url.pathname,'/internal/measurement-worker');assert.equal(o.redirect,'error');assert.deepEqual(JSON.parse(o.body),{method:'enabled',args:[]});return{ok:true,json:async()=>({ok:true,value:false})};}}));
});
test('collector health fails closed on dead proxy, missing auth, unavailable or malformed API',async()=>{
 let calls=0;const fetchImpl=async()=>{calls++;return{ok:false};};
 assert.equal(await healthy({...defaults,probe:async()=>false,fetchImpl}),false);assert.equal(calls,0);
 assert.equal(await healthy({...defaults,readFile:()=>'',fetchImpl}),false);assert.equal(calls,0);
 assert.equal(await healthy({...defaults,fetchImpl}),false);
 assert.equal(await healthy({...defaults,fetchImpl:async()=>({ok:true,json:async()=>({ok:true,value:'false'})})}),false);
 assert.equal(await healthy({...defaults,fetchImpl:async()=>{throw Error('private transport details');}}),false);
});
test('collector control and heartbeat freshness cannot substitute for a working Chromium renderer',async()=>{
 const now=1000000, updatedAt=new Date(now).toISOString(), settings={engineEnabled:true,executionMode:'standalone'};
 for(const [status,ready] of [['connected',true],['paused',false],['error',false],['disconnected',false]]){
  assert.deepEqual(collectorStatus({settings,heartbeat:{status,updatedAt},now}),{ready,activated:true,heartbeat:status});
 }
 const stale=collectorStatus({settings,heartbeat:{status:'connected',updatedAt:new Date(now-180000).toISOString()},now});
 assert.deepEqual(stale,{ready:false,activated:true,heartbeat:'missing_or_stale'});
 assert.deepEqual(collectorStatus({settings,heartbeat:{status:'connected',updatedAt},now:now+1000,since:now+1}),stale);
 const paused=collectorStatus({settings:{...settings,executionMode:'iab_bridge'},heartbeat:{status:'paused',updatedAt},now});
 assert.deepEqual(paused,{ready:true,activated:false,heartbeat:'paused'});
 const fetchImpl=async(url,init)=>{
  assert.equal(url.pathname,'/collector-health');assert.equal(init.redirect,'error');assert.equal(init.headers.authorization,'Bearer '+'x'.repeat(64));
  return {status:200, json:async()=>({...paused,privateDetails:'do not echo'})};
 };
 assert.deepEqual(await checkWebCollector({...defaults,fetchImpl,browser:async()=>true}),{ready:true,activated:false,heartbeat:'paused',browser:'ready'});
 assert.deepEqual(await checkWebCollector({...defaults,fetchImpl,browser:async()=>{throw Error('private browser error');}}),{ready:false,activated:false,heartbeat:'paused',browser:'unavailable'});
 let closed=false;
 assert.equal(await probeBrowser({launch:async()=>({newContext:async options=>{
  assert.equal(options.offline,true);
  return {route:async(pattern)=>assert.equal(pattern,'**/*'),newPage:async()=>({setContent:async()=>{},title:async()=> 'wrong title'})};
 },close:async()=>{closed=true;}})}),false);
 assert.equal(closed,true);
});

test('private API collector health exposes no heartbeat details and respects activation',async t=>{
 const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'collector-health-'));
 const token='test-collector-internal-only-123456789abc';
 const app=require('../deploy-service/three-service-api.cjs').createThreeServiceApi({filename:path.join(dir,'local.sqlite'),
  adminToken:'test-collector-admin-only-abcdef123456789',internalToken:token,opsAlertOptions:{webhookUrl:''}});
 t.after(async()=>{await new Promise(resolve=>app.server.close(resolve));fs.rmSync(dir,{recursive:true,force:true});});
 await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));
 const base='http://127.0.0.1:'+app.server.address().port;
 const health=()=>fetch(base+'/collector-health',{headers:{authorization:'Bearer '+token}});
 assert.equal((await fetch(base+'/collector-health')).status,401);
 assert.deepEqual(await (await fetch(base+'/health')).json(),{status:'ok',service:'api'});
 assert.equal((await fetch(base+'/ready')).status,200);
 assert.equal((await health()).status,503);
 app.control.setControl({engineEnabled:false,executionMode:'standalone'});
 app.store.setServiceHeartbeat('standalone_collector',{status:'paused',details:{secret:'no-store'}});
 let response=await health();assert.equal(response.status,200);assert.equal(response.headers.get('cache-control'),'no-store');
 assert.deepEqual(await response.json(),{ready:true,activated:false,heartbeat:'paused'});
 app.control.setControl({engineEnabled:true,executionMode:'standalone'});
 assert.equal((await health()).status,503);
 app.store.setServiceHeartbeat('standalone_collector',{status:'connected'});
 response=await health();assert.equal(response.status,200);assert.deepEqual(await response.json(),{ready:true,activated:true,heartbeat:'connected'});
});

test('measurement proxy failure leaves the web loop running while measurement retries',async()=>{
 const {runCollectorRuntime}=require('../deploy-service/collector-runtime.cjs');
 const {EventEmitter}=require('node:events');
 const controller=new AbortController(),statuses=[];
 let webStarted=false,webAborted=false,spawned=0,closed=0;
 await runCollectorRuntime({token:'synthetic-test-token',signal:controller.signal,proxyRetryMs:1,
  spawnImpl(){const child=new EventEmitter();spawned++;setImmediate(()=>child.emit('error',Error('proxy fixture')));return child;},
  probeImpl:async()=>false,storeFactory:()=>({close(){closed++;}}),
  measurementLoop:async()=>assert.fail('measurement requires a healthy proxy'),
  webLoop:async({signal})=>{webStarted=true;await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));webAborted=true;},
  log(value){statuses.push(value.status);assert.equal(webStarted,true);assert.equal(webAborted,false);if(spawned===2)controller.abort();},
 });
 assert.deepEqual(statuses,['degraded','degraded']);
 assert.equal(closed,2);
 assert.equal(webAborted,true);
});
