import {isIP} from 'node:net';
import {request as https} from 'node:https';

// Report only bounded OS error codes and numbers, never arbitrary messages,
// addresses, paths, headers, response bodies or credentials.
function localHost(input){
  const host=URL.parse(input)?.hostname.replace(/^\[|\]$/g,'').replace(/\.$/,'');
  if(!host)return false;
  if(isIP(host)===6)return /^(?:f[cd][\da-f]{2}|fe[89ab][\da-f]):/i.test(host);
  if(isIP(host)!==4)return host.endsWith('.local');
  const [a,b]=host.split('.').map(Number);
  return a===10||a===192&&b===168||a===172&&b>=16&&b<=31||a===169&&b===254;
}

// Only a transport category travels in inventory. Do not send the endpoint itself.
export function workerTransport(origin){
  const url=URL.parse(origin);
  if(!url||!['http:','https:'].includes(url.protocol)||url.username||url.password||
    url.pathname!=='/'||url.search||url.hash)return;
  if(['127.0.0.1','localhost','[::1]'].includes(url.hostname))
    return url.protocol==='http:'?'loopback':'loopback-tls';
  if(url.protocol==='https:')return localHost(origin)?'private-tls':'https';
}

export function connectionIssue(error,origin,platform=process.platform){
  const phase=error?.phase;
  let current=error;
  for(let depth=0;depth<6&&current;depth++){
    const code=typeof current==='string'?current:current.name==='TimeoutError'?'ETIMEDOUT':current.code;
    const errno=Number.isInteger(current.errno)&&Math.abs(current.errno)<100000?' / errno '+current.errno:'';
    let detail='';
    switch(code){
      case 'EACCES':case 'EPERM':case 'ENETUNREACH':case 'EHOSTUNREACH':
        detail=platform==='darwin'&&localHost(origin)?
          '内网不可达，可能受 macOS 本地网络权限限制。请在「系统设置 → 隐私与安全性 → 本地网络」允许 node 或对应应用，再核对路由和防火墙。':
          '网络不可达，请核对路由和防火墙。';break;
      case 'ECONNREFUSED':detail='端口拒绝连接，请检查调度端服务与监听端口。';break;
      case 'ECONNRESET':case 'EPIPE':detail='连接中断，请检查服务和代理。';break;
      case 'EAI_AGAIN':case 'ENOTFOUND':detail='域名解析失败，请检查 DNS。';break;
      case 'UND_ERR_CONNECT_TIMEOUT':case 'ETIMEDOUT':case 'ABORT_ERR':case 'UND_ERR_HEADERS_TIMEOUT':case 'UND_ERR_BODY_TIMEOUT':
        detail=phase==='tls'?'TLS 握手超时，请检查网络与证书服务。':phase==='response'?'调度端应答超时，请检查服务和代理。':'建立连接超时，请检查网络和入口。';break;
      case 'ERR_TLS_CERT_ALTNAME_INVALID':case 'SELF_SIGNED_CERT_IN_CHAIN':case 'DEPTH_ZERO_SELF_SIGNED_CERT':
      case 'CERT_HAS_EXPIRED':case 'CERT_NOT_YET_VALID':case 'UNABLE_TO_VERIFY_LEAF_SIGNATURE':case 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY':
        detail='TLS 证书验证失败，请核对地址、根证书、有效期和系统时间。';break;
    }
    if(detail)return code+errno+'。'+detail;
    current=current?.cause??current?.errors?.[0];
  }
  return '';
}

export function requestPhase(req){
  let phase='connect';
  req.once('socket',socket=>{
    const onConnect=()=>{
      phase=socket.encrypted&&!req.reusedSocket?'tls':'response';
      if(phase==='tls')socket.once('secureConnect',()=>{phase='response'});
    };
    if(socket.connecting)socket.once('connect',onConnect);else onConnect();
  });
  req.once('response',()=>{phase='response'});
  return ()=>phase;
}

// Only the cold, idle Worker may wait longer than a normal renewal. Keep the
// deadline below the controller's 20-second freshness limit for all replies.
export const heartbeatTimeout=(lastHeartbeat,busy)=>lastHeartbeat||busy?4000:15000;

// fetch() does not expose the TLS handshake phase. Use the native HTTPS
// client for heartbeat requests so we can distinguish TCP, TLS and reply
// deadlines on the actual connection without an extra network probe.
export function secureHeartbeat(url,{headers,body,signal},send=https){
  return new Promise((resolve,reject)=>{
    const req=send(url,{method:'POST',rejectUnauthorized:true,signal,
      headers:{...headers,'content-length':Buffer.byteLength(body)}},res=>{
      res.on('error',failed);
      const status=res.statusCode;
      if(status<200||status>=300){
        // Never follow redirects or log response bodies.
        const hints=new Headers();
        for(const key of ['x-clawpool-heartbeat','x-clawpool-device-match','retry-after']){
          if(typeof res.headers[key]==='string')hints.set(key,res.headers[key]);
        }
        resolve({ok:false,status,headers:hints});
        res.destroy();
        return;
      }
      let size=0;
      const chunks=[];
      res.on('data',chunk=>{
        size+=chunk.length;
        if(size>2097152){
          reject(Error('控制端心跳应答过大'));
          res.destroy();
        }else chunks.push(chunk);
      });
      res.on('end',()=>resolve({ok:true,status,json:()=>JSON.parse(Buffer.concat(chunks).toString('utf8'))}));
    });
    const phase=requestPhase(req);
    function failed(cause){
      reject(Object.assign(Error('心跳连接失败'),{phase:phase(),cause:signal.aborted?signal.reason:cause}));
    }
    req.on('error',failed);
    req.end(body);
  });
}
