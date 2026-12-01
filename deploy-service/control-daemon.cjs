'use strict';
// Persistent weekly queue controller. Browser work is performed only by a connected runtime.
const path=require('node:path'),{createStore}=require('./store.cjs'),{openControlStore}=require('./control-store.cjs'),{loadProfiles}=require('./profile-registry.cjs');
function initializeControl({store,root=path.resolve(__dirname,'..'),seedProfiles=true}={}){
 const profiles=loadProfiles({root});
 if(seedProfiles){
  const existing=new Set(store.listSites().map(s=>s.id));
  const missing=profiles.filter(p=>!existing.has(p.siteId));
  if(missing.length)store.seedSites(missing.map(p=>({...p.config,recordId:p.siteId,initialDocument:{}})));
 }
 const control=openControlStore({filename:store.filename,store});
 if(seedProfiles)control.initializeProfiles(profiles.map(p=>p.config));
 return{control,profiles};
}
function createQueueController({store,control}){return{tick(){try{const resolved=[...(control.reconcileResolvedCheckpoints?.()||[]),...(control.reconcileVerifiedCheckpoints?.().resolved||[])],queued=control.tickWeekly(),settings=control.getControl();store.setServiceHeartbeat('collection_controller',{status:settings.engineEnabled?'running':'paused',details:{weeklyEnabled:settings.weeklyEnabled,executionMode:settings.executionMode,paymentAllowed:false}});return{status:settings.engineEnabled?'running':'paused',queued:queued.filter(j=>!j.existing).length,resolvedCheckpoints:resolved.length};}catch(error){try{store.setServiceHeartbeat('collection_controller',{status:'error',details:{reason:'queue_controller_failed'}});}catch{}return{status:'failed',retryable:/locked|busy/i.test(error.message)};}}};}
if(require.main===module){const store=createStore({filename:process.env.STORE_FILE||path.join(__dirname,'data/collector.sqlite')}),{control}=initializeControl({store}),controller=createQueueController({store,control});console.log(JSON.stringify({service:'collection_controller',...controller.tick(),networkAccess:false}));if(process.argv.includes('--once')){control.close();store.close();}else{const timer=setInterval(()=>controller.tick(),30000);function stop(){clearInterval(timer);control.close();store.close();}process.once('SIGTERM',stop);process.once('SIGINT',stop);}}
module.exports={initializeControl,createQueueController};
