import {check} from './pool.mjs';
import {charge} from './ledger.mjs';
import {digest,text} from './studio-plan.mjs';

export function resources(p,u,studio){
  const admin=u.role==='admin',nodes=p.nodes({readOnly:true});
  // Keep the actual routing key and device binding separate from display names.
  // Only enrich the authorized roster, never offer a machine's other agents.
  const byNode=new Map(nodes.map(n=>[n.id,n])),agent=[],browser=[],seen=new Set();
  for(const a of p.conversations.roster(u)){
    const n=byNode.get(a.pin),info=n?.machine?.agents.find(x=>x.id===a.agent);
    if(!info||seen.has(a.key))continue;
    seen.add(a.key);
    const deviceName=n.name||'',agentName=info.name||'';
    const state=!n.online?'设备离线':n.maintenance?'设备维护中':n.paused?'设备已暂停':
      info.policy?.paused?'智能体已暂停':a.ready?'就绪':'暂未就绪';
    const label=[a.key,agentName!==a.agent&&agentName,deviceName!==a.pin&&deviceName].filter(Boolean).join(' · ');
    const target={id:a.key,label,guard:a.device,ready:a.ready,state,pin:a.pin,agent:a.agent,deviceName,agentName};
    agent.push(target);
    if(!a.native)continue;
    for(const s of info.skills||[]){
      const id=a.key+'/'+s.name;
      if(!seen.has(id)&&s.enabled&&s.eligible&&/browser|playwright|浏览器/i.test(s.name)){
        seen.add(id);
        browser.push({...target,id,skill:s.name,label:label+' · '+s.name});
      }
    }
  }
  const spaces=p.drive.spaces(u),folders=[],files=[];
  // Limit the candidates, not their ancestors. Walk only live folders in the
  // same authorized space, without reading file content or querying per item.
  const items=p.sql(`WITH RECURSIVE recent AS (
      SELECT id,space,name,parent,kind,head,updated FROM drive_items WHERE space=? AND trash=''
      ORDER BY updated DESC,id LIMIT 500
    ), paths AS (
      SELECT id,space,name,parent,kind,head,updated,0 depth FROM recent
      UNION ALL
      SELECT x.id,x.space,f.name||' / '||x.name,f.parent,x.kind,x.head,x.updated,x.depth+1
      FROM paths x JOIN drive_items f ON f.id=x.parent AND f.space=x.space
      WHERE x.depth<32 AND f.kind='folder' AND f.trash=''
    )
    SELECT x.id,x.space,x.name,x.kind,x.head,v.size FROM paths x
      LEFT JOIN drive_versions v ON v.id=x.head AND v.item=x.id
      WHERE x.parent='' AND ((x.kind='folder' AND x.depth<32) OR (x.kind='file' AND v.id IS NOT NULL))
      ORDER BY x.updated DESC,x.id`);
  for(const space of spaces){
    for(const x of items.all(space.id)){
      const path=space.name+' / '+x.name;
      if(x.kind==='folder'){
        if(space.role!=='read'&&space.role!=='view')folders.push({id:x.id,label:path+' · '+x.id.slice(-6),space:x.space});
      }else files.push({id:x.head,label:path+' · 版本 '+x.head.slice(-6),guard:x.id,size:x.size});
    }
  }
  const model=admin?p.modelCenter.channels().filter(c=>c.enabled).flatMap(c=>c.models.map(m=>({
    id:c.id+'/'+m,label:c.label+' · '+m,guard:c.revision}))):[];
  const http=admin?[...studio.endpoints.values()].map(({id,name,guard})=>({id,label:name,guard})):[];
  const knowledge=p.library.list(u).map(b=>({id:b.id,label:b.title+(b.restricted?' · 限定接收人':''),guard:String(b.revision)}));
  const subflow=p.sql(`SELECT id,name,version,flow FROM studio_versions WHERE owner=? AND scope=? AND simple=1
    ORDER BY created DESC,rowid DESC LIMIT 500`).all(u.id,studio.scope(u)).map(x=>({
    id:x.id,label:x.name+' · v'+x.version+' · '+x.flow.slice(0,6),guard:x.flow}));
  return {agent,browser,model,knowledge,http,subflow,loop:subflow,file:files,
    spaces:spaces.filter(s=>s.role!=='read'&&s.role!=='view').map(s=>({id:s.id,label:s.name})),folders};
}

export function channel(p,n){
  const [id,...rest]=n.target.split('/'),model=rest.join('/');
  const c=p.modelCenter.channels().find(c=>c.id===id&&c.enabled&&c.revision===n.guard&&c.models.includes(model));
  check(c,'模型渠道已改变，请重新选择并保存版本',409);
  return {provider:c.provider,id,model,revision:c.revision};
}

export function reserve(p,u,n,id){
  const now=p.clock(),d=channel(p,n);
  check(!p.modelLimits.rules(now).some(r=>r.type==='user'&&r.subject===u.id&&r.reached.length),'本月模型额度已达上限',409);
  const rate=p.ledger.accounting.rates.get(d.provider+'/'+d.model);
  p.sql('INSERT INTO studio_calls(id,actor,provider,model,started,rate) VALUES(?,?,?,?,?,?)')
    .run(id,u.id,d.provider,d.model,now,JSON.stringify(rate??null));
  p.sql('DELETE FROM meter_ready').run();
}
export function settle(p,id,result,ok=!!result){
  const row=p.sql('SELECT * FROM studio_calls WHERE id=? AND ended IS NULL').get(id);
  if(!row)return;
  const {provider,model}=row,usage=result?.usage,rate=JSON.parse(row.rate);
  const tokens=Number.isSafeInteger(usage?.total_tokens)&&usage.total_tokens>=0?usage.total_tokens:null;
  const cached=usage?.prompt_tokens_details?.cached_tokens??0;
  const [usd]=charge({provider,model,input:usage?.prompt_tokens-cached,output:usage?.completion_tokens,
    tokens,cacheRead:cached,cacheWrite:0},new Map([[provider+'/'+model,rate]]));
  p.sql('UPDATE studio_calls SET ended=?,ok=?,tokens=?,usd=? WHERE id=?').run(p.clock(),+ok,tokens,usd,id);
  p.sql('DELETE FROM meter_ready').run();
}

export function binding(studio,u,n){
  const p=studio.p;
  check(['operator','admin'].includes(u.role),'当前人员不能使用画布',403);
  if(['model','http'].includes(n.type))check(u.role==='admin','直接调用模型或业务接口需要管理员',403);
  if(n.type==='http')check(n.guard&&studio.endpoints.get(n.target)?.guard===n.guard,'请重新选择业务接口');
  if(n.type==='model'){check(n.target,'请选择模型');channel(p,n);}
  if(n.type==='subflow'||n.type==='loop'){
    const child=studio.version(u,n.target);
    check(child.simple&&n.guard===child.flow,'只可选择不含子流程和循环的版本');
    return child;
  }
  if(n.type==='agent'||n.type==='browser'){
    const [pin,id,...rest]=(n.target||'').split('/');
    const a=p.conversations.roster(u).find(a=>a.key===pin+'/'+id);
    check(a&&a.device===n.guard&&p.access.allowed(u,{agent:id,pin}),'智能体授权或设备已变化，请重新选择',409);
    if(n.type==='agent')check(!rest.length,'设备智能体选择无效');
    else{
      const skill=rest.join('/');
      const m=p.nodes({readOnly:true}).find(x=>x.id===pin)?.machine;
      check(a.native&&/browser|playwright|浏览器/i.test(skill)&&m?.agents.find(x=>x.id===id)?.skills?.some(
        s=>s.name===skill&&s.enabled&&s.eligible),'请选择支持工具回执且已授权浏览器技能的智能体');
    }
  }
  if(n.type==='knowledge')check(String(p.library.base(u,n.target).revision)===n.guard,'知识库授权已变化，请重新选择');
  if(n.type==='file'){
    if(n.mode!=='save')check(p.drive.version(u,n.target).item===n.guard,'文件版本已变化或无权读取');
    if(n.mode!=='read'){
      p.drive.space(u,n.space,true);
      p.drive.folder(u,n.space,n.folder);
    }
  }
}

// Lineage follows active edges, including child inputs and return values. Revocation
// must win even while a queued job, approval or child flow is waiting.
export function verify(p,u,sources,n){
  for(const src of sources){
    if(src.file){p.drive.version(u,src.file);continue;}
    const b=p.library.base(u,src.base);
    check(b.revision===src.rev,'知识库授权已变化',409);
    p.library.evidence(b,src.refs);
    if(!n||!b.targets.length)continue;
    if(n.type==='agent'||n.type==='browser'){
      check(b.targets.some(a=>a.key===n.target.split('/').slice(0,2).join('/')&&a.device===n.guard),'此智能体不在知识库授权范围',403);
    }
    check(!['model','http'].includes(n.type)&&!(n.type==='file'&&n.mode!=='read'),'受限知识不能发送到外部接口或另存文件',403);
  }
}
export function fileAction(p,u,n,s,data,runId){
  const v=n.mode==='save'?null:p.drive.version(u,n.target,true);
  if(v)s.sources.push({file:v.id});
  if(n.mode==='read'){
    check(v.size<=65536,'文本读取限 64 KiB，请使用复制传输二进制文件');
    let value;
    try{value=new TextDecoder('utf-8',{fatal:true}).decode(Buffer.from(v.data,'base64'));}catch{}
    check(text(value,16000),'只支持不超过 16000 字的 UTF-8 文本');
    return value;
  }
  const name=n.filename.replaceAll('{{run}}',runId);
  const buf=v?Buffer.from(v.data,'base64'):Buffer.from(data);
  check(buf.length,'不能创建空文件');
  const f=p.drive.create(u,{name,space:n.space,parent:n.folder},'file',buf);
  s.file=f.version;s.sources.push({file:f.version});
  return name+' · '+f.version;
}
