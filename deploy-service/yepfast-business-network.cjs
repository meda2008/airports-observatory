'use strict';
// Public native client Dd0CyAEC.js sha256 a562c0494a7ee7c4be70941fdd23d3fb857be9260ccb3d3baac569ab444f1f36
// declares these API bases. User explicitly approved all three on 2026-11-17.
// The client's IP fallback is deliberately excluded. No order/payment writes.
const entryOrigin='https://portal.yepfast.cc',origins=['https://cdn.yepfast.cc','https://lc-cdn.yepfast.cc','https://cf-cdn.yepfast.cc'];
const loginPath='/yep/api/v1/passport/auth/login';
const reads=new Set(['/yep/api/v1/guest/comm/config','/yep/api/v1/user/info','/yep/api/v1/user/comm/config','/yep/api/v1/user/plan/fetch','/yep/api/v1/user/notice/fetch','/yep/api/v1/user/order/getPaymentMethod']);
function validConsent(c,{siteId=c?.recordId}={}){try{const a=c.businessApiConsent;return siteId==='A048'&&c.recordId==='A048'&&new URL(c.entryUrl).origin===entryOrigin&&a&&typeof a==='object'&&!Array.isArray(a)&&Object.keys(a).sort().join(',')==='backendOrigins,confirmation,contract,login,readOnly,recordedAt'&&a.contract==='yepfast_declared_api_v1'&&a.confirmation==='user_reply_call_df5c2a39279f4b7bb1f24d4ccbed28dc'&&a.login===true&&a.readOnly===true&&Number.isFinite(Date.parse(a.recordedAt))&&Array.isArray(a.backendOrigins)&&a.backendOrigins.length===3&&JSON.stringify([...a.backendOrigins].sort())===JSON.stringify([...origins].sort())&&origins.every(o=>c.allowedHosts?.includes(new URL(o).hostname));}catch{return false;}}
function configured(c){return !!validConsent(c);}
function backend(url){try{const u=new URL(url);return u.protocol==='https:'&&!u.username&&!u.password&&!u.port&&origins.includes(u.origin)?u:null;}catch{return null;}}
function readRequest(req,c){if(!configured(c)||req.isNavigationRequest?.())return false;const u=backend(req.url());if(!u||u.hash)return false;const method=req.method();if(method==='OPTIONS'&&u.pathname===loginPath)return !u.search;if(!['GET','HEAD','OPTIONS'].includes(method)||!reads.has(u.pathname))return false;return [...u.searchParams].every(([k,v])=>['_t','page','page_size','size'].includes(k)&&/^\d{1,16}$/.test(v));}
function authRequest(req,c,credential){if(!configured(c)||req.isNavigationRequest?.()||req.method()!=='POST'||credential?.origin!==entryOrigin)return false;const u=backend(req.url());if(!u||u.pathname!==loginPath||u.search||u.hash)return false;const body=req.postData?.();if(typeof body!=='string'||body.length>2048)return false;let value;try{value=JSON.parse(body);}catch{return false;}return value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).sort().join(',')==='email,password'&&(body.match(/"(?:email|password)"\s*:/g)||[]).length===2&&typeof value.email==='string'&&typeof value.password==='string'&&value.email===credential.email&&value.password===credential.password;}
function contextOptions(c){return configured(c)?{locale:'zh-CN'}:{};}
async function collectNative({config,credential,sessionDir,beforePage=async()=>{},jobBudgetMs=35000,clock=Date.now,transport=fetch}={}){
 const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
 const sha=s=>crypto.createHash('sha256').update(s).digest('hex');
 const captures=[],started=clock();let signinRequests=0,accessRequests=0,priceRequests=0,recovered=false,sessionMode='cold_login';
 const block=(type,reason)=>({captures,checkpoint:{type,url:entryOrigin,stage:'native_api',reason},capabilities:{login:{status:'not_verified'},nativeApi:{sessionMode,signinRequests,accessRequests,priceRequests}},ordersCreated:0,paymentExecuted:false,browser:'service_native_api'});
 if(!configured(config)||credential?.origin!==entryOrigin)return block('yepfast_consent_or_credential_missing','缺少 YepFast 授权或同域凭据');
 const dir=path.join(sessionDir,'yepfast-native'),file=path.join(dir,'A048.json'),journal=path.join(dir,'receipts',crypto.randomUUID());
 fs.mkdirSync(journal,{recursive:true,mode:0o700});
 const binding=sha(entryOrigin+'|'+origins[0]+'|'+credential.email+'|'+credential.password);
 let state;try{state=JSON.parse(fs.readFileSync(file,'utf8'));if(state.binding!==binding||typeof state.auth!=='string'||!state.auth)state=null;}catch{}
 if(state)sessionMode='cached_session';
 const apiBase=origins[0];
 async function call(p,method='GET',bodyObj){
  await beforePage();const left=jobBudgetMs-(clock()-started);if(left<1000)throw Error('yepfast_budget_exhausted');
  const url=apiBase+p,headers={Accept:'application/json',...(state?{Authorization:state.auth}:{})};
  const opts={method,headers,redirect:'error',signal:AbortSignal.timeout(Math.min(12000,left))};
  if(bodyObj){headers['content-type']='application/json';opts.body=JSON.stringify(bodyObj);}
  const r=await transport(url,opts),body=await r.text(),observedAt=new Date(clock()).toISOString();
  fs.writeFileSync(path.join(journal,sha(p).slice(0,10)+'-'+crypto.randomUUID()+'.json'),JSON.stringify({url,status:r.status,body,observedAt}),{mode:0o600});
  let value;try{value=JSON.parse(body);}catch{}
  return {url,status:r.status,body,value,observedAt};
 }
 try{
  const g=await call('/yep/api/v1/guest/comm/config');
  if(g.status!==200||!g.value?.data)throw Error('yepfast_guest_unverified');
  if([g.value.data.is_captcha,g.value.data.is_recaptcha,g.value.data.geetest_enable,g.value.data.turnstile_enable].some(v=>v===1||v==='1'||v===true))throw Error('yepfast_interactive_verification_required');
  async function signin(){
   if(signinRequests++)throw Error('yepfast_login_retry_limit');
   const r=await call(loginPath,'POST',{email:credential.email,password:credential.password});
   if(r.status!==200||typeof r.value?.data?.auth_data!=='string'||!r.value.data.auth_data)throw Error('yepfast_authentication_rejected');
   state={binding,auth:r.value.data.auth_data};
  }
  if(!state)await signin();
  let info=await call('/yep/api/v1/user/info');accessRequests++;
  if([401,403].includes(info.status)&&signinRequests===0){state=null;await signin();recovered=true;info=await call('/yep/api/v1/user/info');accessRequests++;}
  if(info.status!==200||info.value?.data?.email?.toLowerCase()!==credential.email.toLowerCase())throw Error('yepfast_session_unverified');
  const safe=r=>![credential.email,credential.password,state.auth].some(x=>x&&r.body.includes(x));
  const plans=await call('/yep/api/v1/user/plan/fetch');priceRequests++;
  if(plans.status!==200||!Array.isArray(plans.value?.data)||!plans.value.data.length||!safe(plans))throw Error('yepfast_plan_schema_changed');
  captures.push({url:plans.url,body:plans.body,observedAt:plans.observedAt,kind:'authorized_account_page',metadata:{representation:'original_native_plan_http_json',portalOrigin:entryOrigin,operation:'read_quote_only',authenticationObserved:true}});
  if(config.fields?.includes('referral'))try{let inv=await call('/yep/api/v1/user/invite/fetch');if(inv.status===200&&Array.isArray(inv.value?.data?.codes)&&!inv.value.data.codes.length){try{await call('/yep/api/v1/user/invite/save');inv=await call('/yep/api/v1/user/invite/fetch');}catch{}}if(inv.status===200&&Array.isArray(inv.value?.data?.codes)&&inv.value.data.codes.length&&safe(inv)){captures.push({url:inv.url,body:inv.body,observedAt:inv.observedAt,kind:'authorized_account_page',metadata:{representation:'original_native_invite_http_json',authenticationObserved:true}});}}catch{}
  const tmp=file+'.'+crypto.randomUUID();fs.writeFileSync(tmp,JSON.stringify({...state,lastVerifiedAt:plans.observedAt}),{mode:0o600,flag:'wx'});fs.renameSync(tmp,file);
  return {captures,checkpoint:null,capabilities:{login:{status:'session_observed'},nativeApi:{status:'verified',authenticatedCheck:'user_info',accountIdentityVerified:true,sessionMode,recovered,signinRequests,accessRequests,priceRequests}},ordersCreated:0,paymentExecuted:false,browser:'service_native_api'};
 }catch(e){return block(/^yepfast_[a-z_]+$/.test(e.message)?e.message:'yepfast_transport_failed','YepFast 原生只读接口采集未完成；私有回执已保留，未建单或付款。');}
}
module.exports={validConsent,configured,backend,readRequest,authRequest,contextOptions,collectNative,origins,entryOrigin,loginPath,readPaths:[...reads]};
