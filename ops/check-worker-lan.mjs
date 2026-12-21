// Verify only the dedicated LAN Worker ingress. No enrollment, credentials or redirects.
import {X509Certificate} from 'node:crypto';
import {closeSync,constants,fstatSync,openSync,readFileSync} from 'node:fs';
import {request} from 'node:https';
import {isIPv4} from 'node:net';
import {checkServerIdentity} from 'node:tls';
import {releaseVersion,isReleaseVersion} from '../lib/protocol.mjs';

const usage='用法 node ops/check-worker-lan.mjs <调度端私网 IPv4> <公有根证书路径>';
const hello='/api/worker/hello';

function readRoot(path){
  let fd;
  try{
    fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    const info=fstatSync(fd);
    if(!info.isFile()||info.mode&0o022||info.size<1||info.size>65536)throw Error();
    const pem=readFileSync(fd,'utf8').trim();
    if(!/^-----BEGIN CERTIFICATE-----[\sA-Za-z0-9+/=]+-----END CERTIFICATE-----$/.test(pem))throw Error();
    const cert=new X509Certificate(pem);
    const now=Date.now();
    if(!cert.ca||!(cert.validFromDate<=now&&now<cert.validToDate)||
      !cert.checkIssued(cert)||!cert.verify(cert.publicKey))throw Error();
    return cert;
  }catch{
    throw Error('请提供一份有效期内的 PEM 公有根证书。请使用普通文件，勿使用符号链接或允许其他用户写入。');
  }finally{if(fd!==undefined)closeSync(fd)}
}

function exchange(ip,ca,path,signal,send){
  const handshake=path===hello,method=handshake?'POST':'GET';
  const step=method+' '+path;
  return new Promise((resolve,reject)=>{
    const failed=()=>reject(Error(signal.aborted?step+' 超时':step+' 连接失败，请检查地址、9443 端口、证书及系统时间'));
    const req=send({
      hostname:ip,port:9443,method,path,signal,agent:false,
      ca,minVersion:'TLSv1.2',rejectUnauthorized:true,servername:'',
      checkServerIdentity:(_,leaf)=>checkServerIdentity(ip,leaf),
      headers:handshake?{'content-type':'application/json','content-length':2}:{}
    },res=>{
      res.on('error',failed);
      const expected=handshake?200:404;
      if(res.statusCode!==expected){
        reject(Error(step+' 返回 HTTP '+res.statusCode+'，预期 '+expected+'，请核对 Worker 专用入口的路由'));
        res.destroy();
        return;
      }
      // The management responses are status-only checks. Never collect their bodies.
      if(!handshake){resolve();res.destroy();return}
      const chunks=[];
      let size=0;
      res.on('data',chunk=>{
        size+=chunk.length;
        if(size>4096){reject(Error('Worker 握手响应过大'));res.destroy()}
        else chunks.push(chunk);
      });
      res.on('end',()=>{
        let body;
        try{body=JSON.parse(Buffer.concat(chunks).toString('utf8'))}catch{}
        if(body?.service!=='ClawPool'||body.purpose!=='worker'||!isReleaseVersion(body.version)){
          reject(Error('未识别 ClawPool Worker 握手响应'));
        }else if(body.version!==releaseVersion){
          reject(Error('控制端版本 '+body.version+' 与本机版本 '+releaseVersion+' 不一致'));
        }else resolve(body.version);
      });
    });
    req.on('error',failed);
    req.end(handshake?'{}':undefined);
  });
}

export async function checkWorkerLan(ip,path,{send=request,timeout=10000}={}){
  if(typeof ip!=='string'||!isIPv4(ip)||typeof path!=='string'||!path)throw Error(usage);
  const [a,b]=ip.split('.').map(Number);
  if(!(a===10||(a===172&&b>=16&&b<=31)||(a===192&&b===168)))throw Error('只接受 RFC 1918 私网 IPv4 地址');
  const cert=readRoot(path),signal=AbortSignal.timeout(timeout);
  const ca=cert.toString();
  const version=await exchange(ip,ca,hello,signal,send);
  for(const route of ['/','/api/state'])await exchange(ip,ca,route,signal,send);
  return {url:'https://'+ip+':9443',version,fingerprint:cert.fingerprint256};
}

if(import.meta.main){
  try{
    if(process.argv.length!==4)throw Error(usage);
    const {url,version,fingerprint}=await checkWorkerLan(...process.argv.slice(2));
    console.log('Worker 入口通过检查',url,'·',version);
    console.log('公有根证书 SHA-256',fingerprint);
    console.log('GET / 和 GET /api/state 均返回 404。未发送凭据或注册设备。');
  }catch(e){console.error(e.message);process.exitCode=1}
}
