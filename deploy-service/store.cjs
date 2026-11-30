'use strict';
const {DatabaseSync}=require('node:sqlite');
const crypto=require('node:crypto'),fs=require('node:fs'),path=require('node:path');
const WEEK=7*86400000,hash=s=>crypto.createHash('sha256').update(s).digest('hex');
const iso=t=>new Date(t).toISOString(),json=JSON.stringify,parse=s=>s?JSON.parse(s):null;
const PERFORMANCE_FIELDS=new Set(['speed','stability','operatingHistory']);
function performanceSourceIds(value,depth=0){if(depth>16)throw Error('Performance source depth exceeded');if(!value||typeof value!=='object')return[];if(Array.isArray(value))return value.flatMap(v=>performanceSourceIds(v,depth+1));const ids=[];for(const[k,v]of Object.entries(value)){if(/^(?:sourceIds|provenanceIds|continuitySourceIds|establishedSourceIds|evidenceIds)$/.test(k)){if(!Array.isArray(v)||v.some(id=>typeof id!=='string'||!id||id.length>256))throw Error('Invalid performance sourceIds');ids.push(...v);}else if(/^(?:sourceId|source_id|provenanceId|evidenceId|evidence_id)$/.test(k)){if(typeof v!=='string'||!v||v.length>256)throw Error('Invalid performance sourceId');ids.push(v);}else ids.push(...performanceSourceIds(v,depth+1));}return ids;}
function createStore({filename,now=()=>Date.now()}={}){
 if(!filename)throw Error('SQLite filename required');
 if(filename!==':memory:')fs.mkdirSync(path.dirname(path.resolve(filename)),{recursive:true});
 const db=new DatabaseSync(filename);try{db.exec('PRAGMA busy_timeout=30000; PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;');
 db.exec(`CREATE TABLE IF NOT EXISTS sites(id TEXT PRIMARY KEY,config TEXT NOT NULL,document TEXT NOT NULL DEFAULT '{}',revision INTEGER NOT NULL DEFAULT 0,enabled INTEGER NOT NULL,due_at INTEGER NOT NULL,failures INTEGER NOT NULL DEFAULT 0,last_success_at INTEGER);
 CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY,site_id TEXT NOT NULL REFERENCES sites(id),due_at INTEGER NOT NULL,status TEXT NOT NULL,token TEXT,worker TEXT,lease_until INTEGER,created_at INTEGER NOT NULL,finished_at INTEGER,error TEXT,UNIQUE(site_id,due_at));
 CREATE INDEX IF NOT EXISTS jobs_created ON jobs(created_at DESC,id);
 CREATE INDEX IF NOT EXISTS jobs_site_status ON jobs(site_id,status);
 CREATE INDEX IF NOT EXISTS jobs_status_due ON jobs(status,due_at,id);
 CREATE TABLE IF NOT EXISTS evidence(id TEXT PRIMARY KEY,site_id TEXT NOT NULL REFERENCES sites(id),url TEXT NOT NULL,body TEXT NOT NULL,sha256 TEXT NOT NULL,kind TEXT NOT NULL,UNIQUE(site_id,url,sha256));
 CREATE INDEX IF NOT EXISTS evidence_site_kind ON evidence(site_id,kind);
 CREATE TABLE IF NOT EXISTS observations(id TEXT PRIMARY KEY,evidence_id TEXT NOT NULL REFERENCES evidence(id),job_id TEXT REFERENCES jobs(id),observed_at TEXT NOT NULL,UNIQUE(evidence_id,job_id,observed_at));
 CREATE INDEX IF NOT EXISTS observation_job ON observations(job_id);
 CREATE TABLE IF NOT EXISTS proposals(id TEXT PRIMARY KEY,site_id TEXT NOT NULL REFERENCES sites(id),job_id TEXT REFERENCES jobs(id),patch TEXT NOT NULL,evidence_ids TEXT NOT NULL,expected_revision INTEGER NOT NULL,status TEXT NOT NULL,created_at INTEGER NOT NULL,reviewed_at INTEGER,reviewer TEXT);
 CREATE INDEX IF NOT EXISTS proposals_review_order ON proposals((status='pending') DESC,created_at DESC,id);
 CREATE TABLE IF NOT EXISTS changes(id TEXT PRIMARY KEY,site_id TEXT NOT NULL REFERENCES sites(id),proposal_id TEXT NOT NULL UNIQUE REFERENCES proposals(id),revision INTEGER NOT NULL,before_json TEXT NOT NULL,after_json TEXT NOT NULL,patch TEXT NOT NULL,created_at INTEGER NOT NULL);
 CREATE INDEX IF NOT EXISTS changes_created ON changes(created_at DESC,id);
 CREATE TABLE IF NOT EXISTS referrals(site_id TEXT PRIMARY KEY REFERENCES sites(id),url TEXT NOT NULL,disclosure TEXT NOT NULL,updated_at INTEGER NOT NULL,evidence_id TEXT REFERENCES evidence(id));
 CREATE TABLE IF NOT EXISTS candidate_airports(id TEXT PRIMARY KEY,name TEXT NOT NULL,url TEXT NOT NULL,hostname TEXT NOT NULL UNIQUE,source TEXT NOT NULL,note TEXT NOT NULL DEFAULT '',status TEXT NOT NULL DEFAULT 'pending',assigned_site_id TEXT,submitted_at TEXT NOT NULL,reviewed_at TEXT,reviewer TEXT);
 CREATE INDEX IF NOT EXISTS candidate_airports_status ON candidate_airports(status,submitted_at DESC);
 CREATE TABLE IF NOT EXISTS outbound_clicks(site_id TEXT NOT NULL,link_type TEXT NOT NULL,day TEXT NOT NULL,clicks INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(site_id,link_type,day));`);
 // Upgrade prior local databases without promoting legacy links to verified status.
 if(!db.prepare('PRAGMA table_info(referrals)').all().some(c=>c.name==='evidence_id'))db.exec('ALTER TABLE referrals ADD COLUMN evidence_id TEXT REFERENCES evidence(id)');
 db.exec('CREATE TABLE IF NOT EXISTS service_heartbeats(name TEXT PRIMARY KEY,status TEXT NOT NULL,details_json TEXT NOT NULL,updated_at TEXT NOT NULL)');
 }catch(error){try{db.close();}catch{}throw error;}
 function setServiceHeartbeat(name,{status,details={}}={}){if(!name||!status)throw Error('Service name and status required');db.prepare('INSERT INTO service_heartbeats VALUES(?,?,?,?) ON CONFLICT(name) DO UPDATE SET status=excluded.status,details_json=excluded.details_json,updated_at=excluded.updated_at').run(name,status,json(details),iso(now()));}
 const getServiceHeartbeats=()=>db.prepare('SELECT * FROM service_heartbeats ORDER BY name').all().map(r=>({name:r.name,status:r.status,details:parse(r.details_json),updatedAt:r.updated_at}));
 const tx=fn=>{db.exec('BEGIN IMMEDIATE');try{const result=fn();db.exec('COMMIT');return result;}catch(e){db.exec('ROLLBACK');throw e;}};
 const siteRow=r=>r&&({...parse(r.config),id:r.id,siteId:r.id,recordId:r.id,config:parse(r.config),document:parse(r.document),revision:r.revision,enabled:!!r.enabled,dueAt:iso(r.due_at),failures:r.failures,lastSuccessAt:r.last_success_at===null?null:iso(r.last_success_at)});
 const jobRow=r=>r&&({jobId:r.id,siteId:r.site_id,recordId:r.site_id,dueAt:iso(r.due_at),status:r.status,purpose:r.purpose||'collection',...(r.collection_scope==='public_references'?{collectionScope:r.collection_scope}:{}),profileRevision:r.profile_revision??null,cancelRequested:!!r.cancel_requested,token:r.token,worker:r.worker,leaseExpiresAt:r.lease_until===null?null:iso(r.lease_until),createdAt:iso(r.created_at),finishedAt:r.finished_at===null?null:iso(r.finished_at),error:r.error});
 const getSite=id=>siteRow(db.prepare('SELECT * FROM sites WHERE id=?').get(id));
 function seedSites(records){return tx(()=>{for(const r of records){const id=r.recordId||r.siteId||r.id;if(!id||!Array.isArray(records))throw Error('Site id required');db.prepare('INSERT INTO sites(id,config,document,enabled,due_at) VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET config=excluded.config,enabled=excluded.enabled').run(id,json(r),json(r.initialDocument||{}),r.enabled===false?0:1,now());}return records.length;});}
 function enqueueDue({siteId}={}){return tx(()=>{const at=now(),rows=db.prepare('SELECT * FROM sites WHERE enabled=1 AND due_at<=? ORDER BY due_at,id').all(at);for(const r of rows){if(siteId&&siteId!==r.id)continue;if(db.prepare("SELECT id FROM jobs WHERE site_id=? AND status IN ('queued','leased','awaiting_semantic_review')").get(r.id))continue;db.prepare('INSERT OR IGNORE INTO jobs(id,site_id,due_at,status,created_at) VALUES(?,?,?,?,?)').run('job-'+hash(r.id+'|'+r.due_at).slice(0,24),r.id,r.due_at,'queued',at);}return listJobs().filter(j=>j.status==='queued'&&(!siteId||j.siteId===siteId));});}
 function claim(worker,{leaseMs=15*60000,siteId}={}){if(!worker||!Number.isFinite(leaseMs)||leaseMs<=0)throw Error('Worker and positive lease required');return tx(()=>{const at=now(),retainedGuard=db.prepare('PRAGMA table_info(jobs)').all().some(c=>c.name==='retained_only')?' AND j.retained_only=0':'',r=db.prepare("SELECT j.* FROM jobs j JOIN sites s ON s.id=j.site_id WHERE s.enabled=1 AND (j.status='queued' OR (j.status='leased' AND j.lease_until<=?)) AND (? IS NULL OR j.site_id=?)"+retainedGuard+" ORDER BY j.due_at,j.id LIMIT 1").get(at,siteId||null,siteId||null);if(!r)return null;const token=crypto.randomUUID();db.prepare("UPDATE jobs SET status='leased',token=?,worker=?,lease_until=? WHERE id=?").run(token,worker,at+leaseMs,r.id);return {...jobRow(db.prepare('SELECT * FROM jobs WHERE id=?').get(r.id)),site:getSite(r.site_id)};});}
 function lease(id,token){const j=db.prepare('SELECT * FROM jobs WHERE id=?').get(id);if(!j||j.status!=='leased'||j.token!==token||j.lease_until<=now())throw Error('Lease lost');return j;}
 function renew(id,token,{leaseMs=15*60000}={}){if(!Number.isFinite(leaseMs)||leaseMs<=0)throw Error('Positive lease required');return tx(()=>{lease(id,token);db.prepare('UPDATE jobs SET lease_until=? WHERE id=?').run(now()+leaseMs,id);return jobRow(db.prepare('SELECT * FROM jobs WHERE id=?').get(id));});}
 function finish(id,token,{status,error=null}={}){if(!['completed','awaiting_semantic_review','blocked','failed'].includes(status))throw Error('Invalid status');return tx(()=>{const j=lease(id,token),at=now(),site=db.prepare('SELECT * FROM sites WHERE id=?').get(j.site_id);db.prepare('UPDATE jobs SET status=?,error=?,finished_at=?,token=NULL,lease_until=NULL WHERE id=?').run(status,error===null?null:String(error),at,id);if(status==='completed')db.prepare('UPDATE sites SET failures=0,last_success_at=?,due_at=? WHERE id=?').run(at,at+WEEK,j.site_id);else if(status==='awaiting_semantic_review')db.prepare('UPDATE sites SET due_at=? WHERE id=?').run(at+WEEK,j.site_id);else db.prepare('UPDATE sites SET failures=failures+1,due_at=? WHERE id=?').run(at+Math.min(WEEK,3600000*2**Math.min(site.failures,8)),j.site_id);return jobRow(db.prepare('SELECT * FROM jobs WHERE id=?').get(id));});}
 function saveEvidence({siteId,jobId=null,url,body,observedAt,kind='page'}={}){if(typeof body!=='string'||!url||!Number.isFinite(Date.parse(observedAt)))throw Error('Evidence body, URL and observation date required');return tx(()=>{if(jobId){const job=db.prepare('SELECT site_id FROM jobs WHERE id=?').get(jobId);if(!job||job.site_id!==siteId)throw Error('Evidence job/site mismatch');}const sha256=hash(body),id='ev-'+hash(siteId+'|'+url+'|'+sha256);db.prepare('INSERT OR IGNORE INTO evidence(id,site_id,url,body,sha256,kind) VALUES(?,?,?,?,?,?)').run(id,siteId,url,body,sha256,kind);const observationId='obs-'+hash(id+'|'+(jobId||'')+'|'+observedAt);db.prepare('INSERT OR IGNORE INTO observations(id,evidence_id,job_id,observed_at) VALUES(?,?,?,?)').run(observationId,id,jobId,observedAt);return {id,evidenceId:id,sha256,observationId,observedAt};});}
 function createProposal({siteId,jobId=null,patch,evidenceIds=[],expectedRevision}={}){if(!patch||Array.isArray(patch)||typeof patch!=='object'||!Number.isInteger(expectedRevision)||!evidenceIds.length)throw Error('Patch, evidence and expected revision required');for(const k of Object.keys(patch))if(!['pricing','payment','refund','privacy','compatibility','promotions','trial','website','speed','stability','operatingHistory'].includes(k))throw Error('Unsupported proposal field: '+k);return tx(()=>{const s=getSite(siteId);if(!s||s.revision!==expectedRevision)throw Error('Revision conflict');if(jobId){const j=db.prepare('SELECT site_id FROM jobs WHERE id=?').get(jobId);if(!j||j.site_id!==siteId)throw Error('Proposal job/site mismatch');}for(const id of evidenceIds)if(!db.prepare('SELECT id FROM evidence WHERE id=? AND site_id=?').get(id,siteId))throw Error('Unbound evidence');for(const[field,value]of Object.entries(patch)){if(!PERFORMANCE_FIELDS.has(field))continue;if(!value||typeof value!=='object'||!Array.isArray(value.sourceIds)||!value.sourceIds.length||!value.sourceIds.some(id=>evidenceIds.includes(id)))throw Error('Performance patch requires bound current evidence');const catalogReady=db.prepare("SELECT count(*) n FROM sqlite_master WHERE type='table' AND name IN ('catalog_sources','catalog_record_sources')").get().n===2;for(const source of new Set(performanceSourceIds(value))){if(db.prepare('SELECT id FROM evidence WHERE id=? AND site_id=?').get(source,siteId))continue;if(!catalogReady||!db.prepare('SELECT s.id FROM catalog_sources s JOIN catalog_record_sources r ON r.source_id=s.id WHERE r.record_id=? AND s.id=? AND s.resolved=1').get(siteId,source))throw Error('Unbound performance source');}}const id=crypto.randomUUID();db.prepare('INSERT INTO proposals(id,site_id,job_id,patch,evidence_ids,expected_revision,status,created_at) VALUES(?,?,?,?,?,?,?,?)').run(id,siteId,jobId,json(patch),json(evidenceIds),expectedRevision,'pending',now());return {id,proposalId:id,status:'pending',expectedRevision};});}
 function reviewProposal(id,{approved,expectedRevision,reviewer}={}){if(typeof approved!=='boolean'||!reviewer||!Number.isInteger(expectedRevision))throw Error('Review decision, reviewer and expected revision required');return tx(()=>{const p=db.prepare('SELECT * FROM proposals WHERE id=?').get(id);if(!p||p.status!=='pending')throw Error('Proposal not pending');const s=getSite(p.site_id);if(s.revision!==expectedRevision||(approved&&p.expected_revision!==expectedRevision))throw Error('Revision conflict');const at=now(),job=p.job_id&&db.prepare('SELECT * FROM jobs WHERE id=?').get(p.job_id);
 const run=job&&['validation','managed_collection'].includes(job.purpose)&&db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='collector_runs'").get()&&db.prepare('SELECT capabilities_json FROM collector_runs WHERE job_id=? AND proposal_id=?').get(job.id,id);
 const preserveSchedule=job?.collection_scope==='public_references'||parse(run?.capabilities_json)?.dataBasis?.status==='retained_reparse';db.prepare('UPDATE proposals SET status=?,reviewed_at=?,reviewer=? WHERE id=?').run(approved?'approved':'rejected',at,reviewer,id);if(approved){const after={...s.document,...parse(p.patch)};if(preserveSchedule)db.prepare('UPDATE sites SET document=?,revision=revision+1 WHERE id=?').run(json(after),p.site_id);else db.prepare('UPDATE sites SET document=?,revision=revision+1,failures=0,last_success_at=?,due_at=? WHERE id=?').run(json(after),at,at+WEEK,p.site_id);db.prepare('INSERT INTO changes(id,site_id,proposal_id,revision,before_json,after_json,patch,created_at) VALUES(?,?,?,?,?,?,?,?)').run(crypto.randomUUID(),p.site_id,id,s.revision+1,json(s.document),json(after),p.patch,at);}else if(!preserveSchedule)db.prepare('UPDATE sites SET due_at=? WHERE id=?').run(at+3600000,p.site_id);if(p.job_id&&!db.prepare("SELECT id FROM proposals WHERE job_id=? AND status='pending'").get(p.job_id))db.prepare("UPDATE jobs SET status=? WHERE id=? AND status='awaiting_semantic_review'").run(approved?'completed':'review_rejected',p.job_id);return getSite(p.site_id);});}
 function listJobs({limit=-1,offset=0}={}){return db.prepare('SELECT * FROM jobs ORDER BY created_at DESC,id LIMIT ? OFFSET ?').all(limit,offset).map(jobRow);}
 function listSites(){return db.prepare('SELECT * FROM sites ORDER BY id').all().map(siteRow);}
 function listChanges({limit=-1,offset=0}={}){return db.prepare('SELECT * FROM changes ORDER BY created_at DESC,id LIMIT ? OFFSET ?').all(limit,offset).map(r=>({id:r.id,siteId:r.site_id,recordId:r.site_id,proposalId:r.proposal_id,revision:r.revision,before:parse(r.before_json),after:parse(r.after_json),patch:parse(r.patch),createdAt:iso(r.created_at)}));}
 const readEvidence=db.prepare('SELECT * FROM evidence WHERE id=?');
 const readObservations=db.prepare('SELECT job_id AS jobId,observed_at AS observedAt FROM observations WHERE evidence_id=? ORDER BY observed_at');
 function getEvidence(id){const row=readEvidence.get(id);return row?{...row,siteId:row.site_id,observations:readObservations.all(id)}:null;}
 function listEvidence({ids,kinds,includeBody=true}={}){
  const where=[];const args=[];
  for(const [column,values] of [['id',ids],['kind',kinds]]){
   if(!values)continue;
   if(!values.length)return [];
   where.push(`e.${column} IN (SELECT value FROM json_each(?))`);
   args.push(json(values));
  }
  const filter=where.length?' WHERE '+where.join(' AND '):'';
  if(!includeBody){
   const rows=db.prepare(`SELECT e.id,e.site_id,e.url,e.sha256,e.kind,o.job_id,o.observed_at
    FROM evidence e LEFT JOIN observations o ON o.evidence_id=e.id${filter} ORDER BY e.id,o.observed_at`).iterate(...args);
   const grouped=new Map();
   for(const {job_id,observed_at,...row} of rows){
    if(!grouped.has(row.id))grouped.set(row.id,{...row,siteId:row.site_id,observations:[]});
    if(observed_at!==null)grouped.get(row.id).observations.push({jobId:job_id,observedAt:observed_at});
   }
   return [...grouped.values()];
  }
  const evidence=db.prepare(`SELECT e.* FROM evidence e${filter} ORDER BY e.id`).all(...args);
  if(!evidence.length)return[];
  const byId=new Map(evidence.map(r=>[r.id,{...r,siteId:r.site_id,observations:[]}]));
  const observations=db.prepare('SELECT evidence_id,job_id AS jobId,observed_at AS observedAt FROM observations WHERE evidence_id IN (SELECT value FROM json_each(?)) ORDER BY observed_at').iterate(json([...byId.keys()]));
  for(const {evidence_id,...observation} of observations)byId.get(evidence_id).observations.push(observation);
  return [...byId.values()];
 }
 const publicationWatermark=()=>db.prepare('SELECT (SELECT count(*) FROM changes) AS changes,(SELECT max(rowid) FROM changes) AS lastChange,(SELECT json_group_array(json_array(site_id,url,disclosure,evidence_id,updated_at)) FROM (SELECT * FROM referrals ORDER BY site_id)) AS referrals').get();
 function activityCounts(){return db.prepare(`SELECT
  (SELECT count(*) FROM jobs WHERE status='queued') AS queued,
  (SELECT count(*) FROM jobs WHERE status IN ('blocked','failed')) AS blocked,
  (SELECT count(*) FROM proposals WHERE status='pending') AS pendingReview`).get();}
 const listEvidenceMetadata=({checkpointsOnly=false,ids}={})=>listEvidence({ids,kinds:checkpointsOnly?['verification_checkpoint','unverified_entry_candidate']:undefined,includeBody:false});
 function listChangeRevisions(){return db.prepare('SELECT id,revision FROM changes ORDER BY created_at DESC,id').all();}
 const proposalSummary=r=>({id:r.id,proposalId:r.id,siteId:r.site_id,expectedRevision:r.expected_revision,status:r.status,createdAt:iso(r.created_at)});
 const proposalRow=r=>({...proposalSummary(r),jobId:r.job_id,patch:parse(r.patch),evidenceIds:parse(r.evidence_ids),reviewedAt:r.reviewed_at===null?null:iso(r.reviewed_at),reviewer:r.reviewer});
 function listProposals(){return db.prepare('SELECT * FROM proposals ORDER BY created_at,id').all().map(proposalRow);}
 function listProposalSummaries({limit,offset}){return db.prepare("SELECT id,site_id,expected_revision,status,created_at FROM proposals ORDER BY (status='pending') DESC,created_at DESC,id LIMIT ? OFFSET ?").all(limit,offset).map(proposalSummary);}
 function getProposal(id){const row=db.prepare('SELECT * FROM proposals WHERE id=?').get(id);return row?proposalRow(row):null;}
 function setReferral({siteId,url,disclosure,evidenceId}={}){const u=new URL(url);if(u.protocol!=='https:'||u.username||u.password||typeof disclosure!=='string'||!disclosure.trim()||!evidenceId)throw Error('HTTPS referral, disclosure and evidence required');return tx(()=>{const site=getSite(siteId);if(!site?.config.entryUrl||u.origin!==new URL(site.config.entryUrl).origin)throw Error('Referral origin mismatch');const evidence=db.prepare('SELECT * FROM evidence WHERE id=? AND site_id=?').get(evidenceId,siteId);if(!evidence||evidence.kind!=='authorized_account_page'||!evidence.body.includes(url))throw Error('Referral URL absent from bound evidence');if(new URL(evidence.url).origin!==u.origin)throw Error('Referral evidence origin mismatch');db.prepare('INSERT INTO referrals(site_id,url,disclosure,updated_at,evidence_id) VALUES(?,?,?,?,?) ON CONFLICT(site_id) DO UPDATE SET url=excluded.url,disclosure=excluded.disclosure,updated_at=excluded.updated_at,evidence_id=excluded.evidence_id').run(siteId,url,disclosure,now(),evidenceId);return listReferrals().find(r=>r.siteId===siteId);});}
 const listReferrals=()=>db.prepare('SELECT * FROM referrals ORDER BY site_id').all().map(r=>({recordId:r.site_id,siteId:r.site_id,url:r.url,disclosure:r.disclosure,evidenceId:r.evidence_id,sourceIds:r.evidence_id?[r.evidence_id]:[],owner:r.evidence_id?'user':null,status:r.evidence_id?'verified_user_referral':'unverified_legacy',verifiedAt:r.evidence_id?iso(r.updated_at):null,updatedAt:iso(r.updated_at)}));
 function deleteReferral(siteId){if(typeof siteId!=='string'||!siteId.trim())throw Error('Site id required');return tx(()=>{const info=db.prepare('DELETE FROM referrals WHERE site_id=?').run(siteId.trim());return {siteId:siteId.trim(),deleted:info.changes>0};});}
 function referralCoverage(){
  const sites=listSites().filter(s=>s.enabled!==false);
  const refs=new Map(listReferrals().map(r=>[r.siteId,r]));
  const missingSites=[],mismatchedSites=[];
  let boundCount=0;
  for(const s of sites){
   const ref=refs.get(s.id);
   if(!ref||ref.status!=='verified_user_referral'){missingSites.push({siteId:s.id,entryUrl:s.config?.entryUrl||null});continue;}
   let entryOrigin=null,refOrigin=null;
   try{if(s.config?.entryUrl)entryOrigin=new URL(s.config.entryUrl).origin;}catch{}
   try{refOrigin=new URL(ref.url).origin;}catch{}
   if(entryOrigin&&refOrigin&&entryOrigin!==refOrigin){mismatchedSites.push({siteId:s.id,entryOrigin,referralOrigin:refOrigin,url:ref.url});continue;}
   boundCount++;
  }
  return {totalSites:sites.length,boundCount,missingCount:missingSites.length,originMismatchCount:mismatchedSites.length,missingSites,mismatchedSites};
 }
 function submitCandidate({name,url,source='public_submission',note=''}={}){
  const cleanName=String(name||'').trim().slice(0,100);
  if(!cleanName)throw Error('需要机场名称');
  let parsed;
  try{parsed=new URL(String(url||'').trim());}catch{throw Error('无效的 HTTPS 网址');}
  const host=parsed.hostname.toLowerCase();
  if(parsed.protocol!=='https:'||parsed.username||parsed.password||parsed.port||!host.includes('.')||require('node:net').isIP(host)||/(?:^|\.)(?:local|localhost|internal|invalid)$/.test(host))throw Error('仅支持公开 HTTPS 域名网址');
  for(const k of [...parsed.searchParams.keys()])if(/^(?:aff|affid|affiliate|ref|referral|invite|invite_code|code|from)$/i.test(k))parsed.searchParams.delete(k);
  const cleanUrl=parsed.origin+(parsed.pathname==='/'?'/':parsed.pathname);
  const cleanNote=String(note||'').trim().slice(0,400);
  const cleanSource=String(source||'public_submission').trim().slice(0,60)||'public_submission';
  return tx(()=>{
   for(const s of listSites()){
    try{if(s.config?.entryUrl&&new URL(s.config.entryUrl).hostname.toLowerCase()===host)return {duplicate:true,reason:'existing_site',existingSiteId:s.id};}catch{}
   }
   const existing=db.prepare('SELECT * FROM candidate_airports WHERE hostname=?').get(host);
   if(existing)return {duplicate:true,reason:'existing_candidate',candidate:{id:existing.id,name:existing.name,url:existing.url,hostname:existing.hostname,source:existing.source,note:existing.note,status:existing.status,assignedSiteId:existing.assigned_site_id,submittedAt:existing.submitted_at}};
   const id='cand-'+crypto.randomUUID().slice(0,12),submittedAt=iso(now());
   db.prepare('INSERT INTO candidate_airports(id,name,url,hostname,source,note,status,submitted_at) VALUES(?,?,?,?,?,?,?,?)').run(id,cleanName,cleanUrl,host,cleanSource,cleanNote,'pending',submittedAt);
   return {duplicate:false,candidate:{id,name:cleanName,url:cleanUrl,hostname:host,source:cleanSource,note:cleanNote,status:'pending',assignedSiteId:null,submittedAt}};
  });
 }
 function listCandidates({status,limit=50,offset=0}={}){
  const validStatus=['pending','approved','rejected'].includes(status)?status:null;
  const rows=(validStatus
   ?db.prepare('SELECT * FROM candidate_airports WHERE status=? ORDER BY submitted_at DESC,id LIMIT ? OFFSET ?').all(validStatus,limit,offset)
   :db.prepare("SELECT * FROM candidate_airports ORDER BY (status='pending') DESC,submitted_at DESC,id LIMIT ? OFFSET ?").all(limit,offset));
  const counts=db.prepare("SELECT sum(status='pending') AS pending,sum(status='approved') AS approved,sum(status='rejected') AS rejected FROM candidate_airports").get();
  return {
   counts:{pending:Number(counts?.pending||0),approved:Number(counts?.approved||0),rejected:Number(counts?.rejected||0)},
   items:rows.map(r=>({id:r.id,name:r.name,url:r.url,hostname:r.hostname,source:r.source,note:r.note,status:r.status,assignedSiteId:r.assigned_site_id,submittedAt:r.submitted_at,reviewedAt:r.reviewed_at,reviewer:r.reviewer}))
  };
 }
 function reviewCandidate(id,{decision,reviewer,assignSiteId}={}){
  if(!['approve','reject'].includes(decision)||typeof reviewer!=='string'||!reviewer.trim())throw Error('需要审核决定与审核人');
  return tx(()=>{
   const row=db.prepare('SELECT * FROM candidate_airports WHERE id=?').get(id);
   if(!row||row.status!=='pending')throw Error('候选记录不存在或已处理');
   const at=iso(now()),rev=reviewer.trim().slice(0,100);
   if(decision==='reject'){
    db.prepare("UPDATE candidate_airports SET status='rejected',reviewed_at=?,reviewer=? WHERE id=?").run(at,rev,id);
    return {candidate:{id:row.id,name:row.name,url:row.url,hostname:row.hostname,status:'rejected',assignedSiteId:null,reviewedAt:at,reviewer:rev},site:null};
   }
   let siteId=assignSiteId;
   if(siteId!==undefined&&siteId!==null&&siteId!==''){
    if(!/^A\d{3}$/.test(String(siteId)))throw Error('站点编号须为 A000 格式');
    if(getSite(siteId))throw Error('站点编号已存在');
   }else{
    const nums=listSites().map(s=>/^A(\d{3})$/.exec(s.id)).filter(Boolean).map(m=>Number(m[1]));
    const nextNum=Math.max(200,...nums)+1;
    siteId='A'+String(nextNum).padStart(3,'0');
   }
   const cfg={id:siteId,recordId:siteId,name:row.name,entryUrl:row.url,enabled:true,maxPages:8,refreshIntervalMs:WEEK,fields:['plans','payment','refund']};
   db.prepare('INSERT INTO sites(id,config,document,enabled,due_at) VALUES(?,?,?,?,?)').run(siteId,json(cfg),'{}',1,now());
   db.prepare("UPDATE candidate_airports SET status='approved',assigned_site_id=?,reviewed_at=?,reviewer=? WHERE id=?").run(siteId,at,rev,id);
   return {candidate:{id:row.id,name:row.name,url:row.url,hostname:row.hostname,status:'approved',assignedSiteId:siteId,reviewedAt:at,reviewer:rev},site:getSite(siteId)};
  });
 }
 function recordOutboundClick({siteId,linkType='official_fallback'}={}){
  if(typeof siteId!=='string'||!/^A\d{3}$/.test(siteId))return;
  const day=iso(now()).slice(0,10),type=String(linkType||'official_fallback').slice(0,40);
  db.prepare('INSERT INTO outbound_clicks(site_id,link_type,day,clicks) VALUES(?,?,?,1) ON CONFLICT(site_id,link_type,day) DO UPDATE SET clicks=clicks+1').run(siteId,type,day);
 }
 function listOutboundClickStats({days=30}={}){
  const since=iso(now()-Math.max(1,Math.min(365,Number(days)||30))*86400000).slice(0,10);
  const bySite=db.prepare('SELECT site_id AS siteId,link_type AS linkType,sum(clicks) AS clicks FROM outbound_clicks WHERE day>=? GROUP BY site_id,link_type ORDER BY clicks DESC,site_id').all(since);
  const byDay=db.prepare('SELECT day,sum(clicks) AS clicks FROM outbound_clicks WHERE day>=? GROUP BY day ORDER BY day DESC').all(since);
  const totalClicks=bySite.reduce((s,r)=>s+Number(r.clicks||0),0);
  return {days:Math.max(1,Math.min(365,Number(days)||30)),since,totalClicks,bySite,byDay};
 }
 function admitCollectedReferrals({siteId=null,disclosure='用户推荐链接：通过该链接注册可能给予维护者权益'}={}){
  const {extractPrimaryReferralUrl}=require('../lib/referral-extractor.cjs');
  const rows=siteId
   ?db.prepare("SELECT id,site_id,url,body FROM evidence WHERE kind='authorized_account_page' AND site_id=? ORDER BY rowid DESC").all(siteId)
   :db.prepare("SELECT id,site_id,url,body FROM evidence WHERE kind='authorized_account_page' ORDER BY rowid DESC").all();
  const seen=new Set(),bound=[],skipped=[];
  for(const ev of rows){
   if(seen.has(ev.site_id))continue;
   const site=getSite(ev.site_id);
   if(!site?.config?.entryUrl){skipped.push({siteId:ev.site_id,reason:'missing_entry_url'});continue;}
   const found=extractPrimaryReferralUrl({body:ev.body,siteOrigin:site.config.entryUrl});
   if(!found){skipped.push({siteId:ev.site_id,evidenceId:ev.id,reason:'no_same_origin_referral_found'});continue;}
   seen.add(ev.site_id);
   try{
    const saved=setReferral({siteId:ev.site_id,url:found,disclosure,evidenceId:ev.id});
    bound.push(saved);
   }catch(err){skipped.push({siteId:ev.site_id,evidenceId:ev.id,reason:err.message});}
  }
  return {boundCount:bound.length,skippedCount:skipped.length,bound,skipped};
 }
 function batchSetReferrals(items=[]){
  if(!Array.isArray(items)||!items.length||items.length>100)throw Error('需要 1–100 条推荐链接记录');
  const results=[];
  for(const item of items){
   try{const saved=setReferral(item);results.push({siteId:item?.siteId||null,ok:true,referral:saved});}
   catch(err){results.push({siteId:item?.siteId||null,ok:false,error:err.message});}
  }
  return {savedCount:results.filter(r=>r.ok).length,failedCount:results.filter(r=>!r.ok).length,results};
 }
 function isLowRiskPricingPatch(beforeDoc={},patch={},maxPriceDeltaPct=0.05){
  const keys=Object.keys(patch||{});
  if(!keys.length||keys.some(k=>k!=='pricing'))return false;
  const oldPlans=Array.isArray(beforeDoc?.pricing?.plans)?beforeDoc.pricing.plans:[];
  const newPlans=Array.isArray(patch?.pricing?.plans)?patch.pricing.plans:[];
  if(!oldPlans.length||oldPlans.length!==newPlans.length)return false;
  const oldByKey=new Map(oldPlans.map(p=>[(p.name||'')+'|'+(p.billingPeriod||'')+'|'+(p.currency||''),p]));
  for(const np of newPlans){
   const op=oldByKey.get((np.name||'')+'|'+(np.billingPeriod||'')+'|'+(np.currency||''));
   if(!op||!Number.isFinite(op.amount)||!Number.isFinite(np.amount)||op.amount<=0)return false;
   if(Math.abs(np.amount-op.amount)/op.amount>maxPriceDeltaPct)return false;
   if((op.quota||'')!==(np.quota||''))return false;
  }
  return true;
 }
 function autoApproveLowRiskProposals({maxPriceDeltaPct=0.05,reviewer='auto_low_risk_policy'}={}){
  const pending=listProposals().filter(p=>p.status==='pending');
  const approved=[],skipped=[];
  for(const p of pending){
   const site=getSite(p.siteId);
   if(!site||site.revision!==p.expectedRevision){skipped.push({id:p.id,reason:'revision_mismatch'});continue;}
   if(!isLowRiskPricingPatch(site.document,p.patch,maxPriceDeltaPct)){skipped.push({id:p.id,reason:'requires_manual_review'});continue;}
   try{
    const updated=reviewProposal(p.id,{approved:true,expectedRevision:p.expectedRevision,reviewer});
    approved.push({id:p.id,siteId:p.siteId,revision:updated.revision});
   }catch(err){skipped.push({id:p.id,reason:err.message});}
  }
  return {approvedCount:approved.length,skippedCount:skipped.length,approved,skipped};
 }
 return {filename,setServiceHeartbeat,getServiceHeartbeats,seedSites,enqueueDue,claim,renew,finish,saveEvidence,createProposal,reviewProposal,getSite,listJobs,listSites,listChanges,getEvidence,listEvidence,publicationWatermark,activityCounts,listChangeRevisions,listEvidenceMetadata,listProposals,listProposalSummaries,getProposal,setReferral,deleteReferral,listReferrals,referralCoverage,admitCollectedReferrals,batchSetReferrals,recordOutboundClick,listOutboundClickStats,autoApproveLowRiskProposals,submitCandidate,listCandidates,reviewCandidate,close:()=>db.close()};
}
module.exports={createStore,WEEK,performanceSourceIds};
