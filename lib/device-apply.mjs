// Worker-side reader and closed-schema editor. Secret material never travels
// in argv, command receipts, backups made by the controller, or the inventory.
import {generateKeyPair,constants,privateDecrypt,createDecipheriv,createHmac,randomBytes,randomUUID} from 'node:crypto';
import {promisify,isDeepStrictEqual} from 'node:util';
import {mkdtempSync,rmSync,renameSync,unlinkSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {inspectClaw} from './claw-config.mjs';
import {applyMacAction,inspectMac} from './mac-settings.mjs';
import {loadPolicy,providerInventory,profileNames,directConfig,allowedModels} from './device-policy.mjs';
import {changeIssue,defaultPermissions,labels,only,object} from './device-settings.mjs';

export class ConfigRefusal extends Error {}
const guard=(ok,reason)=>{if(!ok)throw new ConfigRefusal(reason);};
const keyPair=promisify(generateKeyPair);
const decoder=new TextDecoder('utf-8',{fatal:true});
function decrypt(seal,key,node,revision,change){
  const label=Buffer.from(JSON.stringify(['clawpool-key-v1',node,revision,change.id,change.baseUrl||'',change.api||'']));
  let aes,first,last,plain;
  try{
    aes=privateDecrypt({key,oaepHash:'sha256',oaepLabel:label,padding:constants.RSA_PKCS1_OAEP_PADDING},Buffer.from(seal.wrapped,'base64'));
    const box=Buffer.from(seal.data,'base64');
    const cipher=createDecipheriv('aes-256-gcm',aes,Buffer.from(seal.iv,'base64'));
    cipher.setAAD(label);
    cipher.setAuthTag(box.subarray(-16));
    first=cipher.update(box.subarray(0,-16));
    last=cipher.final();
    plain=Buffer.concat([first,last]);
    const value=decoder.decode(plain);
    if(plain.length<8||plain.length>2048||/[\s\p{Cc}\p{Cf}]/u.test(value)||value.includes('\u0024{'))throw Error();
    return value;
  }catch{throw new ConfigRefusal('新密钥校验未通过，请刷新设备配置并重新输入');}
  finally{for(const b of [aes,first,last,plain])b?.fill(0);}
}
function buildPatch(raw,c,ref,source){
  if(c.type==='runtime'){
    const defaults={},current=raw.agents?.defaults??{};
    for(const k of ['maxConcurrent','timeoutSeconds'])if(k in c)defaults[k]=c[k];
    if(c.subagentConcurrency)defaults.subagents={maxConcurrent:c.subagentConcurrency};
    if(c.model||c.fallbacks){
      const primary=c.model||(typeof current.model==='string'?current.model:current.model?.primary);
      guard(primary,'请先指定主模型');
      defaults.model={primary,...(c.fallbacks?{fallbacks:c.fallbacks}:{})};
    }
    if(c.imageModel)defaults.imageModel={primary:c.imageModel};
    return {agents:{defaults}};
  }
  const old=raw.models?.providers?.[c.id],item={};
  if(c.baseUrl)item.baseUrl=c.baseUrl;
  if(c.api)item.api=c.api;
  // If each model pins the same protocol as its provider, keep those pins in
  // sync. Providers with genuine per-model overrides are not editable.
  if(c.api&&old?.models?.some(m=>m.api)){
    item.models=old.models.map(m=>m.api?{...m,api:c.api}:m);
  }
  if(c.keyAction==='clear')item.apiKey=null;
  if(ref)item.apiKey=ref;
  if(c.model){
    item.models??=[...old?.models??[]];
    const at=item.models.findIndex(m=>m.id===c.model.id);
    if(at===-1)item.models.push({name:c.model.id,...c.model});
    else item.models[at]={...item.models[at],...c.model};
  }
  return {models:{providers:{[c.id]:item}},...(ref?{secrets:{providers:{[ref.provider]:source}}}:{})};
}
function confirms(actual,patch){
  if(patch===null)return actual===undefined;
  if(Array.isArray(patch))return Array.isArray(actual)&&actual.length===patch.length&&patch.every((m,i)=>confirms(actual[i],m));
  if(object(patch))return object(actual)&&Object.entries(patch).every(([k,v])=>confirms(actual[k],v));
  return isDeepStrictEqual(actual,patch);
}
export function deviceEditor({id,directory,env,configFile,save,readLocal,writePrivate,privateDir,cli,json,clock=Date.now}){
  const ops=join(directory,'ops'),managed=env.WORKER_MANAGED==='1',models=allowedModels(env);
  const revisionKey=randomBytes(32);
  let keys;
  const macOptions=permissions=>({id,env,allowed:permissions.mac,directory});
  const revision=(current,permissions,publicKey,profiles,awakeUntil)=>createHmac('sha256',revisionKey)
    .update(JSON.stringify([id,current?.path,permissions,publicKey,profiles&&[...profiles].sort(),models,awakeUntil]))
    .update(current?.bytes??'').digest('hex');

  async function describe(status){
    let permissions=defaultPermissions(),reason='',current,publicKey='',claw,raw;
    if(!managed)reason=labels.readonly;
    else try{permissions=loadPolicy(ops,id);}catch{reason=labels.invalid;}
    const host=inspectMac(macOptions(permissions)).catch(()=>null);
    const profiles=profileNames(status);
    try{
      current=await configFile();
      raw=directConfig(current.bytes);
      if(raw)claw=providerInventory(raw,status);
      else{
        // OpenClaw can parse JSON5 and includes. Never flatten them for writing.
        const read=async path=>{try{return await json('config','get',path)}catch{return undefined}};
        const [models,defaults,gateway,tools]=await Promise.all(['models','agents.defaults','gateway','tools'].map(read));
        if(models||defaults||gateway)claw=inspectClaw({models,agents:{defaults},gateway,tools});
        reason=labels.unsupported;
      }
    }catch{reason=labels.unavailable;}
    if(claw?.truncated)reason=labels.partial;
    if(env.OPENCLAW_CONFIG_READONLY==='1'||env.OPENCLAW_NIX_MODE==='1')reason=labels.locked;
    if(managed&&permissions.providers.some(p=>p.keys)){
      keys??=await keyPair('rsa',{modulusLength:3072});
      publicKey=keys.publicKey.export({type:'spki',format:'der'}).toString('base64');
    }
    const writable=managed&&!reason&&!!raw&&(permissions.runtime||permissions.providers.length>0);
    if(!reason&&!writable&&!permissions.mac)reason=labels.policy;
    const mac=await host;
    // Never offer a new provider when a conflicting account, a case alias or an
    // unavailable auth inventory could select independent credentials.
    const actual={...permissions,providers:permissions.providers.filter(p=>{
      if(claw?.providers.some(v=>v.id===p.id))return true;
      if(!profiles||profiles.has(p.id.toLowerCase()))return false;
      return !Object.keys(raw?.models?.providers||{}).some(v=>v.toLowerCase()===p.id.toLowerCase())&&
        !Object.values(raw?.auth?.profiles||{}).some(a=>a?.provider?.toLowerCase?.()===p.id.toLowerCase());
    })};
    return {protocol:1,revision:revision(current,permissions,publicKey,profiles,mac?.awakeUntil),checkedAt:clock(),
      claw:claw??null,mac:mac??null,writable,reason,publicKey,permissions:actual,models};
  }

  async function apply(args,status,checkCurrent){
    guard(managed&&only(args,['revision','change','seal']),'请在本机启用受限管理');
    const report=await describe(status);
    guard(report.revision===args.revision,'本机配置或授权已经变化，未应用');
    const {change:c,seal}=args;
    const issue=changeIssue(report,c,seal);
    guard(!issue,issue);
    checkCurrent();
    const confirmLocal=()=>{
      checkCurrent();
      const grants=loadPolicy(ops,id);
      guard(isDeepStrictEqual(grants,permissions),'本机授权已更改，未继续应用');
    };
    const permissions=loadPolicy(ops,id);
    if(c.type==='mac'){
      guard(permissions.mac,'本机已关闭临时防休眠');
      try{return await applyMacAction(c.action,confirmLocal,macOptions(permissions));}
      catch{throw new ConfigRefusal('未能确认本机防休眠状态，请核对登录会话和设备授权');}
    }
    const current=await configFile();
    const raw=directConfig(current.bytes);
    guard(raw&&revision(current,permissions,report.publicKey,profileNames(status),report.mac?.awakeUntil)===args.revision,
      '主配置已变更，未继续应用');
    const dir=dirname(current.path);
    const staging=mkdtempSync(join(dir,'.clawpool-check-')),file=join(staging,'openclaw.json');
    let credential,committed=false;
    const currentUnchanged=()=>{
      confirmLocal();
      guard(readLocal(current.path).equals(current.bytes),'主配置已由其他进程修改，请重新读取');
    };
    try{
      let ref,source;
      if(c.keyAction==='rotate'){
        const provider='clawpool-'+randomUUID().replaceAll('-','');
        guard(!Object.hasOwn(raw.secrets?.providers??{},provider),'文件凭据引用冲突');
        const path=join(privateDir(dir,'.clawpool-model-keys'),provider+'.json');
        const value=decrypt(seal,keys.privateKey,id,args.revision,c);
        currentUnchanged();
        writePrivate(path,JSON.stringify({value})+'\n');
        credential=path;
        ref={source:'file',provider,id:'/value'};
        source={source:'file',mode:'json',path};
      }
      const patch=buildPatch(raw,c,ref,source);
      guard(!confirms(raw,patch),'本机已经是该配置，未重复写入');
      writePrivate(file,current.bytes);
      const input=JSON.stringify(patch);
      try{
        const dry=JSON.parse(await cli(['config','patch','--stdin','--dry-run','--json'],30000,file,input));
        guard(dry?.ok&&dry.checks?.schema===true&&(!ref||dry.checks?.resolvabilityComplete===true),'配置或凭据引用检查未通过');
        currentUnchanged();
        await cli(['config','patch','--stdin'],30000,file,input);
        const validated=JSON.parse(await cli(['config','validate','--json'],30000,file));
        const staged=directConfig(readLocal(file,true));
        guard(validated?.valid===true&&staged&&confirms(staged,patch)&&
          (!ref||isDeepStrictEqual(staged.models.providers[c.id].apiKey,ref)),'候选配置回读未通过');
      }catch(e){
        if(e instanceof ConfigRefusal)throw e;
        throw new ConfigRefusal('OpenClaw 未通过候选配置校验，请核对 CLI 版本、模型与凭据引用');
      }
      currentUnchanged();
      const saved=save(current);
      currentUnchanged();
      renameSync(file,current.path);
      committed=true;
      const actual=directConfig(readLocal(current.path));
      guard(actual&&confirms(actual,patch),'主配置已写入但回读不符，请检查本机备份');
      const profile=c.type==='provider'&&report.claw.providers.some(p=>p.id===c.id&&p.profile);
      return '主配置已验证并回读，变更前备份 '+saved+'。'+(profile?'独立认证档案可能优先。':'')+
        '请核对 Gateway 重载与实际调用。';
    }finally{
      if(!committed&&credential)try{unlinkSync(credential)}catch{}
      rmSync(staging,{recursive:true,force:true});
    }
  }
  return {describe,apply};
}
