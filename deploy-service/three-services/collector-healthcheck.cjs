'use strict';
const fs=require('node:fs');
async function healthy({fetchImpl=fetch,probe=require('../measurement-sidecar/local-healthcheck.cjs').probe,baseUrl=process.env.INTERNAL_API_URL||'http://api:8080',tokenFile=process.env.INTERNAL_TOKEN_FILE||'/run/secrets/internal-token',readFile=fs.readFileSync}={}){
 try{
  if(!await probe())return false;
  const token=readFile(tokenFile,'utf8').trim();if(token.length<32)return false;
  const response=await fetchImpl(new URL('/internal/measurement-worker',baseUrl),{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify({method:'enabled',args:[]}),redirect:'error',signal:AbortSignal.timeout(4000)});
  if(!response.ok)return false;const value=await response.json();return value.ok===true&&typeof value.value==='boolean';
 }catch{return false;}
}
// A local smoke page exercises an actual Chromium renderer without credentials,
// external navigation, a measurement proxy, or claiming queued work.
async function probeBrowser({launch=options=>require('playwright').chromium.launch(options)}={}){
 let browser;
 try{
  browser=await launch({headless:true,timeout:8000,args:['--disable-background-networking']});
  const context=await browser.newContext({offline:true,serviceWorkers:'block'});
  await context.route('**/*',route=>route.abort());
  const page=await context.newPage();
  await page.setContent('<title>collector health</title><p>local browser probe</p>',{timeout:3000});
  return await page.title()==='collector health';
 }catch{return false;}
 finally{try{await browser?.close();}catch{}}
}

const HEARTBEAT_MAX_AGE_MS=180000;
function collectorStatus({settings,heartbeat,now=Date.now(),since=0}){
 const activated=settings.engineEnabled===true&&settings.executionMode==='standalone';
 const timestamp=Date.parse(heartbeat?.updatedAt),age=now-timestamp;
 const heartbeatStatus=timestamp>=since&&age>=0&&age<HEARTBEAT_MAX_AGE_MS
  &&['connected','paused','error','disconnected'].includes(heartbeat?.status)?heartbeat.status:'missing_or_stale';
 const ready=heartbeatStatus===(activated?'connected':'paused');
 return {ready,activated,heartbeat:heartbeatStatus};
}

async function checkWebCollector({fetchImpl=fetch,browser=probeBrowser,baseUrl=process.env.INTERNAL_API_URL||'http://api:8080',tokenFile=process.env.INTERNAL_TOKEN_FILE||'/run/secrets/internal-token',readFile=fs.readFileSync}={}){
 const heartbeat=async()=>{
  try{
   const token=readFile(tokenFile,'utf8').trim();if(token.length<32)return null;
   const response=await fetchImpl(new URL('/collector-health',baseUrl),{headers:{authorization:'Bearer '+token},redirect:'error',signal:AbortSignal.timeout(4000)});
   if(![200,503].includes(response.status))return null;
   const value=await response.json();
   if(typeof value.activated!=='boolean'||!['connected','paused','error','disconnected','missing_or_stale'].includes(value.heartbeat))return null;
   return {activated:value.activated,heartbeat:value.heartbeat,ready:response.status===200&&value.heartbeat===(value.activated?'connected':'paused')};
  }catch{return null;}
 };
 const [api,browserReady]=await Promise.all([heartbeat(),Promise.resolve().then(browser).catch(()=>false)]);
 return {ready:api?.ready===true&&browserReady===true,activated:api?.activated??null,
  heartbeat:api?.heartbeat??'api_unavailable',browser:browserReady===true?'ready':'unavailable'};
}

if(require.main===module){
 if(process.argv.includes('--measurement'))healthy().then(ok=>{process.exitCode=ok?0:1;});
 else checkWebCollector().then(status=>{console.log(JSON.stringify(status));process.exitCode=status.ready?0:1;});
}
module.exports={healthy,collectorStatus,checkWebCollector,probeBrowser};
