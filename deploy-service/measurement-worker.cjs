'use strict';
const path=require('node:path');
const {observeProxyRoute,observeProxyEgress}=require('../lib/proxy-route-observer.cjs');
const {EGRESS_METHODOLOGY,EGRESS_QUALITY_METHODOLOGY}=require('../lib/egress-observation.cjs');
function createMeasurementWorker({store,secretDirectory,localMeasure,routeMeasure=observeProxyRoute,egressMeasure=observeProxyEgress}={}){
 const local=localMeasure||require('../lib/local-network-observer.cjs').measure;let stopping=false,active=null;
 async function runOne({id}={}){
  if(stopping)return{status:'stopped'};const claim=await store.claim({id});if(!claim)return{status:!await store.enabled()?'paused':await store.canExecute()?'idle':'fenced'};
  const signal=new AbortController();active=signal;let checking=false;const timer=setInterval(async()=>{if(checking)return;checking=true;try{if(!await store.canExecute()||stopping)signal.abort();}catch{signal.abort();}finally{checking=false;}},100);timer.unref();let body;
  try{
   const p=claim.profile,egressOnly=p.kind==='egress';
   const spent=store.trafficUsed?await store.trafficUsed(p.id):(await store.observations(p.id)).filter(o=>Date.parse(o.observedAt)>Date.now()-86400000).reduce((sum,o)=>sum+(o.trafficBudgetBytes??o.bytesRead??0),0);
   if(spent+p.maxBytes+(egressOnly?0:1024)>p.dailyBudgetBytes)body={status:'missing',reason:'daily_traffic_budget_exhausted',observedAt:new Date().toISOString(),bytesRead:null,latencyMs:null,elapsedMs:null};
   else if(egressOnly)body=await egressMeasure(p,{secretDirectory,signal:signal.signal});
   else if(p.synthetic&&p.endpoint)body=await local({url:p.endpoint,allowLoopback:true,role:'local_fixture'},{timeoutMs:p.timeoutMs,maxBytes:p.maxBytes,signal:signal.signal});
   else body=await routeMeasure(p,{secretDirectory,signal:signal.signal});
   if(signal.signal.aborted||body.status==='aborted')body={...body,status:'missing',reason:'cancelled_before_complete',downloadMbps:null,...(egressOnly?{egress:null}:{})};
   const methodology=egressOnly?(p.probeQuality||body?.egress?.ipQuality||body?.egress?.unlocks?EGRESS_QUALITY_METHODOLOGY:EGRESS_METHODOLOGY):p.synthetic?'synthetic_loopback_http_fixture':'explicit_http_proxy_https_tunnel_egress_verified_http_transfer';
   body={...body,observedAt:body.observedAt||new Date().toISOString(),synthetic:p.synthetic,measurementVerified:!egressOnly&&!p.synthetic&&body.measurementVerified===true,network:p.network||null,region:p.region||null,routeId:p.routeId||null,methodology,packetLossPct:null};
  }catch{body={status:'missing',reason:'measurement_execution_failed',observedAt:new Date().toISOString(),bytesRead:null,elapsedMs:null,latencyMs:null,synthetic:claim.profile.synthetic,measurementVerified:false,routeVerified:false,egressVerified:false};}
  finally{clearInterval(timer);active=null;}
  const observation=await store.finish(claim,body);return{status:observation.status||body.status,runId:claim.runId,observationId:observation.id,synthetic:claim.profile.synthetic};
 }
 async function tick({limit=2,id}={}){if(!Number.isInteger(limit)||limit<1||limit>20)throw Error('invalid_measurement_batch');const result=[];for(let i=0;i<limit&&!stopping;i++){const r=await runOne({id});result.push(r);if(['idle','paused','fenced','stopped'].includes(r.status))break;}await store.heartbeat({status:stopping?'stopped':!await store.enabled()?'paused':await store.canExecute()?'running':'fenced',realSubscriptionsLoaded:false,automaticApproval:false});return result;}
 return{runOne,tick,stop(){stopping=true;active?.abort();}};
}
async function main(){const fs=require('node:fs');if(fs.existsSync(path.join(__dirname,'.env')))process.loadEnvFile(path.join(__dirname,'.env'));const {openMeasurementStore}=require('./measurement-store.cjs');const store=openMeasurementStore({executorId:process.env.MEASUREMENT_EXECUTOR_ID||'legacy',filename:process.env.MEASUREMENT_STORE_FILE||path.join(__dirname,'data/measurements.sqlite')}),worker=createMeasurementWorker({store,secretDirectory:process.env.MEASUREMENT_SECRET_DIR||path.join(__dirname,'data/measurement-secrets')});let closing=false,wake=null,ticks=0;const maxArg=process.argv.find(x=>x.startsWith('--max-ticks=')),maxTicks=maxArg?Number(maxArg.split('=')[1]):Infinity;if(maxArg&&(!Number.isInteger(maxTicks)||maxTicks<1||maxTicks>1000))throw Error('invalid_measurement_tick_limit');const stop=()=>{closing=true;worker.stop();wake?.();};process.once('SIGTERM',stop);process.once('SIGINT',stop);try{do{await worker.tick({limit:Number(process.env.MEASUREMENT_BATCH_LIMIT||2)});ticks++;if(process.argv.includes('--once')||ticks>=maxTicks)break;if(!closing)await new Promise(r=>{const t=setTimeout(()=>{wake=null;r();},store.canExecute()?Math.max(10,Math.min(1000,...store.profiles().filter(x=>x.profile.enabled).map(x=>Date.parse(x.nextDueAt)-Date.now()))):1000);wake=()=>{clearTimeout(t);wake=null;r();};});}while(!closing);}finally{worker.stop();store.heartbeat({status:'stopped',automaticApproval:false});store.close();}}
 if(require.main===module)main().catch(()=>{console.error(JSON.stringify({service:'measurement_worker',status:'failed',reason:'worker_failed_no_secret_details'}));process.exitCode=1;});
module.exports={createMeasurementWorker};
