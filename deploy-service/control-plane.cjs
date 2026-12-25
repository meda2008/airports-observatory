'use strict';
const crypto=require('node:crypto');
const {redact}=require('./collector.cjs');
const {changesFor}=require('./diff.cjs');
const {publicUrl}=require('./public-url.cjs');
const {reportedSiteScope}=require('./standalone-worker.cjs');
const hash=s=>crypto.createHash('sha256').update(s).digest('hex');
const actor=value=>{if(typeof value!=='string'||!value.trim()||value.length>100)throw Error('需要操作人');return value.trim();};
async function inputJson(req){return require('../lib/read-utf8-json.cjs').readJsonObject(req,{tooLarge:'请求过大',invalid:'无效参数'});}
function retainedSourceRefs(catalogDb,siteId){const detail=catalogDb?.detail?.(siteId,{facts:()=>({})});if(!detail?.item||detail.item.id!==siteId)return[];return(detail.item.sources||[]).filter(s=>s.status==='retained_source_metadata'&&typeof s.id==='string').map(s=>({sourceId:s.id,sourceObservedAt:Number.isFinite(Date.parse(s.observedAt))?s.observedAt:null,url:s.url||null,sha256:s.sha256||null}));}
function createControlPlane({store,control,catalogDb,profiles=[],facts=x=>x,clock=()=>Date.now()}={}){
 const registry=new Map(profiles.map(p=>[p.siteId,p]));
 const publishedCore=siteId=>catalogDb?.coreInfo?catalogDb.coreInfo(siteId):catalogDb?.rawExport?.().catalog.find(r=>r.id===siteId)?.coreInfo;
 const runnerNameFor=mode=>mode==='standalone'?'standalone_collector':'iab_runner';
 function runtime(settings=control.getControl(),heartbeats=store.getServiceHeartbeats()){
  const mode=settings.executionMode,name=runnerNameFor(mode),h=heartbeats.find(h=>h.name===name),other=heartbeats.find(h=>h.name===runnerNameFor(mode==='standalone'?'iab_bridge':'standalone'));
  const fresh=beat=>beat&&clock()-Date.parse(beat.updatedAt)<90000;
  const scope=fresh(h)?reportedSiteScope(h.details||{}):{};
  const otherAvailable=fresh(other)&&(other.status==='connected'||other.status==='paused'&&other.details?.reason==='mode_mismatch');
  const status=!settings.engineEnabled?'paused':fresh(h)&&h.status==='connected'?'connected':otherAvailable?'mode_mismatch':'waiting';
  const reason=status==='paused'?'采集执行已暂停；不会领取新任务':status==='mode_mismatch'?'在线执行端与所选执行模式不匹配；排队不等于已执行':status==='connected'?(scope.siteId||scope.siteIds?'执行端在线，仅领取设定站点内的任务':scope.siteId===null?'执行端在线，按租约领取任务':'执行端在线，站点范围未报告；排队不等于已执行'):mode==='standalone'?'独立后台采集服务未在线，检查服务日志；排队不等于已执行':'等待 Codex 内置浏览器执行端连接；排队不等于已执行';
  return{status,connected:status==='connected',lastHeartbeat:h?.updatedAt||null,runnerName:h?.details?.runnerName||name,executionMode:mode,reason,...scope};
 }
 function brief(heartbeats){const settings=control.getControl();return{control:settings,runtime:runtime(settings,heartbeats)};}
 function inspectAuthStatus(profile){
  const cfg=profile?.config||{};
  const fs=require('node:fs'),path=require('node:path');
  let hasCredentialBinding=false,hasSavedSession=false,sessionUpdatedAt=null,gmailOtpReady=false;
  try{
   const standalone=require('./standalone-collector.cjs');
   hasCredentialBinding=!!standalone.loadCredential(cfg);
   const sessionDir=process.env.STANDALONE_SESSION_DIR||'/collector-state/browser-sessions';
   const candidates=[];
   if(typeof cfg.entryUrl==='string'&&cfg.entryUrl.startsWith('http')){
    const origin=new URL(cfg.entryUrl).origin;
    if(typeof standalone.sessionPath==='function')candidates.push(standalone.sessionPath(profile.siteId,origin,sessionDir));
   }
   candidates.push(path.join(sessionDir,'v2board-generic',profile.siteId,'session.json'));
   for(const f of candidates){
    try{const st=fs.statSync(f);if(st.isFile()&&st.size>2){hasSavedSession=true;const iso=st.mtime.toISOString();if(!sessionUpdatedAt||iso>sessionUpdatedAt)sessionUpdatedAt=iso;}}catch{}
   }
  }catch{}
  try{const g=require('./gmail-readonly-code.cjs');gmailOtpReady=g.hasSiteBinding(profile.siteId)||!!g.resolveConfiguredMailbox();}catch{}
  return{hasCredentialBinding,hasSavedSession,sessionUpdatedAt,gmailOtpReady,referralEnabled:Array.isArray(cfg.fields)&&cfg.fields.includes('referral')};
 }
 function list({q,siteId}={}){return{items:control.listProfiles({q,siteId}).map(p=>({...p,authStatus:inspectAuthStatus(p),recovery:require('./collector-recovery-actions.cjs').forProfile(p),staticValidation:registry.get(p.siteId)?.staticValidation||{status:'not_checked'}})),...brief()};}
 function status(page,checkpointPage){
  const limit=page?50:1000,offset=page?(page-1)*limit:0;
  const runs=control.listRuns({limit:page?limit+1:limit,offset});
  const checkpoints=checkpointPage?control.listCheckpoints({limit:51,offset:(checkpointPage-1)*50}):control.listCheckpoints();
  return{...brief(),runs:runs.slice(0,limit),...(page?{runPage:{page,hasMore:runs.length>limit}}:{}),
   checkpoints:checkpointPage?checkpoints.slice(0,50):checkpoints,
   ...(checkpointPage?{checkpointPage:{page:checkpointPage,hasMore:checkpoints.length>50}}:{}),events:control.listEvents({limit:100})};
 }
 const iabRunnerName=value=>String(value||'codex-iab').slice(0,100);
 function beat(runnerName,status='connected',scope={}){store.setServiceHeartbeat('iab_runner',{status,details:{runnerName:iabRunnerName(runnerName),executionMode:'iab_bridge',browser:'codex_builtin',paymentAllowed:false,...reportedSiteScope(scope)}});}
 function receive(input,{trustedRetained=false,sharedPriceProof=null}={}){
  const {jobId,token}=input;const lease=control.assertBridgeLease(jobId,token);const profile=control.getProfile(lease.siteId||lease.job?.site_id||lease.site?.id);const siteId=profile?.siteId||lease.siteId;
  if(!profile)throw Error('采集器不存在');
  const captures=(input.captures||[]);if(!Array.isArray(captures)||captures.length>8)throw Error('采集页数超限');
  const accepted=captures.map(c=>{const url=new URL(c.url);if(!['https:','http:'].includes(url.protocol)||url.username||url.password||(!trustedRetained&&!profile.config.allowedHosts.includes(url.hostname)&&!require('../lib/performance-source-policy.cjs').publicReferenceCapture(c,siteId)))throw Error('原文目的域未在本次采集器白名单');if(typeof c.body!=='string'||c.body.length>200000||!Number.isFinite(Date.parse(c.observedAt)))throw Error('原文或采集日期无效');require('../lib/capture-transfer-integrity.cjs').assertCaptureTransferIntegrity(c);const metadata=Object.fromEntries(['kerryReference','planCards','selectedFilter','orderSubmitted','paymentExecuted','fnfSelection','selectedBilling','title','links','blocks','timeMetadata','reviewedFeedbackIssue','authenticationObserved','passwordForm','verificationWidgetObserved','agreementCheckbox','representation','formFields','buttons','performanceReference'].filter(k=>c.metadata?.[k]!==undefined).map(k=>[k,c.metadata[k]]));if(['A015','A184'].includes(siteId))Object.assign(metadata,require('../lib/oix-visible-catalog-metadata.cjs').retain({url:url.href,body:c.body,metadata:c.metadata||{}}));if(sharedPriceProof)metadata.sharedOriginalMaterial=sharedPriceProof;if(siteId==='A063')Object.assign(metadata,require('../lib/forest-evidence-metadata.cjs').retain({url:url.href,body:c.body,metadata:c.metadata||{}}));Object.assign(metadata,require('./heibao-evidence-contract.cjs').retainQuoteMetadata({siteId,config:profile.config,url:url.href,metadata:c.metadata||{}}));if(trustedRetained)for(const key of ['originalSourceId','retainedArtifactSha256','retainedReplayVerified','currentCatalogHostname'])metadata[key]=c.metadata?.[key];if(c.metadata?.images!==undefined)metadata.images=require('./standalone-collector.cjs').cleanMetadata({url:c.url,images:c.metadata.images}).images||[];if(c.metadata?.headingMedia!==undefined)metadata.headingMedia=require('./standalone-collector.cjs').cleanDuyaoHeadingMedia({url:url.href,body:c.body,headingMedia:c.metadata.headingMedia});if(c.metadata?.duyaoBrandSections!==undefined)metadata.duyaoBrandSections=require('./standalone-collector.cjs').cleanDuyaoBrandSections({url:c.url,body:c.body,duyaoBrandSections:c.metadata.duyaoBrandSections});if(siteId==='A196'&&require('./biubiu-verification.cjs').configured(profile.config)&&lease.run.executionMode==='standalone'&&input.observationBasis==='standalone_browser'&&input.capabilities?.biubiuAccount?.observed===true&&input.capabilities.biubiuAccount.endpoint==='https://ccount.biubiu.club/api/v1/user/info'&&input.capabilities.biubiuAccount.accountDataExported===false&&input.capabilities.login?.status==='session_observed'&&url.href==='https://ccount.biubiu.club/#/plan'){metadata.standaloneLoginVerified=true;metadata.captureMethod='oracle_service_owned_authenticated_session';}const body=redact(c.body),id='ev-'+hash(siteId+'|'+url.href+'|'+hash(body));return{...metadata,metadata,url:url.href,body,observedAt:c.observedAt,capturedAt:c.observedAt,text:body,kind:trustedRetained?'retained_performance_reference':['authorized_account_page','verification_checkpoint','auth_checkpoint','public_performance_reference','third_party_review'].includes(c.kind)?c.kind:'operator_visible_page',evidenceId:id};});
  const base=publishedCore(siteId)||store.getSite(siteId)?.document||{};
  let extracted={patch:{},basis:'no_parser_match'},extractionError=false;
  // A validation receipt must be useful even if a site-specific parser fails.
  if(!input.checkpoint)try{extracted=require('../collection/url-collectors/index.cjs').extractKnown(accepted.filter(c=>!['verification_checkpoint','auth_checkpoint'].includes(c.kind)),{recordId:siteId,prior:base,sourceRefs:retainedSourceRefs(catalogDb,siteId)})||extracted;}catch{extractionError=true;}
  if(sharedPriceProof&&extracted.patch?.pricing)extracted.patch.pricing={...extracted.patch.pricing,sharedOriginalMaterial:sharedPriceProof,currentQuoteRevalidated:false};
  const partition=require('../lib/current-capture-fields.cjs').partitionCurrentCaptureFields(Object.fromEntries(Object.entries(extracted.patch||{}).filter(([key])=>(lease.publicReferencesOnly?profile.config.publicReferenceFields:profile.config.fields).includes(key))),accepted);const rawPatch=partition.accepted;
  const patch=require('../lib/concise-display.cjs').enrichCollectedPatch(require('../lib/site-price-business-diff.cjs').changesForSite(siteId,base,rawPatch),{prior:base});
  if(!base.website?.url&&!input.checkpoint&&!trustedRetained&&!lease.publicReferencesOnly&&profile.config.publicOnly===true&&profile.config.fields.includes('website')){
   const candidate=store.approvedCandidate?.(siteId);
   const origin=candidate&&new URL(candidate.url).origin;
   const entry=origin&&accepted.find(c=>c.kind==='operator_visible_page'&&c.body.trim()&&new URL(c.url).origin===origin&&!c.passwordForm&&!c.authenticationObserved&&!require('./standalone-collector.cjs').pageBlockType(c));
   if(entry)patch.website={url:origin+'/',status:'observed',sourceIds:[entry.evidenceId],observedAt:entry.observedAt};
  }
  const fieldCap=field=>({status:rawPatch[field]?(patch[field]?'extracted_change':'extracted_no_change'):'not_verified',reason:rawPatch[field]?'字面解析结果，仍须复核':partition.refusedFields.includes(field)?'该字段未绑定本次原文，保留旧字段并拒绝更新':'本轮未提取到可追溯字段'});
  const checkpoint=input.checkpoint?{type:String(input.checkpoint.type||'unknown').slice(0,100),url:input.checkpoint.url||profile.config.entryUrl,stage:String(input.checkpoint.stage||'entry').slice(0,100),reason:redact(String(input.checkpoint.reason||'')).slice(0,1000),requestedAction:redact(String(input.checkpoint.requestedAction||'')).slice(0,1000)}:extractionError?{type:'parser_error',url:accepted[0]?.url||profile.config.entryUrl,stage:'extract',reason:'专站解析器异常；原文保留，未生成业务事实',requestedAction:'修复对应解析器后复用留存原文验证'}:partition.refusedFields.length&&!Object.keys(rawPatch).length?{type:'parser_source_binding_failed',url:accepted[0]?.url||profile.config.entryUrl,stage:'extract',reason:'所有解析字段均未绑定本次原文；旧资料保留，未生成更新',requestedAction:'修复字段来源绑定后复用原文验证'}:null;
  const clientCaps=input.capabilities||{},nativeProof=require('./heibao-evidence-contract.cjs').runtimeProof(siteId,profile.config,clientCaps),readable=accepted.filter(c=>!['verification_checkpoint','auth_checkpoint'].includes(c.kind));
  let observedReferral=null;
  if(!checkpoint&&Array.isArray(profile.config.fields)&&profile.config.fields.includes('referral')&&profile.config.entryUrl){
   const {extractPrimaryReferralUrl}=require('../lib/referral-extractor.cjs');
   for(const c of accepted){
    if(c.kind!=='authorized_account_page')continue;
    let captureOrigin=profile.config.entryUrl;
    try{captureOrigin=new URL(c.url).origin;}catch{}
    const hit=extractPrimaryReferralUrl({body:c.body,siteOrigin:captureOrigin})||extractPrimaryReferralUrl({body:c.body,siteOrigin:profile.config.entryUrl});
    if(hit){observedReferral={url:hit,capture:c};break;}
   }
  }
  const capabilities={pageReadable:{status:readable.length?'observed':'not_verified',reason:readable.length?`${readable.length} 页可见正文已留存`:'未取得可读正文'},login:{status:clientCaps.login?.status==='session_observed'?'session_observed':clientCaps.login?.status==='login_required'?'login_required':'not_verified',reason:'会话按可见退出标识、已配置的唯一可见登录后控件或已审核的同域账户读取响应确认；仅在已批准目的地使用绑定凭据尝试正常登录。未自动注册、接受新协议或付款；专站可见验证控件按有界适配处理，验证操作不等于登录成功。'},plans:fieldCap('pricing'),payment:fieldCap('payment'),refund:fieldCap('refund'),privacy:fieldCap('privacy'),compatibility:fieldCap('compatibility'),referral:{status:observedReferral?'observed':'not_verified',reason:observedReferral?'已从已登录同域页面提取推荐链接':'本轮未提取到已登录同域推荐链接'},speed:fieldCap('speed'),stability:fieldCap('stability'),operatingHistory:fieldCap('operatingHistory'),challenge:{status:checkpoint?.type||'not_observed',reason:checkpoint?.reason||'本轮未观察到交互验证；不证明永远无需验证'}};
    const reviewModule=require('../collection/url-collectors/candidate-review-monitors.cjs'),reviewSpec=profile.config.readOnlyRecipe==='candidate_review_monitor'&&reviewModule.specs.find(s=>s.recordId===siteId),reviewCapture=reviewSpec&&accepted.find(c=>c.url===reviewSpec.reviewUrl&&c.kind==='third_party_review'&&reviewModule.section(c,reviewSpec));
   if(reviewSpec){capabilities.reviewPricing={status:reviewCapture?(patch.pricing?'extracted_change':'observed_no_price_change'):'not_verified',scope:'third_party_only',officialCurrentPriceVerified:false};capabilities.plans={status:'not_verified',reason:'本采集器只验证第三方参考报价，未验证官网套餐。'};const reported=clientCaps.officialEntry;capabilities.officialEntry={status:reported?.status==='checkpoint'?'runtime_reported_checkpoint':reported?.status==='entry_material_only'?'entry_material_only':'not_verified',checkpointType:typeof reported?.checkpoint?.type==='string'?reported.checkpoint.type.replace(/[^a-z0-9_]/gi,'').slice(0,80):null,officialPlansVerified:false};}
 if(lease.run.executionMode==='standalone'&&input.observationBasis==='standalone_browser'){const gate=require('./native-access-gate.cjs').validatedProof(clientCaps.nativeAccessGate,profile.config);if(gate)capabilities.nativeAccessGate=gate;}
 if(lease.run.executionMode==='standalone'&&input.observationBasis==='standalone_browser'){const xxyun=require('./xxyun-visible-catalog.cjs').runtimeProof(profile.config,clientCaps,accepted);if(xxyun){capabilities.xxyunAccess=xxyun.session;capabilities.serviceBrowser=xxyun.browser;capabilities.rememberMe=xxyun.rememberMe;}}
 if(checkpoint)checkpoint.requestedAction=require('./collector-recovery-actions.cjs').checkpointAction(siteId,checkpoint).requestedAction;
 const outcome=checkpoint?'blocked':Object.keys(patch).length?'proposal_created':Object.keys(rawPatch).length||reviewCapture?'no_fact_change':accepted.length?'material_saved_no_qualified_extraction':'no_material';
  const egressProof=require('./prpr-web-egress.cjs').runtimeProof(profile.config,clientCaps);if(egressProof)capabilities.webEgress=egressProof;if(clientCaps.referenceCollection&&['partial_blocked','observed'].includes(clientCaps.referenceCollection.status)){capabilities.referenceCollection={status:clientCaps.referenceCollection.status,checkpointTypes:(clientCaps.referenceCollection.checkpointTypes||[]).filter(x=>typeof x==='string'&&/^[a-z0-9_]{1,80}$/.test(x)).slice(0,8),officialValidationUnchanged:true};}if(nativeProof){capabilities.nativeApi=nativeProof;capabilities.login.reason='原生账户状态接口验证成功；后台私有会话，未读取桌面浏览器Cookie。';}if(nativeProof&&siteId==='A053')capabilities.login.reason='Normal authentication and protected plan read succeeded; unauthenticated control was rejected. Account identity details were not collected.';const publicNativeMode=input.observationBasis==='standalone_native_api'&&lease.run.executionMode==='standalone'&&(require('./tag-public-catalog.cjs').configured(profile.config)||require('./held-auth-public-catalog.cjs').configured(profile.config)||require('./ninja-public-catalog.cjs').configured(profile.config)||require('./flower-public-catalog.cjs').configured(profile.config)||require('./ninecloud-public-catalog.cjs').configured(profile.config)||require('./linkcube-public-catalog.cjs').configured(profile.config)||require('./cyberguard-native-config.cjs').configured(profile.config)||require('./dragonfly-public-plans.cjs').configured(profile.config)||require('./public-change-policy.cjs').configured(profile.config)||require('./prpr-public-capabilities.cjs').configured(profile.config)||require('./jms-public-catalog.cjs').configured(profile.config)||(require('./gateway-native-readonly.cjs').configured(profile.config)&&!profile.config.nativeAccountConsent)||require('./xxyun-public-client-config.cjs').configured(profile.config));if(publicNativeMode){capabilities.login={status:'not_verified',reason:'仅读取官网声明的公开配置，未提交账号，未验证登录。'};if(clientCaps.nativeContract?.status==='public_backend_readable')capabilities.nativeContract={status:'public_backend_readable',captchaDeclared:clientCaps.nativeContract.captchaDeclared===true};}if(publicNativeMode&&['A004','A014','A024','A038','A165','A176','A178'].includes(siteId)){capabilities.login.reason='正常匿名读取官网公开HTML，未提交账号，未验证登录。';if(clientCaps.publicCatalog?.status==='fresh_unauthenticated_http_get')capabilities.publicCatalog={status:'fresh_unauthenticated_http_get'};}if(publicNativeMode&&['A034','A023'].includes(siteId)&&clientCaps.nativeContract?.authenticationSupplied===false)capabilities.nativeContract={...(capabilities.nativeContract||{}),authenticationSupplied:false};const basis=input.observationBasis==='retained_reparse'?'retained_reparse':input.observationBasis==='standalone_native_api'&&(nativeProof||publicNativeMode||require('./two-site-native-login.cjs').configured(profile.config))&&lease.run.executionMode==='standalone'?'standalone_native_api':input.observationBasis==='standalone_browser'&&lease.run.executionMode==='standalone'?'standalone_browser':'live_browser';capabilities.dataBasis={status:basis,reason:basis==='standalone_native_api'?(nativeProof?'独立后台经正常账号认证读取原生接口原始JSON':'独立后台读取原生公开接口；未确认账号认证'):basis==='retained_reparse'?'复用保留原文和原采集时间，未重新访问网站':basis==='standalone_browser'?'独立后台浏览器本次可见页面观察':'本次内置浏览器可见页面观察'};if(siteId==='A206'&&nativeProof){capabilities.login.reason='正常原生认证及受保护账户状态已确认；只持久保存私有令牌，不保存浏览器明文密码。';capabilities.dataBasis.reason='官网原生编码响应及官方客户端解码资料；编码原文、解码依据和计费单位分别保留，不是实测或成交价。';}if(basis==='standalone_browser'&&profile.config.publicOnly===true&&profile.config.auth?.mode!=='login'&&clientCaps.anonymousContext?.status==='fresh_without_credentials'&&accepted.every(c=>!c.metadata?.authenticationObserved&&!c.metadata?.passwordForm)){capabilities.anonymousContext={status:'fresh_without_credentials'};capabilities.login.reason='匿名公开采集，不要求账号；未加载已有私有会话或提交凭据，不将其计作登录成功。';}if(basis==='retained_reparse')capabilities.challenge={status:'not_retested',reason:'未重新访问网站；不能据原文重解析断言原CF或验证码已解除'};
  const retained=accepted.map(({url,body,observedAt,kind,metadata})=>({url,body,observedAt,kind,metadata}));
  let acceptedResult;
  try{acceptedResult=control.acceptBridgeResult(jobId,token,{captures:retained,patch:checkpoint?{}:patch,outcome:{status:outcome,basis},capabilities,checkpoint,blocker:checkpoint?.type||null,retainedSourceAdmission:trustedRetained,actor:lease.run.executionMode==='standalone'?'standalone_collector':'codex_iab_runner'});}catch(error){if(!/^(?:Patch requires (?:nonempty sourceIds|evidence from current captures)|Unbound (?:catalog )?patch source)$/.test(error.message))throw error;const reason='解析结果缺少本次原文绑定或引用了未确认来源；原文保留，业务字段未提交';for(const field of ['plans','payment','refund','privacy','compatibility','speed','stability','operatingHistory'])capabilities[field]={status:'not_verified',reason};return control.acceptBridgeResult(jobId,token,{captures:retained,patch:{},outcome:{status:'parser_source_binding_failed',basis},capabilities,blocker:'parser_source_binding_failed',checkpoint:{type:'parser_source_binding_failed',url:accepted[0]?.url||profile.config.entryUrl,stage:'extract',reason,requestedAction:'修正本站解析器的来源绑定后复用原文重解析'},actor:'codex_iab_runner'});}
  if(observedReferral&&typeof store.setReferral==='function'){
   try{
    const ev=store.saveEvidence({siteId,url:observedReferral.capture.url,body:observedReferral.capture.body,observedAt:observedReferral.capture.observedAt,kind:'authorized_account_page'});
    store.setReferral({siteId,url:observedReferral.url,disclosure:'此链接来自维护者本人账号；通过链接注册或购买，维护者可能获得返佣。推荐收益不参与数据判断或价格排序。',evidenceId:ev.evidenceId});
   }catch{}
  }
  return acceptedResult;
 }
 function receiveReplay(job,captures,who,options){
  try{return receive({jobId:job.jobId,token:job.token,captures,observationBasis:'retained_reparse'},options);}
  catch(error){
   try{control.completeBridge(job.jobId,job.token,{status:'blocked',blocker:'retained_reparse_failed',capabilities:{dataBasis:{status:'retained_reparse'}},actor:who});}catch{}
   throw error;
  }
 }
 function reparseRetained(siteId,runId,{reviewer,partialSourceOnly=false}={}){
  const who=actor(reviewer),run=control.getRun(runId);
  if(!run||run.siteId!==siteId||!['completed','awaiting_semantic_review','blocked','review_approved','review_rejected'].includes(run.status))throw Error('需要本站有正文的原采集记录');
  if(!control.getControl().engineEnabled)throw Error('执行已暂停，请先启用后复用原文');
  const {replayCaptureKind}=require('../lib/reparse-observation-admission.cjs');
  const captures=control.listRunObservations(run.jobId,siteId).flatMap(o=>{
   const kind=replayCaptureKind(o,run,o,o.metadata);
   return kind?[{url:o.url,body:o.body,kind,observedAt:o.observedAt,metadata:o.metadata}]:[];
  }).sort((a,b)=>Date.parse(a.observedAt)-Date.parse(b.observedAt));
  if(!captures.length)throw Error('未找到绑定原任务的正文');
  const job=control.startRetainedReplay({siteId,collectionScope:run.collectionScope,actor:who,worker:'retained_reparse',...(partialSourceOnly&&{partialSourceOnly:true,executionMode:'standalone'})});
  return receiveReplay(job,captures,who);
 }
 function reparseSameWebsite(siteId,sourceRunId,{reviewer}={}){
  const who=actor(reviewer),settings=control.getControl();
  if(settings.executionMode!=='standalone')throw Error('standalone_execution_required');
  if(!settings.engineEnabled)throw Error('execution_paused');
  const prepared=require('../lib/same-website-price-replay.cjs').prepare({targetSiteId:siteId,sourceRunId,store,control,catalogDb,now:clock()});
  const job=control.startRetainedReplay({siteId,actor:who,worker:'same_website_retained_price_replay',executionMode:'standalone'});
  return receiveReplay(job,prepared.captures,who,{sharedPriceProof:prepared.proof});
 }
 async function handle(req,res,url,send){const route=url.pathname;
  if(req.method==='GET'&&route==='/api/admin/collectors'){send(res,200,list(Object.fromEntries(url.searchParams)));return true;}
  if(req.method==='GET'&&route==='/api/admin/performance/monitor'){const siteIds=url.searchParams.get('sites')?.split(',');if(siteIds?.some(id=>!/^A\d{3}$/.test(id)))throw Error('Explicit site IDs required');const sites=control.listProfiles().map(p=>store.getSite(p.siteId)).filter(Boolean);send(res,200,require('../lib/performance-monitor.cjs').monitorWithDiscovery({profiles:control.listProfiles(),sites,control:control.getControl(),runtime:runtime(),jobs:store.listJobs({limit:500}),proposals:store.listProposals({limit:500}),checkpoints:control.listCheckpoints({limit:500}),siteIds,now:clock()}));return true;}
  if(req.method==='GET'&&route==='/api/admin/collection/status'){
   const page=url.searchParams.get('page'),checkpointPage=url.searchParams.get('checkpointPage');
   if([page,checkpointPage].some(value=>value!==null&&(!/^\d{1,5}$/.test(value)||Number(value)<1)))throw new SyntaxError('无效分页');
   send(res,200,status(Number(page),Number(checkpointPage)));
   return true;
  }
  const proposalMatch=route.match(/^\/api\/admin\/proposals\/([^/]+)$/);
  if(req.method==='GET'&&proposalMatch){const id=decodeURIComponent(proposalMatch[1]),p=store.getProposal?store.getProposal(id):store.listProposals().find(p=>p.id===id);if(!p){send(res,404,{error:'提案不存在'});return true;}const site=store.getSite(p.siteId),current=publishedCore(p.siteId)||site?.document||{},before=Object.fromEntries(Object.keys(p.patch).filter(k=>current[k]!==undefined).map(k=>[k,current[k]]));send(res,200,{...p,before:facts(before),patch:facts(p.patch),after:facts({...before,...p.patch}),currentRevision:site?.revision,limitation:'仅列提案涉及字段；before为当前已发布事实。版本不一致时禁止批准，需重新采集或复核。'});return true;}
  if(req.method!=='POST'||!(/^\/api\/admin\/collection\//.test(route)||/^\/api\/admin\/collectors\//.test(route)))return false;
  const input=await inputJson(req);
  if(route==='/api/admin/collection/control'){send(res,200,{control:control.setControl({...input,actor:actor(input.actor)}),runtime:runtime()});return true;}
  if(route==='/api/admin/collection/runner/heartbeat'){beat(input.worker,input.status==='disconnected'?'disconnected':'connected',input);send(res,200,brief());return true;}
  if(route==='/api/admin/collection/runner/claim'){beat(input.worker,'connected',{siteId:input.siteId??null});const job=control.claimBridge({worker:iabRunnerName(input.worker),leaseMs:180000,siteId:input.siteId,executionMode:'iab_bridge'});send(res,200,{job,...brief()});return true;}
  if(route==='/api/admin/collection/runner/renew'){send(res,200,{job:control.renewBridge(input.jobId,input.token,{leaseMs:180000})});return true;}
  if(route==='/api/admin/collection/runner/cancelled'){send(res,200,control.acknowledgeCancellation(input.jobId,input.token,{actor:'codex_iab_runner'}));return true;}
  if(route==='/api/admin/collection/runner/result'){
   const result=receive(input);
   if(result.run.executionMode==='iab_bridge'){
    const previous=store.getServiceHeartbeats().find(h=>h.name==='iab_runner')?.details;
    const name=iabRunnerName(input.worker||previous?.runnerName);
    beat(name,'connected',name===previous?.runnerName?previous:undefined);
   }
   send(res,200,result);return true;
  }
  if(route==='/api/admin/collectors/validate-all'){const who=actor(input.actor),items=control.listProfiles().map(p=>{if(!p.enabled)return{siteId:p.siteId,status:'disabled_not_run'};if(input.force!==true&&p.lastValidation?.finishedAt&&p.lastValidation.profileRevision===p.revision&&clock()-Date.parse(p.lastValidation.finishedAt)<3600000)return{siteId:p.siteId,status:'already_validated_recently',runId:p.lastValidation.runId};try{return{siteId:p.siteId,...control.enqueue({siteId:p.siteId,purpose:'validation',actor:who})};}catch{return{siteId:p.siteId,status:'enqueue_blocked'};}});send(res,202,{items,...brief()});return true;}
  const reconcile=route.match(/^\/api\/admin\/collectors\/(A\d{3})\/reconcile-checkpoints$/);if(reconcile){send(res,200,control.reconcileVerifiedCheckpoints({siteId:reconcile[1],runId:input.runId,actor:actor(input.actor),dryRun:input.dryRun!==false}));return true;}
  const sharedPrice=route.match(/^\/api\/admin\/collectors\/(A\d{3})\/reuse-current-prices$/);if(sharedPrice){send(res,200,reparseSameWebsite(sharedPrice[1],input.sourceRunId,{reviewer:input.actor}));return true;}
  const reparse=route.match(/^\/api\/admin\/collectors\/(A\d{3})\/reparse$/);
  if(reparse){send(res,200,reparseRetained(reparse[1],input.runId,{reviewer:input.actor}));return true;}
  const site=route.match(/^\/api\/admin\/collectors\/(A\d{3})\/(config|validate|collect)$/);
  if(site){const who=actor(input.actor),result=site[2]==='config'?control.updateProfile(site[1],{config:input.config,expectedRevision:input.expectedRevision,actor:who}):control.enqueue({siteId:site[1],purpose:site[2]==='collect'?'managed_collection':'validation',actor:who});send(res,site[2]==='config'?200:202,result);return true;}
  const job=route.match(/^\/api\/admin\/collection\/jobs\/([^/]+)\/(cancel|retry)$/);
  if(job){const action=job[2]==='cancel'?control.cancelJob:control.retryJob;send(res,200,action(decodeURIComponent(job[1]),{actor:actor(input.actor)}));return true;}
  if(route==='/api/admin/collection/checkpoints/clear'){send(res,200,control.clearCheckpoints({siteId:input.siteId,scope:input.scope||'all',actor:actor(input.actor),reason:input.reason}));return true;}
  const checkpointClear=route.match(/^\/api\/admin\/collection\/checkpoints\/([^/]+)\/clear$/);
  if(checkpointClear){send(res,200,control.clearCheckpoint(decodeURIComponent(checkpointClear[1]),{actor:actor(input.actor),reason:input.reason}));return true;}
  const checkpoint=route.match(/^\/api\/admin\/collection\/checkpoints\/([^/]+)\/resume$/);
  if(checkpoint){send(res,202,control.resumeCheckpoint(decodeURIComponent(checkpoint[1]),{actor:actor(input.actor)}));return true;}
  return false;
 }
 return{handle,brief,status,list,receive,reparseRetained,reparseSameWebsite};
}
module.exports={createControlPlane,inputJson,retainedSourceRefs};
