'use strict';
const {DatabaseSync}=require('node:sqlite');
const crypto=require('node:crypto'),fs=require('node:fs'),path=require('node:path');
const WEEK=7*86400000,hash=s=>crypto.createHash('sha256').update(s).digest('hex');
const iso=t=>new Date(t).toISOString(),json=JSON.stringify,parse=s=>s?JSON.parse(s):null;
const PERFORMANCE_FIELDS=new Set(['speed','stability','operatingHistory']);
function performanceSourceIds(value,depth=0){if(depth>16)throw Error('Performance source depth exceeded');if(!value||typeof value!=='object')return[];if(Array.isArray(value))return value.flatMap(v=>performanceSourceIds(v,depth+1));const ids=[];for(const[k,v]of Object.entries(value)){if(/^(?:sourceIds|provenanceIds|continuitySourceIds|establishedSourceIds|evidenceIds)$/.test(k)){if(!Array.isArray(v)||v.some(id=>typeof id!=='string'||!id||id.length>256))throw Error('Invalid performance sourceIds');ids.push(...v);}else if(/^(?:sourceId|source_id|provenanceId|evidenceId|evidence_id)$/.test(k)){if(typeof v!=='string'||!v||v.length>256)throw Error('Invalid performance sourceId');ids.push(v);}else ids.push(...performanceSourceIds(v,depth+1));}return ids;}
const tableExists=(db,name)=>!!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
function referralUrl(value){
 if(typeof value!=='string'||!value.trim())return null;
 try{const u=new URL(value);return ['http:','https:'].includes(u.protocol)&&!u.username&&!u.password?u:null;}catch{return null;}
}
function referralTargets(db){
 const published=tableExists(db,'catalog_records')?db.prepare('SELECT id,website_url AS url,is_primary AS primary_record FROM catalog_records ORDER BY id').all():[];
 const profiles=tableExists(db,'collector_profiles');
 const sites=tableExists(db,'sites')?db.prepare(`SELECT s.id,${profiles?`CASE WHEN p.site_id IS NOT NULL THEN json_extract(p.config_json,'$.entryUrl') ELSE json_extract(s.config,'$.entryUrl') END`:"json_extract(s.config,'$.entryUrl')"} AS url,
  ${profiles?`CASE WHEN p.site_id IS NOT NULL THEN json_extract(p.config_json,'$.enabled') ELSE s.enabled END`:'s.enabled'} AS enabled FROM sites s ${profiles?'LEFT JOIN collector_profiles p ON p.site_id=s.id':''} ORDER BY s.id`).all():[];
 return {published:new Map(published.map(r=>[r.id,r])),sites:new Map(sites.map(r=>[r.id,r]))};
}
const VERIFIED_REFERRAL_PORTALS=(()=>{const m=new Map();try{for(const s of require('../collection/official-entry-recovery.json').sites)if(s.recordId&&s.verifiedPortal)m.set(s.recordId,s.verifiedPortal);}catch{}try{for(const s of require('./two-site-native-login.cjs').specs)if(s.recordId&&s.portal)m.set(s.recordId,s.portal);}catch{}try{for(const [k,v] of require('../lib/referral-extractor.cjs').VERIFIED_PORTAL_OVERRIDES||[])m.set(k,v);}catch{}return m;})();
function referralAuthority(url,id,{published,sites}){
 const u=referralUrl(url);
 if(u?.protocol!=='https:')return {status:'unverified_legacy'};
 const verifiedPortal=VERIFIED_REFERRAL_PORTALS.get(id);
 if(verifiedPortal&&u.origin===verifiedPortal)return {status:'verified_user_referral'};
 // Neither a stale seed config nor an unpublished profile change can make a
 // referral valid for a different origin from the current public entry.
 const authorities=[['published',published.get(id)],['profile',sites.get(id)]].filter(([,target])=>target);
 if(!authorities.length)return {status:'entry_unavailable'};
 let unavailable=false;
 for(const [authority,target] of authorities){
  const origin=referralUrl(target.url)?.origin;
  if(!origin)unavailable=true;
  else if(origin!==u.origin)return {status:'origin_mismatch',authority,entryOrigin:origin,referralOrigin:u.origin};
 }
 return {status:unavailable?'entry_unavailable':'verified_user_referral'};
}
function importedReferrals(db){
 if(!tableExists(db,'catalog_referral_links'))return new Map();
 const unrevoked=tableExists(db,'referral_revocations')?' WHERE NOT EXISTS (SELECT 1 FROM referral_revocations r WHERE r.site_id=c.record_id)':'';
 return new Map(db.prepare('SELECT c.record_id,c.link_json FROM catalog_referral_links c'+unrevoked).all().flatMap(r=>{
  const ref=parse(r.link_json);
  return ref?.recordId===r.record_id&&(!ref.siteId||ref.siteId===r.record_id)?[[r.record_id,ref]]:[];
 }));
}
function ownedReferral(ref){
 return ref.status==='verified_user_referral'&&ref.owner==='user'&&typeof ref.evidenceId==='string'&&ref.evidenceId.trim()&&
  Array.isArray(ref.sourceIds)&&ref.sourceIds.includes(ref.evidenceId)&&ref.sourceIds.every(id=>typeof id==='string'&&id.trim())&&
  typeof ref.verifiedAt==='string'&&Number.isFinite(Date.parse(ref.verifiedAt))&&typeof ref.disclosure==='string'&&ref.disclosure.trim();
}
function localReferral(row){
 const bound=row.evidence_site_id===row.site_id&&row.evidence_kind==='authorized_account_page'&&referralUrl(row.evidence_url)?.origin===referralUrl(row.url)?.origin;
 return {recordId:row.site_id,siteId:row.site_id,url:row.url,disclosure:row.disclosure,evidenceId:row.evidence_id,sourceIds:bound?[row.evidence_id]:[],owner:bound?'user':null,status:bound?'verified_user_referral':'unverified_legacy',verifiedAt:bound?iso(row.updated_at):null,updatedAt:iso(row.updated_at)};
}
const LOCAL_REFERRAL_QUERY='SELECT r.*,e.site_id AS evidence_site_id,e.kind AS evidence_kind,e.url AS evidence_url FROM referrals r LEFT JOIN evidence e ON e.id=r.evidence_id';
function referralSnapshot(db){
 const targets=referralTargets(db),refs=importedReferrals(db);
 if(tableExists(db,'referrals'))for(const row of db.prepare(LOCAL_REFERRAL_QUERY+' ORDER BY r.site_id').all())refs.set(row.site_id,localReferral(row));
 const links=new Map([...refs].map(([id,ref])=>[id,{...ref,siteId:id,...(ownedReferral(ref)?referralAuthority(ref.url,id,targets):{status:'unverified_legacy'})}]));
 return {...targets,links};
}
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
 CREATE TABLE IF NOT EXISTS referral_revocations(site_id TEXT PRIMARY KEY);
 CREATE TABLE IF NOT EXISTS candidate_airports(id TEXT PRIMARY KEY,name TEXT NOT NULL,url TEXT NOT NULL,hostname TEXT NOT NULL UNIQUE,source TEXT NOT NULL,note TEXT NOT NULL DEFAULT '',status TEXT NOT NULL DEFAULT 'pending',assigned_site_id TEXT,submitted_at TEXT NOT NULL,reviewed_at TEXT,reviewer TEXT);
 CREATE INDEX IF NOT EXISTS candidate_airports_status ON candidate_airports(status,submitted_at DESC);
 CREATE TABLE IF NOT EXISTS outbound_clicks(site_id TEXT NOT NULL,link_type TEXT NOT NULL,day TEXT NOT NULL,clicks INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(site_id,link_type,day));
 CREATE TABLE IF NOT EXISTS admin_credentials(id INTEGER PRIMARY KEY CHECK(id=1),password_hash TEXT NOT NULL,salt TEXT NOT NULL,updated_at INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS candidate_discovery_runs(id TEXT PRIMARY KEY,status TEXT NOT NULL,requested_by TEXT NOT NULL DEFAULT 'admin',requested_at INTEGER NOT NULL,started_at INTEGER,finished_at INTEGER,summary_json TEXT,error TEXT);
 CREATE INDEX IF NOT EXISTS candidate_discovery_runs_status ON candidate_discovery_runs(status,requested_at DESC);`);
 // Upgrade prior local databases without promoting legacy links to verified status.
 if(!db.prepare('PRAGMA table_info(referrals)').all().some(c=>c.name==='evidence_id'))db.exec('ALTER TABLE referrals ADD COLUMN evidence_id TEXT REFERENCES evidence(id)');
 db.exec('CREATE TABLE IF NOT EXISTS service_heartbeats(name TEXT PRIMARY KEY,status TEXT NOT NULL,details_json TEXT NOT NULL,updated_at TEXT NOT NULL)');
 }catch(error){try{db.close();}catch{}throw error;}
 function setServiceHeartbeat(name,{status,details={}}={}){if(!name||!status)throw Error('Service name and status required');db.prepare('INSERT INTO service_heartbeats VALUES(?,?,?,?) ON CONFLICT(name) DO UPDATE SET status=excluded.status,details_json=excluded.details_json,updated_at=excluded.updated_at').run(name,status,json(details),iso(now()));}
 const getServiceHeartbeats=()=>db.prepare('SELECT * FROM service_heartbeats ORDER BY name').all().map(r=>({name:r.name,status:r.status,details:parse(r.details_json),updatedAt:r.updated_at}));
 const tx=fn=>{db.exec('BEGIN IMMEDIATE');try{const result=fn();db.exec('COMMIT');return result;}catch(e){if(db.isTransaction){try{db.exec('ROLLBACK');}catch{}}throw e;}};
 const siteRow=r=>r&&({...parse(r.config),id:r.id,siteId:r.id,recordId:r.id,config:parse(r.config),document:parse(r.document),revision:r.revision,enabled:!!r.enabled,dueAt:iso(r.due_at),failures:r.failures,lastSuccessAt:r.last_success_at===null?null:iso(r.last_success_at)});
 const jobRow=r=>r&&({jobId:r.id,siteId:r.site_id,recordId:r.site_id,dueAt:iso(r.due_at),status:r.status,purpose:r.purpose||'collection',...(r.collection_scope==='public_references'?{collectionScope:r.collection_scope}:{}),profileRevision:r.profile_revision??null,cancelRequested:!!r.cancel_requested,token:r.token,worker:r.worker,leaseExpiresAt:r.lease_until===null?null:iso(r.lease_until),createdAt:iso(r.created_at),finishedAt:r.finished_at===null?null:iso(r.finished_at),error:r.error});
 const getSite=id=>siteRow(db.prepare('SELECT * FROM sites WHERE id=?').get(id));
 function seedSites(records){return tx(()=>{for(const r of records){const id=r.recordId||r.siteId||r.id;if(!id||!Array.isArray(records))throw Error('Site id required');db.prepare('INSERT INTO sites(id,config,document,enabled,due_at) VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET config=excluded.config,enabled=excluded.enabled').run(id,json(r),json(r.initialDocument||{}),r.enabled===false?0:1,now());}return records.length;});}
 function enqueueDue({siteId}={}){return tx(()=>{const at=now(),rows=db.prepare('SELECT * FROM sites WHERE enabled=1 AND due_at<=? ORDER BY due_at,id').all(at);for(const r of rows){if(siteId&&siteId!==r.id)continue;if(db.prepare("SELECT id FROM jobs WHERE site_id=? AND status IN ('queued','leased','awaiting_semantic_review')").get(r.id))continue;db.prepare('INSERT OR IGNORE INTO jobs(id,site_id,due_at,status,created_at) VALUES(?,?,?,?,?)').run('job-'+hash(r.id+'|'+r.due_at).slice(0,24),r.id,r.due_at,'queued',at);}return listJobs().filter(j=>j.status==='queued'&&(!siteId||j.siteId===siteId));});}
 function claim(worker,{leaseMs=15*60000,siteId}={}){if(!worker||!Number.isFinite(leaseMs)||leaseMs<=0)throw Error('Worker and positive lease required');return tx(()=>{const at=now(),columns=new Set(db.prepare('PRAGMA table_info(jobs)').all().map(column=>column.name)),retainedGuard=(columns.has('retained_only')?' AND j.retained_only=0':'')+(columns.has('purpose')?" AND j.purpose='collection'":""),r=db.prepare("SELECT j.* FROM jobs j JOIN sites s ON s.id=j.site_id WHERE s.enabled=1 AND (j.status='queued' OR (j.status='leased' AND j.lease_until<=?)) AND (? IS NULL OR j.site_id=?)"+retainedGuard+" ORDER BY j.due_at,j.id LIMIT 1").get(at,siteId||null,siteId||null);if(!r)return null;const token=crypto.randomUUID();db.prepare("UPDATE jobs SET status='leased',token=?,worker=?,lease_until=? WHERE id=?").run(token,worker,at+leaseMs,r.id);return {...jobRow(db.prepare('SELECT * FROM jobs WHERE id=?').get(r.id)),site:getSite(r.site_id)};});}
 function lease(id,token){const j=db.prepare('SELECT * FROM jobs WHERE id=?').get(id);if(!j||j.status!=='leased'||j.token!==token||j.lease_until<=now())throw Error('Lease lost');return j;}
 function renew(id,token,{leaseMs=15*60000}={}){if(!Number.isFinite(leaseMs)||leaseMs<=0)throw Error('Positive lease required');return tx(()=>{lease(id,token);db.prepare('UPDATE jobs SET lease_until=? WHERE id=?').run(now()+leaseMs,id);return jobRow(db.prepare('SELECT * FROM jobs WHERE id=?').get(id));});}
 function finish(id,token,{status,error=null}={}){if(!['completed','awaiting_semantic_review','blocked','failed'].includes(status))throw Error('Invalid status');return tx(()=>{const j=lease(id,token),at=now(),site=db.prepare('SELECT * FROM sites WHERE id=?').get(j.site_id);db.prepare('UPDATE jobs SET status=?,error=?,finished_at=?,token=NULL,lease_until=NULL WHERE id=?').run(status,error===null?null:String(error),at,id);if(status==='completed')db.prepare('UPDATE sites SET failures=0,last_success_at=?,due_at=? WHERE id=?').run(at,at+WEEK,j.site_id);else if(status==='awaiting_semantic_review')db.prepare('UPDATE sites SET due_at=? WHERE id=?').run(at+WEEK,j.site_id);else db.prepare('UPDATE sites SET failures=failures+1,due_at=? WHERE id=?').run(at+Math.min(WEEK,3600000*2**Math.min(site.failures,8)),j.site_id);return jobRow(db.prepare('SELECT * FROM jobs WHERE id=?').get(id));});}
 function saveEvidence({siteId,jobId=null,url,body,observedAt,kind='page'}={}){if(typeof body!=='string'||!url||!Number.isFinite(Date.parse(observedAt)))throw Error('Evidence body, URL and observation date required');return tx(()=>{if(jobId){const job=db.prepare('SELECT site_id FROM jobs WHERE id=?').get(jobId);if(!job||job.site_id!==siteId)throw Error('Evidence job/site mismatch');}const sha256=hash(body),id='ev-'+hash(siteId+'|'+url+'|'+sha256);db.prepare('INSERT OR IGNORE INTO evidence(id,site_id,url,body,sha256,kind) VALUES(?,?,?,?,?,?)').run(id,siteId,url,body,sha256,kind);const observationId='obs-'+hash(id+'|'+(jobId||'')+'|'+observedAt);db.prepare('INSERT OR IGNORE INTO observations(id,evidence_id,job_id,observed_at) VALUES(?,?,?,?)').run(observationId,id,jobId,observedAt);return {id,evidenceId:id,sha256,observationId,observedAt};});}
 function createProposal({siteId,jobId=null,patch,evidenceIds=[],expectedRevision}={}){if(!patch||Array.isArray(patch)||typeof patch!=='object'||!Number.isInteger(expectedRevision)||!evidenceIds.length)throw Error('Patch, evidence and expected revision required');for(const k of Object.keys(patch))if(!['pricing','payment','refund','privacy','compatibility','promotions','trial','website','speed','stability','operatingHistory'].includes(k))throw Error('Unsupported proposal field: '+k);return tx(()=>{const s=getSite(siteId);if(!s||s.revision!==expectedRevision)throw Error('Revision conflict');if(jobId){const j=db.prepare('SELECT site_id FROM jobs WHERE id=?').get(jobId);if(!j||j.site_id!==siteId)throw Error('Proposal job/site mismatch');}for(const id of evidenceIds)if(!db.prepare('SELECT id FROM evidence WHERE id=? AND site_id=?').get(id,siteId))throw Error('Unbound evidence');for(const[field,value]of Object.entries(patch)){if(!PERFORMANCE_FIELDS.has(field))continue;if(!value||typeof value!=='object'||!Array.isArray(value.sourceIds)||!value.sourceIds.length||!value.sourceIds.some(id=>evidenceIds.includes(id)))throw Error('Performance patch requires bound current evidence');const catalogReady=db.prepare("SELECT count(*) n FROM sqlite_master WHERE type='table' AND name IN ('catalog_sources','catalog_record_sources')").get().n===2;for(const source of new Set(performanceSourceIds(value))){if(db.prepare('SELECT id FROM evidence WHERE id=? AND site_id=?').get(source,siteId))continue;if(!catalogReady||!db.prepare('SELECT s.id FROM catalog_sources s JOIN catalog_record_sources r ON r.source_id=s.id WHERE r.record_id=? AND s.id=? AND s.resolved=1').get(siteId,source))throw Error('Unbound performance source');}}const id=crypto.randomUUID();db.prepare('INSERT INTO proposals(id,site_id,job_id,patch,evidence_ids,expected_revision,status,created_at) VALUES(?,?,?,?,?,?,?,?)').run(id,siteId,jobId,json(patch),json(evidenceIds),expectedRevision,'pending',now());return {id,proposalId:id,status:'pending',expectedRevision};});}
 function reviewRefreshInterval(site,at){
  const managed=db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='collector_profiles'").get()&&
   parse(db.prepare('SELECT config_json FROM collector_profiles WHERE site_id=?').get(site.id)?.config_json)?.refreshIntervalMs;
  return [managed,site.config.refreshIntervalMs].find(ms=>Number.isSafeInteger(ms)&&ms>0&&Number.isFinite(new Date(at+ms).getTime()))??WEEK;
 }
 function publishedBefore(site){
  const published=hasTable('catalog_records')&&db.prepare('SELECT core_json FROM catalog_records WHERE id=?').get(site.config?.catalogId||site.id);
  return published?parse(published.core_json):(site.document.coreInfo||site.document);
 }
 function reviewProposal(id,{approved,expectedRevision,reviewer}={}){if(typeof approved!=='boolean'||!reviewer||!Number.isInteger(expectedRevision))throw Error('Review decision, reviewer and expected revision required');return tx(()=>{const p=db.prepare('SELECT * FROM proposals WHERE id=?').get(id);if(!p||p.status!=='pending')throw Error('Proposal not pending');const s=getSite(p.site_id);if(s.revision!==expectedRevision||(approved&&p.expected_revision!==expectedRevision))throw Error('Revision conflict');const at=now(),job=p.job_id&&db.prepare('SELECT * FROM jobs WHERE id=?').get(p.job_id);
 const run=job&&['validation','managed_collection'].includes(job.purpose)&&db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='collector_runs'").get()&&db.prepare('SELECT capabilities_json FROM collector_runs WHERE job_id=? AND proposal_id=?').get(job.id,id);
 const preserveSchedule=job?.collection_scope==='public_references'||parse(run?.capabilities_json)?.dataBasis?.status==='retained_reparse';db.prepare('UPDATE proposals SET status=?,reviewed_at=?,reviewer=? WHERE id=?').run(approved?'approved':'rejected',at,reviewer,id);if(approved){const after={...s.document,...parse(p.patch)};if(preserveSchedule)db.prepare('UPDATE sites SET document=?,revision=revision+1 WHERE id=?').run(json(after),p.site_id);else db.prepare('UPDATE sites SET document=?,revision=revision+1,failures=0,last_success_at=?,due_at=? WHERE id=?').run(json(after),at,at+reviewRefreshInterval(s,at),p.site_id);db.prepare('INSERT INTO changes(id,site_id,proposal_id,revision,before_json,after_json,patch,created_at) VALUES(?,?,?,?,?,?,?,?)').run(crypto.randomUUID(),p.site_id,id,s.revision+1,json(publishedBefore(s)),json(after),p.patch,at);}else if(!preserveSchedule)db.prepare('UPDATE sites SET due_at=? WHERE id=?').run(at+3600000,p.site_id);if(p.job_id&&!db.prepare("SELECT id FROM proposals WHERE job_id=? AND status='pending'").get(p.job_id))db.prepare("UPDATE jobs SET status=? WHERE id=? AND status='awaiting_semantic_review'").run(approved?'completed':'review_rejected',p.job_id);return getSite(p.site_id);});}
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
 const publicationWatermark=()=>db.prepare(`SELECT (SELECT count(*) FROM changes) AS changes,(SELECT max(rowid) FROM changes) AS lastChange,
  (SELECT json_group_array(json_array(site_id,url,disclosure,evidence_id,updated_at)) FROM (SELECT * FROM referrals ORDER BY site_id)) AS referrals,
  (SELECT json_group_array(site_id) FROM (SELECT site_id FROM referral_revocations ORDER BY site_id)) AS referralRevocations`).get();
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
 function setReferral({siteId,url,disclosure,evidenceId}={}){
  const u=referralUrl(url);
  if(u?.protocol!=='https:'||typeof disclosure!=='string'||!disclosure.trim()||typeof evidenceId!=='string'||!evidenceId.trim())throw Error('HTTPS referral, disclosure and evidence required');
  return tx(()=>{
   if(referralAuthority(url,siteId,referralTargets(db)).status!=='verified_user_referral')throw Error('Referral origin mismatch');
   const evidence=db.prepare('SELECT * FROM evidence WHERE id=? AND site_id=?').get(evidenceId,siteId);
   const urlInEvidence=!!evidence&&(evidence.body.includes(url)||require('../lib/referral-extractor.cjs').extractReferralUrls({body:evidence.body,siteOrigin:u.origin}).includes(url));
   if(!evidence||evidence.kind!=='authorized_account_page'||!urlInEvidence)throw Error('Referral URL absent from bound evidence');
   if(referralUrl(evidence.url)?.origin!==u.origin)throw Error('Referral evidence origin mismatch');
   db.prepare('INSERT INTO referrals(site_id,url,disclosure,updated_at,evidence_id) VALUES(?,?,?,?,?) ON CONFLICT(site_id) DO UPDATE SET url=excluded.url,disclosure=excluded.disclosure,updated_at=excluded.updated_at,evidence_id=excluded.evidence_id').run(siteId,url,disclosure,now(),evidenceId);
   return localReferral(db.prepare(LOCAL_REFERRAL_QUERY+' WHERE r.site_id=?').get(siteId));
  });
 }
 function readReferrals(read){
  db.exec('BEGIN');try{const result=read(referralSnapshot(db));db.exec('COMMIT');return result;}catch(error){if(db.isTransaction){try{db.exec('ROLLBACK');}catch{}}throw error;}
 }
 const listReferrals=()=>readReferrals(({links})=>[...links.values()].sort((a,b)=>a.siteId.localeCompare(b.siteId)));
 function deleteReferral(siteId){
  if(typeof siteId!=='string'||!siteId.trim())throw Error('Site id required');
  siteId=siteId.trim();
  return tx(()=>{
   const {published,sites}=referralTargets(db);
   // Never clear the marker when a new local binding is saved. Deleting that
   // binding must not uncover an older import, even after an import or restart.
   const imported=importedReferrals(db).has(siteId);
   const local=db.prepare('DELETE FROM referrals WHERE site_id=?').run(siteId).changes>0;
   if(imported||local||published.has(siteId)||sites.has(siteId))db.prepare('INSERT OR IGNORE INTO referral_revocations VALUES(?)').run(siteId);
   return {siteId,deleted:imported||local};
  });
 }
 function referralCoverage(){return readReferrals(({published,sites,links})=>{
  const targets=published.size?published:new Map([...sites].filter(([,site])=>site.enabled!==0));
  const missingSites=[],mismatchedSites=[];
  let boundCount=0;
  for(const [siteId,target] of targets){
   const ref=links.get(siteId);
   if(ref?.status==='verified_user_referral')boundCount++;
   else if(ref?.status==='origin_mismatch')mismatchedSites.push({siteId,authority:ref.authority,entryOrigin:ref.entryOrigin,referralOrigin:ref.referralOrigin,url:ref.url});
   else missingSites.push({siteId,entryUrl:target.url||null});
  }
  return {totalSites:targets.size,boundCount,missingCount:missingSites.length,originMismatchCount:mismatchedSites.length,missingSites,mismatchedSites};
 });}
 const hasTable=name=>!!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
 const candidateHost=host=>host.toLowerCase().replace(/\.$/,'');
 function siteForCandidateHost(host){
  const published=hasTable('catalog_records')?db.prepare('SELECT id,website_url AS url FROM catalog_records WHERE website_url IS NOT NULL ORDER BY id').all():[];
  const configured=db.prepare("SELECT id,json_extract(config,'$.entryUrl') AS url FROM sites WHERE url IS NOT NULL ORDER BY id").all();
  for(const {id,url} of [...published,...configured]){
   try{if(candidateHost(new URL(url).hostname)===host)return id;}catch{}
  }
 }
 function candidateSiteId(requested){
  const occupied=new Set(db.prepare('SELECT id FROM sites').all().map(row=>row.id));
  if(hasTable('catalog_records'))for(const {id} of db.prepare('SELECT id FROM catalog_records').iterate())occupied.add(id);
  if(hasTable('catalog_record_versions'))for(const {record_id} of db.prepare('SELECT DISTINCT record_id FROM catalog_record_versions').iterate())occupied.add(record_id);
  if(requested!==undefined&&requested!==null&&requested!==''){
   if(typeof requested!=='string'||!/^A\d{3}$/.test(requested))throw Error('站点编号须为 A000 格式');
   if(occupied.has(requested))throw Error('站点编号已存在');
   return requested;
  }
  const numbers=[...occupied].filter(id=>/^A\d{3}$/.test(id)).map(id=>Number(id.slice(1)));
  const next=Math.max(200,...numbers)+1;
  if(next>999)throw Error('自动站点编号已到 A999，请手动指定空闲编号');
  return 'A'+String(next).padStart(3,'0');
 }
 function submitCandidate({name,url,source='public_submission',note=''}={}){
  const cleanName=String(name||'').trim().slice(0,100);
  if(!cleanName)throw Error('需要机场名称');
  let parsed;
  try{parsed=new URL(String(url||'').trim());}catch{throw Error('无效的 HTTPS 网址');}
  const host=candidateHost(parsed.hostname);
  if(parsed.protocol!=='https:'||parsed.username||parsed.password||parsed.port||!host.includes('.')||require('node:net').isIP(host)||/(?:^|\.)(?:local|localhost|internal|invalid)$/.test(host))throw Error('仅支持公开 HTTPS 域名网址');
  parsed.hostname=host;
  const cleanUrl=require('../lib/candidate-url.cjs').stripCandidateReferrals(parsed);
  const cleanNote=String(note||'').trim().slice(0,400);
  const cleanSource=String(source||'public_submission').trim().slice(0,60)||'public_submission';
  return tx(()=>{
   const existingSiteId=siteForCandidateHost(host);
   if(existingSiteId)return {duplicate:true,reason:'existing_site',existingSiteId};
   const existing=db.prepare('SELECT * FROM candidate_airports WHERE hostname IN (?,?) ORDER BY hostname LIMIT 1').get(host,host+'.');
   if(existing){
    if(existing.status==='rejected'&&cleanSource==='public_submission'&&
       (existing.url!==cleanUrl||existing.name!==cleanName||existing.note!==cleanNote)){
     const submittedAt=iso(now());
     db.prepare("UPDATE candidate_airports SET name=?,url=?,source=?,note=?,status='pending',submitted_at=?,reviewed_at=NULL,reviewer=NULL WHERE id=?").run(cleanName,cleanUrl,cleanSource,cleanNote,submittedAt,existing.id);
     return {duplicate:false,candidate:{id:existing.id,name:cleanName,url:cleanUrl,hostname:host,source:cleanSource,note:cleanNote,status:'pending',assignedSiteId:null,submittedAt}};
    }
    return {duplicate:true,reason:'existing_candidate'};
   }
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
 const approvedCandidate=id=>db.prepare("SELECT name,url FROM candidate_airports WHERE status='approved' AND assigned_site_id=?").get(id);
 const listApprovedCandidates=()=>db.prepare("SELECT assigned_site_id AS siteId,name,url FROM candidate_airports WHERE status='approved'").all();
 let candidateControl;
 function reviewCandidate(id,{decision,reviewer,assignSiteId}={}){
  if(!['approve','reject'].includes(decision)||typeof reviewer!=='string'||!reviewer.trim())throw Error('需要审核决定与审核人');
  if(decision==='approve')candidateControl??=require('./control-store.cjs').openControlStore({filename,store:{getSite},clock:now,database:db});
  return tx(()=>{
   const row=db.prepare('SELECT * FROM candidate_airports WHERE id=?').get(id);
   if(!row||row.status!=='pending')throw Error('候选记录不存在或已处理');
   const at=iso(now()),rev=reviewer.trim().slice(0,100);
   if(decision==='reject'){
    db.prepare("UPDATE candidate_airports SET status='rejected',reviewed_at=?,reviewer=? WHERE id=?").run(at,rev,id);
    return {candidate:{id:row.id,name:row.name,url:row.url,hostname:row.hostname,status:'rejected',assignedSiteId:null,reviewedAt:at,reviewer:rev},site:null};
   }
   if(siteForCandidateHost(candidateHost(row.hostname)))throw Error('候选域名已在目录或采集配置中');
   const siteId=candidateSiteId(assignSiteId);
   db.prepare("INSERT INTO sites(id,config,enabled,due_at) VALUES(?,'{}',1,?)").run(siteId,now());
   const validation=candidateControl.registerCandidate({siteId,name:row.name,entryUrl:row.url,actor:rev});
   db.prepare("UPDATE candidate_airports SET status='approved',assigned_site_id=?,reviewed_at=?,reviewer=? WHERE id=?").run(siteId,at,rev,id);
   return {candidate:{id:row.id,name:row.name,url:row.url,hostname:row.hostname,status:'approved',assignedSiteId:siteId,reviewedAt:at,reviewer:rev},site:getSite(siteId),validation};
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
   ?db.prepare("SELECT id,site_id,url,body FROM evidence WHERE kind='authorized_account_page' AND site_id=? ORDER BY rowid DESC").iterate(siteId)
   :db.prepare("SELECT id,site_id,url,body FROM evidence WHERE kind='authorized_account_page' ORDER BY rowid DESC").iterate();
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
  const pending=db.prepare("SELECT * FROM proposals WHERE status='pending' ORDER BY created_at DESC,id LIMIT 500").all().map(r=>({id:r.id,proposalId:r.id,siteId:r.site_id,recordId:r.site_id,jobId:r.job_id,patch:parse(r.patch),evidenceIds:parse(r.evidence_ids),expectedRevision:r.expected_revision,status:r.status,createdAt:iso(r.created_at),reviewedAt:r.reviewed_at===null?null:iso(r.reviewed_at),reviewer:r.reviewer}));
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
 function checkpointWal(mode='PASSIVE'){
  const m=['PASSIVE','FULL','RESTART','TRUNCATE'].includes(mode)?mode:'PASSIVE';
  try{return db.prepare(`PRAGMA wal_checkpoint(${m})`).get();}catch{return null;}
 }
 function getAdminPasswordHash(){return db.prepare('SELECT password_hash AS passwordHash,salt,updated_at AS updatedAt FROM admin_credentials WHERE id=1').get()||null;}
 function setAdminPassword(newPassword){
  if(typeof newPassword!=='string'||newPassword.length<12||newPassword.length>200)throw Error('新密码长度须为 12 至 200 位');
  const salt=crypto.randomBytes(16).toString('hex');
  const derived=crypto.scryptSync(newPassword,salt,64,{N:16384,r:8,p:1}).toString('hex');
  const at=now();
  tx(()=>{db.prepare('INSERT INTO admin_credentials(id,password_hash,salt,updated_at) VALUES(1,?,?,?) ON CONFLICT(id) DO UPDATE SET password_hash=excluded.password_hash,salt=excluded.salt,updated_at=excluded.updated_at').run(derived,salt,at);});
  return {updatedAt:iso(at)};
 }
 function verifyAdminPassword(candidate){
  const row=getAdminPasswordHash();
  if(!row||typeof candidate!=='string'||!candidate)return false;
  const derived=crypto.scryptSync(candidate,row.salt,64,{N:16384,r:8,p:1});
  const stored=Buffer.from(row.passwordHash,'hex');
  return derived.length===stored.length&&crypto.timingSafeEqual(derived,stored);
 }
 function formatCandidateDiscoveryRun(row){
  if(!row)return null;
  let summary=null;try{summary=row.summary_json?JSON.parse(row.summary_json):null;}catch{}
  return {id:row.id,status:row.status,requestedBy:row.requested_by,requestedAt:iso(row.requested_at),startedAt:iso(row.started_at),finishedAt:iso(row.finished_at),summary,error:row.error||null};
 }
 function collectKnownHostnames(){
  const hosts=new Set();
  const addUrl=raw=>{try{const u=new URL(String(raw||'').trim());if(u.hostname)hosts.add(u.hostname.toLowerCase());}catch{}};
  if(tableExists(db,'catalog_records'))for(const r of db.prepare('SELECT website_url FROM catalog_records').all())addUrl(r.website_url);
  if(tableExists(db,'sites'))for(const r of db.prepare('SELECT config FROM sites').all()){try{const c=JSON.parse(r.config||'{}');addUrl(c.entryUrl);for(const h of c.allowedHosts||[])if(h)hosts.add(String(h).toLowerCase());}catch{}}
  if(tableExists(db,'referrals'))for(const r of db.prepare('SELECT url FROM referrals').all())addUrl(r.url);
  if(tableExists(db,'candidate_airports'))for(const r of db.prepare('SELECT hostname FROM candidate_airports').all())if(r.hostname)hosts.add(String(r.hostname).toLowerCase());
  return [...hosts];
 }
 function enqueueCandidateDiscovery({requestedBy='admin'}={}){
  return tx(()=>{
   const ts=now();
   db.prepare("UPDATE candidate_discovery_runs SET status='failed',finished_at=?,error='discovery_run_timed_out' WHERE status='running' AND started_at IS NOT NULL AND started_at<?").run(ts,ts-10*60*1000);
   const active=db.prepare("SELECT * FROM candidate_discovery_runs WHERE status IN ('queued','running') ORDER BY requested_at DESC LIMIT 1").get();
   if(active)return {alreadyActive:true,run:formatCandidateDiscoveryRun(active)};
   const id='canddisc_'+crypto.randomUUID();
   db.prepare("INSERT INTO candidate_discovery_runs(id,status,requested_by,requested_at) VALUES(?,?,?,?)").run(id,'queued',String(requestedBy||'admin').slice(0,80),ts);
   return {alreadyActive:false,run:formatCandidateDiscoveryRun(db.prepare('SELECT * FROM candidate_discovery_runs WHERE id=?').get(id))};
  });
 }
 function latestCandidateDiscoveryRun(){
  return formatCandidateDiscoveryRun(db.prepare('SELECT * FROM candidate_discovery_runs ORDER BY requested_at DESC LIMIT 1').get());
 }
 function claimCandidateDiscovery(){
  return tx(()=>{
   const ts=now();
   db.prepare("UPDATE candidate_discovery_runs SET status='failed',finished_at=?,error='discovery_run_timed_out' WHERE status='running' AND started_at IS NOT NULL AND started_at<?").run(ts,ts-10*60*1000);
   const running=db.prepare("SELECT id FROM candidate_discovery_runs WHERE status='running' LIMIT 1").get();
   if(running)return null;
   const queued=db.prepare("SELECT * FROM candidate_discovery_runs WHERE status='queued' ORDER BY requested_at ASC LIMIT 1").get();
   if(!queued)return null;
   db.prepare("UPDATE candidate_discovery_runs SET status='running',started_at=? WHERE id=?").run(ts,queued.id);
   return {runId:queued.id,existingHosts:collectKnownHostnames()};
  });
 }
 function completeCandidateDiscovery({runId,status='completed',candidates=[],summary={},error=null}={}){
  if(typeof runId!=='string'||!runId.trim())throw Error('runId required');
  const row=db.prepare('SELECT * FROM candidate_discovery_runs WHERE id=?').get(runId);
  if(!row)throw Error('discovery run not found');
  if(row.status!=='running')throw Error('discovery run is not running');
  let insertedCount=0,duplicateCount=0,rejectedCount=0;
  const insertedNames=[];
  if(status==='completed'&&Array.isArray(candidates)){
   for(const c of candidates.slice(0,100)){
    try{
     const res=submitCandidate({name:c?.name,url:c?.url,source:c?.source||'auto_discovery',note:c?.note||''});
     if(res.duplicate)duplicateCount++;
     else{insertedCount++;if(insertedNames.length<10)insertedNames.push(res.candidate.name);}
    }catch{rejectedCount++;}
   }
  }
  const finalSummary={...(summary&&typeof summary==='object'?summary:{}),insertedCount,duplicateCount,rejectedCount,insertedNames};
  const finalStatus=status==='failed'?'failed':'completed';
  db.prepare('UPDATE candidate_discovery_runs SET status=?,finished_at=?,summary_json=?,error=? WHERE id=?').run(finalStatus,now(),JSON.stringify(finalSummary),error?String(error).slice(0,300):null,runId);
  return formatCandidateDiscoveryRun(db.prepare('SELECT * FROM candidate_discovery_runs WHERE id=?').get(runId));
 }
 return {filename,setServiceHeartbeat,getServiceHeartbeats,seedSites,enqueueDue,claim,renew,finish,saveEvidence,createProposal,reviewProposal,getSite,listJobs,listSites,listChanges,getEvidence,listEvidence,publicationWatermark,activityCounts,listChangeRevisions,listEvidenceMetadata,listProposals,listProposalSummaries,getProposal,setReferral,deleteReferral,listReferrals,referralCoverage,admitCollectedReferrals,batchSetReferrals,recordOutboundClick,listOutboundClickStats,autoApproveLowRiskProposals,submitCandidate,listCandidates,reviewCandidate,approvedCandidate,listApprovedCandidates,enqueueCandidateDiscovery,latestCandidateDiscoveryRun,claimCandidateDiscovery,completeCandidateDiscovery,getAdminPasswordHash,setAdminPassword,verifyAdminPassword,checkpointWal,close:()=>db.close()};
}
module.exports={createStore,WEEK,performanceSourceIds,importedReferrals,referralSnapshot};
