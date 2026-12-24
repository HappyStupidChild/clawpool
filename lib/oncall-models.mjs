import {createCipheriv,createDecipheriv,hkdfSync,randomBytes,randomUUID} from 'node:crypto';
import {only} from './device-settings.mjs';
import {check} from './pool.mjs';
import {analyze,gatewayAlias,listModels,normalizeBase,providerKind,providers,modelId} from './oncall-bridge.mjs';

const purpose='clawpool/oncall/model/v1';
function seal(key,config){
  const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,iv);
  const body=Buffer.concat([cipher.update(JSON.stringify(config),'utf8'),cipher.final()]);
  return Buffer.concat([iv,cipher.getAuthTag(),body]);
}
function open(key,bytes){
  const decipher=createDecipheriv('aes-256-gcm',key,bytes.subarray(0,12));
  decipher.setAuthTag(bytes.subarray(12,28));
  return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)),decipher.final()]).toString());
}
const trial={question:'这是连接检查。仅返回含 answer 的中文 JSON，内容为连接正常，不要调用工具。'};
const errorText=e=>e.diagnostic||'模型请求失败，请检查服务配置';
const validModes=['list','test','apply','verify','remove','inherit'];
export class DutyModels {
  #key; #config; #legacy; #blocked;
  matchesKey(s){return !!s&&this.#config?.secret===s;}
  constructor(duty,{key,legacy,blocked}){
    this.duty=duty;this.p=duty.p;this.#legacy=legacy;
    this.#blocked=blocked;
    this.#key=typeof key==='string'&&/^[0-9a-f]{64}$/i.test(key)?hkdfSync('sha256',Buffer.from(key,'hex'),'',purpose,32):null;
    this.p.db.exec('CREATE TABLE IF NOT EXISTS duty_model(id INTEGER PRIMARY KEY CHECK(id=1),revision TEXT,config BLOB,actor TEXT,updated INTEGER)');
    this.load();
  }
  load(){
    const row=this.p.sql('SELECT * FROM duty_model WHERE id=1').get();
    this.source=row?row.config?'web':'disabled':this.#legacy?'env':'none';
    this.revision=row?.revision||'initial';
    this.updated=row?.updated;this.actor=row?.actor;
    this.health={calls:0,failures:0,fallbacks:0,tokens:0,metered:0};
    this.cooldown=0;
    try{this.#config=row?row.config?open(this.#key,row.config):null:this.#legacy;}
    catch{this.#config=null;this.source='locked';}
    this.duty.gateway=this.#config?(input,options)=>this.run(input,options):null;
  }
  status(){
    const c=this.#config;
    return {source:this.source,revision:this.revision,updated:this.updated,actor:this.actor,
      hasEnvironment:!!this.#legacy,canStore:!!this.#key,testing:!!this.testing,providers,
      current:c?{kind:providerKind(c.kind),base:c.base,model:c.model,backup:c.backup,timeout:c.timeout,hasKey:!!c.secret}:null,
      health:{...this.health},cooldown:this.cooldown};
  }
  read(raw,list=false){
    check(only(raw,['kind','base','model','backup','timeout','secret','keep']),'请检查模型配置字段');
    const {kind,timeout,keep=false,secret='',model='',backup=''}=raw;
    const base=normalizeBase(kind,raw.base);
    check(typeof keep==='boolean'&&typeof secret==='string'&&!(keep&&secret),'请核对凭据选项');
    check(Number.isInteger(timeout)&&timeout>=5&&timeout<=60,'响应超时应在 5 至 60 秒之间');
    if(!list){
      check(modelId(model)&&(!backup||modelId(backup))&&typeof backup==='string'&&model!==backup,'请检查主模型和备用模型 ID，二者应不同');
      if(kind==='openclaw')check(model===providers.openclaw.model&&!backup,'仅允许专用 ops-observer 实例，模型在该实例中配置');
    }
    if(kind!=='openclaw')check(!gatewayAlias(model)&&!gatewayAlias(backup),'请通过独立 OpenClaw Gateway 接入值班智能体');
    const old=this.#config;
    if(keep)check(this.source==='web'&&old?.secret&&(old.kind===kind||providerKind(old.kind)===kind)&&old.base===base,'更换服务或地址必须重新填写专用凭据');
    const value=keep?old.secret:secret;
    if(kind==='ollama')check(!value,'本地 Ollama 无需密钥');
    else check((kind==='openclaw'?/^[a-zA-Z0-9_-]{32,256}$/:/^[\x21-\x7e]{8,1024}$/).test(value)&&
      !this.#blocked(value)&&![base,model,backup].some(x=>typeof x==='string'&&x.includes(value)),'请填写独立的模型凭据，不能使用平台令牌');
    return {kind,base,secret:value,model,backup,timeout};
  }
  async run(input,{questionOnly=false,stream,file,persona,valid=()=>true}={}){
    // A one-off manual request never carries the scheduler's context, including on fallback.
    if(questionOnly)input={question:input.question};
    const c=this.#config,h=this.health,start=Date.now(),revision=this.duty.config().revision;
    const allowed=()=>valid()&&!stream?.controller.signal.aborted&&this.#config===c&&this.duty.config().revision===revision&&(questionOnly||this.duty.config().policy.share&&this.duty.config().policy.enabled);
    const fallback=c.backup&&this.cooldown>this.p.clock();
    if(!fallback&&this.cooldown>this.p.clock())throw Error('模型冷却中');
    let model=fallback?c.backup:c.model;
    const call=async()=>{
      h.calls++;h.model=model;
      try{
        const result=await analyze(c,model,input,()=>check(allowed(),'值班策略已变化',409),{stream,file,persona});
        if(result.tokens!==null){h.tokens+=result.tokens;h.metered++;}
        h.success=this.p.clock();h.error=null;
        return result;
      }catch(e){
        if(stream?.controller.signal.aborted)throw e;
        h.failures++;h.error=errorText(e);h.failed=this.p.clock();
        if(this.#config===c&&model===c.model&&e.retry)this.cooldown=this.p.clock()+60000;
        throw e;
      }
    };
    try{
      if(fallback)h.fallbacks++;
      try{return await call();}
      catch(e){
        if(!e.retry||!c.backup||fallback||!allowed())throw e;
        if(this.p.ha)await this.p.ha.commit();
        if(!allowed())throw e;
        model=c.backup;h.fallbacks++;
        return await call();
      }
    }finally{h.at=this.p.clock();h.ms=Date.now()-start;}
  }
  async manage(user,d,authenticate){
    const {action,revision,policyRevision,config}=d;
    check(only(d,['action','revision','policyRevision','config','confirmed'])&&validModes.includes(action),'模型管理参数无效');
    const guard=()=>{
      const current=authenticate();
      check(current?.id===user.id&&current.role==='admin','登录已失效',403);
      check(revision===this.revision&&policyRevision===this.duty.config().revision,'配置或策略变化，请刷新后重新核对',409);
      this.p.ensureIntake();
    };
    const p=this.p,changing=['apply','remove','inherit'].includes(action);
    guard();
    if(changing)check(d.confirmed===true,'请确认变更并关闭上下文共享与自动研判');
    if(action==='inherit')check(this.#legacy,'没有环境变量配置');
    if(action==='apply')check(this.#key,'请为调度端配置 SNAPSHOT_KEY 后再保存',409);
    const c=action==='verify'?this.#config:action==='inherit'?this.#legacy:action==='remove'?null:this.read(config,action==='list');
    const audit=(ok,note)=>{
      const summary=({test:'测试模型',verify:'核验当前模型',list:'读取模型目录',apply:'保存模型',remove:'移除模型',inherit:'恢复环境配置'})[action]+' · '+(ok?'成功':'失败')+' · '+note;
      p.access.audit(user,'oncall/model',summary);
      if(action!=='list')this.duty.record(user.id,summary);
    };
    let result={},ms=0;
    if(action!=='remove'){
      check(c,'未设置可用模型',409);
      check(!this.testing,'另一项模型检查正在进行中',409);
      this.testing=true;
      const started=Date.now();
      try{
        if(p.ha)await p.ha.commit();
        guard();
        try{
          if(action==='list')result.models=await listModels(c);
          else for(const id of [c.model,c.backup].filter(Boolean)){
            guard();
            try{await analyze(c,id,trial,guard);}
            catch(e){throw Object.assign(Error('test'),{diagnostic:(id===c.model?'主模型':'备用模型')+' · '+errorText(e)});}
          }
        }catch(e){
          guard();
          const reason=errorText(e);
          if(action==='verify')Object.assign(this.health,{test:p.clock(),testError:reason});
          p.transaction(()=>audit(false,reason));
          check(false,reason,502);
        }
        guard();ms=Date.now()-started;
      }finally{this.testing=false;}
    }
    const note=action==='list'?'发现 '+result.models.length+' 个可选模型':(c?'模型检查通过 · '+ms+' ms':'已停止使用值班模型')+
      (changing?'。已关闭上下文共享与自动研判，保留设备权限和本地巡检。':'');
    p.transaction(()=>{
      if(changing){
        if(action==='inherit')p.sql('DELETE FROM duty_model').run();
        else p.sql('INSERT OR REPLACE INTO duty_model VALUES(1,?,?,?,?)')
          .run(randomUUID(),c?seal(this.#key,c):null,user.id,p.clock());
        const current=this.duty.config();
        const policy={...current.policy,share:false,digest:false};
        p.sql('INSERT OR REPLACE INTO duty_policy VALUES(1,?,?,?,?,?)')
          .run(randomUUID(),current.owner||user.id,JSON.stringify(policy),current.checked,null);
        p.sql('DELETE FROM duty_plans WHERE result IS NULL').run();
      }
      audit(true,note);
    });
    if(changing)this.load();
    if(action==='verify'||changing&&c){
      Object.assign(this.health,{test:p.clock(),testError:null,error:null,testMs:ms});
      this.cooldown=0;
    }
    return {...result,note,ms};
  }
}
