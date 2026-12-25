import {randomUUID,randomBytes,hkdfSync,createHash,createCipheriv,createDecipheriv,publicEncrypt,createPublicKey} from 'node:crypto';
import {check,validId} from './pool.mjs';
import {validModel,validProvider,validRoute} from './claw-config.mjs';
import {only,safeDestination,changeIssue} from './device-settings.mjs';
import {readConfiguration,reportFor,submitConfiguration} from './device-config.mjs';
import {query,listModels,gatewayAlias} from './oncall-bridge.mjs';
import {ModelLimits} from './model-limits.mjs';
import {managementIssue} from './managed-operations.mjs';
import {safeText} from './oncall-actions.mjs';

const hash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const binding=n=>hash([n.id,n.machine.fingerprint,n.department]);
const bindingFields=c=>Buffer.from(JSON.stringify(['clawpool/model-center/v1',c.id,c.base,c.provider,c.revision]));
const groups=Object.freeze({general:'通用',code:'编程',vision:'视觉',analysis:'分析推理',economy:'低成本'});
const unique=(a,max)=>Array.isArray(a)&&a.length<=max&&new Set(a).size===a.length;
const roster=p=>p.nodes({readOnly:true}).filter(n=>!n.mock&&n.machine?.fingerprint&&!n.setupPending&&p.enabled.has(n.id));
const grant=(c,n)=>c.devices.some(x=>x.id===n.id&&x.identity===binding(n));
const tag=model=>validModel(model)&&!gatewayAlias(model);
const meta=r=>({id:r.id,revision:r.revision,...JSON.parse(r.config),hasKey:!!r.box,at:r.at,actor:r.actor,
  health:r.health?JSON.parse(r.health):null});
function compatible(provider,c,model){
  const m=provider?.models.find(m=>m.id===model);
  return provider?.baseUrl===c.base&&m&&!m.redacted&&(!m.baseUrl||m.baseUrl===c.base)&&
    (!m.api||m.api==='openai-completions')&&(!provider.api||provider.api==='openai-completions');
}
const privateKeyError='调度端缺少有效的存储密钥，无法使用模型凭据';
function seal(key,c,value){
  const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,iv);
  cipher.setAAD(bindingFields(c));
  const buf=Buffer.concat([cipher.update(value),cipher.final()]);
  return Buffer.concat([iv,cipher.getAuthTag(),buf]);
}
function open(key,c,box){
  if(!box)return '';
  check(key,privateKeyError,409);
  try{
    const cipher=createDecipheriv('aes-256-gcm',key,box.subarray(0,12));
    cipher.setAAD(bindingFields(c));cipher.setAuthTag(box.subarray(12,28));
    return Buffer.concat([cipher.update(box.subarray(28)),cipher.final()]).toString();
  }catch{check(false,'无法打开渠道密钥，请重新填写并核对存储密钥',409);}
}
// Interoperable with device-apply. One recipient, revision and destination per envelope.
function wrap(node,report,change,value){
  const aes=randomBytes(32),iv=randomBytes(12);
  const label=Buffer.from(JSON.stringify(['clawpool-key-v1',node,report.revision,change.id,change.baseUrl,change.api]));
  try{
    const key=createPublicKey({key:Buffer.from(report.publicKey,'base64'),format:'der',type:'spki'});
    const wrapped=publicEncrypt({key,oaepHash:'sha256',oaepLabel:label},aes);
    const cipher=createCipheriv('aes-256-gcm',aes,iv);cipher.setAAD(label);
    const data=Buffer.concat([cipher.update(value),cipher.final(),cipher.getAuthTag()]);
    return {iv:iv.toString('base64'),wrapped:wrapped.toString('base64'),data:data.toString('base64')};
  }finally{aes.fill(0);}
}
function routeGroup(question){
  if(/图片|图像|看图|识图|视觉|截图|ocr|image/i.test(question))return 'vision';
  if(/代码|程序|脚本|调试|编程|单元测试|debug|python|javascript|typescript/i.test(question))return 'code';
  if(/分析|推理|比较|评估|论证|策略|预测|研究/.test(question))return 'analysis';
  if(/改写|翻译|摘要|润色|分类|总结|提取/.test(question))return 'economy';
  return 'general';
}
export class ModelCenter{
  #key;#blocked;#testing=new Set();
  constructor(p,{key,blocked}){
    this.p=p;this.#blocked=blocked;
    if(typeof key==='string'&&/^[a-f0-9]{64}$/i.test(key))this.#key=hkdfSync('sha256',Buffer.from(key,'hex'),'','clawpool/business-models/v1',32);
    p.db.exec(`CREATE TABLE IF NOT EXISTS model_channels(id TEXT PRIMARY KEY,revision TEXT,config TEXT,box BLOB,health TEXT,actor TEXT,at INTEGER);
      CREATE TABLE IF NOT EXISTS model_routes(id TEXT PRIMARY KEY,revision TEXT,chain TEXT,actor TEXT,at INTEGER);
      CREATE TABLE IF NOT EXISTS model_receipts(actor TEXT,request TEXT,fingerprint TEXT,result TEXT,PRIMARY KEY(actor,request));`);
    p.modelCenter=this;
    this.limits=new ModelLimits(p);
  }
  matchesKey(s){
    if(!s||!this.#key)return false;
    return this.p.sql('SELECT * FROM model_channels WHERE box IS NOT NULL').all().some(r=>{
      try{return open(this.#key,meta(r),r.box)===s;}catch{return false;}
    });
  }
  channels(){
    return this.p.sql('SELECT id,revision,config,box IS NOT NULL box,health,actor,at FROM model_channels ORDER BY at DESC,id').all().map(meta);
  }
  routes(){
    return this.p.sql('SELECT * FROM model_routes ORDER BY id').all().map(r=>({...r,chain:JSON.parse(r.chain)}));
  }
  row(d){
    const r=validId(d.id)&&this.p.sql('SELECT * FROM model_channels WHERE id=?').get(d.id);
    check(r&&r.revision===d.revision,'渠道已变更或已移除，请刷新',409);
    return r;
  }
  view(){
    const p=this.p,now=p.clock();
    const usage=p.sql(`SELECT u.provider,u.model,count(*) calls,count(u.tokens) metered,sum(u.tokens) tokens,sum(l.costUsd) usd,
        count(l.costUsd) priced,avg(CASE WHEN a.endedAt>=a.startedAt THEN a.endedAt-a.startedAt END) ms,sum(u.ok) successes
      FROM usage_runs u LEFT JOIN ledger_entries l USING(jobId,attempt) LEFT JOIN job_attempts a USING(jobId,attempt)
      WHERE u.recordedAt>=? GROUP BY u.provider,u.model ORDER BY calls DESC LIMIT 500`).all(now-30*86400000);
    usage.push(...p.sql(`SELECT provider||' · 画布直连' provider,model,count(*) calls,count(tokens) metered,sum(tokens) tokens,
      sum(usd) usd,count(usd) priced,avg(ended-started) ms,coalesce(sum(ok),0) successes FROM studio_calls
      WHERE started>=? GROUP BY provider,model ORDER BY calls DESC LIMIT 500`).all(now-30*86400000));
    const nodes=roster(p).map(n=>({id:n.id,identity:binding(n),name:n.name,online:n.online,managed:n.machine.managed,model:n.machine.model,
      agents:n.machine.agents.map(a=>({id:a.id,name:a.name,model:a.model||n.machine.model}))}));
    return {groups,channels:this.channels(),routes:this.routes(),keyAvailable:!!this.#key,nodes,usage};
  }
  save(u,d){
    check(only(d,['id','revision','label','base','provider','models','devices','secret','keep','enabled']),'请核对渠道参数');
    const {label,base,provider,models,devices,enabled}=d,p=this.p;
    check(safeText(label,60)&&label===label.trim()&&validProvider(provider)&&!gatewayAlias(provider),'请使用有效的渠道名称与服务商标识');
    check(safeDestination(base)&&!base.endsWith('/')&&!/\/(?:models|chat\/completions)$/i.test(base)&&
      !['18789','4310','9443'].includes(new URL(base).port),'请填写完整 API 基址，不带尾部斜杠、模型路径或令牌');
    check((d.keep===undefined||typeof d.keep==='boolean')&&(d.secret===undefined||typeof d.secret==='string'),'密钥字段错误');
    check(typeof enabled==='boolean'&&unique(models,128)&&models.every(m=>tag(m)&&validRoute(provider+'/'+m)),'模型列表不合法或有重复项');
    check(Array.isArray(devices)&&unique(devices.map(x=>x?.id),500),'请选择不重复的授权设备');
    const nodes=roster(p);
    for(const x of devices)check(only(x,['id','identity'])&&nodes.some(n=>x.id===n.id&&x.identity===binding(n)),'设备身份或部门已变更，请重新选择',409);
    const old=d.id!==undefined?this.row(d):null,prior=old&&meta(old);
    check(old||this.channels().length<200,'渠道数量已达 200 个');
    let secret=d.secret??'';
    if(d.keep){
      check(d.keep===true&&prior?.hasKey&&prior.base===base&&prior.provider===provider&&!secret,'更换地址或服务商时请重新填写密钥');
      secret=open(this.#key,prior,old.box);
    }
    check(typeof secret==='string'&&(!secret||base.startsWith('https://')&&/^[\x21-\x7e]{8,1024}$/.test(secret)&&
      !secret.includes('\u0024{')&&!this.#blocked(secret)&&![label,base,provider,...models].some(x=>x.includes(secret))),'仅 HTTPS 可保存独立业务密钥，不能使用平台凭据');
    check(!secret||this.#key,privateKeyError,409);
    const id=prior?.id||randomUUID(),revision=randomUUID(),config={label,provider,base,models,devices,enabled};
    const changed=prior&&(prior.provider!==provider||prior.base!==base||!d.keep&&prior.hasKey);
    if(prior){
      const inUse=this.routes().some(r=>r.chain.some(a=>a.channel===id&&(changed&&prior.provider!==provider||!models.includes(a.model))));
      check(!inUse,'当前路由仍在使用该服务商或模型，请先调整路由',409);
    }
    const box=secret?seal(this.#key,{id,revision,base,provider},secret):null;
    p.sql('INSERT OR REPLACE INTO model_channels VALUES(?,?,?,?,NULL,?,?)').run(id,revision,JSON.stringify(config),box,u.id,p.clock());
    p.access.audit(u,'models/save',id+(box&&!d.keep?' · 已写入密钥':''));
    return {id,revision};
  }
  route(u,d){
    const {id,chain,revision}=d,p=this.p;
    check(only(d,['id','chain','revision'])&&typeof id==='string'&&Object.hasOwn(groups,id)&&Array.isArray(chain)&&chain.length<=11,'请核对路由与备用顺序');
    const old=this.routes().find(r=>r.id===id);
    check((old?.revision??'initial')===revision,'路由已变化，请刷新',409);
    const channels=this.channels(),seen=new Set();
    for(const a of chain){
      const c=channels.find(x=>x.id===a?.channel);
      check(only(a,['channel','model'])&&c?.enabled&&c.models.includes(a.model),'路由必须使用已启用渠道内的模型');
      const route=c.provider+'/'+a.model;
      check(!seen.has(route),'主备模型路径不可重复，同一服务商的不同地址请使用不同 ID');
      seen.add(route);
    }
    p.sql('INSERT OR REPLACE INTO model_routes VALUES(?,?,?,?,?)').run(id,randomUUID(),JSON.stringify(chain),u.id,p.clock());
    p.access.audit(u,'models/route',id);
    return {ok:true};
  }
  // Resolve only among permitted, installed aliases. No base URLs or channel
  // credentials are passed to conversation clients.
  available(n,allowed){
    if(!allowed.length)return {};
    const routes=this.routes(),channels=this.channels();
    const options=Object.fromEntries(routes.filter(r=>this.candidates(r.id,n,allowed,r,channels).length).map(r=>[r.id,groups[r.id]]));
    return options.general?{auto:'按问题自动选择',...options}:options;
  }
  candidates(group,n,allowed,plan=this.routes().find(r=>r.id===group),channels=this.channels()){
    if(!n||!n.machine?.fingerprint)return [];
    if(!plan?.chain.length)return [];
    const cfg=reportFor(this.p,n.id);
    if(!cfg?.claw||cfg.claw.truncated)return [];
    return plan.chain.flatMap(a=>{
      const c=channels.find(x=>x.id===a.channel);
      if(!c?.enabled||!grant(c,n)||!c.models.includes(a.model))return [];
      const route=c.provider+'/'+a.model;
      const provider=cfg?.claw?.providers.find(x=>x.id===c.provider);
      return allowed.includes(route)&&compatible(provider,c,a.model)?[route]:[];
    });
  }
  choose(question,n,allowed,group){
    const target=group==='auto'?routeGroup(question):group;
    check(Object.hasOwn(groups,target),'未知路由策略');
    const choices=this.candidates(target,n,allowed);
    if(!choices.length&&group==='auto'&&target!=='general')return this.candidates('general',n,allowed)[0];
    return choices[0];
  }
  async direct(d,content,system=''){
    const row=this.row(d),c=meta(row);
    check(c.enabled&&c.models.includes(d.model),'渠道或模型不再可用',409);
    const config={kind:'compatible',base:c.base,secret:open(this.#key,c,row.box),timeout:60};
    const messages=[{role:'user',content}];
    if(system.trim())messages.unshift({role:'system',content:system});
    const result=await query(config,{model:d.model,stream:false,messages});
    const value=result?.choices?.[0]?.message?.content;
    check(typeof value==='string'&&value.trim(),'模型没有返回文本');
    return {value,usage:result.usage};
  }
  async probe(u,d,auth,list){
    const p=this.p,row=this.row(d),c=meta(row);
    check(c.enabled&&only(d,['id','revision','model']),'请先启用渠道');
    check(list||c.models.includes(d.model),'请先把该模型加入渠道');
    check(!this.#testing.has(c.id)&&this.#testing.size<5,'正在检查模型，请稍后重试',429);
    const config={kind:'compatible',base:c.base,secret:open(this.#key,c,row.box),timeout:15};
    const guard=()=>{
      const current=auth();
      check(current?.role==='admin'&&current.id===u.id,'登录状态已变化',403);
      this.row(d);p.ensureIntake();
    };
    const start=Date.now();
    this.#testing.add(c.id);
    let result;
    try{
      if(p.ha)await p.ha.commit();
      guard();
      try{
        if(list){
          const models=(await listModels(config)).filter(tag).slice(0,128);
          check(models.length,'未发现支持的模型');
          result={models};
        }else{
          const response=await query(config,{model:d.model,stream:false,messages:[{role:'user',content:'Reply only with OK.'}]});
          const answer=response?.choices?.[0]?.message?.content;
          check(typeof answer==='string'&&answer.trim(),'模型未返回文本');
          result={model:d.model};
        }
      }catch(e){result={error:e.diagnostic||'没有收到兼容的模型清单或文本回答'};}
      guard();
      const health={at:p.clock(),ms:Date.now()-start,kind:list?'discover':'test',ok:!result.error,...(list?{}:{model:d.model}),error:result.error};
      p.transaction(()=>{
        p.sql('UPDATE model_channels SET health=? WHERE id=?').run(JSON.stringify(health),d.id);
        p.access.audit(u,'models/'+health.kind,c.id);
      });
      return {...result,health};
    }finally{this.#testing.delete(c.id);}
  }
  alignment(policy=this.p.duty.config().policy){
    const p=this.p,scope=new Map(policy.scope.map(x=>[x.id,x.identity]));
    const nodes=roster(p).filter(n=>scope.get(n.id)===binding(n));
    check(nodes.length,'请先在值班范围选择已登记的设备',409);
    const general=this.routes().find(r=>r.id==='general'),first=general?.chain[0];
    const c=first&&this.channels().find(x=>x.id===first.channel);
    if(!c?.enabled||!c.models.includes(first.model))return {reason:'请先在模型中心设置通用路由及可用首选模型。当前没有统一比较基准。'};
    const expected=c.provider+'/'+first.model,items=[],counts={same:0,blocked:0,change:0};
    for(const n of nodes){
      const m=n.machine,cfg=reportFor(p,n.id),provider=cfg?.claw?.providers.find(v=>v.id===c.provider);
      const stale=!n.online||Math.abs(m.checkedAt-p.clock())>90000||m.inventoryOverflow;
      const problem=stale?'刷新设备清单':!m.managed||!m.delegation?'核对受限管理授权':
        !grant(c,n)?'核对渠道授权与设备身份':
        !cfg?.writable||!cfg.claw||cfg.claw.truncated?'核对可写配置报告':
        !compatible(provider,c,first.model)?'先登记渠道地址和模型':'';
      for(const a of m.agents){
        const current=a.model||m.model||'';
        const issue=problem||managementIssue(m,'model.set',{agent:a.id,model:expected})||
          (current!==expected&&(n.maintenance||n.active||n.delivery?.pending||p.stages?.reserved(n.id))?'等待设备空闲':'');
        const status=issue?'blocked':current===expected?'same':'change';
        counts[status]++;
        items.push({node:n.id,agent:a.id,name:a.name||'',current,issue:issue||'',status});
      }
    }
    items.sort((a,b)=>a.agent.localeCompare(b.agent)||a.node.localeCompare(b.node));
    const baseline=hash([general.id,general.revision,c.id,c.revision,policy.scope]);
    return {expected,baseline,id:c.id,revision:c.revision,model:first.model,devices:nodes.length,
      missing:scope.size-nodes.length,counts,total:items.length,items};
  }
  alignmentPage(d){
    const {mode='difference',q='',page=1}=d;
    check(only(d,['mode','q','page'])&&['difference','all','change','blocked','same'].includes(mode)&&
      typeof q==='string'&&q.length<=80&&Number.isSafeInteger(page)&&page>=1,'请核对筛选条件');
    const {items,...report}=this.alignment();
    if(report.reason)return report;
    const matches=items.filter(x=>(mode==='all'||(mode==='difference'?x.status!=='same':x.status===mode))&&
      [x.node,x.agent,x.name,x.current].join(' ').toLowerCase().includes(q.trim().toLowerCase()));
    const pages=Math.ceil(matches.length/50)||1,index=Math.min(page,pages);
    return {...report,matches:matches.length,page:index,pages,items:matches.slice((index-1)*50,index*50)};
  }
  deploy(u,d,key){
    check(validId(key)&&only(d,['id','revision','model','nodes','agent','route','routeRevision','confirmed','preview','baseline'])&&
      unique(d.nodes,50)&&d.nodes.length&&d.nodes.every(validId),'请核对请求、设备和渠道参数');
    const p=this.p;
    const fingerprint=hash(d);
    const cached=p.sql('SELECT fingerprint,result FROM model_receipts WHERE actor=? AND request=?').get(u.id,key);
    if(cached){
      check(cached.fingerprint===fingerprint,'请求号已用于其他部署',409);
      return {...JSON.parse(cached.result),duplicate:true};
    }
    if(Object.hasOwn(d,'baseline')){
      const current=this.alignment();
      check(!current.reason&&current.baseline===d.baseline&&!d.route&&d.id===current.id&&d.revision===current.revision&&
        d.model===current.model&&validId(d.agent)&&d.nodes.every(node=>current.items.some(a=>
          a.node===node&&a.agent===d.agent&&a.status==='change')),'值班范围、模型基准或差异已变化，请重新核对',409);
    }
    const nodes=roster(p),channels=this.channels(),reports=readConfiguration(p,{nodes:d.nodes}).items;
    const route=d.route&&this.routes().find(r=>r.id===d.route);
    if(d.route)check(route?.revision===d.routeRevision&&route?.chain.length,'路由已变更或为空',409);
    const row=route?null:this.row(d),channel=row&&meta(row);
    if(channel)check(channel.enabled&&channel.models.includes(d.model),'渠道已停用或未登记模型');
    const models=route?route.chain.map(a=>{
      const c=channels.find(c=>c.id===a.channel);
      check(c?.enabled&&c.models.includes(a.model),'路由中含有已停用或变化的渠道',409);
      return {c,model:a.model};
    }):[{c:channel,model:d.model}];
    const aliases=models.map(({c,model})=>c.provider+'/'+model);
    check(!d.agent||!route&&validId(d.agent),'请选择一个智能体和单个渠道模型');
    const change=route?{type:'runtime',model:aliases[0],fallbacks:aliases.slice(1)}:
      d.agent?{model:aliases[0],agent:d.agent}:
      {type:'provider',id:channel.provider,baseUrl:channel.base,api:'openai-completions',model:{id:d.model},keyAction:channel.hasKey?'rotate':'keep'};
    check(d.agent===undefined||d.agent===''||validId(d.agent),'智能体标识无效');
    const targets=reports.map(({node,configuration:r})=>{
      const n=nodes.find(n=>n.id===node);
      check(n?.online&&n.machine.managed&&r?.claw&&!r.claw.truncated&&r.writable,node+' 暂未上报可用的受管配置',409);
      check(!n.maintenance&&!p.stages.reserved(node)&&!n.active&&!n.delivery?.pending,node+' 维护中或尚有任务未结束',409);
      for(const {c,model} of models){
        check(grant(c,n),node+' 未在渠道授权范围内或已变更身份',403);
        const provider=r.claw.providers.find(v=>v.id===c.provider);
        if(d.agent||route)check(compatible(provider,c,model),
          node+' 尚未按该地址登记 '+c.provider+'/'+model+'，请先下发渠道',409);
        else{
          check(!provider||(!provider.api||provider.api==='openai-completions')&&provider.models.every(m=>!m.redacted&&(!m.baseUrl||m.baseUrl===c.base)&&(!m.api||m.api==='openai-completions')),
            node+' 的服务商使用其他协议或自定义模型地址，请先在设备配置核对',409);
          const perm=r.permissions.providers.find(x=>x.id===c.provider);
          check(perm?.urls.includes(c.base)&&(!channel.hasKey||perm.keys&&r.publicKey),node+' 尚未授权该地址或密钥分发',403);
        }
      }
      if(!d.agent){
        const seal=channel?.hasKey?wrap(node,r,change,'preview-only'):undefined;
        const issue=changeIssue(r,change,seal);
        check(!issue,node+' '+issue,409);
      }
      if(d.agent){
        check(n.machine.agents.some(a=>a.id===d.agent),node+' 未安装该智能体',409);
        const issue=managementIssue(n.machine,'model.set',change);
        check(!issue,node+' '+issue,409);
      }
      return {node,revision:r.revision,identity:binding(n),before:d.agent?n.machine.agents.find(a=>a.id===d.agent).model||n.machine.model:
        route?r.claw.defaults.model:r.claw.providers.find(v=>v.id===channel.provider)?.baseUrl||'未登记'};
    });
    const preview=hash([models.map(x=>x.c.revision),change,targets,...(d.baseline?[d.baseline]:[])]);
    if(!d.confirmed)return {preview,targets,change};
    check(d.confirmed===true&&d.preview===preview,'配置或授权已变化，请重新预览',409);
    let result;
    if(d.agent){
      result=p.fleet.submit({nodes:d.nodes,kind:'model.set',args:change,requestId:key},u,key);
    }else{
      const secret=channel?open(this.#key,channel,row.box):'';
      result=submitConfiguration(p,u,{requestId:key,change,targets:targets.map(({node,revision},i)=>({node,revision,
        ...(secret?{seal:wrap(node,reports[i].configuration,change,secret)}:{})}))},key);
    }
    p.sql('INSERT INTO model_receipts VALUES(?,?,?,?)').run(u.id,key,fingerprint,JSON.stringify(result));
    p.access.audit(u,'models/deploy',result.batchId);
    return result;
  }
  handle(u,verb,d,key,auth){
    check(u.role==='admin'&&!this.p.demo,'仅管理员可管理模型',403);
    if(verb==='view')return this.view();
    if(verb==='alignment')return this.alignmentPage(d);
    if(verb==='limits')return this.limits.view();
    this.p.ensureIntake();
    if(['test','discover'].includes(verb))return this.probe(u,d,auth,verb==='discover');
    return this.p.transaction(()=>{
      if(verb==='limit')return this.limits.change(u,d);
      if(verb==='save')return this.save(u,d);
      if(verb==='route')return this.route(u,d);
      if(verb==='deploy')return this.deploy(u,d,key);
      check(verb==='remove'&&d.confirmed===true,'请确认删除渠道');
      this.row(d);
      check(!this.routes().some(r=>r.chain.some(a=>a.channel===d.id)),'请先从路由移除该渠道',409);
      this.p.sql('DELETE FROM model_channels WHERE id=?').run(d.id);
      this.p.access.audit(u,'models/remove',d.id);
      return {ok:true};
    });
  }
}
