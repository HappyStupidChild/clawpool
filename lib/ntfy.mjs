// Outbound notifications are deliberately independent of job text, account
// names and controller URLs. Only the operator may choose a recipient.
import {createHash} from 'node:crypto';
import {request as http} from 'node:http';
import {request as https} from 'node:https';
import {closeSync,constants,fstatSync,lstatSync,openSync,readFileSync} from 'node:fs';
import {join} from 'node:path';

const messages=Object.freeze({
  messageTest:'这是一条消息中心测试提醒。请在 ClawPool 核对接收设置。',
  messageDigest:'有新的提醒，请打开 ClawPool 消息中心查看。',
  outageTest:'这是一条离线测试提醒。请在 ClawPool 的「离线提醒」中确认设置。',
  outage:'有设备持续离线，请打开 ClawPool 的「离线巡检」核对心跳。',
  expiryTest:'这是一条应用到期测试提醒。请在 ClawPool 的「到期提醒」中确认设置。',
  expiry:'有应用令牌即将到期或刚刚到期，请打开 ClawPool 的「应用接入」，查看「到期巡检」。',
  approvalTest:'这是一条审批测试提醒。请在 ClawPool 的「审批提醒」中确认设置。',
  approvalApps:'有新的应用请求待审批，请打开 ClawPool 的「应用接入」。',
  approvalOperations:'有新的运维申请待审批，请打开 ClawPool 的「运维审批」。',
  approvalBoth:'有新的应用请求和运维申请待审批，请打开 ClawPool 的「应用接入」和「运维审批」。',
  test:'这是一条测试提醒。请在 ClawPool 的「我的关注」中确认设置。',
  attention:'有关注的任务需要核对，请打开 ClawPool 的「我的关注」。',
  finished:'关注的任务已有结果，请打开 ClawPool 的「我的关注」。'
});
const maxBytes=1024*1024;
export const defaultNoticeFile=join(import.meta.dirname,'../ops/ntfy.json');
export class NoticeConfigError extends Error {}
const requireValue=(ok,message)=>{if(!ok)throw new NoticeConfigError(message);};
const exact=(value,keys)=>value&&typeof value==='object'&&!Array.isArray(value)&&
  Object.keys(value).length===keys.length&&keys.every(k=>Object.hasOwn(value,k));
const id=x=>typeof x==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(x);

export function noticeOrigin(raw){
  const m=typeof raw==='string'&&raw.length<=2048&&
    /^https?:\/\/(\[[a-f0-9:.]+\]|[a-z0-9][a-z0-9._-]*)(?::([0-9]{1,5}))?\/?$/i.exec(raw);
  const u=m&&URL.parse(raw);
  requireValue(u&&u.port!=='0'&&(u.protocol==='https:'||
      (u.protocol==='http:'&&['127.0.0.1','[::1]'].includes(m[1]))),
    '请填写 ntfy 的 HTTPS 根地址。只有本机 127.0.0.1 或 [::1] 可使用 HTTP。');
  return u.origin;
}

export function validateNoticeConfig(config){
  requireValue(exact(config,['url','token','bindings']),'ntfy 配置只允许 url、token 和 bindings。');
  const url=noticeOrigin(config.url);
  requireValue(typeof config.token==='string'&&/^tk_[a-zA-Z0-9_-]{29}$/.test(config.token),
    '请使用 ntfy 专用发布令牌，核对格式。');
  requireValue(Array.isArray(config.bindings)&&config.bindings.length<=4096,
    '请用数组配置 ntfy 账号和私有主题，每份最多 4096 项。');
  const users=new Set(),topics=new Set();
  for(const item of config.bindings){
    requireValue(exact(item,['user','topic'])&&id(item.user)&&typeof item.topic==='string'&&/^[A-Za-z0-9_-]{1,64}$/.test(item.topic)&&
      !/^(?:app|docs|file|static|metrics|account|login|signup|settings|v1)$/i.test(item.topic),
      '请核对账号 ID 和 ntfy 私有主题，使用 1 至 64 位字母、数字、连字符或下划线，避开保留主题。');
    const user=item.user.toLowerCase(),topic=item.topic.toLowerCase();
    requireValue(!users.has(user)&&!topics.has(topic),'一个账号只可绑定一个独立主题，不能重复或共享。');
    users.add(user);topics.add(topic);
  }
  return {url,token:config.token,bindings:config.bindings.map(({user,topic})=>({user,topic}))};
}

export function readNoticeConfig(path=defaultNoticeFile,optional=false){
  let fd;
  try{
    if(optional&&!lstatSync(path,{throwIfNoEntry:false}))return null;
    fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    const st=fstatSync(fd);
    requireValue(st.isFile()&&st.nlink===1&&st.uid===process.getuid()&&!(st.mode&0o077)&&st.size<=maxBytes,
      '请确认 ntfy 配置是当前账号持有的私有普通文件，权限 600 或 400，最大 1 MiB。');
    const raw=readFileSync(fd);
    requireValue(raw.length===st.size,'读取 ntfy 配置期间文件发生变化。');
    return validateNoticeConfig(JSON.parse(raw.toString('utf8')));
  } catch(e) {
    if(e instanceof NoticeConfigError)throw e;
    // File paths, parse errors and HTTP responses can all contain private information.
    throw new NoticeConfigError('无法读取 ntfy 配置，请检查文件路径、权限和 JSON 格式。');
  } finally {if(fd!==undefined)closeSync(fd);}
}

// One request, no redirect or retry. A broken/missing success receipt is
// ambiguous even when a reverse proxy responds with HTTP 200.
async function deliver(url,token,topic,kind,signal){
  const message=messages[kind];
  const body=Buffer.from(JSON.stringify({topic,title:'ClawPool',message}));
  const timeout=AbortSignal.timeout(6000);
  const stop=signal?AbortSignal.any([signal,timeout]):timeout;
  const request=url.startsWith('https:')?https:http;
  try {
    return await new Promise(resolve=>{
      const req=request(url,{method:'POST',agent:false,signal:stop,rejectUnauthorized:true,minVersion:'TLSv1.2',
        headers:{'Authorization':'Bearer '+token,'Content-Type':'application/json','Content-Length':body.length,
          'Accept':'application/json'}},res=>{
        const status=res.statusCode;
        res.on('error',()=>resolve('unknown'));
        if(status!==200||!/^application\/json(?:;|$)/i.test(res.headers['content-type']||'')){
          resolve(status>=400&&status<500&&status!==408?'rejected':'unknown');
          res.destroy();return;
        }
        const chunks=[];
        let length=0;
        res.on('data',buf=>{
          if((length+=buf.length)>16384){resolve('unknown');res.destroy();}
          else chunks.push(buf);
        });
        res.on('end',()=>{
          try{
            const event=JSON.parse(Buffer.concat(chunks).toString('utf8'));
            const ok=res.complete&&event?.event==='message'&&event.topic===topic&&event.message===message&&
              event.title==='ClawPool'&&typeof event.id==='string'&&/^[A-Za-z0-9_-]{1,64}$/.test(event.id)&&
              Number.isSafeInteger(event.time)&&event.time>0;
            resolve(ok?'accepted':'unknown');
          }catch{resolve('unknown');}
        });
        res.on('close',()=>resolve('unknown'));
      });
      req.on('error',()=>resolve('unknown'));
      req.end(body);
    });
  } catch {return 'unknown';}
}

export function ntfyTransport(config){
  const {url,token,bindings}=validateNoticeConfig(config);
  const targets=new Map(bindings.map(({user,topic})=>[user,{topic,
    // Changing a destination resets opt-in. Rotating a publisher credential does not.
    binding:createHash('sha256').update(JSON.stringify([url,user,topic])).digest('hex')}]));
  return Object.freeze({
    binding:owner=>targets.get(owner)?.binding??null,
    async publish(owner,kind,signal){
      const target=targets.get(owner);
      if(!target||!Object.hasOwn(messages,kind)||signal?.aborted)return 'rejected';
      return deliver(url,token,target.topic,kind,signal);
    }
  });
}

export function loadNoticeTransport(env=process.env){
  const explicit=env.CLAWPOOL_NTFY_FILE;
  const config=readNoticeConfig(explicit??defaultNoticeFile,explicit===undefined);
  return config?ntfyTransport(config):null;
}
