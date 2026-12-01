'use strict';
// HTTP-only execution client. The API owns queues, parsing, proposals and SQLite.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {collectWithReferences,runDirectory,earlierPending,collectorFailure,reportedSiteScope,validCollectorSiteId}=require('./standalone-worker.cjs');
const {redact}=require('./standalone-collector.cjs');
const {MAX_JSON_BYTES}=require('../lib/read-utf8-json.cjs');
const {submissionPlan}=require('../lib/collector-submission.cjs');
const pendingName='pending-submission.json',holdName='pending-submission-hold.json',retryName='pending-submission-retry.json';
const indexName='pending-submission-index.json',rejectionName='pending-submission-rejection.json';
const pendingReplayLimit=2,pendingReplayWindowMs=5000;
const terminalRuns=new Set(['completed','blocked','awaiting_semantic_review','review_approved','review_rejected','cancelled']);
function writeAtomic(file,value,{exclusive=false}={}){
 const temporary=file+'.'+crypto.randomUUID()+'.tmp';
 try{
  fs.writeFileSync(temporary,JSON.stringify(value),{flag:'wx',mode:0o600});
  if(exclusive)fs.linkSync(temporary,file);else fs.renameSync(temporary,file);
 }finally{fs.rmSync(temporary,{force:true});}
}
const validId=id=>typeof id==='string'&&/^[a-zA-Z0-9_-]{1,120}$/.test(id);
const fingerprint=stat=>[stat.ino,stat.size,stat.mtimeMs].join(':');
function savePendingIndex(dir,{siteId,jobId},stat){
 // A missing or stale index is rebuilt from the authoritative, atomically written packet.
 try{writeAtomic(path.join(dir,indexName),{siteId,jobId,packet:fingerprint(stat)});}catch{}
}
function readPendingIndex(dir){
 try{
  const index=JSON.parse(fs.readFileSync(path.join(dir,indexName),'utf8'));
  if(validId(index?.siteId)&&validId(index?.jobId))return index;
 }catch{}
 return null;
}
function pendingDirectoryIdentity(name){
 const match=/^(A\d{3})-((?:entrydiscovery_)?[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})(?:-|$)/.exec(name);
 return match?{siteId:match[1],jobId:match[2]}:null;
}
function readPending(raw){
 try{
  const item=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw));
  const packet=item?.packet;
  if([item?.siteId,item?.jobId,item?.runId].every(validId)&&
     packet?.jobId===item.jobId&&typeof packet.token==='string'&&packet.token&&
     Array.isArray(packet.captures)&&packet.captures.every(c=>c&&typeof c==='object'&&!Array.isArray(c)))return item;
 }catch{}
 return null;
}
function createWebTransport({baseUrl=process.env.INTERNAL_API_URL||'http://api:8080',token=process.env.COLLECTOR_TOKEN,tokenFile=process.env.INTERNAL_TOKEN_FILE,fetchImpl=globalThis.fetch,timeoutMs=60000}={}){
 if(!baseUrl)throw Error('collector_api_url_required');
 const base=new URL(baseUrl);if(!['http:','https:'].includes(base.protocol)||base.username||base.password||base.search||base.hash)throw Error('invalid_collector_api_url');
 const secret=token||(tokenFile?fs.readFileSync(tokenFile,'utf8').trim():'');if(!secret)throw Error('collector_token_required');
 return async(op,input={},batchBody)=>{let response;try{response=await fetchImpl(new URL('/internal/web-collector/'+op,base),{method:'POST',headers:{authorization:'Bearer '+secret,'content-type':op==='receivebatches'?'application/x-ndjson':'application/json'},body:batchBody??JSON.stringify(input),signal:AbortSignal.timeout(timeoutMs),redirect:'error'});}catch(error){throw require('../lib/service-api-recovery.cjs').wrap(error);}let data;try{data=await response.json();}catch(cause){const wrapped=require('../lib/service-api-recovery.cjs').wrap(cause);if(require('../lib/service-api-recovery.cjs').transient(wrapped))throw wrapped;const error=Error('collector_api_response_invalid');error.status=response.status;throw error;}if(!response.ok){const error=Error(data.error||'collector_api_request_failed');error.status=response.status;throw error;}return data;};
}
function createWebCollector({request,baseUrl,token,tokenFile,fetchImpl,browserFactory,collect,output=process.env.STANDALONE_OUTPUT_DIR||path.join(__dirname,'data/web-evidence'),sessionDir=process.env.STANDALONE_SESSION_DIR,credentialsFile=process.env.CREDENTIALS_FILE,workerName='collector-web',jobBudgetMs=Number(process.env.STANDALONE_JOB_BUDGET_MS||35000),renewMs=20000,clock=Date.now,configuredScope,log=value=>console.log(JSON.stringify(value))}={}){
 if(!Number.isInteger(jobBudgetMs)||jobBudgetMs<1000||jobBudgetMs>180000)throw Error('invalid_standalone_job_budget');
 request||=createWebTransport({baseUrl,token,tokenFile,fetchImpl});
 browserFactory||=async()=>require('playwright').chromium.launch({headless:true,timeout:20000});
 const shutdown=new AbortController();
 let browser=null,browserPromise=null,stopPromise=null,active=0;
 const stopping=()=>shutdown.signal.aborted;
 const checkRunning=()=>shutdown.signal.throwIfAborted();
 const safeLog=value=>{try{log(value);}catch{}};
 const fixedScope=configuredScope&&reportedSiteScope(configuredScope);
 let scope=fixedScope||{};
 const beat=async(status,reason)=>{try{await request('heartbeat',{status,details:{runnerName:workerName,executionMode:'standalone',browser:'service_headless',active,paymentAllowed:false,reason:reason||null,...scope}});}catch{safeLog({service:'standalone_collector',status:'heartbeat_deferred'});}};
 function holdPending(dir,reason,item,details={}){
  const marker={status:'submission_held',reason,at:new Date().toISOString(),...(item&&{siteId:item.siteId,jobId:item.jobId,runId:item.runId}),...details};
  try{writeAtomic(path.join(dir,holdName),marker,{exclusive:true});}
  catch(error){if(error.code!=='EEXIST')safeLog({service:'standalone_collector',status:'submission_hold_write_deferred',directory:path.basename(dir)});return;}
  safeLog({service:'standalone_collector',directory:path.basename(dir),...marker});
 }
 async function cancelPending(item,dir,pending,alreadyCancelled=null){
  if(pending){
   try{fs.copyFileSync(pending,path.join(dir,'cancelled-pending-submission.json'),fs.constants.COPYFILE_EXCL);}
   catch(error){if(error.code!=='EEXIST')throw error;}
  }
  const ack=alreadyCancelled||await request('cancel',{jobId:item.jobId,token:item.packet.token,actor:workerName});
  if(ack?.status!=='cancelled')throw Error('invalid_cancellation_response');
  return ack;
 }
 async function rejectPending(item,dir,pending){
  const type='collector_evidence_rejected';
  try{writeAtomic(path.join(dir,rejectionName),{reason:type},{exclusive:true});}catch(error){if(error.code!=='EEXIST')throw error;}
  try{
   const accepted=await request('complete',{jobId:item.jobId,token:item.packet.token,status:'blocked',blocker:type,
    checkpoint:{type,stage:'submission',reason:'原文未通过证据校验，已保留待复核',requestedAction:'核对原始留存证据后显式恢复'},actor:workerName});
   if(accepted?.status!=='blocked')throw Error('invalid_evidence_rejection_response');
   holdPending(dir,type,item);
   return {status:'blocked',checkpoint:type};
  }catch(error){
   if(collectorFailure(error)==='collector_cancellation_requested')return {status:(await cancelPending(item,dir,pending)).status};
   throw error;
  }
 }
 async function replayPending(item,dir,pending){
  let transport=submissionPlan(item.packet);
  if(!transport.op)return {holdReason:'submission_payload_too_large',details:{bytes:transport.bytes,maxBytes:MAX_JSON_BYTES}};
  const run=await request('run',{runId:item.runId});
  if(['cancel_requested','cancelled'].includes(run?.status))return {accepted:await cancelPending(item,dir,pending,run.status==='cancelled'?run:null)};
  checkRunning();
  if(fs.existsSync(path.join(dir,rejectionName))){
   if(run?.status==='leased'||run?.status==='running'){
    const accepted=await rejectPending(item,dir,pending);
    return {accepted,keepPending:accepted.status==='blocked'};
   }
   return {holdReason:'collector_evidence_rejected'};
  }
  if(terminalRuns.has(run?.status))return {accepted:run};
  if(run?.status==='failed')return {holdReason:'run_failed'};
  if(run===null||run?.status==='outdated_config')return {holdReason:run===null?'run_missing':'outdated_config'};
  let leaseUnavailable=run?.status==='lease_expired'||(typeof run?.leaseExpiresAt==='number'&&run.leaseExpiresAt<=clock());
  const canRecover=item.packet.captures.length>0&&item.packet.captures.every(c=>c.metadata?.retainedReplayVerified===true);
  if(!leaseUnavailable){
   try{await request('renew',{jobId:item.jobId,token:item.packet.token,leaseMs:180000});}
   catch(error){
    if(collectorFailure(error)!=='collector_lease_unavailable')throw error;
    leaseUnavailable=true;
   }
  }
  if(leaseUnavailable){
   if(!canRecover)return {holdReason:'lease_expired'};
   await replaceRetainedLease(item,dir,pending);
   transport=submissionPlan(item.packet);
   if(!transport.op)return {holdReason:'submission_payload_too_large',details:{bytes:transport.bytes,maxBytes:MAX_JSON_BYTES}};
  }
  checkRunning();
  try{return {accepted:await request(transport.op,item.packet,transport.body)};}
  catch(error){
   if(collectorFailure(error)!=='collector_evidence_rejected')throw error;
   const accepted=await rejectPending(item,dir,pending);
   return {accepted,keepPending:accepted.status==='blocked'};
  }
 }
 async function replaceRetainedLease(item,dir,pending){
  const {job}=await request('recoverretained',{jobId:item.jobId,token:item.packet.token,worker:workerName})||{};
  if(job?.jobId!==item.jobId||typeof job.runId!=='string'||!job.runId||typeof job.token!=='string'||!job.token)throw Error('invalid_retained_recovery');
  const original=path.join(dir,'original-pending-submission.json');
  if(!fs.existsSync(original))fs.copyFileSync(pending,original,fs.constants.COPYFILE_EXCL);
  const oldRunId=item.runId,replacement={...item,runId:job.runId,packet:{...item.packet,token:job.token}};
  writeAtomic(pending,replacement);
  savePendingIndex(dir,replacement,fs.statSync(pending));
  Object.assign(item,replacement);
  fs.writeFileSync(path.join(dir,'lease-recovery.json'),JSON.stringify({jobId:item.jobId,oldRunId,newRunId:item.runId,at:new Date().toISOString(),networkRecaptured:false},null,2));
 }
 async function recoverPending(siteId,protectedEntries,pendingJobIds){
  if(!fs.existsSync(output))return {};
  const startedAt=clock(),ready=[];
  let deferred;
  for(const entry of fs.readdirSync(output,{withFileTypes:true})){
   if(!entry.isDirectory())continue;
   const dir=path.join(output,entry.name),pending=path.join(dir,pendingName);
   let stat;
   try{stat=fs.statSync(pending);}catch(error){
    if(error.code!=='ENOENT'){
     const item=readPendingIndex(dir)||pendingDirectoryIdentity(entry.name);
     protectedEntries.push({dir,item});
     if(item)pendingJobIds.add(item.jobId);
     safeLog({service:'standalone_collector',status:'submission_read_deferred',directory:entry.name});
    }
    continue;
   }
   if(fs.existsSync(path.join(dir,holdName))){
    protectedEntries.push({dir,item:readPendingIndex(dir)});
    continue;
   }
   let identity=readPendingIndex(dir),item;
   if(identity?.packet!==fingerprint(stat)){
    try{item=readPending(fs.readFileSync(pending));}
    catch(error){
     if(error.code==='ENOENT')continue;
     identity||=pendingDirectoryIdentity(entry.name);
     protectedEntries.push({dir,item:identity});
     if(identity)pendingJobIds.add(identity.jobId);
     safeLog({service:'standalone_collector',status:'submission_read_deferred',directory:entry.name});
     continue;
    }
    if(!item){
     protectedEntries.push({dir});
     holdPending(dir,'invalid_pending_submission');
     continue;
    }
    identity={siteId:item.siteId,jobId:item.jobId};
    savePendingIndex(dir,identity,stat);
   }
   if(siteId&&identity.siteId!==siteId)continue;
   protectedEntries.push({dir,item:identity});
   pendingJobIds.add(identity.jobId);
   const retryFile=path.join(dir,retryName);
   let retry;
   try{retry=JSON.parse(fs.readFileSync(retryFile,'utf8'));}catch{}
   if(retry?.nextRetryAt>startedAt)continue;
   const readyAt=Number.isFinite(retry?.nextRetryAt)?retry.nextRetryAt:stat.mtimeMs;
   ready.push({dir,pending,item,identity,retryFile,retry,readyAt});
   ready.sort((a,b)=>a.readyAt-b.readyAt||a.dir.localeCompare(b.dir));
   if(ready.length>pendingReplayLimit)ready.pop();
  }
  const heldJobIds=new Set();
  for(const [index,{dir,pending,item:loaded,identity,retryFile,retry}] of ready.entries()){
   // A slow replay uses the usual API timeout. Leave the next packet for a later pass.
   if(stopping()||(index&&clock()-startedAt>=pendingReplayWindowMs))break;
   let item;
   try{
    item=loaded||readPending(fs.readFileSync(pending));
    if(!item||item.jobId!==identity.jobId||item.siteId!==identity.siteId){
     holdPending(dir,'invalid_pending_submission');
     heldJobIds.add(identity.jobId);
     continue;
    }
    const {accepted,holdReason,details,keepPending}=await replayPending(item,dir,pending).catch(async error=>{
     if(collectorFailure(error)!=='collector_cancellation_requested')throw error;
     return {accepted:await cancelPending(item,dir,pending)};
    });
    if(holdReason){
     holdPending(dir,holdReason,item,details);
     heldJobIds.add(identity.jobId);
     continue;
    }
    if(!terminalRuns.has(accepted?.status))throw Error('invalid_pending_submission_response');
    const result={siteId:item.siteId,jobId:item.jobId,runId:item.runId,status:accepted.status,acceptanceRecoveredFromApi:true,...(accepted.partialReparse&&{partialReparse:accepted.partialReparse})};
    if(!fs.existsSync(path.join(dir,'accepted.json')))fs.writeFileSync(path.join(dir,'accepted.json'),JSON.stringify(result,null,2),{flag:'wx',mode:0o600});
    fs.rmSync(retryFile,{force:true});
    if(!keepPending)fs.unlinkSync(pending);
    return {result};
   }catch(error){
    const failure=collectorFailure(error);
    const leaseRejected=failure==='collector_lease_conflict'||failure==='collector_lease_unavailable';
    if(leaseRejected||[400,413,415,422].includes(error?.status)){
     holdPending(dir,leaseRejected?failure:'api_rejected_pending_packet',item);
     heldJobIds.add(identity.jobId);
     continue;
    }
    if(!item){safeLog({service:'standalone_collector',status:'submission_read_deferred',directory:path.basename(dir)});continue;}
    const attempts=Number.isSafeInteger(retry?.attempts)&&retry.attempts>0?Math.min(retry.attempts+1,10):1;
    const nextRetryAt=clock()+Math.min(300000,1000*2**(attempts-1));
    const retryResult={status:'submission_deferred',jobId:item.jobId,runId:item.runId,reason:'retained_submission_requires_recovery',nextRetryAt};
    deferred??=retryResult;
    try{writeAtomic(retryFile,{attempts,...retryResult});}catch{safeLog({service:'standalone_collector',status:'submission_retry_write_deferred',directory:path.basename(dir)});}
   }
  }
  for(const jobId of heldJobIds){
   if(!protectedEntries.some(({dir,item})=>item?.jobId===jobId&&!fs.existsSync(path.join(dir,holdName))))pendingJobIds.delete(jobId);
  }
  return {deferred};
 }
 async function ensureBrowser(){
  checkRunning();
  if(browser?.isConnected?.()===false)browser=null;
  if(browser)return browser;
  browserPromise??=Promise.resolve().then(browserFactory).then(instance=>{
   browser=instance;
   instance.once?.('disconnected',()=>{if(browser===instance)browser=null;});
   return instance;
  }).finally(()=>{browserPromise=null;});
  const instance=await browserPromise;
  checkRunning();
  return instance;
 }
 async function runOne({siteId=fixedScope?.siteId??undefined}={}){
  if(stopping())return {status:'paused'};
  if(siteId!=null&&!validCollectorSiteId(siteId)||fixedScope?.siteIds&&!fixedScope.siteIds.includes(siteId)||fixedScope?.siteId&&fixedScope.siteId!==siteId)throw Error('invalid_collector_site_scope');
  scope=fixedScope||reportedSiteScope({siteId:siteId??null});
  const settings=await request('control');if(stopping()||!settings.engineEnabled||settings.executionMode!=='standalone'){await beat('paused',stopping()?'service_stopped':!settings.engineEnabled?'execution_paused':'mode_mismatch');return{status:'paused'};}
  const protectedEntries=[],pendingJobIds=new Set();
  const {result:recovered,deferred}=await recoverPending(siteId,protectedEntries,pendingJobIds);
  if(recovered){await beat(stopping()?'paused':'connected',stopping()?'service_stopped':null);return recovered;}
  if(stopping())return {status:'paused'};
  const claimed=await request('claim',{worker:workerName,siteId,leaseMs:180000,...(pendingJobIds.size&&{pendingJobIds:[...pendingJobIds]})}),job=claimed?.job;
  if(stopping())return {status:'paused'};
  if(!job){await beat('connected');return deferred||{status:'idle'};}
  const primaryDir=runDirectory(output,job);
  const pendingFile=path.join(primaryDir,pendingName);
  const protectedEntry=protectedEntries.find(entry=>entry.dir===primaryDir||(entry.item
   ?entry.item.jobId===job.jobId&&entry.item.siteId===job.siteId
   :path.basename(entry.dir).startsWith(job.siteId+'-'+job.jobId+'-')));
  if(protectedEntry||fs.existsSync(pendingFile)){
   const type='retained_submission_requires_recovery';
   const checkpoint={type,url:job.site.config.entryUrl,stage:'storage_recovery',reason:'原始待交付记录已保留，需人工核对',requestedAction:'核对原任务和留存材料后显式恢复'};
   holdPending(protectedEntry?.dir||primaryDir,'lease_reclaimed',protectedEntry?.item);
   const identity={siteId:job.siteId,jobId:job.jobId,runId:job.runId};
   let result;
   try{
    const accepted=await request('complete',{jobId:job.jobId,token:job.token,status:'blocked',blocker:type,checkpoint,actor:workerName});
    if(accepted?.status!=='blocked')throw Error('invalid_retained_submission_checkpoint_response');
    result={...identity,status:accepted.status,checkpoint:type};
   }catch(error){
    result={...identity,status:'submission_deferred',reason:type};
    if(collectorFailure(error)==='collector_cancellation_requested')try{
     await cancelPending({...identity,packet:{token:job.token}});
     result={...identity,status:'cancelled',reason:'operator_cancelled'};
    }catch{}
   }
   safeLog({service:'standalone_collector',...result});
   return result;
  }
  const dir=fs.existsSync(primaryDir)?fs.mkdtempSync(primaryDir+'-attempt-'):primaryDir;
  const attemptPending=path.join(dir,pendingName);
  fs.mkdirSync(dir,{recursive:true,mode:0o700});active++;
  let renewal=null,leaseError=null,result,material,retained=false,heartbeat=null,activeBrowser=null,browserFailed=false;
  function renew(){
   if(leaseError)return Promise.reject(leaseError);
   return renewal??=Promise.resolve().then(()=>request('renew',{jobId:job.jobId,token:job.token,leaseMs:180000})).catch(error=>{
    if(!require('../lib/service-api-recovery.cjs').transient(error))leaseError=error;
    throw error;
   }).finally(()=>{renewal=null;});
  }
  const timer=setInterval(()=>{
   if(stopping()||renewal||leaseError)return;
   void renew().then(()=>{if(!stopping())heartbeat??=beat('connected').finally(()=>{heartbeat=null;});},()=>{});
  },renewMs);
  const beforePage=async()=>{if(leaseError)throw leaseError;checkRunning();const current=await request('control');checkRunning();if(!current.engineEnabled||current.executionMode!=='standalone')throw Error('standalone_execution_paused');await renew();checkRunning();};
  try{
   await beat('connected');
   const prior=earlierPending(output,job,dir),guard=claimed.partialReparseGuard;
   if(prior||guard)material={captures:[],checkpoint:{type:guard?'retained_partial_reparse_requires_recovery':'retained_submission_requires_recovery',url:job.site.config.entryUrl,stage:'storage_recovery',reason:'已有原文或重解析任务待恢复；保留原件，不重复网络采集',requestedAction:'复核原任务与原文后显式恢复'},capabilities:{},retainedSubmissionGuard:true};
   else if(job.retainedCaptures){await beforePage();material={captures:job.retainedCaptures,checkpoint:null,retainedReplay:true,ordersCreated:0,paymentExecuted:false};}
   else{await beforePage();try{activeBrowser=await ensureBrowser();}catch(error){browserFailed=!stopping();throw error;}const options={browser:activeBrowser,jobBudgetMs,beforePage,signal:shutdown.signal};material=job.discoveryOnly||job.entryDiscovery?await require('./entry-discovery.cjs').collectEntryDiscovery(job,options):await collectWithReferences(job.site,{...options,collect,credentialsFile,sessionDir,webEgressProfile:job.webEgressProfile,prior:claimed.prior||{}});}
   if(!stopping()&&activeBrowser?.isConnected?.()===false){browserFailed=true;throw Error('collector_browser_unavailable');}
   const captures=material.captures||[];
   if(material.ordersCreated||material.paymentExecuted)throw Error('read_only_collection_contract_violated');
   for(const [i,c]of captures.entries())fs.writeFileSync(path.join(dir,'capture-'+i+'.json'),JSON.stringify({...c,sha256:crypto.createHash('sha256').update(c.body).digest('hex')},null,2),{flag:'wx',mode:0o600});
   fs.writeFileSync(path.join(dir,'receipt.json'),JSON.stringify({siteId:job.siteId,jobId:job.jobId,runId:job.runId,profileRevision:job.profileRevision,siteRevision:job.siteRevision,executionMode:'standalone',...material,captures:captures.map((c,i)=>({url:c.url,observedAt:c.observedAt,kind:c.kind,file:'capture-'+i+'.json'}))},null,2),{flag:'wx',mode:0o600});
   const packet={jobId:job.jobId,token:job.token,captures:captures.map(c=>({...c,sha256:crypto.createHash('sha256').update(c.body).digest('hex')})),checkpoint:material.checkpoint,capabilities:material.capabilities,observationBasis:material.retainedSubmissionGuard||material.retainedReplay?'retained_reparse':material.browser==='service_native_api'?'standalone_native_api':'standalone_browser',worker:workerName};
   const identity={siteId:job.siteId,jobId:job.jobId,runId:job.runId};
   const transport=submissionPlan(packet),{bytes}=transport,oversized=!transport.op;
   writeAtomic(attemptPending,{...identity,state:oversized?'submission_held':'pending_api_submission',packet},{exclusive:true});retained=true;
   savePendingIndex(dir,identity,fs.statSync(attemptPending));
   if(leaseError)throw leaseError;
   checkRunning();
   if(oversized){
    const type='submission_payload_too_large';
    holdPending(dir,type,identity,{bytes,maxBytes:MAX_JSON_BYTES});
    const checkpoint={type,url:job.site.config.entryUrl,stage:'storage_recovery',reason:`待提交原文共 ${bytes} 字节，无法按每批 ${MAX_JSON_BYTES} 字节上限完整提交`,requestedAction:'保留原件，按已核验的可提交批次恢复'};
    const blocked=await request('complete',{jobId:job.jobId,token:job.token,status:'blocked',blocker:type,checkpoint,actor:workerName});
    if(blocked?.status!=='blocked')throw Error('invalid_oversized_submission_checkpoint_response');
    return result={...identity,status:'blocked',checkpoint:type};
   }
   clearInterval(timer);
   await beforePage();const accepted=await request(transport.op,packet,transport.body);
   if(!terminalRuns.has(accepted?.status))throw Error('invalid_pending_submission_response');
   result={siteId:job.siteId,jobId:job.jobId,runId:job.runId,status:accepted.status,proposalId:accepted.proposalId||null,checkpoint:material.checkpoint?.type||null,...(accepted.partialReparse&&{partialReparse:accepted.partialReparse})};
   fs.writeFileSync(path.join(dir,'accepted.json'),JSON.stringify(result,null,2),{flag:'wx',mode:0o600});fs.unlinkSync(attemptPending);
  }catch(error){
   clearInterval(timer);
   await renewal?.catch(()=>{});
   if(collectorFailure(leaseError)==='collector_cancellation_requested')error=leaseError;
   const failure=collectorFailure(error),item={siteId:job.siteId,jobId:job.jobId,runId:job.runId,packet:{token:job.token}},pending=retained?attemptPending:null;
   result={siteId:item.siteId,jobId:item.jobId,runId:item.runId,status:'submission_deferred',reason:failure||redact(error.message).slice(0,300)};
   const recordCancellation=async(ack)=>{
    result.status=ack.status;result.reason='operator_cancelled';
    writeAtomic(path.join(dir,'accepted.json'),result,{exclusive:true});
    if(pending)fs.unlinkSync(pending);
   };
   if(failure==='collector_cancellation_requested'){
    try{await recordCancellation(await cancelPending(item,dir,pending));}catch{}
   }else if(failure==='collector_lease_conflict'||failure==='collector_lease_unavailable'){
    result.status=retained?'submission_deferred':'result_rejected';
    if(retained&&(failure==='collector_lease_conflict'||!job.retainedCaptures))holdPending(dir,failure,item);
   }else if(failure==='collector_evidence_rejected'&&retained){
    try{const rejected=await rejectPending(item,dir,pending);if(rejected.status==='cancelled')await recordCancellation(rejected);else Object.assign(result,rejected);}catch{}
   }else if(stopping()){
    result.status=retained?'submission_deferred':'paused';result.reason='collector_stopping';
   }else if(!retained&&error!==leaseError&&!require('../lib/service-api-recovery.cjs').transient(error)){
    browserFailed||=activeBrowser?.isConnected?.()===false;
    const status=browserFailed?'failed':'blocked',type=browserFailed?'collector_browser_unavailable':'standalone_execution_error';
    if(browserFailed)result.reason=type;
    const checkpoint=browserFailed?null:{type,url:job.site.config.entryUrl,stage:'runtime',reason:result.reason,requestedAction:'修复本站执行错误后恢复'};
    try{await request('complete',{jobId:job.jobId,token:job.token,status,blocker:type,checkpoint,actor:workerName});result.status=status;}
    catch(completeError){if(collectorFailure(completeError)==='collector_cancellation_requested')try{await recordCancellation(await cancelPending(item,dir,pending));}catch{}}
   }
   fs.writeFileSync(path.join(dir,'runtime-error.json'),JSON.stringify(result,null,2),{flag:'wx',mode:0o600});
  }finally{clearInterval(timer);await renewal?.catch(()=>{});await heartbeat;active--;await beat(stopping()?'paused':'connected');safeLog({service:'standalone_collector',...result});}
  return result;
 }
 function stop(){
  shutdown.abort(Error('collector_stopping'));
  return stopPromise??=(async()=>{
   await browserPromise?.catch(()=>{});
   const instance=browser;browser=null;
   try{await instance?.close();}finally{await beat('paused','service_stopped');}
  })();
 }
 return{runOne,stop};
}
async function runCollectorLoop({signal,siteId=process.env.COLLECTOR_SITE_ID,siteIds=process.env.COLLECTOR_SITE_IDS?.split(',').filter(Boolean)||[],pollMs=Number(process.env.STANDALONE_POLL_MS||15000),retryWait=require('../lib/service-api-recovery.cjs').wait,...options}={}){
 if(!Number.isInteger(pollMs)||pollMs<1000||pollMs>3600000)throw Error('invalid_standalone_poll_interval');
 if(siteId!=null&&siteId!==''&&!validCollectorSiteId(siteId)||!Array.isArray(siteIds)||siteIds.length>20||!siteIds.every(validCollectorSiteId)||new Set(siteIds).size!==siteIds.length)throw Error('invalid_collector_site_scope');
 if(signal?.aborted)return;
 const configuredScope=siteId?{siteId}:siteIds.length?{siteIds}:{siteId:null};
 const runner=createWebCollector({...options,configuredScope}),assistController=new AbortController();
 const stop=()=>{assistController.abort();void runner.stop().catch(()=>{});};
 signal?.addEventListener('abort',stop,{once:true});
 const assistRequest=options.request||createWebTransport(options),assistance=require('./browser-assistance-runtime.cjs').runAssistanceLoop({request:assistRequest,signal:assistController.signal});
 let cursor=0,retryAttempt=0;try{while(!signal?.aborted){try{const selected=siteId||siteIds.length&&siteIds[cursor++%siteIds.length]||undefined;const result=await runner.runOne({siteId:selected});if(retryAttempt)require('../lib/service-api-recovery.cjs').report('standalone_collector','api_recovered',retryAttempt,options.log);retryAttempt=0;if((!result.jobId||result.status==='submission_deferred')&&!signal?.aborted)await new Promise(resolve=>{const done=()=>{clearTimeout(timer);signal?.removeEventListener('abort',done);resolve();},timer=setTimeout(done,pollMs);signal?.addEventListener('abort',done,{once:true});});}catch(error){if(signal?.aborted)break;if(!require('../lib/service-api-recovery.cjs').transient(error))throw error;retryAttempt++;if(retryAttempt===1||retryAttempt%10===0)require('../lib/service-api-recovery.cjs').report('standalone_collector','api_retry_wait',retryAttempt,options.log);await retryWait(retryAttempt,signal);}}}finally{stop();signal?.removeEventListener('abort',stop);await Promise.all([assistance,runner.stop()]);}
}
module.exports={createWebTransport,createWebCollector,runCollectorLoop};
