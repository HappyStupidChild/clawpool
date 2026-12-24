import {randomUUID} from 'node:crypto';
import {check,validId} from './pool.mjs';
import {batchRequest,saveBatch} from './operation-history.mjs';
import {digest,version} from './remote-contract.mjs';
import {skillId,validSkill,skillText,sha,exact,label,edition,agentList,validMarketQuery,marketAction} from './skill-bundle.mjs';

const mismatch='版本、内容或发布状态已变化，请刷新后重新核对';
const expired='检查已失效，或目标工作区与选择不一致，请重新检查';
const fields=['slug','title','description','body','category','origin','license','changes'];
const validSpec=s=>exact(s,fields)&&validSkill(s)&&label(s.title,60)&&label(s.category,32)&&label(s.origin,120)&&
  label(s.license,80)&&label(s.changes,300);
const columns='slug,version,title,category,description,origin,license,changes,checksum,status,createdAt,actor,decidedAt,reviewer';
const allowed=(row,op,item)=>row&&!['conflict','unavailable'].includes(row.phase)&&
  (op==='remove'?!!row.installed:row.phase!=='unlisted'&&(row.installed!==item.version||row.checksum!==item.checksum));

export class SkillMarket{
  constructor(p){
    this.p=p;
    p.db.exec(`CREATE TABLE IF NOT EXISTS skill_editions(
      slug TEXT NOT NULL,version INTEGER NOT NULL,title TEXT NOT NULL,category TEXT NOT NULL,description TEXT NOT NULL,
      origin TEXT NOT NULL,license TEXT NOT NULL,changes TEXT NOT NULL,body TEXT NOT NULL,checksum TEXT NOT NULL,
      status TEXT NOT NULL,createdAt INTEGER NOT NULL,actor TEXT NOT NULL,decidedAt INTEGER,reviewer TEXT,
      PRIMARY KEY(slug,version));
      CREATE TABLE IF NOT EXISTS skill_decisions(actor TEXT NOT NULL,requestId TEXT NOT NULL,signature TEXT NOT NULL,
        slug TEXT NOT NULL,version INTEGER NOT NULL,action TEXT NOT NULL,at INTEGER NOT NULL,
        PRIMARY KEY(actor,requestId));
      CREATE TABLE IF NOT EXISTS skill_operations(operation TEXT PRIMARY KEY,slug TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS skill_ops_slug ON skill_operations(slug);`);
  }
  get(slug,v){
    check(skillId(slug)&&edition(v),'请核对技能 ID 与版本');
    const item=this.p.sql('SELECT * FROM skill_editions WHERE slug=? AND version=?').get(slug,v);
    check(item,'技能版本不存在',404);
    check(validSkill(item)&&sha(skillText(item))===item.checksum,'技能内容校验失败，请停止分发',409);
    return item;
  }
  decide(user,action,d,key){
    const p=this.p;
    p.remote.authorize(user);
    check(validId(key)&&d?.confirmed===true,'请确认本次操作并提供请求号');
    const signature=digest([action,d]);
    const prior=p.sql('SELECT * FROM skill_decisions WHERE actor=? AND requestId=?').get(user.id,key);
    if(prior){
      check(prior.signature===signature,'请求号已用于其他变更',409);
      return {slug:prior.slug,version:prior.version,duplicate:true};
    }
    p.ensureIntake();
    let slug,v;
    if(action==='propose'){
      check(exact(d,['spec','base','confirmed'])&&validSpec(d.spec),'请核对技能名称、来源、许可和正文。仅接受不含凭据的 Markdown 指令。');
      const s=d.spec;slug=s.slug;
      const last=p.sql('SELECT version,checksum,status FROM skill_editions WHERE slug=? ORDER BY version DESC LIMIT 1').get(slug);
      check((last?.version??0)===d.base&&edition(d.base+1),mismatch,409);
      const checksum=sha(skillText(s));
      check(last?.status==='withdrawn'||checksum!==last?.checksum,'正文和使用场景均未变化，请直接使用已有版本');
      v=d.base+1;
      p.sql(`INSERT INTO skill_editions(slug,version,title,category,description,origin,license,changes,body,checksum,status,createdAt,actor)
        VALUES(?,?,?,?,?,?,?,?,?,?,'review',?,?)`).run(slug,v,s.title,s.category,s.description,s.origin,s.license,s.changes,s.body,checksum,p.clock(),user.id);
    }else{
      check(['release','withdraw'].includes(action)&&exact(d,['slug','version','checksum','expected','confirmed']),'请核对审核操作');
      slug=d.slug;v=d.version;
      const item=this.get(slug,v);
      check(item.status===d.expected&&item.checksum===d.checksum&&
        (action==='release'?item.status==='review':['review','released'].includes(item.status)),mismatch,409);
      p.sql('UPDATE skill_editions SET status=?,decidedAt=?,reviewer=? WHERE slug=? AND version=?')
        .run(action==='release'?'released':'withdrawn',p.clock(),user.id,slug,v);
      if(action==='withdraw'){
        // Dispatched work cannot be recalled. Stop anything still awaiting pickup.
        for(const op of p.sql(`SELECT o.id,o.args FROM operations o JOIN skill_operations s ON s.operation=o.id
          WHERE s.slug=? AND o.kind='remote.apply' AND o.status='queued'`).all(slug)){
          if(JSON.parse(op.args).version===v)p.sql("UPDATE operations SET status='cancelled',updatedAt=?,message='版本已下架' WHERE id=?").run(p.clock(),op.id);
        }
      }
    }
    p.sql('INSERT INTO skill_decisions VALUES(?,?,?,?,?,?,?)').run(user.id,key,signature,slug,v,action,p.clock());
    p.access.audit(user,'技能市场 · '+({propose:'提交审核',release:'发布',withdraw:'下架'})[action],slug+' v'+v);
    return {slug,version:v,duplicate:false};
  }
  view(user,d){
    const p=this.p;p.remote.authorize(user);
    check(exact(d,[])||exact(d,['slug'])||exact(d,['slug','version']),'请核对技能查询参数');
    const catalog=p.sql(`SELECT e.*, (SELECT max(version) FROM skill_editions i WHERE i.slug=e.slug AND status='released') available
      FROM (SELECT `+columns+` FROM skill_editions x WHERE version=(SELECT max(version) FROM skill_editions y WHERE y.slug=x.slug)) e
      ORDER BY createdAt DESC,slug`).all();
    if(!d.slug&&exact(d,[]))return {catalog};
    check(skillId(d.slug),'技能 ID 无效');
    const history=p.sql('SELECT '+columns+' FROM skill_editions WHERE slug=? ORDER BY version DESC').all(d.slug);
    const item=this.get(d.slug,d.version??history[0]?.version);
    const operations=p.sql(`SELECT o.id,o.node,o.status,o.actor,o.message,o.updatedAt,o.args,b.batchId FROM skill_operations s
      JOIN operations o ON o.id=s.operation LEFT JOIN operation_members b ON b.operation=o.id
      WHERE s.slug=? ORDER BY o.createdAt DESC,o.rowid DESC LIMIT 100`).all(d.slug).map(r=>({...r,args:JSON.parse(r.args)}));
    const nodes=new Map(p.nodes({readOnly:true}).map(n=>[n.id,n]));
    const devices=p.remote.read(user).devices.map(n=>{
      const node=nodes.get(n.id),authorized=node.machine.delegation?.allowedAgents;
      const agents=n.agents.filter(a=>node.agents.includes(a.id)&&(!authorized||authorized.includes(a.id)));
      const scan=p.sql(`SELECT * FROM remote_rows WHERE topic='market' AND node=? AND actor=? AND guard=? AND expires>?
        AND content IS NOT NULL ORDER BY rowid DESC LIMIT 1`).get(n.id,user.id,n.identity,p.clock());
      const ready=n.online&&n.managed&&!n.setup&&n.scopes.includes('market');
      const current=ready&&scan&&JSON.parse(scan.query).slug===d.slug;
      return {id:n.id,name:n.name,group:n.group,department:n.department,workerVersion:n.workerVersion,
        online:n.online,managed:n.managed,authorized:n.scopes.includes('market'),ready,pending:n.pending,identity:n.identity,agents,
        ...(current?{report:{source:scan.operation,expires:scan.expires,rows:JSON.parse(scan.content).rows}}:{})};
    });
    return {catalog,item,history,operations,devices};
  }
  verify(n,grant,d){
    check(grant.scopes.includes('market')&&validMarketQuery(d.query)&&
      d.query.agents.every(id=>n.agents.includes(id)&&(!n.machine.delegation||n.machine.delegation.allowedAgents.includes(id))&&n.machine.agents.some(a=>a.id===id)),
      '请核对本机技能市场授权、接单名单和智能体清单',403);
    if(d.op==='install'){
      const item=this.get(d.query.slug,d.value.version);
      check(item.status==='released'&&item.checksum===d.value.checksum,mismatch,409);
    }
  }
  dispatch(user,d,key){
    const p=this.p;p.remote.authorize(user);
    const op=d?.op,scan=op==='scan',install=op==='install';
    check(validId(key)&&['scan','install','remove'].includes(op)&&skillId(d.slug)&&
      exact(d,['slug','op','targets',...(scan?[]:['confirmed']),...(install?['version','checksum']:[])])&&
      (scan||d.confirmed===true)&&Array.isArray(d.targets)&&d.targets.length>=1&&d.targets.length<=50&&
      d.targets.every(t=>exact(t,scan?['node','identity','agents']:['node','identity','agents','source'])&&
        validId(t.node)&&agentList(t.agents)&&version(t.identity)&&(scan||validId(t.source)))&&
      new Set(d.targets.map(t=>t.node)).size===d.targets.length,'请核对设备、智能体、版本及确认项');
    const kind=scan?'remote.scan':'remote.apply',nodes=d.targets.map(t=>t.node);
    const batch=batchRequest(p,user.id,{nodes,kind,args:d,requestId:key},key);
    if(batch.prior)return batch.prior;
    p.ensureIntake();
    const {slug}=d;
    check(p.sql('SELECT 1 FROM skill_editions WHERE slug=?').get(slug),'技能不存在',404);
    let value;
    if(install){
      const item=this.get(slug,d.version);
      check(item.status==='released'&&d.checksum===item.checksum,mismatch,409);
      value={slug,version:item.version,checksum:item.checksum,description:item.description,body:item.body};
    }
    const ids=[],now=p.clock(),batchId=randomUUID();
    for(const {node,identity,agents,source} of d.targets){
      const query={slug,agents};
      const payload={topic:'market',op,query,value};
      const {n,grant}=p.remote.verify(user,node,identity,payload);
      check(!p.sql("SELECT 1 FROM operations WHERE node=? AND status IN ('pending','queued','running','review')").get(node),node+' 有未完成的运维操作',409);
      if(!scan){
        const report=p.sql(`SELECT * FROM remote_rows WHERE operation=? AND topic='market' AND node=? AND guard=? AND actor=? AND expires>?`)
          .get(source,node,identity,user.id,now);
        check(report?.content&&JSON.parse(report.query).slug===slug,expired,409);
        const rows=JSON.parse(report.content).rows;
        payload.refs=agents.map(agent=>{
          const row=rows.find(r=>r.agent===agent);
          check(allowed(row,op,value),expired,409);
          return row.ref;
        });
      }
      payload.revision=grant.revision;payload.fingerprint=n.machine.fingerprint;
      check(marketAction(payload),expired,409);
      const id=randomUUID(),args={topic:'market',action:op,slug,agents,...(install?{version:value.version,checksum:value.checksum}:{})};
      p.sql(`INSERT INTO operations(id,node,kind,args,status,actor,createdAt,updatedAt)
        VALUES(?,?,?,?,'queued',?,?,?)`).run(id,node,kind,JSON.stringify(args),user.id,now,now);
      p.sql('INSERT INTO skill_operations VALUES(?,?)').run(id,slug);
      p.sql('INSERT INTO remote_writes VALUES(?,?,?,?,?)').run(id,JSON.stringify(payload),identity,user.id,now+600000);
      if(scan){
        p.sql("DELETE FROM remote_rows WHERE node=? AND topic='market' AND actor=?").run(node,user.id);
        p.sql('INSERT INTO remote_rows VALUES(?,?,?,?,?,?,NULL,?)').run(id,node,'market',user.id,identity,JSON.stringify(query),now+600000);
      }
      else p.sql("DELETE FROM remote_rows WHERE node=? AND topic='market'").run(node);
      ids.push(id);
      p.access.audit(user,'技能市场 · '+({scan:'检查',remove:'移除',install:'分发'})[op],node+' / '+agents.join(',')+' · '+slug+(install?' v'+value.version:'')+' · '+id);
    }
    saveBatch(p,batch,user.id,batchId,'queued',ids);
    return {ids,batchId,status:'queued'};
  }
  handle(user,verb,data,key){
    if(verb==='view')return this.view(user,data);
    return this.p.transaction(()=>verb==='dispatch'?this.dispatch(user,data,key):this.decide(user,verb,data,key));
  }
}
