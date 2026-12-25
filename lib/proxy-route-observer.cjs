'use strict';
// HTTP proxy is explicit and loopback-only. No direct fallback, PAC or browser session.
const http=require('node:http'),https=require('node:https'),tls=require('node:tls'),net=require('node:net'),fs=require('node:fs'),path=require('node:path'),{performance}=require('node:perf_hooks');
const {
  EGRESS_TRACE_URL,
  QUALITY_PROBE_URLS,
  parseCloudflareTrace,
  parseIpQualityResponse,
  parseChatGptProbe,
  parseClaudeProbe,
  parseGeminiProbe,
  parseNetflixProbe,
  parseDisneyProbe,
  parseGoogleRiskProbe,
  sanitizeIpQuality,
  sanitizeUnlocks
}=require('./egress-observation.cjs');
function proxyAuthorization(ref,secretDirectory){if(!ref)return null;if(!/^[A-Za-z0-9_-]{1,80}$/.test(ref)||!secretDirectory)throw Error('proxy_secret_not_configured');const base=fs.realpathSync(secretDirectory),file=fs.realpathSync(path.join(base,ref+'.json'));if(path.dirname(file)!==base)throw Error('invalid_proxy_secret_reference');const value=JSON.parse(fs.readFileSync(file,'utf8'));if(Object.keys(value).some(x=>x!=='proxyAuthorization')||typeof value.proxyAuthorization!=='string'||! /^(Basic|Bearer) [A-Za-z0-9+/=._~-]{1,4096}$/.test(value.proxyAuthorization))throw Error('invalid_proxy_authorization');return value.proxyAuthorization;}
function requestViaProxy(proxyUrl,targetUrl,{timeoutMs,maxBytes,authorization,readBody=false,allowNon2xx=false,signal}={}){
 return new Promise(resolve=>{const start=performance.now(),at=new Date().toISOString();let settled=false,req,socket,latency=null,statusCode=null,locationHeader=null,bytes=0,received=0,chunks=[],safeErrorCode=null,tlsHandshakeVerified=false;
 const done=(status,reason,complete=false)=>{if(settled)return;settled=true;clearTimeout(timer);signal?.removeEventListener('abort',abort);req?.destroy();socket?.destroy();resolve({status,reason,statusCode,errorCode:safeErrorCode,tlsHandshakeVerified,bytesRead:statusCode===null?null:bytes,latencyMs:latency,elapsedMs:performance.now()-start,bodyComplete:complete,observedAt:at,...(readBody?{body:Buffer.concat(chunks).toString('utf8'),bodyBytesReceived:received,location:locationHeader}: {})});};
 const timer=setTimeout(()=>done('timeout','request_deadline'),timeoutMs);
 const abort=()=>done('missing','cancelled_before_complete');if(signal?.aborted)return abort();signal?.addEventListener('abort',abort,{once:true});
 const proxy=new URL(proxyUrl),target=new URL(targetUrl);
 const proxyOptions={hostname:proxy.hostname==='[::1]'?'::1':proxy.hostname,port:proxy.port,agent:false};
 const headers={...(authorization?{'Proxy-Authorization':authorization}:{}),'Connection':'close','Accept-Encoding':'identity'};
 function read(res){
  statusCode=res.statusCode;
  locationHeader=typeof res.headers?.location==='string'?res.headers.location.slice(0,512):null;
  latency=performance.now()-start;
  if(!allowNon2xx&&(statusCode<200||statusCode>=300)){res.destroy();return done('http_error','non_success_status');}
  res.on('data',chunk=>{
   received+=chunk.length;
   const room=maxBytes-bytes;
   const part=chunk.subarray(0,Math.max(0,room));
   bytes+=part.length;
   if(readBody)chunks.push(part);
   // At the cap, wait for the end of the response or a byte beyond the cap.
   if(chunk.length>room){res.destroy();done('byte_limit','traffic_budget_reached');}
  });
  res.on('end',()=>done('ok',null,true));
  res.on('error',()=>done('connection_error','response_failed'));
 }
 if(target.protocol==='http:'){req=http.request({...proxyOptions,method:'GET',path:target.href,headers:{...headers,Host:target.host}},read);req.on('error',()=>done('connection_error','proxy_request_failed'));req.end();}
 else {req=http.request({...proxyOptions,method:'CONNECT',path:target.hostname+':'+(target.port||443),headers:{...headers,Host:target.hostname+':'+(target.port||443)}});req.on('connect',(res,raw,head)=>{if(res.statusCode!==200){raw.destroy();return done('proxy_error','connect_rejected');}if(head.length){raw.destroy();return done('proxy_error','unexpected_connect_payload');}socket=tls.connect({socket:raw,servername:net.isIP(target.hostname)?undefined:target.hostname,rejectUnauthorized:true});socket.once('secureConnect',()=>{tlsHandshakeVerified=true;const agent=new https.Agent({keepAlive:false});agent.createConnection=()=>socket;req=https.request({hostname:target.hostname,port:target.port||443,path:target.pathname+target.search,method:'GET',headers:{Host:target.host,Connection:'close','Accept-Encoding':'identity'},agent},read);req.on('error',()=>done('connection_error','tunneled_request_failed'));req.end();});socket.on('error',error=>{safeErrorCode=/^[A-Z0-9_]{1,80}$/.test(error.code||'')?error.code:null;done('tls_error',tlsHandshakeVerified?'tunnel_connection_failed_after_tls':'verified_tls_failed');});});req.on('error',()=>done('connection_error','proxy_connect_failed'));req.end();}
 });
}
async function observeProxyRoute(profile,{secretDirectory,signal}={}){
 const observedAt=new Date().toISOString(),missing=reason=>({status:'not_configured',reason,observedAt,bytesRead:null,latencyMs:null,elapsedMs:null,routeVerified:false,egressVerified:false,measurementVerified:false});
 if(!profile.proxyUrl||!profile.targetUrl||!profile.egressUrl||!profile.expectedEgressIp||!profile.routeId)return missing('proxy_target_egress_route_required');
 // Revalidate even when called outside the store/CLI.
 require('../deploy-service/measurement-store.cjs').cleanProfile(profile);
 const targets=[profile.targetUrl,profile.egressUrl].map(x=>new URL(x));
 if(targets.some(u=>!profile.allowedTargetOrigins?.includes(u.origin)))return missing('target_origin_not_approved');
 const privateIp=h=>net.isIP(h)===4&&/^(?:0\.|10\.|127\.|169\.254\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(h)||net.isIP(h)===6;
 if(!profile.synthetic&&targets.some(u=>privateIp(u.hostname.replace(/^\[|\]$/g,''))||u.hostname==='localhost'||u.hostname.endsWith('.localhost')))return missing('public_test_target_required');
 let authorization;try{authorization=proxyAuthorization(profile.secretRef,secretDirectory);}catch{return missing('proxy_secret_unavailable');}
 const echo=await requestViaProxy(profile.proxyUrl,profile.egressUrl,{timeoutMs:profile.timeoutMs,maxBytes:1024,authorization,readBody:true,signal});
 let ip=null;try{const value=JSON.parse(echo.body);ip=typeof value.ip==='string'?value.ip:null;}catch{}
 if(echo.status!=='ok'||!net.isIP(ip||'')||ip!==profile.expectedEgressIp)return{status:'route_unverified',reason:'egress_check_failed',observedAt,trafficBudgetBytes:echo.bodyBytesReceived,bytesRead:null,latencyMs:null,elapsedMs:null,routeVerified:false,egressVerified:false,measurementVerified:false};
 const observation=await requestViaProxy(profile.proxyUrl,profile.targetUrl,{timeoutMs:profile.timeoutMs,maxBytes:profile.maxBytes,authorization,signal});
 return{...observation,trafficBudgetBytes:echo.bodyBytesReceived+(observation.bytesRead||0),routeId:profile.routeId,routeVerified:true,egressVerified:true,expectedEgressMatched:true,egressCheckAt:echo.observedAt,measurementVerified:!profile.synthetic&&profile.identityVerified===true&&observation.status==='ok',measurementScope:profile.synthetic?'synthetic_proxy_fixture_not_service_speed':'explicit_local_proxy_scoped_http_transfer',downloadMbps:observation.status==='ok'&&observation.bodyComplete&&observation.bytesRead>0?observation.bytesRead*8/(observation.elapsedMs*1000):null,packetLossPct:null};
}
async function probeEgressQuality(proxyUrl,{authorization,timeoutMs=5000,actualCountry=null,declaredCountryCode=null,signal,requestImpl=requestViaProxy}={}){
 const capTimeout=Math.min(Math.max(Number(timeoutMs)||5000,1000),6000);
 let extraBytes=0;
 const runProbe=async(url,maxBytes=8192)=>{
  try{
   const r=await requestImpl(proxyUrl,url,{timeoutMs:capTimeout,maxBytes,authorization,readBody:true,allowNon2xx:true,signal});
   extraBytes+=Number(r?.bodyBytesReceived||r?.bytesRead||0);
   return r||{};
  }catch{return {};}
 };
 const [ipRes,chatgptRes,claudeRes,geminiRes,nfNonOrigRes,nfOrigRes,disneyRes,googleRes]=await Promise.all([
  runProbe(QUALITY_PROBE_URLS.ipWhois,8192),
  runProbe(QUALITY_PROBE_URLS.chatgpt,4096),
  runProbe(QUALITY_PROBE_URLS.claude,4096),
  runProbe(QUALITY_PROBE_URLS.gemini,8192),
  runProbe(QUALITY_PROBE_URLS.netflixNonOriginal,4096),
  runProbe(QUALITY_PROBE_URLS.netflixOriginal,4096),
  runProbe(QUALITY_PROBE_URLS.disney,8192),
  runProbe(QUALITY_PROBE_URLS.googleRisk,8192)
 ]);
 const parsedIp=parseIpQualityResponse(ipRes.body,{actualCountry,declaredCountryCode});
 const googleCaptcha=parseGoogleRiskProbe({statusCode:googleRes.statusCode??null,body:googleRes.body,location:googleRes.location});
 const ipQuality=sanitizeIpQuality(parsedIp?{...parsedIp,googleCaptcha}:{ipType:'unknown',isNative:null,riskLevel:'unknown',googleCaptcha});
 const unlocks=sanitizeUnlocks({
  chatgpt:parseChatGptProbe({statusCode:chatgptRes.statusCode??null,body:chatgptRes.body}),
  claude:parseClaudeProbe({statusCode:claudeRes.statusCode??null,body:claudeRes.body,location:claudeRes.location}),
  gemini:parseGeminiProbe({statusCode:geminiRes.statusCode??null,body:geminiRes.body,location:geminiRes.location}),
  netflix:parseNetflixProbe({nonOriginalStatus:nfNonOrigRes.statusCode??null,originalStatus:nfOrigRes.statusCode??null}),
  disney:parseDisneyProbe({statusCode:disneyRes.statusCode??null,body:disneyRes.body,location:disneyRes.location})
 });
 return {ipQuality,unlocks,extraBytes};
}
async function observeProxyEgress(profile,{secretDirectory,signal,requestImpl=requestViaProxy}={}){
 const p=require('../deploy-service/measurement-store.cjs').cleanProfile(profile);
 if(p.kind!=='egress'||!p.enabled)throw Error('enabled_egress_profile_required');
 let authorization;
 try{authorization=proxyAuthorization(p.secretRef,secretDirectory);}
 catch{return{status:'not_configured',reason:'proxy_secret_unavailable'};}
 const {body,bodyBytesReceived,...response}=await requestImpl(p.proxyUrl,EGRESS_TRACE_URL,{timeoutMs:p.timeoutMs,maxBytes:p.maxBytes,authorization,readBody:true,signal});
 const echo={...response,trafficBudgetBytes:bodyBytesReceived};
 if(echo.status!=='ok')return echo;
 const egress=echo.tlsHandshakeVerified?parseCloudflareTrace(body):null;
 if(!egress)return{...echo,status:'route_unverified',reason:'invalid_egress_trace'};
 const enableQuality=p.probeQuality===true||process.env.EGRESS_ENABLE_QUALITY_PROBES==='1';
 if(!enableQuality)return{...echo,egress};
 const {ipQuality,unlocks,extraBytes}=await probeEgressQuality(p.proxyUrl,{authorization,timeoutMs:p.timeoutMs,actualCountry:egress.countryCode,declaredCountryCode:p.declaredCountryCode||null,signal,requestImpl});
 const enrichedEgress={...egress,...(ipQuality?{ipQuality}:{}),...(unlocks?{unlocks}:{})};
 return{...echo,trafficBudgetBytes:(echo.trafficBudgetBytes||0)+extraBytes,egress:enrichedEgress};
}
module.exports={observeProxyRoute,observeProxyEgress,probeEgressQuality,requestViaProxy,proxyAuthorization};
