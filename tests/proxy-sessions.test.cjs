'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),http=require('node:http');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {createStore}=require('../deploy-service/store.cjs'),{createServer}=require('../deploy-service/server.cjs');
const {createThreeServiceApi}=require('../deploy-service/three-service-api.cjs');
const {createWebServer}=require('../deploy-service/three-services/web.cjs');
const {signedProxyHeaders,normalizeIp}=require('../deploy-service/proxy-identity.cjs');
const adminToken='test-only-admin-credential-'.repeat(3),internalToken='test-only-internal-credential-'.repeat(3),proxyKey='test-only-proxy-credential-'.repeat(3);
const listen=async server=>{await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));return 'http://127.0.0.1:'+server.address().port;};
const close=server=>new Promise(resolve=>server.close(resolve));
function request(base,route,{headers={},method='GET',body}={}){
 return new Promise((resolve,reject)=>{
  const req=http.request(base+route,{method,headers:{...(body&&{'content-type':'application/json','content-length':Buffer.byteLength(body)}),...headers}},res=>{
   const chunks=[];res.on('data',chunk=>chunks.push(chunk));res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,body:Buffer.concat(chunks).toString()}));
  });req.on('error',reject);req.end(body);
 });
}

test('management app uses the same HttpOnly cookie for basic, Amy and special admin routes',async()=>{
 const temp=fs.mkdtempSync(path.join(os.tmpdir(),'airport-sessions-'));
 const {server:api}=createThreeServiceApi({filename:path.join(temp,'state.sqlite'),adminToken,internalToken,proxyKey});
 const upstream=await listen(api);
 const web=createWebServer({upstream,proxyKey,gatewayOptions:{adminHost:'admin.example',apiHost:'api.example',frontendOrigin:'https://public.example',publicWebHosts:'public.example',adminToken}});
 try{
  const base=await listen(web),origin='https://admin.example';
  const admin={host:'admin.example'},routes=['/api/admin/status?view=runtime','/api/admin/assistance-page','/api/admin/assistance-script','/api/admin/assistance/A016','/api/admin/performance/snapshot','/api/admin/discovery/seeds'];
  for(const route of routes)assert.equal((await request(base,route,{headers:admin})).status,401,route);
  const login=await request(base,'/api/admin/auth/login',{method:'POST',headers:{...admin,origin,'sec-fetch-site':'same-origin'},body:JSON.stringify({token:adminToken,reviewer:'session fixture'})});
  assert.equal(login.status,200,login.body);
  const session=login.headers['set-cookie'][0];
  for(const attribute of ['HttpOnly','SameSite=Strict','Path=/api/admin','Secure'])assert(session.includes(attribute));
  const cookie=session.split(';')[0],headers={...admin,cookie};
  for(const route of routes)assert.equal((await request(base,route,{headers})).status,200,route);
  assert.equal((await request(base,'/api/admin/assistance-page',{headers:{host:'public.example',cookie}})).status,404);
  for(const attacker of [{origin:'https://public.example','sec-fetch-site':'same-site'},{origin:'https://elsewhere.example'},{}, {origin,'sec-fetch-site':'cross-site'}]){
   assert.equal((await request(base,'/api/admin/auth/logout',{method:'POST',headers:{...headers,...attacker}})).status,403);
  }
  const sessionStatus=await request(base,'/api/admin/auth/session',{headers});
  assert.equal(JSON.parse(sessionStatus.body).mode,'session_cookie');
  assert.equal((await request(base,'/api/admin/auth/logout',{method:'POST',headers:{...headers,origin}})).status,200);
  assert.equal((await request(base,'/api/admin/assistance-page',{headers})).status,401);
  assert.equal((await request(base,'/api/admin/assistance-page',{headers:{...admin,authorization:'Bearer '+adminToken}})).status,200);
 }finally{if(web.listening)await close(web);await close(api);fs.rmSync(temp,{recursive:true,force:true});}
});

test('separate trusted Web callers have separate read and submission buckets',async()=>{
 const store=createStore({filename:':memory:'});
 const api=createServer({store,proxyKey,rateLimit:{publicApiMax:1,submissionMax:1}});
 const upstream=await listen(api);
 const web=createWebServer({upstream,proxyKey,trustedReverseProxies:'127.0.0.1'});
 try{
  const base=await listen(web);
  const origin1={'x-forwarded-for':'192.0.2.1','x-forwarded-proto':'https'},origin2={'x-forwarded-for':'192.0.2.2','x-forwarded-proto':'https'};
  const stats='/api/changes';
  assert.equal((await request(base,stats,{headers:origin1})).status,200);
  assert.equal((await request(base,stats,{headers:{'x-forwarded-for':'192.0.2.3, 192.0.2.1'}})).status,429);
  assert.equal((await request(base,stats,{headers:origin2})).status,200);
  const submit=(headers,id)=>request(base,'/api/submissions',{method:'POST',headers,body:JSON.stringify({name:'fixture',url:`https://${id}.example/`})});
  assert.equal((await submit(origin1,'a')).status,201);
  assert.equal((await submit(origin1,'b')).status,429);
  assert.equal((await submit(origin2,'c')).status,201);
 }finally{if(web.listening)await close(web);await close(api);store.close();}
});

test('untrusted proxy headers are ignored by Web and direct API',async()=>{
 assert.equal(normalizeIp('::ffff:127.0.0.1'),'127.0.0.1');
 assert.equal(normalizeIp('2001:0db8::1'),'2001:db8::1');
 const store=createStore({filename:':memory:'}),route='/api/changes';
 const api=createServer({store,proxyKey,rateLimit:{publicApiMax:2}});
 const upstream=await listen(api);
 const web=createWebServer({upstream,proxyKey,trustedReverseProxies:''});
 try{
  const base=await listen(web);
  assert.equal((await request(base,route,{headers:{'x-forwarded-for':'192.0.2.1'}})).status,200);
  assert.equal((await request(base,route,{headers:{'x-forwarded-for':'192.0.2.2'}})).status,200);
  assert.equal((await request(base,route,{headers:signedProxyHeaders(proxyKey,'GET',route,{ip:'192.0.2.3',secure:true,host:new URL(upstream).host})})).status,429);
  assert.equal((await request(upstream,route,{headers:signedProxyHeaders('wrong key','GET',route,{ip:'192.0.2.4',secure:true,host:new URL(upstream).host})})).status,429);
  assert.equal((await request(upstream,route,{headers:{forwarded:'for=192.0.2.5','x-forwarded-for':'192.0.2.6'}})).status,429);
 }finally{if(web.listening)await close(web);await close(api);store.close();}
});
