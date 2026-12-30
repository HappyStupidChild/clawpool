import {isIP} from 'node:net';
import {request as https} from 'node:https';
import {networkInterfaces} from 'node:os';
import {createHash,randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {closeSync,constants,fstatSync,lstatSync,mkdirSync,openSync,readFileSync,renameSync,unlinkSync,writeFileSync} from 'node:fs';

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

// Report addresses, never complete OS interface records (which include MACs).
export function addressLiteral(raw){
  if(typeof raw!=='string'||raw.length>45||raw.includes('%'))return null;
  if(isIP(raw)===4)return raw;
  if(isIP(raw)!==6)return null;
  const ip=new URL('http://['+raw+']/').hostname.slice(1,-1);
  const mapped=/^::ffff:([0-9a-f]+):([0-9a-f]+)$/.exec(ip);
  return mapped?mapped.slice(1).flatMap(part=>[parseInt(part,16)>>8,parseInt(part,16)&255]).join('.'):ip;
}
export function deviceAddresses(values){
  if(!Array.isArray(values))return [];
  return [...new Set(values.slice(0,64).map(addressLiteral).filter(ip=>{
    if(!ip)return false;
    if(ip.includes(':'))return !/^(?:::|fe[89ab]|ff)/.test(ip);
    return !/^(?:0\.|127\.|169\.254\.)/.test(ip)&&Number(ip.split('.')[0])<224;
  }))].sort((a,b)=>isIP(a)-isIP(b)).slice(0,12);
}
export function localAddresses(read=networkInterfaces){
  try{
    return deviceAddresses(Object.entries(read()).filter(([name])=>
      !/^(?:lo\d*$|awdl|llw|docker|veth|br-|bridge|vmnet|vmenet)/.test(name))
      .flatMap(([,rows])=>(rows||[]).filter(r=>!r.internal).map(r=>r.address)));
  }catch{return []}
}
export function privateIPv4(ip){
  return isIP(ip)===4&&/^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(ip);
}
// Prefer the Mac's primary physical interface. Never classify tunnels as LAN.
export function primaryAddress(read=networkInterfaces,preferred=''){
  try{
    const rows=Object.entries(read()).filter(([name])=>/^(?:en\d+|eth\d+|wlan\d+|en[opxs][\w.-]+)$/.test(name))
      .sort(([a],[b])=>Number(b===preferred)-Number(a===preferred));
    const ips=deviceAddresses(rows.flatMap(([,v])=>(v||[]).filter(x=>!x.internal).map(x=>x.address)));
    const ip=ips.find(privateIPv4)||ips[0];
    return ip?[ip]:[];
  }catch{return []}
}
const day=86400000;
export function sharedFix(raw,now){
  if(!raw||![raw.lat,raw.lon,raw.accuracy].every(Number.isFinite)||
    Math.abs(raw.lat)>90||Math.abs(raw.lon)>180||raw.accuracy<0||raw.accuracy>40075000||
    !Number.isSafeInteger(raw.at)||raw.at<=0||raw.at>now+60000||now>=raw.at+day)return null;
  const fix={lat:+raw.lat.toFixed(3),lon:+raw.lon.toFixed(3),accuracy:Math.max(100,Math.ceil(raw.accuracy)),at:raw.at};
  if(typeof raw.address==='string'&&raw.address.length<=192&&raw.address.trim()&&
      !/[\p{Cc}\p{Cf}\p{Cs}<>]/u.test(raw.address))fix.address=raw.address.trim();
  if(fix.address&&raw.addressUpdated!==undefined){
    if(Number.isSafeInteger(raw.addressUpdated)&&raw.addressUpdated>now-day&&raw.addressUpdated<=now+60000)
      fix.addressUpdated=raw.addressUpdated;
    else delete fix.address;
  }
  return fix;
}
// A single local, expiring fix is bound to this enrollment. Never share it with
// a new controller or another profile just because the same device ID is reused.
export function locationStore(dir,id,url,token){
  const scope=createHash('sha256').update(JSON.stringify([id,new URL(url).origin,token])).digest('hex');
  const folder=join(dir,'.worker-location'),file=join(folder,scope+'.json');
  function safeFolder(){
    const st=lstatSync(folder,{throwIfNoEntry:false});
    if(!st)return false;
    if(!st.isDirectory()||st.uid!==process.getuid()||(st.mode&0o077))throw Error('请检查本机定位目录权限');
    return true;
  }
  let nativePreference=false,addressHours=0,preferenceId;
  function read(now=Date.now()){
    nativePreference=false;addressHours=0;preferenceId=undefined;
    if(!safeFolder())return null;
    let fd;
    try{
      fd=openSync(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
      const st=fstatSync(fd);
      if(!st.isFile()||st.uid!==process.getuid()||st.nlink!==1||(st.mode&0o077)||st.size>512)throw Error('定位文件异常');
      const value=JSON.parse(readFileSync(fd,'utf8')),fix=sharedFix(value,now);
      if(value?.disabled===true)return null;
      if(value?.native===true){
        nativePreference=true;
        if(typeof value.preferenceId==='string'&&/^[0-9a-f-]{36}$/.test(value.preferenceId)){
          preferenceId=value.preferenceId;
          if([1,6,12].includes(value.addressHours))addressHours=value.addressHours;
        }
        return null;
      }
      if(!fix&&value?.at+day<=now&&lstatSync(file).ino===st.ino)unlinkSync(file);
      return fix;
    }catch(e){if(e.code==='ENOENT')return null;throw e}
    finally{if(fd!==undefined)closeSync(fd)}
  }
  function enabled(now=Date.now()){
    if(read(now))return true;
    if(nativePreference)return true;
    return !lstatSync(file,{throwIfNoEntry:false});
  }
  function save(value,now=Date.now()){
    if(value===true){
      if(safeFolder())try{unlinkSync(file)}catch(e){if(e.code!=='ENOENT')throw e}
      return null;
    }
    const fix=value===null?null:sharedFix(value,now);
    if(value!==null&&!fix)throw Error('定位数据无效');
    if(!safeFolder())mkdirSync(folder,{mode:0o700});
    const temp=file+'.'+randomUUID();
    writeFileSync(temp,JSON.stringify(fix??{disabled:true}),{flag:'wx',mode:0o600});
    try{renameSync(temp,file)}catch(e){unlinkSync(temp);throw e}
    return fix;
  }
  // Keep the local preference separate. A late native response must never
  // overwrite an opt-out or survive a later opt-in on this enrollment.
  const result=file+'.native';
  function nativeState(now=Date.now()){
    if(!enabled(now))return {enabled:false,fix:null,addressHours:0};
    const request=preferenceId??lstatSync(file,{throwIfNoEntry:false})?.ino??0;
    if(!safeFolder())return {enabled:true,request,addressHours,fix:null};
    let fd;
    try{
      fd=openSync(result,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
      const st=fstatSync(fd);
      if(!st.isFile()||st.uid!==process.getuid()||st.nlink!==1||(st.mode&0o077)||st.size>2048)throw Error('定位记录异常');
      const value=JSON.parse(readFileSync(fd,'utf8'));
      const fix=value.request===request?sharedFix(value,now):null;
      if(!fix&&lstatSync(result).ino===st.ino)unlinkSync(result);
      return {enabled:true,request,addressHours,fix};
    }catch(e){if(e.code==='ENOENT')return {enabled:true,request,addressHours,fix:null};throw e}
    finally{if(fd!==undefined)closeSync(fd)}
  }
  function publish(fix,request){
    if(!fix){
      if(safeFolder())try{unlinkSync(result)}catch(e){if(e.code!=='ENOENT')throw e}
      return;
    }
    if(!safeFolder())throw Error('定位目录不存在');
    const temp=result+'.'+randomUUID();
    writeFileSync(temp,JSON.stringify({...fix,request}),{flag:'wx',mode:0o600});
    try{renameSync(temp,result)}catch(e){unlinkSync(temp);throw e}
  }
  // Set a preference only at the point of fresh credential issuance. Reads,
  // restarts, and updates must never reinterpret an older missing preference.
  function initializeAddress(hours){
    if(![0,1,6,12].includes(hours))throw Error('参考地址更新间隔无效');
    prepare();
    writeFileSync(file,JSON.stringify({native:true,preferenceId:randomUUID(),addressHours:hours}),
      {flag:'wx',mode:0o600,flush:true});
  }
  function setNative(on,hours=0){
    if(typeof on!=='boolean'||![0,1,6,12].includes(hours)||(!on&&hours))throw Error('参考地址更新间隔无效');
    if(!safeFolder())mkdirSync(folder,{mode:0o700});
    const temp=file+'.'+randomUUID();
    writeFileSync(temp,JSON.stringify(on?{native:true,preferenceId:randomUUID(),addressHours:hours}:{disabled:true}),{flag:'wx',mode:0o600});
    try{renameSync(temp,file)}catch(e){unlinkSync(temp);throw e}
    publish(null);
  }
  function prepare(){
    if(!safeFolder())mkdirSync(folder,{mode:0o700});
    return folder;
  }
  return {read,save,enabled,nativeState,publish,setNative,initializeAddress,prepare};
}
