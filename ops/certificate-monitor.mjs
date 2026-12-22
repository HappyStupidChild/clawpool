// Host-only observer for the dedicated Docker Worker ingress. No HTTP requests,
// credentials, Caddy admin API, or access to the private certificate volume.
import {assessVerifiedChain} from '../lib/certificate-report.mjs';
import {execFile} from 'node:child_process';
import {createHash,X509Certificate} from 'node:crypto';
import {constants,existsSync,statSync} from 'node:fs';
import {open} from 'node:fs/promises';
import {isIPv4} from 'node:net';
import {homedir,networkInterfaces} from 'node:os';
import {join} from 'node:path';
import {checkServerIdentity,connect} from 'node:tls';
import {parseEnv,promisify} from 'node:util';

const hour=3600_000,history=14*24*hour;
const run=promisify(execFile);
async function read(path){
  const fd=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    const info=await fd.stat();
    if(!info.isFile()||info.mode&0o022||info.size>65536)throw Error();
    return await fd.readFile('utf8');
  }finally{await fd.close()}
}
function privateIp(ip){
  if(!isIPv4(ip))return false;
  const [a,b]=ip.split('.').map(Number);
  return a===10||(a===172&&b>=16&&b<=31)||(a===192&&b===168);
}
function parseRoot(text){
  const pem=text.trim();
  if(!/^-----BEGIN CERTIFICATE-----[\sA-Za-z0-9+/=]+-----END CERTIFICATE-----$/.test(pem))throw Error();
  const cert=new X509Certificate(pem);
  if(!cert.ca||!cert.checkIssued(cert)||!cert.verify(cert.publicKey))throw Error();
  return cert;
}
function dates(cert){
  return {from:cert.validFromDate.getTime(),until:cert.validToDate.getTime()};
}
async function logs(){
  const home=homedir();
  const socket=[join(home,'.docker/run/docker.sock'),'/var/run/docker.sock']
    .find(path=>statSync(path,{throwIfNoEntry:false})?.isSocket());
  const cli=['/Applications/Docker.app/Contents/Resources/bin/docker','/usr/local/bin/docker',
    '/opt/homebrew/bin/docker','/usr/bin/docker'].find(existsSync);
  if(!socket||!cli)throw Error();
  const {stdout,stderr}=await run(cli,['--host','unix://'+socket,'logs','--since','336h','--tail','1000',
    'clawpool-worker-lan-edge-1'],{
    timeout:2000,killSignal:'SIGKILL',maxBuffer:512*1024,encoding:'utf8',
    env:{HOME:home,PATH:'/usr/bin:/bin:/usr/sbin:/sbin',LANG:'C'}
  });
  // Caddy's JSON records normally go to stderr.
  return stdout+'\n'+stderr;
}
function eventsOf(raw,ip,now,rootFrom){
  const events=new Map();
  for(const line of raw.split('\n')){
    if(line.length>8192||line[0]!=='{')continue;
    let row;
    try{row=JSON.parse(line)}catch{continue}
    if(row.identifier!==ip||!Number.isFinite(row.ts)||(row.issuer!==undefined&&row.issuer!=='local'))continue;
    const at=Math.round(row.ts*1000);
    if(at<now-history||at<rootFrom||at>now+5000)continue;
    const renewal=row.logger==='tls.renew';
    if(!renewal&&row.logger!=='tls.obtain')continue;
    let kind;
    if(row.level==='error')kind='failed';
    else if(row.level==='info'&&row.msg===(renewal?'certificate renewed successfully':'certificate obtained successfully'))
      kind=renewal?'renewed':'issued';
    else continue;
    // Raw identifiers, messages, error text and any other fields stay on the host.
    events.set(kind+at,{at,kind});
  }
  return [...events.values()].sort((a,b)=>b.at-a.at).slice(0,32);
}
function probe(ip,ca,dial){
  return new Promise((resolve,reject)=>{
    const socket=dial({host:ip,port:9443,servername:'',ca:ca.toString(),minVersion:'TLSv1.2',
      rejectUnauthorized:true,signal:AbortSignal.timeout(2500),
      checkServerIdentity:(_,cert)=>checkServerIdentity(ip,cert)});
    socket.once('error',reject);
    socket.once('close',()=>reject(Error()));
    socket.once('secureConnect',()=>{
      try{
        const cert=socket.getPeerX509Certificate();
        if(!socket.authorized||!cert||cert.ca||!cert.checkIP(ip))return resolve({failure:'untrusted'});
        const issuer=cert.issuerCertificate;
        const intermediate=issuer?.ca&&issuer.fingerprint256!==ca.fingerprint256?dates(issuer):null;
        resolve({leaf:dates(cert),intermediate});
      }catch(error){reject(error)}
      finally{socket.destroy()}
    });
  });
}
function errorReason(error){
  const code=error?.code;
  if(code==='CERT_HAS_EXPIRED')return 'expired';
  if(/CERT|ISSUER|SELF_SIGNED|UNABLE_TO_VERIFY|INVALID_CA|^ERR_SSL_|^ERR_TLS_/u.test(code??''))return 'untrusted';
  return 'offline';
}
const runtime={
  read,logs,dial:connect,dir:import.meta.dirname,now:Date.now,
  addresses:()=>Object.values(networkInterfaces()).flat().filter(n=>n?.family==='IPv4').map(n=>n.address)
};

export async function collectCertificates(options={}){
  const io={...runtime,...options};
  const report={scopeKey:null,trusted:false,logsAvailable:false,leaf:null,intermediate:null,root:null,events:[],expectedRenewAt:null};
  const result=(state,reason)=>({...report,state,reason});
  let ip;
  try{
    ip=parseEnv(await io.read(join(io.dir,'worker-lan.env'))).CLAWPOOL_PRIVATE_IP;
    if(!privateIp(ip)||!io.addresses().includes(ip))return result('error','badConfig');
  }catch(e){return e.code==='ENOENT'?result('unknown','unconfigured'):result('error','badConfig')}
  const check=async()=>{
    let root;
    try{root=parseRoot(await io.read(join(io.dir,'worker-lan-root.crt')))}
    catch{return {failure:'missingRoot'}}
    report.root=dates(root);
    if(report.root.until<=io.now())return {failure:'expired'};
    if(report.root.from>io.now())return {failure:'untrusted'};
    report.scopeKey=createHash('sha256').update(ip+'\n'+root.fingerprint256).digest('hex');
    try{return await probe(ip,root,io.dial)}
    catch(e){return {failure:errorReason(e)}}
  };
  const [peer,raw]=await Promise.all([check(),Promise.resolve().then(io.logs).catch(()=>null)]);
  const now=io.now();
  report.logsAvailable=typeof raw==='string';
  if(report.logsAvailable&&report.scopeKey)report.events=eventsOf(raw,ip,now,report.root.from);
  if(peer.failure)return result('error',peer.failure);
  const {leaf,intermediate}=peer;
  if(leaf.until<=now||intermediate?.until<=now||report.root.until<=now)return result('error','expired');
  if(leaf.from>now||intermediate?.from>now)return result('error','untrusted');
  Object.assign(report,{leaf,intermediate,trusted:true});
  return {...report,...assessVerifiedChain(report,now)};
}
