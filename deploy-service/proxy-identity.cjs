'use strict';
const crypto=require('node:crypto'),fs=require('node:fs');
const {BlockList,isIP,SocketAddress}=require('node:net');
const CONTEXT='x-airports-proxy-context',SIGNATURE='x-airports-proxy-signature';
function loadProxyKey(file=process.env.PROXY_TOKEN_FILE){
 if(!file)return null;
 const key=fs.readFileSync(file,'utf8').trim();
 if(!/^[A-Za-z0-9_-]{43,256}$/.test(key))throw Error('PROXY_TOKEN_FILE must contain a URL-safe random proxy secret');
 return key;
}
function normalizeIp(value){
 if(typeof value!=='string')return null;
 const address=value.trim();
 const family=isIP(address);
 if(family===4)return address;
 if(family!==6||address.includes('%'))return null;
 const canonical=new SocketAddress({address,family:'ipv6'}).address;
 return canonical.startsWith('::ffff:')&&isIP(canonical.slice(7))===4?canonical.slice(7):canonical;
}
function makeTrustedProxies(csv=''){
 const peers=new BlockList();
 for(const input of csv.split(',').map(x=>x.trim()).filter(Boolean)){
  const [host,prefix,...rest]=input.split('/'),ip=normalizeIp(host);
  const family=isIP(ip||'');
  if(!ip||rest.length||prefix!==undefined&&(!/^\d+$/.test(prefix)||Number(prefix)<1||Number(prefix)>(family===4?32:128)))throw Error('Invalid trusted reverse proxy address/prefix');
  const type=family===4?'ipv4':'ipv6';
  if(prefix===undefined)peers.addAddress(ip,type);else peers.addSubnet(ip,Number(prefix),type);
 }
 return ip=>!!ip&&peers.check(ip,isIP(ip)===4?'ipv4':'ipv6');
}
function webClient(req,trusted){
 const peer=normalizeIp(req.socket.remoteAddress);
 if(!trusted(peer))return {ip:peer,secure:!!req.socket.encrypted};
 // Standard append-only forwarding: walk right to left, removing trusted hops.
 const chain=String(req.headers['x-forwarded-for']||'').split(',').map(normalizeIp);
 let ip=peer;
 if(chain.length<=20&&chain.every(Boolean))for(let i=chain.length-1;i>=0;i--){ip=chain[i];if(!trusted(ip))break;}
 return {ip,secure:!!req.socket.encrypted||req.headers['x-forwarded-proto']==='https'};
}
const mac=(key,method,url,value)=>crypto.createHmac('sha256',key).update(JSON.stringify([method,url,value])).digest('hex');
function signedProxyHeaders(key,method,url,metadata){
 if(!key)return {};
 const context=Buffer.from(JSON.stringify({...metadata,at:Date.now()})).toString('base64url');
 return {[CONTEXT]:context,[SIGNATURE]:mac(key,method,url,context)};
}
function readProxyIdentity(req,key){
 const context=req.headers[CONTEXT],signature=req.headers[SIGNATURE];
 if(!key||typeof context!=='string'||context.length>1000||!/^[A-Za-z0-9_-]+$/.test(context)||typeof signature!=='string'||!/^[a-f0-9]{64}$/.test(signature))return null;
 if(!crypto.timingSafeEqual(Buffer.from(signature,'hex'),Buffer.from(mac(key,req.method,req.url,context),'hex')))return null;
 try{
  const payload=JSON.parse(Buffer.from(context,'base64url'));
  if(!Number.isFinite(payload.at)||Math.abs(Date.now()-payload.at)>60000||typeof payload.secure!=='boolean'||typeof payload.host!=='string'||payload.host!==req.headers.host)return null;
  return {ip:normalizeIp(payload.ip),secure:payload.secure};
 }catch{return null;}
}
module.exports={CONTEXT,SIGNATURE,loadProxyKey,normalizeIp,makeTrustedProxies,webClient,signedProxyHeaders,readProxyIdentity};
