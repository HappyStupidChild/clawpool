// Shared, closed schema. Never accept CLI paths, arbitrary JSON patches or plaintext keys.
import {cleanClaw,clawApis,validProvider,validModel,validRoute,safeBaseUrl} from './claw-config.mjs';
import {cleanMac,validateMacAction} from './mac-settings.mjs';
import {createPublicKey} from 'node:crypto';
export const object=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
export const only=(v,fields)=>object(v)&&Object.keys(v).every(k=>fields.includes(k));
export const revisionId=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
const list=(a,n,fn)=>Array.isArray(a)&&a.length<=n&&a.every(fn)&&new Set(a).size===a.length;
const count=(v,max)=>Number.isInteger(v)&&v>0&&v<=max;
export const defaultPermissions=()=>({runtime:false,mac:false,providers:[]});
export const safeDestination=url=>typeof url==='string'&&!!url&&safeBaseUrl(url)===url&&
  (url.startsWith('https://')||['localhost','127.0.0.1','[::1]'].includes(new URL(url).hostname));
export const newProvider=id=>typeof id==='string'&&/^clawpool-[a-z0-9][a-z0-9-]{0,39}$/.test(id)&&validProvider(id);
export function validPermissions(p){
  return only(p,['runtime','mac','providers'])&&typeof p.runtime==='boolean'&&typeof p.mac==='boolean'&&
    Array.isArray(p.providers)&&p.providers.length<=64&&new Set(p.providers.map(x=>x?.id)).size===p.providers.length&&
    p.providers.every(x=>only(x,['id','urls','keys'])&&validProvider(x.id)&&typeof x.keys==='boolean'&&
      list(x.urls,8,safeDestination)&&x.urls.length>0&&(!x.keys||x.urls.every(url=>url.startsWith('https://'))));
}
function b64(v,min,max){
  if(typeof v!=='string'||v.length>Math.ceil(max/3)*4)return false;
  const b=Buffer.from(v,'base64');
  return b.length>=min&&b.length<=max&&b.toString('base64')===v;
}
export function validSeal(seal){
  return only(seal,['wrapped','iv','data'])&&b64(seal.wrapped,384,384)&&b64(seal.iv,12,12)&&b64(seal.data,24,2064);
}
function validPublic(der){
  try{
    if(!b64(der,380,500))return false;
    const key=createPublicKey({key:Buffer.from(der,'base64'),format:'der',type:'spki'});
    return key.asymmetricKeyType==='rsa'&&key.asymmetricKeyDetails.modulusLength===3072&&
      key.asymmetricKeyDetails.publicExponent===65537n&&key.export({type:'spki',format:'der'}).toString('base64')===der;
  }catch{return false}
}
export const labels={
  readonly:'本机未开启受限管理',policy:'请在执行机控制台授权配置范围',
  invalid:'本机配置授权文件不可用，请检查权限',unsupported:'配置格式或引用需要在本机核对，当前仅供查看',
  locked:'OpenClaw 配置为只读',unavailable:'无法确认主配置，请核对本机配置路径和权限',
  partial:'部分字段无法完整识别，请在本机核对配置'
};
export function cleanReport(r,managed){
  if(!object(r)||r.protocol!==1||!revisionId(r.revision)||!Number.isSafeInteger(r.checkedAt)||r.checkedAt<=0)return;
  const claw=cleanClaw(r.claw)??null,mac=cleanMac(r.mac)??null;
  const permissions=managed&&validPermissions(r.permissions)?r.permissions:defaultPermissions();
  const models=list(r.models,256,validRoute)?r.models:[];
  const publicKey=managed&&permissions.providers.some(p=>p.keys)&&validPublic(r.publicKey)?r.publicKey:'';
  const reason=managed?Object.values(labels).find(s=>s===r.reason)||'':labels.readonly;
  return {protocol:1,revision:r.revision,checkedAt:r.checkedAt,claw,mac,permissions,models,publicKey,
    writable:!!(managed&&r.writable===true&&claw&&!claw.truncated),reason};
}
export function validChange(c){
  if(c?.type==='mac')return only(c,['type','action'])&&validateMacAction(c.action);
  if(c?.type==='runtime'){
    return only(c,['type','maxConcurrent','subagentConcurrency','timeoutSeconds','model','fallbacks','imageModel'])&&
      Object.keys(c).length>1&&['maxConcurrent','subagentConcurrency'].every(k=>!(k in c)||count(c[k],64))&&
      (!('timeoutSeconds'in c)||count(c.timeoutSeconds,86400))&&
      ['model','imageModel'].every(k=>!(k in c)||validRoute(c[k]))&&(!('fallbacks'in c)||list(c.fallbacks,10,validRoute));
  }
  if(c?.type!=='provider'||!only(c,['type','id','baseUrl','api','model','keyAction'])||
     !validProvider(c.id)||!['keep','rotate','clear'].includes(c.keyAction)||
     ('baseUrl'in c&&!safeDestination(c.baseUrl))||('api'in c&&!clawApis.includes(c.api)))return false;
  if(!('model'in c))return !!(c.baseUrl||c.api||c.keyAction!=='keep');
  const m=c.model;
  return only(m,['id','contextWindow','contextTokens','maxTokens','reasoning'])&&validModel(m.id)&&
    ['maxTokens','contextTokens','contextWindow'].every(k=>!(k in m)||count(m[k],10_000_000))&&
    (!('reasoning'in m)||typeof m.reasoning==='boolean');
}
// Return a fixed public reason, never reflect untrusted input.
export function changeIssue(r,c,seal){
  if(!r||!validChange(c))return '目标不支持或配置参数超出范围';
  if(c.keyAction==='rotate'?!validSeal(seal)||!r.publicKey:seal!==undefined)return '密钥封装不可用，请在受信任的管理页面重新提交';
  if(c.type==='mac')return r.permissions.mac&&r.mac?.canKeepAwake?'':'本机未允许临时防休眠';
  if(!r.writable||!r.claw||r.claw.truncated)return '本机配置暂不可写';
  if(c.type==='runtime'){
    if(!r.permissions.runtime)return '本机未授权运行参数';
    if(![c.model,c.imageModel,...c.fallbacks??[]].filter(Boolean).every(m=>r.models.includes(m)))
      return '模型不在本机 WORKER_MODELS 允许名单中';
    if((c.fallbacks??r.claw.defaults.fallbacks).includes(c.model??r.claw.defaults.model))return '主模型与备用模型重复';
    return '';
  }
  const p=r.claw.providers.find(p=>p.id===c.id),permission=r.permissions.providers.find(p=>p.id===c.id);
  if(!p&&newProvider(c.id)&&permission?.keys&&c.model&&c.api&&c.baseUrl&&c.keyAction==='rotate'&&
    permission.urls.includes(c.baseUrl)&&r.models.includes(c.id+'/'+c.model.id)){
    if(c.model.contextWindow&&(c.model.maxTokens>c.model.contextWindow||c.model.contextTokens>c.model.contextWindow))
      return '模型令牌限制不能超过上下文窗口';
    return '';
  }
  if(!p?.editable||!permission)return '该服务商不可编辑或本机未授权';
  if(p.profile&&c.baseUrl&&c.baseUrl!==p.baseUrl)return '存在独立认证档案，请使用新授权的专用服务商地址';
  const url=c.baseUrl||p.baseUrl;
  if(!permission.urls.includes(url))return '目标请求地址未在本机授权';
  if(url!==p.baseUrl&&c.keyAction!=='rotate')return '修改请求地址必须同时提供该地址的新密钥';
  if(c.keyAction!=='keep'&&(!permission.keys||p.auth==='none'||!url.startsWith('https://')))return '本机未授权该地址的密钥管理';
  if(c.keyAction==='clear'&&p.keySource==='none')return '当前没有配置可清除的密钥';
  if(c.model){
    const item=p.models.find(m=>m.id===c.model.id);
    if(!item&&!r.models.includes(c.id+'/'+c.model.id))return '新增模型必须先在本机授权完整模型 ID';
    const m={...item,...c.model};
    if(m.contextWindow&&(m.maxTokens>m.contextWindow||m.contextTokens>m.contextWindow))return '模型令牌限制不能超过上下文窗口';
  }
  return '';
}
