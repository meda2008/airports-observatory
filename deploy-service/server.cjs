'use strict';
const http=require('node:http'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {makeCatalogServiceProvider}=require('../lib/catalog-service.cjs');
const {readJsonObject}=require('../lib/read-utf8-json.cjs');
const {makeNeedsSearch}=require('../lib/needs-search.cjs');
const {readProxyIdentity,normalizeIp}=require('./proxy-identity.cjs');
const deltaKeys=v=>{const k=Object.keys(v.patch||{}).filter(k=>['website','pricing','payment','refund','privacy','compatibility','promotions','trial','speed','stability','operatingHistory'].includes(k));return k.length?k:Object.keys(v.after||{});};
const pick=(v,keys)=>Object.fromEntries(keys.filter(k=>v?.[k]!==undefined).map(k=>[k,v[k]]));
function safeText(value){if(Array.isArray(value))return value.slice(0,40).map(safeText);if(typeof value!=='string')return value===null||typeof value==='number'||typeof value==='boolean'?value:undefined;return value.replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi,'[邮箱已隐藏]').replace(/((?:password|passwd|token|session|secret|authorization|密码|令牌)\s*[=:：]\s*)(?:Bearer\s+)?[^\s,;，；<>"']+/gi,'$1[已隐藏]');}
function safeFactUrls(value){if(!value||typeof value!=='object')return value;for(const[k,v]of Object.entries(value)){if(['url','sourceUrl','previousUrl','imageUrl'].includes(k)&&typeof v==='string')value[k]=require('./public-url.cjs').publicUrl(v);else if(v&&typeof v==='object')safeFactUrls(v);}return value;}
const CONDITION_KEYS=['summary','statement','conditions','restrictions','scope','amount','currency','currencySymbol','sourceIds','sourceId','sourceObservations','observedAt','url','sha256','historical','reverifiedThisObservation','value','priorPlanObservedAt'];
// Performance/history are reviewed factual material, not a free-form account
// export. This allowlist deliberately excludes identity, credentials and raw HTML.
const PERFORMANCE_KEYS=['conciseDisplay','userTestReports','attributionBasis','latencyUnit','articlePublishedDate','publicationLocalTime','publicationTimeZone','reportedNodeCount','reportedAvailableNodeCount','reportedFailedNodeCount','nativeDateLiteral','retainedReplayVerified','retainedArtifactSha256','retainedOriginalObservedAt','laterNoticeOverridesEarlierClientScope','originalAuthenticationObserved','currentOfficialOrigin','reviewedOfficialOrigins','nativeDestinationOrigin','downloadMbps','downloadMbpsQuantiles','p10','p50','p90','p95','availabilityPct','packetLossPct','synthetic','measurementOrigin','scope','testTarget','limitation','sampleQuantileDefinition','latencyDefinition','applicationBytesPerSample','latencyMsQuantiles','windowDurationSeconds','expectedSlots','missingSlots','operatorMeasuredClaims','quotedReportedValueMbps','sourceAuthenticationObserved','retainedOnly','publicScheduleAllowed','plannedRecoveryQuote','plannedRecoveryVerified','affectedScope','publishedLabel','undatedRecoveryQuote','undatedRecoveryPairedWithEvent','ipv6ScopeCounterquote','ipv6AdviceConsistencyVerified','nativePublishedAt','publicationClockBasis','attachmentBytesAvailable','originalTestDateKnown','publicationContentHistoricalAuthenticityVerified','snapshotDisplayedAt','snapshotDisplayedDate','snapshotDisplayedClockLiteral','snapshotClockAuthenticityVerified','dateSemantics','throughputTestedAt','optimalResolution','locationVerified','comments','reportedAtLocal','nativeDateTime','actualOccurredAt','actualRecoveryAt','operatorCauseVerified','commentId','author','permalink','permalinkBasis','ownScope','supplementaryImageContext','literalImageOfficialUrl','currentCatalogHost','aliasRelationVerified','countsAsVerifiedSpeed','description','retainedSourceReuse','newIndependentDiscovery','sharedServiceRecordIds','repeatedAnnouncementCopies','announcementCardQuote','announcementCardLocators','sourceWasRecaptured','currentEffectivenessVerified','linkedChannelReports','currentServiceAttributionVerified','countsAsVerifiedStability','currentHistoricalIdentityVerified','counterevidence','oldOfficialBacklink','currentOfficialHost','aliasRelationVerified','httpRedirectVerified','backlinkCurrentHostMatches','independentSourceCount','candidateServiceName','candidateServiceHostname','currentCandidateOnly','legacyRecordIdentityVerified','legacyContinuityVerified','legalEntityContinuityVerified','sourceOriginalObservedAt','selectionScope','clientLiteral','literalOfficialUrlMention','alternatePrimaryRouteHostname','undatedImageReports','originalArticleObservedAt','originalImageObservedAt','displayedRows','displayRows','numericDisplayRows','missingDisplayRows','columnHeaders','columnMeanings','testedAtPrecision','rateUnit','aggregateValue','visualLiteralTranscriptionChecked','eligibleForSpeedRanking','imageArtifacts','firstDisplayRow','lastDisplayRow','numericCellsPresent','displayRow','publisherRowLabel','protocolAsPrinted','unitsAsPrinted','originalValues','headersAsPrinted','publisherSummaryAsPrinted','publisherToolClaim','reportedLocalTime','reportedTimeZone','timeZoneOffset','exactTestInstant','currentCatalogHostname','currentNativeLink','protocolChangeQuote','protocolChangeSourceLocator','dateApproximate','row1','row65','row69','mean','max','protocol','httpsLatency','relatedStatements','dateEvidence','datePrecision','currentNamespaceOnly','nativeDestinationHostname','publisherPerformanceSnapshots','reportedNodeRanges','targetAvailabilityPercent','achievedAvailabilityPercent','measurementWindow','calculationDefinition','breachRemedy','applicablePlanLabels','sourceLocators','minMbps','maxMbps','overallMeanMbps','overallMedianMbps','publisherSessionDate','publisherNetworkLabel','publisherClaimedRowCount','manuallyObservedImageRows','manuallyObservedImageRowsAreVerifiedNodes','nonGeographicRemarkRowsObserved','imageDisplayedMinimumRowMeanMbps','imageDisplayedMaximumRowMeanMbps','imageMeanColumnLabel','imageMaximumColumnLabel','imageLocalTimeLabel','imageTimezoneLabel','timezoneOffsetVerified','imageBackendLabel','threadCount','metadataConflicts','count','conflictsResolved','rankingEligible','metricsQuote','metricsSourceLocator','dataDateBasis','trendDisplayRange','aggregationFormula','publisherSessionQuote','publisherSessionSourceLocator','trendQuote','trendSourceLocator','nativeOfficialLink','nativeOfficialLinkLocator','nativeDestinationUrl','nativeDestinationObservedAt','currentOfficialUrlAtReview','postUrl','sourceRepresentation','sourceCaptureFileSha256','imageCaption','imageCaptionSourceLocator','imageCaptionBasis','imageCaptionIsRoundedSummary','claimedIntraYearWording','claimOriginUrl','claimOriginQuote','claimOriginObservedAt','claimOriginBodySha256','claimOriginSourceLocator','dependencyGroup','sourceIndependenceVerified','currentOfficialHostname','identitySourceUrl','identityObservedAt','identityBodySha256','sectionHeading','sectionLocator','downloadLoadedLatencyMs','uploadLoadedLatencyMs','testDateQuote','testDateSourceLocator','declaredTimeOfDay','testSnapshotCount','observedImageUrl','imageAlt','reportedTimePrecision','timezone','occurredAt','durationMinutes','attribution','speedTestReports','thirdPartyStatusReports','platform','uploadMbps','latencyMs','loadedLatencyMs','dateEvidenceKind','testWindowStart','testWindowEnd','dateQuote','dateSourceLocator','events','reportedTime','reportedApproximateTime','publisherClaimedManualConfirmation','eventEpoch','outageDurationMs','currentEntryContinuityVerified','historicalIdentityVerified','nativeImageLinkLocator','reportedRecordedDays','reportedAvailabilityNullReason','reportedMeanLatencyNullReason','valueIsApproximate','resolutionLabel','nativeImageUrl','current','reportedValidDays','reportedExpectedDays','reportedTotalItems','reportedOnlineItems','reportedUnavailableItems','publisherIndependenceVerified','latencyProtocol','latencyTarget','dataDatePrecision','availabilityLabel','identityQuote','identitySourceLocator','dataDateQuote','dataDateSourceLocator','countsQuote','countsSourceLocator','latencyQuote','latencySourceLocator','methodQuotes','videoReports','thirdPartyMonitorReports','nodeLabel','publisherAssignedNodeLocation','valueKbps','resolution','width','height','fps','bufferSeconds','droppedFrames','totalFrames','declaredApproximateTimeWindow','exactPerImageTimestamp','accessBandwidth','probeLocation','actualVideoProxyClientVersion','videoSnapshotCount','imageAuthenticityVerified','rawMeasurementLogsVerified','currentSpeedVerified','affiliateDisclosure','imageLabel','imageLinkBasis','imageLinkLocator','methodologyQuote','sourceMethodology','reportedAvailabilityPercent','reportedMeanLatencyMs','reportedWindowDays','availabilityDefinition','dataDate','validDays','totalDays','methodObservedAt','methodBodySha256','methodSourceUrl','probeNetwork','probeProtocol','nodeCountMeaning','currentStabilityVerified','id','status','summary','basis','reason','label','metric','statistic','value','valueText','valueMbps','unit','scope','testedAt','publishedAt','pageUpdatedAt','observedAt','createdAt','asOf','region','network','timeWindow','methodology','sampleCount','nodeCount','publisher','sourceIds','sourceId','sourceUrl','url','sourceLocator','sourceBodySha256','bodySha256','sha256','quote','kind','start','end','quoteSha256','identityQualification','independentMeasurement','independentlyVerified','measured','observations','externalReports','verifiedReports','reportAssessments','reviewedIssueSignals','rejectedSignals','recentIssues','operatorReports','recoveryClues','identityUnresolvedReports','advertised','metrics','limitations','limitation','affiliateBinding','relation','matchType','sourceGroup','canonicalSourceGroup','originalSourceGroup','rejectedObservationCount','downloadMedianMbps','medianMbps','latencyMedianMs','jitterMs','availabilityPercent','windowStart','windowEnd','recentWindow','searchComplete','complaintRate','zeroMatchesMeansZeroComplaints','operatorIdentityVerified','identityVerified','eligibleForComparison','measurementVerified','continuousOperationVerified','independentHistoricalArchiveVerified','startDate','startYear','yearsSinceStart','yearRange','claimedFoundedAt','claimedFoundedAtPrecision','claimedFoundedAtNullReason','earliestEvidenceAt','evidenceDateBasis','earliestEvidencePrecision','elapsedSinceEarliestEvidence','fullYears','interpretation','claimText','claimType','ageBasis','continuityBasis','continuitySourceIds','isEstablished','establishedCriterion','establishedSourceIds','historyStatements','primaryHistoryStatements','historicalClaims','literalChecked','date','imageReports','imageSha256','imageUrl','imageWidth','imageHeight','regionalReports','regions','name','originalValueMBps','threadCount','operatorStatusReports','operatorSlaClaims','targetAvailabilityPercent','claimedAvailabilityPercent','windowDays','datePrecision','exclusions','canonicalServiceId','supersedes','correctionPendingReview','contentSignature','testTime','fields','selectedField','derivedBodySha256','derivationChain','duplicateCatalogRecordIds','dateEvidence','postUrl','postTextSha256','latencyReports','rows','networkContexts','access','location','testWindow','testPlatform','testClient','probeTargets','roundsPerTarget','timeoutMs','concurrency','qualifiedNodes','candidateNodes','sampleSuccessPct','cloudflare','google','weightedMs','fastestMs','typicalMs','publicationQuote','publicationSourceLocator','methodologySourceLocator','imageCandidates','nativeImageUrl','claimedTestDate','publisherClaimedNetwork','claimedTimeWindow','claimSubject','currentOperatingServiceIdentityVerified','operatorTestReports','probe','flowCount','aggregation','testWindowQuote','testWindowSourceLocator','networkQuote','networkSourceLocator','scopeQuote','scopeSourceLocator','testedAtPrecision','windowPrecision','policyDateType','policyContextQuote'];
const PERFORMANCE_KEY_ORDER=new Map([...new Set(PERFORMANCE_KEYS)].map((key,index)=>[key,index]));
function publicPerformance(value,depth=0,field=null){if(depth>8)return undefined;if(Array.isArray(value))return value.slice(0,field==='displayRows'?100:40).map(v=>publicPerformance(v,depth+1));if(value&&typeof value==='object')return Object.fromEntries(Object.keys(value).filter(k=>value[k]!==undefined&&PERFORMANCE_KEY_ORDER.has(k)).sort((a,b)=>PERFORMANCE_KEY_ORDER.get(a)-PERFORMANCE_KEY_ORDER.get(b)).map(k=>[k,publicPerformance(value[k],depth+1,k)]));if(typeof value==='number'&&!Number.isFinite(value))return undefined;const clean=safeText(value);return typeof clean==='string'?clean.slice(0,8000):clean;}
function publicCondition(value,depth=0){if(depth>6)return undefined;if(Array.isArray(value))return value.slice(0,40).map(v=>publicCondition(v,depth+1));if(!value||typeof value!=='object')return safeText(value);return Object.fromEntries(Object.entries(pick(value,CONDITION_KEYS)).map(([k,v])=>[k,publicCondition(v,depth+1)]));}
function publicPlanConditions(plan){const out={};for(const key of ['terms','additionalCharges'])if(plan[key]!==undefined)out[key]=publicCondition(plan[key]);if(plan.retainedConditionEvidence)out.retainedConditionEvidence=publicCondition(plan.retainedConditionEvidence);if(plan.retainedContractFields){out.retainedContractFields={};for(const key of ['terms','additionalCharges','deviceLimit','maxDevices'])if(plan.retainedContractFields[key])out.retainedContractFields[key]=publicCondition(plan.retainedContractFields[key]);}return out;}
function publicPricing(value){const result={...Object.fromEntries(Object.entries(pick(value,['status','observedAt','limitation'])).map(([k,v])=>[k,safeText(v)])),plans:(value.plans||[]).map(p=>Object.fromEntries(Object.entries(pick(p,['name','amount','currency','billingPeriod','quota','conciseQuota','concisePeriod','quotaReset','amountBasis','observedAt','soldOut','sourceIds','priceStatus','configurationTotalObserved','checkoutVerified','restrictions','currencySymbol','currencyStatus','currencyReason','purchasable','purchaseLimitation','maxDevices','deviceLimit','advertisedRate'])).map(([k,v])=>[k,safeText(v)]))).map((p,index)=>({...p,...publicPlanConditions(value.plans[index])}))};for(const field of ['changeNotices','scopeConflicts'])if(value[field])result[field]=value[field].map(o=>Object.fromEntries(Object.entries(pick(o,['quote','effectiveScope','conflictsWith','observedAt','sourceIds','performanceMeasured'])).map(([k,v])=>[k,safeText(v)])));if(value.historicalPlans)result.historicalPlanCount=value.historicalPlans.length;if(value.relatedCandidates)result.relatedCandidates=value.relatedCandidates.filter(r=>/^A\d{3}$/.test(r.recordId)&&r.identityVerified===false&&r.officialCurrentPriceVerified===false).map(r=>pick(r,['recordId','recordName','planCount','referenceObservedAt','observedAt','identityVerified','officialCurrentPriceVerified','currentQuoteRevalidated','limitation']));if(value.externalReports)result.externalReports=value.externalReports.filter(r=>['unverified_third_party_price','unverified_candidate_price'].includes(r.status)&&r.officialCurrentPriceVerified===false).map(r=>Object.fromEntries(Object.entries(pick(r,['status','publisher','summary','quote','publishedAt','publisherDateQuote','updatedAt','publisherUpdateQuote','priceQuoteCount','observedAt','sourceUrl','sourceIds','officialCurrentPriceVerified','identityLimitation','freshnessLimitation','affiliateDisclosure'])).map(([k,v])=>[k,safeText(v)])));return result;}
function publicFinancialFacts(document={}){const core=document.coreInfo||document;const out={};if(Array.isArray(core.promotions))out.promotions=core.promotions.map(o=>Object.fromEntries(Object.entries(pick(o,['status','code','summary','conditions','active','observedAt','expiresAt','affiliateBinding','checkoutVerified','expiryVerified','sourceIds','sourceUrl'])).map(([k,v])=>[k,safeText(v)])));if(core.pricing)out.pricing=publicPricing(core.pricing);for(const k of ['payment','refund','privacy','compatibility','trial'])if(core[k])out[k]=Object.fromEntries(Object.entries(pick(core[k],['status','observedAt','pageUpdatedAt','sourceUrl','summary','conciseDisplay','conditions','methods','requirements','sourceIds','executionVerified'])).map(([key,value])=>[key,safeText(value)]));if(core.refund?.policyStatements)out.refund.policyStatements=core.refund.policyStatements.map(o=>Object.fromEntries(Object.entries(pick(o,['quote','publishedAt','scope','observedAt','pageUpdatedAt','sourceUrl','sourceIds'])).map(([k,v])=>[k,safeText(v)])));if(core.refund?.scopeConflicts)out.refund.scopeConflicts=core.refund.scopeConflicts.map(safeText);if(core.payment?.feeStatements)out.payment.feeStatements=core.payment.feeStatements.map(o=>pick(o,['method','ratePercent','minimumDisplayedAmount','currencySymbol','thresholdExecutionVerified']));if(core.compatibility?.conditionObservations)out.compatibility.conditionObservations=core.compatibility.conditionObservations.map(o=>Object.fromEntries(Object.entries(pick(o,['scope','quote','conditions','observedAt','pageUpdatedAt','sourceUrl','sourceIds'])).map(([k,v])=>[k,safeText(v)])));return out;}
function publicFacts(document={}){
 const core=document.coreInfo||document,out=publicFinancialFacts(document);
 for(const field of ['speed','stability','operatingHistory'])if(core[field])out[field]=publicPerformance(core[field]);
 if(core.website)out.website=Object.fromEntries(Object.entries(pick(core.website,['url','previousUrl','status','relationship','basis','operatorIdentityVerified','observedAt','sourceIds'])).map(([k,v])=>[k,safeText(v)]));
 if(core.payment?.orderCleanup)out.payment.orderCleanup=Object.fromEntries(Object.entries(pick(core.payment.orderCleanup,['status','cancellationVerified','newOrderBlocked','checkedAt','reason','cancellationActor','sourceIds'])).map(([k,v])=>[k,safeText(v)]));
 if(core.payment?.statementObservations){out.payment.summary=safeText(core.payment.summary);out.payment.reason=safeText(core.payment.reason);out.payment.statementObservations=core.payment.statementObservations.map(o=>Object.fromEntries(Object.entries(pick(o,['methods','quote','observedAt','pageUpdatedAt','sourceUrl','sourceIds','evidenceLevel','checkoutObserved'])).map(([k,v])=>[k,safeText(v)])));}
 return safeFactUrls(out);
}
function publicSearch(data){return {...pick(data,['criterion','currency','maxMonthly','status','excludedCount','evidenceAsOf','limitations','reason','total','page','pages','snapshotId']),items:data.items.map(i=>({...pick(i,['id','name','comparison','unitPrices','matchingPlanCount','planKey','paymentSummary','refundSummary','capabilities','display']),plan:pick(i.plan,['name','amount','currency','billingPeriod','quota','conciseQuota','concisePeriod','quotaReset','observedAt','restrictions','sourceIds']),link:pick(i.link,['url','type','label','disclosure','verifiedAt'])}))};}
function createRateLimiter({windowMs=60000,max=180,maxKeys=2000}={}){
 const buckets=new Map();
 function check(key){
  const now=Date.now();
  let entry=buckets.get(key);
  if(!entry||now>=entry.resetAt){
   if(buckets.size>=maxKeys){for(const[k,v]of buckets){if(now>=v.resetAt)buckets.delete(k);}if(buckets.size>=maxKeys)buckets.delete(buckets.keys().next().value);}
   entry={count:0,resetAt:now+windowMs};
   buckets.set(key,entry);
  }
  entry.count++;
  return {allowed:entry.count<=max,retryAfterSec:Math.max(1,Math.ceil((entry.resetAt-now)/1000))};
 }
 check.isBlocked=key=>{
  const now=Date.now(),entry=buckets.get(key);
  if(!entry)return null;
  if(now>=entry.resetAt){buckets.delete(key);return null;}
  return entry.count>=max?{blocked:true,retryAfterSec:Math.max(1,Math.ceil((entry.resetAt-now)/1000))}:null;
 };
 return check;
}
const DEFAULT_CSP="default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'";
const ADSENSE_PUBLIC_CSP=[
 "default-src 'self'",
 "script-src 'self' 'unsafe-inline' https://pagead2.googlesyndication.com https://googleads.g.doubleclick.net https://tpc.googlesyndication.com https://ep1.adtrafficquality.google https://ep2.adtrafficquality.google https://fundingchoicesmessages.google.com",
 "style-src 'self' 'unsafe-inline'",
 "img-src 'self' data: https://pagead2.googlesyndication.com https://googleads.g.doubleclick.net https://tpc.googlesyndication.com https://ep1.adtrafficquality.google https://ep2.adtrafficquality.google https://*.gstatic.com https://*.googleusercontent.com",
 "connect-src 'self' https://pagead2.googlesyndication.com https://googleads.g.doubleclick.net https://ep1.adtrafficquality.google https://ep2.adtrafficquality.google https://fundingchoicesmessages.google.com",
 "frame-src https://googleads.g.doubleclick.net https://tpc.googlesyndication.com https://ep2.adtrafficquality.google https://www.google.com https://fundingchoicesmessages.google.com",
 "object-src 'none'",
 "frame-ancestors 'none'",
 "base-uri 'self'",
 "form-action 'self'"
].join('; ');
function injectAdSenseHtml(html){
 const seo=require('./seo-geo.cjs');
 const client=seo.normalizeAdSenseClient(process.env.GOOGLE_ADSENSE_CLIENT);
 if(!client)return html;
 const headTag=seo.renderAdSenseHeadTags(client);
 let out=html;
 if(headTag&&!out.includes('pagead2.googlesyndication.com/pagead/js/adsbygoogle.js'))out=out.replace('</head>',`  ${headTag}
</head>`);
 const slot=seo.normalizeAdSenseSlot(process.env.GOOGLE_ADSENSE_SLOT_HOME);
 if(slot)out=out.replace('<!-- ADSENSE_HOME_SLOT -->',seo.renderAdSenseUnit({client,slot,label:'首页广告'}));
 return out;
}
function createServer({store,catalogDb,controlStore,measurementStore,registry=[],baseDir,serviceProvider=makeCatalogServiceProvider({baseDir}),syncPublication=()=>catalogDb?.sync(),publicationReady=()=>true,adminToken=process.env.ADMIN_TOKEN,proxyKey=null,secureAdminHost=process.env.ADMIN_HTTPS_HOST,rateLimit={}}={}){
 const adminFailLimiter=createRateLimiter({windowMs:rateLimit.windowMs??60000,max:rateLimit.adminAuthFailMax??20});
 const publicApiLimiter=createRateLimiter({windowMs:rateLimit.windowMs??60000,max:rateLimit.publicApiMax??240});
 const submissionLimiter=createRateLimiter({windowMs:rateLimit.submissionWindowMs??3600000,max:rateLimit.submissionMax??10});
 const adminSessions=new Map(),SESSION_TTL_MS=8*3600*1000,SESSION_COOKIE='airports_admin_session';
 const parseCookies=hdr=>Object.fromEntries(String(hdr||'').split(';').map(p=>p.trim()).filter(Boolean).map(p=>{const i=p.indexOf('=');return i>0?[p.slice(0,i),p.slice(i+1)]:[p,''];}));
 const getAdminSession=req=>{const sid=parseCookies(req.headers.cookie)[SESSION_COOKIE];if(!sid)return null;const s=adminSessions.get(sid);if(!s||Date.now()>=s.expiresAt){if(s)adminSessions.delete(sid);return null;}return {sid,...s};};
 const staticCache=new Map();
 const proxied=new WeakMap();
 function proxyIdentity(req){if(!proxied.has(req))proxied.set(req,readProxyIdentity(req,proxyKey));return proxied.get(req);}
 const clientIp=req=>proxyIdentity(req)?.ip||normalizeIp(req.socket?.remoteAddress)||'unknown';
 const secureRequest=req=>proxyIdentity(req)?.secure||!!req.socket?.encrypted||
  (!!secureAdminHost&&req.headers.host?.toLowerCase()===secureAdminHost.toLowerCase());
 function sameOriginWrite(req,{requireOrigin=false}={}){
  const fetchSite=req.headers['sec-fetch-site'];
  if(fetchSite&&fetchSite!=='same-origin')return false;
  const origin=req.headers.origin;
  if(!origin)return !requireOrigin||fetchSite==='same-origin';
  try{return origin===new URL((secureRequest(req)?'https://':'http://')+req.headers.host).origin;}catch{return false;}
 }
 const verifyAdminSecret=raw=>{
  if(typeof raw!=='string'||!raw)return false;
  if(store?.getAdminPasswordHash?.())return store.verifyAdminPassword(raw);
  if(!adminToken)return false;
  const pHash=crypto.createHash('sha256').update(raw).digest();
  const eHash=crypto.createHash('sha256').update(String(adminToken)).digest();
  return crypto.timingSafeEqual(pHash,eHash);
 };
 const authorizedRequests=new WeakMap();
 function authorizeAdmin(req,res){
  if(authorizedRequests.has(req))return authorizedRequests.get(req);
  if(!adminToken&&!store?.getAdminPasswordHash?.()){send(res,503,{error:'管理员接口未配置'});return null;}
  const ip=clientIp(req);
  const authHeader=String(req.headers.authorization||'');
  const bearerRaw=authHeader.startsWith('Bearer ')?authHeader.slice(7):'';
  const cookieSession=getAdminSession(req);
  let bearerOk=false;
  if(bearerRaw){
   const preBlocked=adminFailLimiter.isBlocked(ip);
   if(preBlocked){res.setHeader('Retry-After',String(preBlocked.retryAfterSec));send(res,429,{error:'认证失败次数过多，请稍后再试'});return null;}
   bearerOk=verifyAdminSecret(bearerRaw);
  }
  if(!bearerOk&&!cookieSession){
   const lim=adminFailLimiter(ip);
   if(!lim.allowed){res.setHeader('Retry-After',String(lim.retryAfterSec));send(res,429,{error:'认证失败次数过多，请稍后再试'});}
   else send(res,401,{error:'需要管理员认证'});
   return null;
  }
  if(!['GET','HEAD','OPTIONS'].includes(req.method)&&!sameOriginWrite(req,{requireOrigin:!!cookieSession})){
   send(res,403,{error:'cross_site_write_rejected'});return null;
  }
  const context={bearerOk,cookieSession};authorizedRequests.set(req,context);
  return context;
 }
 const controlPlane=controlStore?require('./control-plane.cjs').createControlPlane({store,control:controlStore,catalogDb,profiles:registry,facts:publicFacts}):null;
 const catalogSearch=catalogDb&&makeNeedsSearch({rawExport:catalogDb.searchExport||catalogDb.rawExport});
 const gzip=require('node:util').promisify(require('node:zlib').gzip);
 async function sendFullCatalog(req,res,value){
  const encodings=new Map(String(req.headers['accept-encoding']||'').toLowerCase().split(',').map(entry=>{
   const [coding,...parameters]=entry.split(';').map(part=>part.trim());
   const weight=parameters.find(parameter=>parameter.startsWith('q='));
   return [coding,weight===undefined?1:Number(weight.slice(2))];
  }));
  const canGzip=(encodings.get('gzip')??encodings.get('*')??0)>0;
  const json=JSON.stringify(value);
  const body=canGzip?await gzip(json):json;
  if(res.destroyed)return;
  res.writeHead(200,{'Content-Type':'application/json; charset=utf-8','Vary':'Accept-Encoding',...(canGzip?{'Content-Encoding':'gzip'}:{}),'Content-Length':Buffer.byteLength(body)});
  res.end(body);
 }
 function updateService(){
  const heartbeats=store?.getServiceHeartbeats?.()||[],snapshot=controlPlane?.brief(heartbeats),now=Date.now();
  const collector=heartbeats.find(h=>h.name==='collector'),publisher=heartbeats.find(h=>h.name==='publisher');
  const fresh=h=>h&&now-Date.parse(h.updatedAt)<180000;
  const counts=store?.activityCounts?.()||(()=>{
   const jobs=store?.listJobs?.()||[];
   return{queued:jobs.filter(j=>j.status==='queued').length,blocked:jobs.filter(j=>['blocked','failed'].includes(j.status)).length,pendingReview:store?.listProposals?.().filter(p=>p.status==='pending').length||0};
  })();
  return{
   ...(snapshot?{collectionControl:snapshot.control,runtime:snapshot.runtime}:{}),
   collectionEnabled:snapshot?snapshot.control.engineEnabled&&snapshot.runtime.connected:!!(fresh(collector)&&collector.status==='running'),
   status:snapshot?(!snapshot.control.engineEnabled?'paused':snapshot.runtime.connected?'running':'waiting_runtime'):(fresh(collector)?collector.status:'not_running'),
   lastHeartbeat:(snapshot?snapshot.runtime.lastHeartbeat:collector?.updatedAt)||null,
   publisher:{status:fresh(publisher)?publisher.status:'not_running',lastHeartbeat:publisher?.updatedAt||null},
   ...counts,reviewRequired:true,paymentAllowed:false,schedule:'weekly_per_site',publicationMode:'reviewed_database_snapshot',
  };
 }
 const send=(res,status,value)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify(value));};
 async function publishReview(){
  try{
   const result=await syncPublication();
   if(['published','unchanged'].includes(result?.status))return result;
  }catch{}
  return {status:'sync_failed',reason:'复核已保存，发布未成功；请重新同步现有资料。'};
 }
 const server=http.createServer(async(req,res)=>{
  res.setHeader('Cache-Control','no-store');res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','no-referrer');res.setHeader('Content-Security-Policy',DEFAULT_CSP);
  if(secureRequest(req)||String(req.headers['x-forwarded-proto']||'').split(',')[0].trim().toLowerCase()==='https')res.setHeader('Strict-Transport-Security','max-age=31536000; includeSubDomains');
  try{
   const url=new URL(req.url,'http://localhost'),route=url.pathname;
   if((req.method==='GET'||req.method==='HEAD')&&route==='/public-directory'){res.writeHead(302,{Location:'/'});return res.end();}
   if((req.method==='GET'||req.method==='HEAD')&&route==='/api/mailbox-privacy'){res.writeHead(200,{'Content-Type':'text/plain; charset=utf-8'});return res.end(req.method==='HEAD'?undefined:require('./mailbox-privacy.cjs').policy);}
   if((req.method==='GET'||req.method==='HEAD')&&route==='/api/measurement-status'){const state=measurementStore?.status(),payload={modules:{webEvidence:{status:'existing_reviewed_pipeline'},lineMeasurement:{status:state?.realMeasurementStatus||'NOT_CONFIGURED'},continuousProbe:{status:state?.realMeasurementStatus||'NOT_CONFIGURED'},historicalEvidence:{status:'available_identity_scoped_timeline'}},independentMeasurementConfigured:!!state?.realRouteReadyProfiles,automaticApproval:false,combinedScore:null};res.writeHead(200,{'Content-Type':'application/json; charset=utf-8'});return res.end(req.method==='HEAD'?undefined:JSON.stringify(payload));}
   if(route.startsWith('/api/admin/')){
    if(!adminToken&&!store?.getAdminPasswordHash?.())return send(res,503,{error:'管理员接口未配置'});
    if(route==='/api/admin/auth/login'&&req.method==='POST'){
     if(!sameOriginWrite(req))return send(res,403,{error:'cross_site_write_rejected'});
     const ip=clientIp(req),preBlocked=adminFailLimiter.isBlocked(ip);
     if(preBlocked){res.setHeader('Retry-After',String(preBlocked.retryAfterSec));return send(res,429,{error:'认证失败次数过多，请稍后再试'});}
     let input;try{input=await readJsonObject(req,{maxBytes:4096});}catch{return send(res,400,{error:'无效 JSON'});}
     const rawToken=typeof input.token==='string'?input.token:typeof input.password==='string'?input.password:'';
     if(!verifyAdminSecret(rawToken)){
      const lim=adminFailLimiter(ip);
      if(!lim.allowed){res.setHeader('Retry-After',String(lim.retryAfterSec));return send(res,429,{error:'认证失败次数过多，请稍后再试'});}
      return send(res,401,{error:'管理员密码或令牌无效'});
     }
     const reviewer=String(input.reviewer||input.username||'admin').trim().slice(0,100)||'admin';
     const sid=crypto.randomBytes(32).toString('hex'),expiresAt=Date.now()+SESSION_TTL_MS;
     if(adminSessions.size>=200){const first=adminSessions.keys().next().value;if(first)adminSessions.delete(first);}
     adminSessions.set(sid,{reviewer,expiresAt});
     const secure=secureRequest(req)?'; Secure':'';
     res.setHeader('Set-Cookie',`${SESSION_COOKIE}=${sid}; HttpOnly; SameSite=Strict; Path=/api/admin; Max-Age=${Math.floor(SESSION_TTL_MS/1000)}${secure}`);
     return send(res,200,{authenticated:true,reviewer,expiresAt:new Date(expiresAt).toISOString()});
    }
    if(route==='/api/admin/auth/logout'&&req.method==='POST'){
     const current=getAdminSession(req);
     if(!sameOriginWrite(req,{requireOrigin:!!current}))return send(res,403,{error:'cross_site_write_rejected'});
     if(current)adminSessions.delete(current.sid);
     res.setHeader('Set-Cookie',`${SESSION_COOKIE}=; HttpOnly; SameSite=Strict; Path=/api/admin; Max-Age=0${secureRequest(req)?'; Secure':''}`);
     return send(res,200,{authenticated:false});
    }
    const auth=authorizeAdmin(req,res);if(!auth)return;
    const {bearerOk,cookieSession}=auth;
    if(route==='/api/admin/auth/session'&&req.method==='GET'){
     return send(res,200,{authenticated:true,mode:bearerOk?'bearer':'session_cookie',reviewer:cookieSession?.reviewer||null,expiresAt:cookieSession?new Date(cookieSession.expiresAt).toISOString():null,customPasswordSet:Boolean(store?.getAdminPasswordHash?.())});
    }
    if(route==='/api/admin/auth/password'&&req.method==='POST'){
     if(!store?.setAdminPassword)return send(res,503,{error:'持久存储不可用'});
     const ip=clientIp(req),preBlocked=adminFailLimiter.isBlocked(ip);
     if(preBlocked){res.setHeader('Retry-After',String(preBlocked.retryAfterSec));return send(res,429,{error:'认证失败次数过多，请稍后再试'});}
     let input;try{input=await readJsonObject(req,{maxBytes:4096});}catch{return send(res,400,{error:'无效 JSON'});}
     const cur=typeof input.currentPassword==='string'?input.currentPassword:'',next=typeof input.newPassword==='string'?input.newPassword:'';
     if(!verifyAdminSecret(cur)){
      const lim=adminFailLimiter(ip);
      if(!lim.allowed){res.setHeader('Retry-After',String(lim.retryAfterSec));return send(res,429,{error:'认证失败次数过多，请稍后再试'});}
      return send(res,401,{error:'当前密码或令牌不正确'});
     }
     if(next.length<12||next.length>200)return send(res,400,{error:'新密码长度须为 12 至 200 位'});
     const saved=store.setAdminPassword(next);
     for(const sid of [...adminSessions.keys()])adminSessions.delete(sid);
     if(cookieSession){
      const newSid=crypto.randomBytes(32).toString('hex'),expiresAt=Date.now()+SESSION_TTL_MS;
      adminSessions.set(newSid,{reviewer:cookieSession.reviewer,expiresAt});
      res.setHeader('Set-Cookie',`${SESSION_COOKIE}=${newSid}; HttpOnly; SameSite=Strict; Path=/api/admin; Max-Age=${Math.floor(SESSION_TTL_MS/1000)}${secureRequest(req)?'; Secure':''}`);
     }
     return send(res,200,{updated:true,updatedAt:saved.updatedAt});
    }
    if(!store)return send(res,503,{error:'持久存储不可用'});
    if(route.startsWith('/api/admin/measurements')){try{if(await require('./measurement-api.cjs').handleMeasurementApi({req,res,url,send,measurements:measurementStore,catalogStore:store}))return;}catch(e){return send(res,e instanceof SyntaxError?400:409,{error:'measurement_request_rejected'});}}
    if(controlPlane){try{if(await controlPlane.handle(req,res,url,send))return;}catch(e){return send(res,e instanceof SyntaxError?400:409,{error:safeText(e.message).slice(0,250)});}}
    if(req.method==='GET'&&route==='/api/admin/status'){
     const update=updateService(),publication=catalogDb?.publication();
     if(url.searchParams.get('view')==='runtime')return send(res,200,{updateService:update,database:publication||null});
     const database={tables:catalogDb?.tables()||[],...publication};
     if(url.searchParams.get('view')==='summary')return send(res,200,{updateService:update,database});
     return send(res,200,{updateService:update,database,jobs:(store.listJobs?.()||[]).map(j=>pick(j,['jobId','siteId','status','dueAt','finishedAt','leaseExpiresAt','error'])),proposals:(store.listProposals?.()||[]).map(p=>({...pick(p,['id','siteId','status','expectedRevision','createdAt','evidenceIds','reviewer']),patch:publicFacts(p.patch)})),checkpoints:(store.listEvidenceMetadata?.({checkpointsOnly:true})||(store.listEvidence?.()||[]).filter(e=>['verification_checkpoint','unverified_entry_candidate'].includes(e.kind))).map(e=>pick(e,['id','siteId','url','kind','observations']))});
    }
    if(req.method==='GET'&&route==='/api/admin/candidates'){
     const status=url.searchParams.get('status')||undefined;
     const pageRaw=url.searchParams.get('page');
     if(pageRaw!==null&&(!/^\d{1,5}$/.test(pageRaw)||Number(pageRaw)<1))return send(res,400,{error:'无效分页'});
     const page=Number(pageRaw||1),limit=50;
     return send(res,200,{page,...store.listCandidates({status,limit,offset:(page-1)*limit})});
    }
    if(req.method==='POST'&&route==='/api/admin/candidates/review'){
     let input;try{input=await readJsonObject(req,{maxBytes:4096});}catch{return send(res,400,{error:'无效 JSON'});}
     if(typeof input.id!=='string'||!['approve','reject'].includes(input.decision)||typeof input.reviewer!=='string'||!input.reviewer.trim())return send(res,400,{error:'需要候选ID、审核决定及审核人'});
     return send(res,200,store.reviewCandidate(input.id,{decision:input.decision,reviewer:input.reviewer,assignSiteId:input.assignSiteId}));
    }
    if(req.method==='POST'&&route==='/api/admin/candidates/discover'){
     let input={};try{input=await readJsonObject(req,{maxBytes:4096});}catch{}
     const requestedBy=typeof input.actor==='string'&&input.actor.trim()?input.actor.trim():'admin';
     return send(res,200,{ok:true,...store.enqueueCandidateDiscovery({requestedBy})});
    }
    if(req.method==='GET'&&route==='/api/admin/candidates/discover/status'){
     return send(res,200,{run:store.latestCandidateDiscoveryRun()});
    }
    if(req.method==='GET'&&route==='/api/admin/referrals')return send(res,200,{items:store.listReferrals().map(v=>pick(v,['siteId','recordId','url','disclosure','evidenceId','status','owner','verifiedAt','sourceIds'])),coverage:store.referralCoverage?.()||null});
    if(req.method==='DELETE'&&route==='/api/admin/referrals'){const siteId=url.searchParams.get('siteId');if(!siteId||siteId.length>100)return send(res,400,{error:'需要站点ID'});return send(res,200,store.deleteReferral(siteId));}
    if(req.method==='GET'&&route==='/api/admin/referrals/stats'){
     const daysRaw=url.searchParams.get('days');
     const days=daysRaw&&/^\d{1,3}$/.test(daysRaw)?Number(daysRaw):30;
     return send(res,200,store.listOutboundClickStats({days}));
    }
    if(req.method==='POST'&&route==='/api/admin/referrals/extract'){
     let input={};try{input=await readJsonObject(req,{maxBytes:4096});}catch{}
     return send(res,200,store.admitCollectedReferrals({siteId:typeof input.siteId==='string'?input.siteId:null,disclosure:typeof input.disclosure==='string'&&input.disclosure.trim()?input.disclosure.trim():undefined}));
    }
    if(req.method==='POST'&&route==='/api/admin/referrals/batch'){
     let input;try{input=await readJsonObject(req,{maxBytes:65536});}catch{return send(res,400,{error:'无效 JSON'});}
     if(!Array.isArray(input.items)||!input.items.length||input.items.length>100)return send(res,400,{error:'需要 1–100 条推荐链接'});
     return send(res,200,store.batchSetReferrals(input.items));
    }
    if(req.method==='POST'&&route==='/api/admin/referrals/check'){
     const refs=store.listReferrals().filter(r=>r.status==='verified_user_referral');
     const report=await require('../lib/referral-health.cjs').checkAllReferrals(refs);
     return send(res,200,report);
    }
    if(req.method==='POST'&&route==='/api/admin/review/auto-low-risk'){
     let input={};try{input=await readJsonObject(req,{maxBytes:4096});}catch{}
     const pct=Number.isFinite(Number(input.maxPriceDeltaPct))&&Number(input.maxPriceDeltaPct)>=0&&Number(input.maxPriceDeltaPct)<=0.2?Number(input.maxPriceDeltaPct):0.05;
     const reviewer=typeof input.reviewer==='string'&&input.reviewer.trim()?input.reviewer.trim().slice(0,100):'auto_low_risk_policy';
     const out=store.autoApproveLowRiskProposals({maxPriceDeltaPct:pct,reviewer});
     let publication=null;
     if(out.approvedCount>0){try{publication=await syncPublication();}catch{publication={status:'sync_failed'};}}
     return send(res,200,{...out,publication});
    }
    if(req.method==='GET'&&route==='/api/admin/evidence'){const id=url.searchParams.get('id');if(!id||id.length>200)return send(res,400,{error:'需要证据ID'});const evidence=store.getEvidence?store.getEvidence(id):store.listEvidence().find(item=>item.id===id),body=safeText(evidence?.body);return evidence?send(res,200,{item:{...pick(evidence,['id','siteId','url','sha256','kind','observations']),body,bodyRedacted:body!==evidence.body,sha256Basis:'original_retained_body',captureMetadata:controlStore?.listCaptureMetadata?.(id)||[]}}):send(res,404,{error:'证据不存在'});}
    if(req.method==='GET'&&route==='/api/admin/jobs'){
     const value=url.searchParams.get('page');
     if(value!==null&&(!/^\d{1,5}$/.test(value)||Number(value)<1))return send(res,400,{error:'无效分页'});
     const page=Number(value),limit=page?50:200,rows=store.listJobs({limit:limit+1,offset:page?(page-1)*limit:0});
     return send(res,200,{...(page?{page,hasMore:rows.length>limit}:{truncated:rows.length>limit}),items:rows.slice(0,limit).map(v=>({...pick(v,['id','jobId','siteId','status','createdAt','dueAt','finishedAt','leaseExpiresAt','purpose','profileRevision','cancelRequested']),blockedReason:v.error?'collector_blocked_or_failed':null}))});
    }
    if(req.method==='GET'&&route==='/api/admin/proposals'){
     const value=url.searchParams.get('page');
     if(value!==null){
      if(!/^\d{1,5}$/.test(value)||Number(value)<1)return send(res,400,{error:'无效分页'});
      const page=Number(value),limit=50,rows=store.listProposalSummaries({limit:limit+1,offset:(page-1)*limit});
      return send(res,200,{page,hasMore:rows.length>limit,items:rows.slice(0,limit)});
     }
     const allProposals=store.listProposals(),capped=allProposals.slice(0,200);
     return send(res,200,{truncated:allProposals.length>200,items:capped.map(v=>({...pick(v,['id','proposalId','siteId','status','expectedRevision','createdAt','evidenceIds']),patch:publicFacts(v.patch)}))});
    }
    if(req.method==='POST'&&['/api/admin/run','/api/admin/review','/api/admin/review/batch','/api/admin/referrals','/api/admin/sync'].includes(route)){
     let input;
     try{input=await readJsonObject(req,{maxBytes:16384});}
     catch(error){return send(res,error.message==='请求过大'?413:400,{error:error.message==='请求过大'?'请求过大':'无效 JSON'});}
     if(route.endsWith('/sync')){if(!catalogDb)return send(res,503,{error:'规范数据库未配置'});return send(res,200,{result:await syncPublication(),updateService:updateService()});}
     if(route.endsWith('/referrals')){if(input.owner!=='user')return send(res,400,{error:'须明确确认推荐链接属于用户本人账号'});if(['siteId','url','disclosure','evidenceId'].some(k=>typeof input[k]!=='string'||!input[k].trim()||input[k].length>2000))return send(res,400,{error:'需要站点ID、完整推荐链接、利益披露及证据ID'});store.setReferral(pick(input,['siteId','url','disclosure','evidenceId']));return send(res,200,{status:'verified_user_referral'});}
     if(route.endsWith('/run')){if(input.publicReferencesOnly!==undefined&&typeof input.publicReferencesOnly!=='boolean'||input.publicReferencesOnly===true&&!input.siteId)return send(res,400,{error:'Explicit site and boolean public-reference scope required'});if(input.siteId!==undefined&&(typeof input.siteId!=='string'||input.siteId.length>100))return send(res,400,{error:'无效站点'});return send(res,202,{status:'queued',result:controlStore?(input.siteId?controlStore.enqueue({siteId:input.siteId,purpose:'collection',collectionScope:input.publicReferencesOnly===true?'public_references':'official',actor:'admin_run_api'}):controlStore.tickWeekly()):store.enqueueDue({siteId:input.siteId})});}
     if(route==='/api/admin/review/batch'){
      if(!Array.isArray(input.items)||!input.items.length||input.items.length>50||typeof input.approved!=='boolean'||typeof input.reviewer!=='string'||!input.reviewer.trim()||input.reviewer.length>100)return send(res,400,{error:'需要 1–50 条提案列表、复核决定及复核人'});
      const results=[];let anyApproved=false;
      for(const item of input.items){
       if(!item||typeof item.id!=='string'||!Number.isSafeInteger(item.expectedRevision)){results.push({id:item?.id||null,ok:false,error:'invalid_item'});continue;}
       try{const reviewed=store.reviewProposal(item.id,{approved:input.approved,expectedRevision:item.expectedRevision,reviewer:input.reviewer});if(input.approved)anyApproved=true;results.push({id:item.id,ok:true,siteId:reviewed.id,revision:reviewed.revision});}
       catch(err){results.push({id:item.id,ok:false,error:safeText(err.message).slice(0,120)});}
      }
      const publication=anyApproved?await publishReview():null;
      const successCount=results.filter(r=>r.ok).length;
      return send(res,200,{results,successCount,approvedCount:input.approved?successCount:0,rejectedCount:input.approved?0:successCount,failedCount:results.length-successCount,publication});
     }
     if(typeof input.id!=='string'||typeof input.approved!=='boolean'||!Number.isSafeInteger(input.expectedRevision)||typeof input.reviewer!=='string'||!input.reviewer.trim()||input.reviewer.length>100)return send(res,400,{error:'需要提案ID、复核决定、版本及复核人'});
     const reviewed=store.reviewProposal(input.id,{approved:input.approved,expectedRevision:input.expectedRevision,reviewer:input.reviewer});
     const publication=input.approved?await publishReview():null;
     return send(res,200,{result:pick(reviewed,['id','proposalId','siteId','status','revision']),publication});
    }
    return send(res,404,{error:'接口不存在'});
   }
   if(req.method==='POST'&&route==='/api/submissions'){
    const lim=submissionLimiter(clientIp(req));
    if(!lim.allowed){res.setHeader('Retry-After',String(lim.retryAfterSec));return send(res,429,{error:'提交过于频繁，请稍后再试'});}
    if(!store?.submitCandidate)return send(res,503,{error:'候选提交暂不可用'});
    let input;try{input=await readJsonObject(req,{maxBytes:4096});}catch(error){return send(res,error.message==='请求过大'?413:400,{error:error.message==='请求过大'?'请求过大':'无效 JSON'});}
    try{
     const out=store.submitCandidate({name:input.name,url:input.url,note:input.note,source:'public_submission'});
     if(out.reason==='existing_candidate')return send(res,200,{duplicate:true,reason:'existing_candidate'});
     return send(res,out.duplicate?200:201,out);
    }
    catch(error){const isSqlite=Number.isInteger(error?.errcode)||String(error?.code||'').startsWith('SQLITE_');return send(res,isSqlite?503:400,{error:isSqlite?'服务暂时不可用，请稍后再试':safeText(error.message).slice(0,200)});}
   }
   if(req.method!=='GET'&&req.method!=='HEAD')return send(res,405,{error:'仅支持 GET 和 HEAD'});
   const ssrVary=process.env.PUBLIC_ORIGIN?{}:{Vary:'Host'};
   const useAdSenseCsp=Boolean(require('./seo-geo.cjs').normalizeAdSenseClient(process.env.GOOGLE_ADSENSE_CLIENT));
   if(/^\/(?:go\/A\d{3}|airports\/A\d{3}|guides(?:\/.*)?|methodology\/?|privacy\/?|terms\/?|contact\/?|sitemap\.xml|llms\.txt)$/.test(route)){
    const lim=publicApiLimiter(clientIp(req));
    if(!lim.allowed){res.setHeader('Retry-After',String(lim.retryAfterSec));return send(res,429,{error:'请求过于频繁，请稍后再试'});}
    if(useAdSenseCsp&&!route.startsWith('/go/')&&!route.endsWith('.xml')&&!route.endsWith('.txt'))res.setHeader('Content-Security-Policy',ADSENSE_PUBLIC_CSP);
   }
   const liveEvidenceAsOf=(base)=>catalogDb?.publication()?.sourceAsOf||catalogDb?.publication()?.importedAt||base.evidenceAsOf;
   if(route==='/favicon.ico'){
    const ico=Buffer.from('AAABAAEAEBAAAAEAIABoBAAAFgAAACgAAAAQAAAAIAAAAAEAIAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAAAAAAAAAA62Ml/+tjJf/rYyX/62Ml/+tjJf/rYyX/62Ml/+tjJf/rYyX/62Ml/+tjJf/rYyX/62Ml/+tjJf8AAAAA62Ml/+tjJf/rYyX/62Ml/+tjJf/rYyX/62Ml/+tjJf/rYyX/62Ml/+tjJf/rYyX/62Ml/+tjJf/rYyX/62Ml/+tjJf/rYyX/62Ml/+tjJf/rYyX/62Ml/+tjJf/rYyX/62Ml/+tjJf/rYyX/62Ml/+tjJf/rYyX/62Ml/+tjJf/rYyX/62Ml/+tjJf/rYyX/62Ml/+tjJf/rYyX/62Ml/+tjJf/rYyX/62Ml/+tjJf/rYyX/62Ml/+tjJf/rYyX/62Ml/+tjJf/rYyX/62Ml/+tjJf/rYyX//////////////////////+tjJf/rYyX/62Ml/+tjJf/rYyX/62Ml/+tjJf/rYyX/62Ml/+tjJf/rYyX/62Ml///////////////////////rYyX/62Ml/+tjJf/rYyX/62Ml/+tjJf/rYyX/62Ml/+tjJf/rYyX/62Ml/////////////////////////////////+tjJf/rYyX/62Ml/+tjJf/rYyX/62Ml/+tjJf/rYyX/62Ml/+tjJf/////////////////////////////////rYyX/62Ml/+tjJf/rYyX/62Ml/+tjJf/rYyX/62Ml/+tjJf/////////////////rYyX/62Ml/////////////////+tjJf/rYyX/62Ml/+tjJf/rYyX/62Ml/+tjJf/rYyX/////////////////62Ml/+tjJf/////////////////rYyX/62Ml/+tjJf/rYyX/62Ml/+tjJf/rYyX/////////////////62Ml/+tjJf/rYyX/62Ml/////////////////+tjJf/rYyX/62Ml/+tjJf/rYyX/62Ml/////////////////+tjJf/rYyX/62Ml/+tjJf/////////////////rYyX/62Ml/+tjJf/rYyX/62Ml/+tjJf/rYyX/62Ml/+tjJf/rYyX/62Ml/+tjJf/rYyX/62Ml/+tjJf/rYyX/62Ml/+tjJf/rYyX/62Ml/+tjJf/rYyX/62Ml/+tjJf/rYyX/62Ml/+tjJf/rYyX/62Ml/+tjJf/rYyX/62Ml/+tjJf/rYyX/62Ml/+tjJf/rYyX/62Ml/+tjJf/rYyX/62Ml/+tjJf/rYyX/62Ml/+tjJf/rYyX/62Ml/+tjJf/rYyX/62Ml/+tjJf8AAAAA62Ml/+tjJf/rYyX/62Ml/+tjJf/rYyX/62Ml/+tjJf/rYyX/62Ml/+tjJf/rYyX/62Ml/+tjJf8AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==','base64');
    res.writeHead(200,{'Content-Type':'image/x-icon','Content-Length':ico.length,'Cache-Control':'public, max-age=86400'});
    res.end(req.method==='HEAD'?undefined:ico);
    return;
   }
   if(route==='/favicon.svg'){
    const svg="<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 32 32\"><rect width=\"32\" height=\"32\" rx=\"8\" fill=\"#2563eb\"/><path d=\"M9 22l7-14 7 14-7-4-7 4z\" fill=\"#fff\"/></svg>\n";
    res.writeHead(200,{'Content-Type':'image/svg+xml; charset=utf-8','Cache-Control':'public, max-age=86400'});
    res.end(req.method==='HEAD'?undefined:svg);
    return;
   }
   if(route==='/robots.txt'){
    const seo=require('./seo-geo.cjs');
    res.writeHead(200,{'Content-Type':'text/plain; charset=utf-8','Cache-Control':'public, max-age=3600',...ssrVary});
    res.end(req.method==='HEAD'?undefined:seo.renderRobotsTxt({origin:seo.requestOrigin(req, undefined, secureRequest(req))}));
    return;
   }
   if(route==='/ads.txt'){
    const seo=require('./seo-geo.cjs'),body=seo.renderAdsTxt();
    if(!body)return send(res,404,{error:'Not found'});
    res.writeHead(200,{'Content-Type':'text/plain; charset=utf-8','Cache-Control':'public, max-age=3600',...ssrVary});
    res.end(req.method==='HEAD'?undefined:body);
    return;
   }
   if(route==='/sitemap.xml'){
    const seo=require('./seo-geo.cjs');
    const items=catalogDb?.publication()?catalogDb.searchExport().catalog:serviceProvider().rawExport().catalog;
    res.writeHead(200,{'Content-Type':'application/xml; charset=utf-8','Cache-Control':'public, max-age=3600',...ssrVary});
    res.end(req.method==='HEAD'?undefined:seo.renderSitemapXml({origin:seo.requestOrigin(req, undefined, secureRequest(req)),items:items||[],lastmod:catalogDb?.publication()?.importedAt}));
    return;
   }
   if(route==='/llms.txt'){
    const seo=require('./seo-geo.cjs');
    const base=serviceProvider();
    const items=catalogDb?.publication()?catalogDb.searchExport().catalog:base.rawExport().catalog;
    res.writeHead(200,{'Content-Type':'text/plain; charset=utf-8','Cache-Control':'public, max-age=3600',...ssrVary});
    res.end(req.method==='HEAD'?undefined:seo.renderLlmsTxt({origin:seo.requestOrigin(req, undefined, secureRequest(req)),items:items||[],evidenceAsOf:liveEvidenceAsOf(base)}));
    return;
   }
   if(route==='/methodology'||route==='/methodology/'){
    const seo=require('./seo-geo.cjs'),base=serviceProvider();
    const items=catalogDb?.publication()?catalogDb.searchExport().catalog:base.rawExport().catalog;
    const html=seo.renderMethodologyPage({origin:seo.requestOrigin(req, undefined, secureRequest(req)),items:items||[],evidenceAsOf:liveEvidenceAsOf(base)});
    res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'public, max-age=300',...ssrVary});
    res.end(req.method==='HEAD'?undefined:html);
    return;
   }
   if(route==='/privacy'||route==='/privacy/'||route==='/terms'||route==='/terms/'||route==='/contact'||route==='/contact/'){
    const seo=require('./seo-geo.cjs'),base=serviceProvider();
    const pageKey=route.replace(/^\/|\/$/g,'');
    const html=seo.renderCompliancePage({page:pageKey,origin:seo.requestOrigin(req, undefined, secureRequest(req)),evidenceAsOf:liveEvidenceAsOf(base)});
    res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'public, max-age=3600',...ssrVary});
    res.end(req.method==='HEAD'?undefined:html);
    return;
   }
   if(/^\/[a-f0-9]{32}\.txt$/i.test(route)){
    const seo=require('./seo-geo.cjs'),key=seo.resolveIndexNowKey();
    if(!key||route.slice(1,-4).toLowerCase()!==key.toLowerCase())return send(res,404,{error:'not_found'});
    res.writeHead(200,{'Content-Type':'text/plain; charset=utf-8','Cache-Control':'public, max-age=3600',...ssrVary});
    res.end(req.method==='HEAD'?undefined:`${key}\n`);
    return;
   }
   if(/^\/airports\/A\d{3}$/.test(route)){
    const seo=require('./seo-geo.cjs'),id=route.slice('/airports/'.length);
    const base=serviceProvider();
    const catalogItems=catalogDb?.publication()?catalogDb.searchExport().catalog:base.rawExport().catalog;
    const record=catalogDb?.publication()
     ?catalogDb.detail(id,{facts:publicFacts})?.item
     :catalogItems.find(r=>r.id===id);
    if(!record)return send(res,404,{error:'记录不存在'});
    const verifiedReferralLinks=(store?.listReferrals?.()||[]).filter(r=>r.status==='verified_user_referral'&&r.owner==='user').map(r=>({...r,recordId:r.recordId||r.siteId}));
    const outboundRec={...record,officialUrl:record.officialUrl||record.website?.url||record.coreInfo?.website?.url};const link=require('../lib/needs-search.cjs').outbound(outboundRec,verifiedReferralLinks);
    let ssrEgress=[];
    try{ssrEgress=measurementStore?.publicEgress?.(id)||[];}catch{ssrEgress=[];}
    const html=seo.renderAirportPage({record:{...record,pricing:record.pricing||record.coreInfo?.pricing,payment:record.payment||record.coreInfo?.payment,refund:record.refund||record.coreInfo?.refund,website:record.website||record.coreInfo?.website,egressResults:ssrEgress.length?ssrEgress:(record.egressResults||record.coreInfo?.egressResults||[])},catalogItems,link,origin:seo.requestOrigin(req, undefined, secureRequest(req)),evidenceAsOf:liveEvidenceAsOf(base)});
    res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'public, max-age=300',...ssrVary});
    res.end(req.method==='HEAD'?undefined:html);
    return;
   }
   if(route==='/guides'||route==='/guides/'){
    const seo=require('./seo-geo.cjs'),base=serviceProvider();
    const html=seo.renderGuidesIndexPage({origin:seo.requestOrigin(req, undefined, secureRequest(req)),evidenceAsOf:liveEvidenceAsOf(base)});
    res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'public, max-age=300',...ssrVary});
    res.end(req.method==='HEAD'?undefined:html);
    return;
   }
   if(route.startsWith('/guides/')){
    const seo=require('./seo-geo.cjs'),slug=route.slice('/guides/'.length);
    if(!Object.hasOwn(seo.GUIDES,slug))return send(res,404,{error:'专题不存在'});
    const base=serviceProvider();
    const verifiedReferralLinks=(store?.listReferrals?.()||[]).filter(r=>r.status==='verified_user_referral'&&r.owner==='user').map(r=>({...r,recordId:r.recordId||r.siteId}));
    const engine=catalogSearch||makeNeedsSearch(base);
    const catalogItems=catalogDb?.publication()?catalogDb.searchExport().catalog:base.rawExport().catalog;
    const html=seo.renderGuidePage({slug,searchEngine:{search:q=>engine.search(q,verifiedReferralLinks)},catalogItems,outboundFn:require('../lib/needs-search.cjs').outbound,verifiedReferralLinks,origin:seo.requestOrigin(req, undefined, secureRequest(req)),evidenceAsOf:liveEvidenceAsOf(base)});
    res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'public, max-age=300',...ssrVary});
    res.end(req.method==='HEAD'?undefined:html);
    return;
   }
   if(/^\/go\/A\d{3}$/.test(route)){
    const siteId=route.slice('/go/'.length);
    const verifiedReferralLinks=(store?.listReferrals?.()||[]).filter(r=>r.status==='verified_user_referral'&&r.owner==='user').map(r=>({...r,recordId:r.recordId||r.siteId}));
    let record=catalogDb?.detail?.(siteId,{facts:publicFacts})?.item||null;
    if(!record&&!catalogDb?.publication()&&!store?.approvedCandidate?.(siteId)){const s=store?.getSite?.(siteId);if(s)record={id:s.id,officialUrl:s.config?.entryUrl,coreInfo:{website:{url:s.config?.entryUrl}}};}
    if(!record)return send(res,404,{error:'记录不存在'});
    const outboundRec={...record,officialUrl:record.officialUrl||record.website?.url||record.coreInfo?.website?.url};const target=require('../lib/needs-search.cjs').outbound(outboundRec,verifiedReferralLinks);
    if(!target?.url)return send(res,404,{error:'暂无可用入口'});
    try{store?.recordOutboundClick?.({siteId,linkType:target.type});}catch{}
    res.writeHead(302,{Location:target.url,'Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Robots-Tag':'noindex, nofollow'});
    res.end();
    return;
   }
   if(route==='/health')return send(res,200,{status:'ok',service:'airports-deploy',ready:!!(publicationReady()&&catalogDb?.publication()),note:'/health is liveness; use /ready for readiness'});
   if(route==='/ready'){const ready=publicationReady()&&catalogDb?.publication();return send(res,ready?200:503,{status:ready?'ready':'waiting_for_publication'});}
   if(['/api/stats','/api/catalog','/api/search','/api/changes'].includes(route)||route.startsWith('/api/airports/')){
    const lim=publicApiLimiter(clientIp(req));
    if(!lim.allowed){res.setHeader('Retry-After',String(lim.retryAfterSec));return send(res,429,{error:'请求过于频繁，请稍后再试'});}
   }
   if(['/api/stats','/api/catalog'].includes(route)||route.startsWith('/api/airports/')){
    if(!catalogDb?.publication())return send(res,503,{error:'现有资料尚未导入规范数据库'});
    if(route==='/api/stats')return send(res,200,{...catalogDb.stats(),updateService:updateService()});
    if(route==='/api/catalog'){
     const params={};for(const[k,v]of url.searchParams){if(Object.hasOwn(params,k))return send(res,400,{error:'参数不能重复'});params[k]=v;}
     const {view,...query}=params;
     if(view!==undefined&&view!=='card')return send(res,400,{error:'无效目录视图'});
     const data=catalogDb.list(query,{facts:publicFacts,card:view==='card'});
     if(view==='card')return send(res,200,data);
     return await sendFullCatalog(req,res,data);
    }
    const id=route.slice('/api/airports/'.length);
    if(!/^A\d{3}$/.test(id))return send(res,400,{error:'无效记录编号'});
    const detail=catalogDb.detail(id,{facts:publicFacts});
    if(!detail)return send(res,404,{error:'记录不存在'});
    let egress;
    try{egress=measurementStore?.publicEgress?.(id)||[];}
    catch{egress=null;}
    return send(res,200,{...detail,egress});
   }
   if(route==='/api/search'){
    const query={};for(const[k,v]of url.searchParams){if(Object.hasOwn(query,k))return send(res,400,{error:'参数不能重复'});query[k]=v;}
    if(catalogDb?.search)return send(res,200,publicSearch(catalogDb.search(query)));
    const verifiedReferralLinks=(store?.listReferrals?.()||[]).filter(r=>r.status==='verified_user_referral'&&r.owner==='user').map(r=>({...r,recordId:r.recordId||r.siteId}));
    if(catalogSearch)return send(res,200,publicSearch(catalogSearch.search(query,verifiedReferralLinks)));
    const base=serviceProvider(),service={evidenceAsOf:liveEvidenceAsOf(base),rawExport(){const data=base.rawExport();const sites=store?.listSites?.()||[],changes=store?.listChanges?.()||[],proposals=store?.listProposals?.()||[];return {...data,catalog:data.catalog.filter(record=>!sites.length||sites.some(s=>(s.catalogId||s.recordId||s.id)===record.id)).map(record=>{const site=sites.find(s=>(s.catalogId||s.recordId||s.id)===record.id);if(!site)return record;const valid=require('../scripts/export-current-inventory.cjs').overlay(record,site,{changes:changes.map(c=>({...c,site_id:c.siteId,proposal_id:c.proposalId})),proposals:proposals.map(p=>({...p,site_id:p.siteId,expected_revision:p.expectedRevision,reviewed_at:p.reviewedAt}))});return{...record,coreInfo:valid.coreInfo};})};}};
    return send(res,200,publicSearch(makeNeedsSearch(service).search(query,verifiedReferralLinks)));
   }
   if(route==='/api/changes'){
    const pageRaw=url.searchParams.get('page'),limitRaw=url.searchParams.get('limit');
    if(pageRaw!==null&&(!/^\d{1,5}$/.test(pageRaw)||Number(pageRaw)<1))return send(res,400,{error:'无效分页'});
    if(limitRaw!==null&&(!/^\d{1,3}$/.test(limitRaw)||Number(limitRaw)<1||Number(limitRaw)>200))return send(res,400,{error:'无效每页条数'});
    const page=Number(pageRaw||1),limit=Number(limitRaw||50);
    const rows=store?.listChanges?.({limit:limit+1,offset:(page-1)*limit})||[];
    const hasMore=rows.length>limit;
    return send(res,200,{page,limit,hasMore,items:rows.slice(0,limit).map(v=>({...pick(v,['id','siteId','revision','createdAt','reviewedAt']),before:publicFacts(pick(v.before,deltaKeys(v))),after:publicFacts(pick(v.after,deltaKeys(v)))})),limitation:'仅展示已复核事实；原始页面及私有采集信息不公开。'});
   }
   const files={'/':'index.html','/index.html':'index.html','/index.js':'index.js','/theme-toggle.js':'theme-toggle.js','/plan-conditions.js':'plan-conditions.js','/index.css':'index.css','/console':'console.html','/console.html':'console.html','/console.js':'console.js','/console.css':'console.css'};
   if(files[route]){
    let asset=staticCache.get(files[route]);
    if(files[route]==='index.html'&&useAdSenseCsp)res.setHeader('Content-Security-Policy',ADSENSE_PUBLIC_CSP);
    if(!asset||files[route]==='index.html'){
     const rawBody=fs.readFileSync(path.join(__dirname,'public',files[route]));
     const body=files[route]==='index.html'?Buffer.from(injectAdSenseHtml(rawBody.toString('utf8')),'utf8'):rawBody;
     const etag='"'+crypto.createHash('sha256').update(body).digest('hex').slice(0,16)+'"';
     const contentType=route.endsWith('.js')?'text/javascript; charset=utf-8':route.endsWith('.css')?'text/css; charset=utf-8':'text/html; charset=utf-8';
     const cacheControl=(route.endsWith('.js')||route.endsWith('.css'))?'public, max-age=60, must-revalidate':'no-cache';
     asset={body,etag,contentType,cacheControl};
     if(files[route]!=='index.html')staticCache.set(files[route],asset);
    }
    const inm=String(req.headers['if-none-match']||'');
    if(inm==='*'||inm.split(',').some(t=>t.trim().replace(/^W\//,'')===asset.etag)){res.writeHead(304,{'ETag':asset.etag,'Cache-Control':asset.cacheControl});res.end();return;}
    res.writeHead(200,{'Content-Type':asset.contentType,'ETag':asset.etag,'Cache-Control':asset.cacheControl});
    res.end(req.method==='HEAD'?undefined:asset.body);
    return;
   }
   send(res,404,{error:'路径不存在'});
  }catch(error){
   if(res.headersSent||res.destroyed){try{res.destroy();}catch{}return;}
   const sqliteCode=Number.isInteger(error?.errcode)?error.errcode&0xff:null;
   if(sqliteCode===5||sqliteCode===6||['SQLITE_BUSY','SQLITE_LOCKED'].includes(error?.code))return send(res,503,{error:'服务暂时繁忙，请稍后再试'});
   if(error?.code==='ERR_INVALID_URL')return send(res,400,{error:'无效请求路径'});
   send(res,error.status===400?400:409,{error:error.status===400?error.message:'操作无法完成，请检查版本或任务状态'});
  }
 });
 server.authorizeAdmin=authorizeAdmin;
 return server;
}
if(require.main===module){const {createStore}=require('./store.cjs'),{openCatalogDb}=require('./catalog-db.cjs');const store=createStore({filename:process.env.STORE_FILE||path.join(__dirname,'data','collector.sqlite')}),catalogDb=openCatalogDb({filename:store.filename,store}),measurementStore=require('./measurement-connection.cjs').openConfiguredMeasurementStore({filename:process.env.MEASUREMENT_STORE_FILE||path.join(path.dirname(store.filename),'measurements.sqlite')});if(!catalogDb.publication())catalogDb.sync();const{control,profiles}=require('./control-daemon.cjs').initializeControl({store});createServer({store,catalogDb,controlStore:control,measurementStore,registry:profiles}).listen(Number(process.env.PORT||8080),process.env.HOST||'127.0.0.1',()=>console.log('Airports service listening'));}
module.exports={createServer,publicSearch,publicFacts};
