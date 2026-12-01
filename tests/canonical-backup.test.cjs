'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto'),{DatabaseSync}=require('node:sqlite');
const {backupCanonical}=require('../deploy-service/three-services/backup.cjs');
const {attestRestoredDatabase,checkStartupDatabase}=require('../deploy-service/three-services/database-origin.cjs');
test('SQLite backup keeps source intact, verifies integrity, streams digest and refuses overwrite',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'airports-backup-')),source=path.join(dir,'source.sqlite'),target=path.join(dir,'copy.sqlite');
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const db=new DatabaseSync(source);db.exec('CREATE TABLE catalog_records(id TEXT PRIMARY KEY);INSERT INTO catalog_records VALUES(\'A001\'),(\'A002\');');db.close();
 const before=crypto.createHash('sha256').update(fs.readFileSync(source)).digest('hex');
 const r=await backupCanonical(source,target);assert.equal(r.status,'verified');assert.equal(r.integrity,'ok');assert.equal(r.records,2);
 assert.equal(r.sha256,crypto.createHash('sha256').update(fs.readFileSync(target)).digest('hex'));
 assert.equal(before,crypto.createHash('sha256').update(fs.readFileSync(source)).digest('hex'));
 await assert.rejects(backupCanonical(source,target),/fresh_backup_destination_required/);
});

test('backup includes committed WAL rows and publishes one matching receipt under competing writers',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'airports-backup-'));
 const source=path.join(dir,'source.sqlite'),target=path.join(dir,'copy.sqlite');
 const db=new DatabaseSync(source);
 t.after(()=>{db.close();fs.rmSync(dir,{recursive:true,force:true});});
 db.exec("PRAGMA journal_mode=WAL;CREATE TABLE catalog_records(id TEXT);INSERT INTO catalog_records VALUES ('A001');");
 fs.writeFileSync(target+'.receipt.json','existing');
 await assert.rejects(backupCanonical(source,target),/fresh_backup_destination_required/);
 assert.equal(fs.readFileSync(target+'.receipt.json','utf8'),'existing');
 assert.equal(fs.existsSync(target),false);
 fs.unlinkSync(target+'.receipt.json');
 const attempts=await Promise.allSettled([backupCanonical(source,target),backupCanonical(source,target)]);
 assert.equal(attempts.filter(a=>a.status==='fulfilled').length,1);
 assert.equal(attempts.filter(a=>a.status==='rejected').length,1);
 const receipt=JSON.parse(fs.readFileSync(target+'.receipt.json','utf8'));
 assert.equal(receipt.records,1);
 assert.equal(receipt.sha256,crypto.createHash('sha256').update(fs.readFileSync(target)).digest('hex'));
});

test('production refuses missing, wrong-source, or seed-only data and publishes only the verified restored catalog',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'airports-restore-'));
 const filename=path.join(dir,'target.sqlite'),source=path.join(dir,'original.sqlite'),unrelated=path.join(dir,'unrelated.sqlite');
 const mode={startupMode:'restore',opsAlertOptions:{webhookUrl:''}},badDigest='f'.repeat(64);
 const {createThreeServiceApi}=require('../deploy-service/three-service-api.cjs');
 const adminToken='test-restore-admin-123456789abcdef',internalToken='test-restore-internal-abcdef987654321';
 const start=(file,options)=>createThreeServiceApi({filename:file,adminToken,internalToken,...options});
 const close=app=>new Promise((resolve,reject)=>app.server.close(error=>error?reject(error):resolve()));
 let app;
 t.after(async()=>{if(app)await close(app);fs.rmSync(dir,{recursive:true,force:true});});
 assert.throws(()=>start(filename,mode),/restore_source_sha256_required/);
 assert.throws(()=>start(filename,{...mode,restoreSha256:badDigest}),/restored_database_file_required/);
 assert(!fs.existsSync(filename));
 const adminFile=path.join(dir,'admin-token'),internalFile=path.join(dir,'internal-token');
 fs.writeFileSync(adminFile,adminToken);fs.writeFileSync(internalFile,internalToken);
 const env={...process.env,ADMIN_TOKEN_FILE:adminFile,INTERNAL_TOKEN_FILE:internalFile,STORE_FILE:filename,AIRPORTS_RESTORE_SHA256:badDigest};
 delete env.AIRPORTS_STARTUP_MODE;delete env.PROXY_TOKEN_FILE;
 const cli=require('node:child_process').spawnSync(process.execPath,[require.resolve('../deploy-service/three-service-api.cjs')],{env,encoding:'utf8',timeout:5000});
 assert.equal(cli.status,1,cli.stderr);assert.match(cli.stderr,/restored_database_file_required/);assert(!fs.existsSync(filename));
 const fixture=new DatabaseSync(unrelated);fixture.exec('CREATE TABLE unrelated(id INTEGER)');fixture.close();
 await assert.rejects(attestRestoredDatabase(unrelated, crypto.createHash('sha256').update(fs.readFileSync(unrelated)).digest('hex')),/restored_database_not_canonical/);
 const store=require('../deploy-service/store.cjs').createStore({filename:source});
 const catalog=require('../deploy-service/catalog-db.cjs').openCatalogDb({filename:source,store});
 const control=require('../deploy-service/control-store.cjs').openControlStore({filename:source,store});
 const measurements=require('../deploy-service/measurement-store.cjs').openMeasurementStore({filename:source});
 try {
  catalog.importRecords({records:[{id:'A987',name:'Restored-only fixture',primary:true,coreInfo:{},fields:{}}]});
  assert.equal(control.getControl().engineEnabled,false);
 } finally {measurements.close();control.close();catalog.close();store.close();}
 const receipt=await backupCanonical(source,filename);
 assert.throws(()=>start(filename,{...mode,restoreSha256:receipt.sha256}),/restored_database_origin_mismatch/);
 await assert.rejects(attestRestoredDatabase(filename,badDigest),/restore_source_sha256_mismatch/);
 assert.equal(crypto.createHash('sha256').update(fs.readFileSync(filename)).digest('hex'),receipt.sha256);
 await attestRestoredDatabase(filename,receipt.sha256);
 assert.throws(()=>checkStartupDatabase({filename,startupMode:'local-seed'}),/local_seed_forbidden_on_attested_database/);
 assert.throws(()=>start(filename,{...mode,restoreSha256:badDigest}),/restored_database_origin_mismatch/);
 app=start(filename,{...mode,restoreSha256:receipt.sha256});
 await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));
 await app.reconcilePublication();
 // A manual tick queues behind any startup reconciliation in the same worker.
 const publication=await app.publisher.tick();
 assert.notEqual(publication.status,'failed',JSON.stringify(publication));
 assert.deepEqual(app.catalogDb.list({scope:'all'}).items.map(x=>x.id),['A987']);
 assert.equal(app.store.listSites().length,0,'production must not silently seed configured sites');
 assert.equal(app.control.listProfiles().length,0);
 await close(app);app=null;
 assert.doesNotThrow(()=>checkStartupDatabase({filename,startupMode:'restore',restoreSha256:receipt.sha256}));
});
