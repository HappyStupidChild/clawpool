// Optional, out-of-band integrations. No host, account, service token, command or URL comes from a request.
import {check,validId} from './pool.mjs';
import {createLom} from './lom.mjs';

const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const purposes=['login','recovery','remote'];
const emptyRefs=()=>({login:'',recovery:'',remote:''});
const exact=(v,names)=>v && typeof v==='object' && !Array.isArray(v) && Object.keys(v).length===names.length && names.every(k=>Object.hasOwn(v,k));
function origin(value,name) {
  const u=URL.parse(value);
  if(!u || u.protocol!=='https:' || u.username || u.password || ![u.origin,u.origin+'/'].includes(value))
    throw Error('请为 '+name+' 指定 HTTPS 根地址');
  return u.origin;
}

function mapping(value,name,validate) {
  const out=new Map();
  try {
    const rows=JSON.parse(value||'{}');
    if(!rows || typeof rows!=='object'||Array.isArray(rows)) throw Error();
    const seen=new Set();
    for(const [id,config] of Object.entries(rows)){
      if(!validId(id)||typeof config?.fingerprint!=='string'||!/^[a-f0-9]{64}$/.test(config.fingerprint) ||
         seen.has(config.fingerprint)||!validate(config)) throw Error();
      seen.add(config.fingerprint);
      out.set(id,config);
    }
  } catch {throw Error('请核对 '+name+' 的设备映射及相关服务凭据');}
  return out;
}

async function json(response) {
  if(response.status!==200 || response.redirected || !response.body) {
    await response.body?.cancel();
    throw Error();
  }
  const chunks=[];
  let size=0;
  for await(const chunk of response.body){
    size+=chunk.length;
    if(size>256*1024) throw Error();
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString());
}

export function recoveryAccess(pool,access,env=process.env,request=fetch){
  const p=pool;
  if(p.demo) env={};
  const vault=env.BITWARDEN_URL?origin(env.BITWARDEN_URL,'BITWARDEN_URL'):'';
  const lom=createLom(env,request);
  const targets=new Set();
  let ha;
  const power=mapping(env.POWER_TARGETS,'POWER_TARGETS',config=>{
    if(config.provider==='nanomdm') {
      lom.validate(config);
      const key='lom:'+config.dns.toLowerCase();
      if(targets.has(key)) return false;
      targets.add(key);
      return true;
    }
    if(config.provider!=='homeassistant' || !exact(config,['provider','fingerprint','entity']) ||
        typeof config.entity!=='string'|| !/^switch\.[a-z0-9_]{1,96}$/.test(config.entity) ||
        targets.has(config.entity)|| !/^[A-Za-z0-9._-]{32,4096}$/.test(env.HA_TOKEN||'')) return false;
    targets.add(config.entity);
    if(env.NODE_TLS_REJECT_UNAUTHORIZED==='0'||process.env.NODE_TLS_REJECT_UNAUTHORIZED==='0') return false;
    ha=origin(env.HA_URL,'HA_URL');
    return true;
  });
  const names=new Set();
  const aliases=mapping(env.UNLOCK_TARGETS,'UNLOCK_TARGETS',config=>{
    if(!exact(config,['fingerprint','alias'])||!validId(config.alias)||names.has(config.alias.toLowerCase())) return false;
    names.add(config.alias.toLowerCase());
    return true;
  });
  const match=(source,id,fp)=>fp && source.get(id)?.fingerprint===fp?source.get(id):null;
  const device=id=>{
    const row=p.sql('SELECT fingerprint FROM inventory WHERE node=?').get(id);
    check(!p.demo && row?.fingerprint && p.enabled.has(id),'未找到已登记的正式设备',409);
    return row.fingerprint;
  };
  const refs=id=>{
    const row=p.sql('SELECT refs FROM vault_refs WHERE node=?').get(id);
    return row?JSON.parse(row.refs):emptyRefs();
  };
  p.db.exec('CREATE TABLE IF NOT EXISTS power_starts(node TEXT PRIMARY KEY, requested INTEGER, status TEXT, actor TEXT)');
  function decorate(n) {
    if(p.demo||!n.machine||!p.enabled.has(n.id)) return;
    const target=match(power,n.id,n.machine.fingerprint);
    n.startProvider=target?(target.provider==='nanomdm'?'NanoMDM':'Home Assistant'):'';
    n.unlockAlias=match(aliases,n.id,n.machine.fingerprint)?.alias||'';
    if(vault) n.vault=refs(n.id);
  }
  function bind(id,body){
    const fingerprint=device(id),guarded=Object.hasOwn(body,'expected');
    const valid=items=>purposes.every(k=>typeof items[k]==='string' && (!items[k]||uuid.test(items[k])));
    check(vault && exact(body,guarded?[...purposes,'expected']:purposes) && valid(body),
      '需要启用 Bitwarden，只能保存三项 UUID 引用，禁止填写密码或密钥');
    if(guarded){
      const {expected}=body,current=refs(id);
      check(exact(expected,[...purposes,'fingerprint'])&&valid(expected)&&typeof expected.fingerprint==='string'&&
        /^[a-f0-9]{64}$/.test(expected.fingerprint),'请核对设备和原保险库关联');
      check(expected.fingerprint===fingerprint&&purposes.every(k=>expected[k]===current[k]),
        '设备或保险库关联已变化，请刷新并重新核对',409);
    }
    const updated=Object.fromEntries(purposes.map(k=>[k,body[k]]));
    if(purposes.some(k=>body[k])) p.sql('INSERT OR REPLACE INTO vault_refs VALUES(?,?)').run(id,JSON.stringify(updated));
    else p.sql('DELETE FROM vault_refs WHERE node=?').run(id);
    return {ok:true};
  }
  function open(id,body,user) {
    device(id);
    check(vault&&exact(body,['purpose'])&&purposes.includes(body.purpose),'保险库未配置或用途无效');
    const item=refs(id)[body.purpose];
    check(item&&uuid.test(item),'尚未关联此用途的项目',409);
    access.audit(user,'请求保险库链接',id+' / '+body.purpose);
    return {url:vault+'/#/vault?itemId='+item};
  }
  function unlock(id,body){
    const alias=match(aliases,id,device(id))?.alias;
    check(alias && exact(body,['confirm']) && body.confirm===id,'未匹配解锁主机或设备确认有误',409);
    return {alias};
  }

  async function supply(entity,verify) {
    const headers={authorization:'Bearer '+env.HA_TOKEN,'content-type':'application/json'};
    const call=async(path,params={})=>json(await request(ha+'/api/'+path,{
      redirect:'error',signal:AbortSignal.timeout(6000),headers,...params,
    }));
    const state=await call('states/'+entity);
    if(state?.entity_id!==entity || state.state!=='off' ||
        !(Date.parse(state.last_changed)<=p.clock()-30000)) return false;
    // Only request power for an already disconnected outlet. Never toggle or cycle a running device.
    if(!verify()) return false;
    const response=await call('services/switch/turn_on',{method:'POST',body:JSON.stringify({entity_id:entity})});
    if(!Array.isArray(response)) throw Error();
    return true;
  }

  async function start(id,body,user){
    const target=match(power,id,device(id));
    check(target && exact(body,['confirm']) && body.confirm===id,'未绑定电源或设备确认有误',409);
    const available=()=>{
      const node=p.nodes().find(n=>n.id===id);
      return p.enabled.has(id)&&node?.machine?.fingerprint===target.fingerprint&&!node.online&&!node.active&&!node.maintenance;
    };
    p.fleet.checkResume(id,true);
    check(available(),'设备在线、有运行任务或有待核查的运维操作',409);
    const now=p.clock();
    p.transaction(()=>{
      const last=p.sql('SELECT requested FROM power_starts WHERE node=?').get(id);
      check(!last||last.requested<=now-120000,'两分钟内已申请开机，请先检查实际状态',409);
      p.sql("INSERT OR REPLACE INTO power_starts VALUES(?,?,'requested',?)").run(id,now,user.id);
      access.audit(user,'申请远程开机',id+' / '+target.provider);
    });
    if(p.ha){
      await p.ha.commit();
      check(available()&&p.access.identity(user.id)?.role==='admin','节点或账号状态已变化，取消开机',409);
    }
    let status='uncertain', trace='';
    try {
      if(target.provider==='nanomdm'){
        const receipt=await lom.start(target);
        trace=' · '+receipt.commandUUID;
        status='accepted';
      } else status=await supply(target.entity,available)?'accepted':'blocked';
    } catch { /* The external system may have applied a request before a timeout. Never retry. */ }
    p.transaction(()=>{
      p.sql('UPDATE power_starts SET status=? WHERE node=? AND requested=?').run(status,id,now);
      access.audit(user,'远程开机 '+status,id+trace);
    });
    check(status!=='blocked','仅允许给已确认断电至少 30 秒的独立插座送电。请核查插座，切勿对运行中的 Mac 断电',409);
    check(status==='accepted','未确认外部系统受理情况，请先核查电源或 MDM 队列，勿重复提交',502);
    return {ok:true,message:'外部系统已受理，等待设备心跳确认上线'};
  }
  return {vaultEnabled:!!vault,decorate,bind,open,unlock,start};
}
