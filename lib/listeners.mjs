import {readFileSync} from 'node:fs';
import {createServer} from 'node:https';
import {isIP} from 'node:net';
import {X509Certificate} from 'node:crypto';
import {assetPaths,createWorkerListener} from './http.mjs';
import {applicationUrl,createAppListener} from './app-http.mjs';

// Only management UI resources and explicitly selected authenticated API families.
// Match the original path as the shared HTTP handler does, without decoding aliases.
// Keep Worker, integration, system-agent and external app endpoints out of the phone listener.
const consoleRoutes=[
  /^\/api\/chat\/(?:view|create|edit|send|star|convert|topics|topic)$/,
  /^\/api\/(?:state|staff|teams|models|drive|oncall|readiness|trials|schedules|report|ledger|budgets|pricing|audit|knowledge|files|jobs|executions|blueprints|templates|drafts|follows|queue|commands|workflows|nodes|apps|dispatch|agents|policies|users|invitations)(?:\/[\w-]+)*$/,
  /^\/api\/(?:approval-notifications|expiry-notifications|outage-notifications|outage-policy|network-regions|elastic|healing|services|certificate-actions)$/,
  /^\/api\/(?:worker-releases(?:\/check)?|resource-policy(?:\/preview)?|ha\/handoff|handoff\/(?:catalog|files))$/,
  /^\/api\/organization\/(?:departments|positions(?:\/targets)?)$/,
  /^\/api\/workflow-templates(?:\/[\w-]+(?:\/delete)?)?$/,
  /^\/api\/snapshots(?:\/(?:backup|verify|schedule|delete|drill|drill-policy))?$/,
  /^\/api\/(?:device-config\/(?:read|apply|reconcile|overview)|rollouts\/(?:list|preview|create|stop)|reliability\/(?:list|decide|resume))$/,
  /^\/api\/(?:runtime-templates\/(?:list|save|preview|apply|adjust)|agent-transfers\/(?:list|preview|start|advance))$/
];
export const mobileManagementPath=path=>consoleRoutes.some(pattern=>pattern.test(path));
function refuse(req,res,status) {
  req.resume();
  res.writeHead(status,{'content-type':'application/json','cache-control':'no-store'});
  res.end(JSON.stringify({error:status===404?'Not found':'Origin rejected'}));
}
export function createMobileListener(server,{cert,key}) {
  return createServer({cert,key,minVersion:'TLSv1.2',requestTimeout:15000,headersTimeout:10000},(req,res)=>{
    const path=req.url.split('?')[0];
    const get=req.method==='GET';
    if(!((get && (assetPaths.has(path)||path==='/api/local-diagnostics')) || ((get||req.method==='POST') && mobileManagementPath(path)))) {
      return refuse(req,res,404);
    }
    const {origin,host}=req.headers;
    if(!host || (origin!==undefined && origin!=='https://'+host)) return refuse(req,res,403);
    // Authentication, role checks and audit are performed by the main handler.
    return server.emit('request',req,res);
  });
}

const factories={WORKER:createWorkerListener,APP:createAppListener,MOBILE:createMobileListener};
const defaults={WORKER:9443,APP:9444,MOBILE:9445};
const loopback=new Set(['127.0.0.1','::1','localhost']);
const authority=(host,port)=>(isIP(host)===6?'['+host+']':host)+(port===443?'':':'+port);

export function planListeners(env=process.env){
  const {HOST='127.0.0.1',PORT='4310'}=env;
  const plan=[],groups=new Map();
  const ports=new Set([Number(PORT)]);
  for(const kind of Object.keys(factories)){
    const bind=env[kind+'_BIND'],keyPath=env[kind+'_KEY'],certPath=env[kind+'_CERT'];
    const raw=env[kind+'_PORT']??String(defaults[kind]);
    if(!bind&&!keyPath&&!certPath && !env[kind+'_PORT']) continue;
    if(!loopback.has(HOST)) throw Error('开启专用 HTTPS 入口时，主管理端 HOST 必须使用回环地址');
    if(!bind||!keyPath||!certPath||!/^[1-9]\d{0,4}$/.test(raw)||Number(raw)>65535)
      throw Error('请完整配置 '+kind+'_BIND、'+kind+'_CERT、'+kind+'_KEY 并核对端口');
    const address=isIP(bind)===6?URL.parse('https://['+bind+']')?.hostname:bind;
    if(kind!=='WORKER' && bind!=='localhost' && (!isIP(bind)||!address||['0.0.0.0','[::]','[::ffff:0:0]'].includes(address)))
      throw Error(kind+'_BIND 需要明确的监听 IP，请勿使用通配地址');
    const port=Number(raw);
    if(ports.has(port)) throw Error('控制端和各专用入口应分别配置独立端口');
    ports.add(port);
    const host=bind==='localhost'?'127.0.0.1':bind;
    const url=kind==='APP' && env.APP_URL?applicationUrl(env.APP_URL):'https://'+authority(bind,port);
    if(kind==='APP' && !url.startsWith('https://')) throw Error('原生 HTTPS 应用入口需要 HTTPS 的 APP_URL');
    let cert,key,leaf;
    try {
      cert=readFileSync(certPath);
      key=readFileSync(keyPath);
      leaf=new X509Certificate(cert);
      if(leaf.ca || !(Date.parse(leaf.validFrom)<=Date.now() && Date.now()<Date.parse(leaf.validTo))) throw Error();
    } catch { throw Error('请检查 '+kind+' 入口的证书、有效期及私钥文件'); }
    const advertised=kind==='WORKER'&&env.WORKER_URL?env.WORKER_URL:url;
    const bound=URL.parse('https://'+authority(bind,port));
    const wildcard=['0.0.0.0','[::]','[::ffff:0:0]'].includes(bound?.hostname);
    const scope=wildcard&&!env.WORKER_URL?'unpublished':
      !wildcard&&bound&&bound.origin===URL.parse(advertised)?.origin?'direct':'separate';
    // Only compare a concrete direct endpoint. No DNS resolution or probe of a proxy.
    let nameMatches=null;
    if(scope==='direct'){
      const name=bound.hostname.replace(/^\[|\]$/g,'');
      nameMatches=!!(isIP(name)?leaf.checkIP(name):leaf.checkHost(name,{subject:'never'}));
    }
    const certificate={kind,scope,nameMatches,sharedWith:[],
      validFrom:Date.parse(leaf.validFrom),validTo:Date.parse(leaf.validTo)};
    const peers=groups.get(leaf.fingerprint256)||[];
    for(const peer of peers){
      peer.sharedWith.push(kind);
      certificate.sharedWith.push(peer.kind);
    }
    peers.push(certificate);
    groups.set(leaf.fingerprint256,peers);
    plan.push({kind,host,port,url:advertised,certificate,
      create(server){
        try {return factories[kind](server,{cert,key});}
        catch {throw Error('请确认 '+kind+' 的 TLS 证书链及私钥是否匹配');}
      }});
  }
  return plan;
}
