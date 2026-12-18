import { randomUUID } from 'node:crypto';
import { check, validId } from './pool.mjs';

const short = (x,n=128) => typeof x === 'string' ? x.replace(/[\u0000-\u001f\u007f]/gu,' ').slice(0,n) : '';
const label = x => typeof x === 'string' && x.length<=64 && x===short(x).trim();
const qty = v => typeof v==='number' && Number.isFinite(v) && v>=0 ? v : null;
const agent = x => validId(x) && !['constructor','prototype','__proto__'].includes(x);
const model = v => typeof v==='string' && /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,63}\/[a-zA-Z0-9][a-zA-Z0-9_.:/@+-]{0,126}$/.test(v) && !v.includes('..');
const skill = v => typeof v==='string' && /^[a-zA-Z0-9][\w.-]{0,99}$/.test(v) && !v.includes('..');
const backup = v => typeof v==='string' && /^cfg-[a-zA-Z0-9-]{1,64}$/.test(v);
const fields = new Map([
  ['probe',{}],['backup',{}],['gateway.start',{}],['gateway.stop',{}],['gateway.restart',{}],
  ['agent.add',{agent,model:x=>x===undefined||model(x)}],['agent.remove',{agent:x=>agent(x)&&!['main','default'].includes(x)}],
  ['skill.enable',{skill}],['skill.disable',{skill}],['model.set',{model,agent:x=>x===undefined||agent(x)}],
  ['restore',{backup}],['upgrade',{version:x=>typeof x==='string' && /^\d{4}\.\d{1,2}\.\d{1,2}(-\d+)?$/.test(x)}]
]);

function sanitize(m) {
  check(m && /^[a-f0-9]{64}$/.test(m.fingerprint) && typeof m.fingerprint==='string' &&
    Array.isArray(m.agents) && m.agents.length<=512 && Array.isArray(m.skills) && m.skills.length<=2048,
    '节点设备信息格式错误');
  return {
    fingerprint:m.fingerprint, hostname:short(m.hostname),chip:short(m.chip),cores:qty(m.cores),
    ramGB:qty(m.ramGB), diskFreeGB:qty(m.diskFreeGB), os:short(m.os), version:short(m.version),
    gateway:m.gateway===true,ready:m.ready===true && m.gateway===true, managed:m.managed===true,
    model:short(m.model,150), error:short(m.error,360), checkedAt:qty(m.checkedAt),
    agents:m.agents.filter(a=>agent(a?.id)).map(a=>({id:a.id,model:short(a.model,150)})),
    skills:m.skills.filter(s=>skill(s?.name)).map(s=>({name:s.name,enabled:s.enabled===true,eligible:typeof s.eligible==='boolean'?s.eligible:null})),
    backups:Array.isArray(m.backups)?m.backups.filter(backup).slice(0,50):[]
  };
}

export class Fleet {
  constructor(pool) {
    this.p=pool;
    pool.db.exec(`CREATE TABLE IF NOT EXISTS inventory (
      node TEXT PRIMARY KEY, fingerprint TEXT UNIQUE, instance TEXT, machine TEXT,
      name TEXT DEFAULT '', groupName TEXT DEFAULT '', department TEXT DEFAULT '',
      allowed TEXT, throttle INTEGER DEFAULT 0, remoteId TEXT UNIQUE
    );
    CREATE TABLE IF NOT EXISTS operations (
      id TEXT PRIMARY KEY,node TEXT NOT NULL,kind TEXT NOT NULL,args TEXT NOT NULL,
      status TEXT NOT NULL,message TEXT DEFAULT '',actor TEXT NOT NULL,
      createdAt INTEGER NOT NULL,updatedAt INTEGER NOT NULL,instance TEXT
    );
    CREATE INDEX IF NOT EXISTS ops_state ON operations(node,status);
    CREATE TABLE IF NOT EXISTS retired (id TEXT PRIMARY KEY COLLATE NOCASE);
    CREATE TABLE IF NOT EXISTS policies (name TEXT PRIMARY KEY, settings TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS policy_log (id INTEGER PRIMARY KEY,name TEXT,settings TEXT,actor TEXT,at INTEGER);`);
    pool.fleet=this;
  }
  expire() {
    const p=this.p;
    const now=p.clock();
    for(const r of p.sql(`UPDATE operations SET status='review',message='没有收到执行结果，请人工核查',updatedAt=?
      WHERE status='running' AND updatedAt<? RETURNING node,id`).all(now,now-15*60_000)) {
      p.sql('UPDATE nodes SET paused=1 WHERE id=?').run(r.node);
      p.event('运维待核查',r.node+' · '+r.id);
    }
    for(const r of p.sql(`UPDATE operations SET status='cancelled',message='超过等待期限',updatedAt=?
      WHERE status IN ('pending','queued') AND updatedAt<? RETURNING node,id`).all(now,now-30*60_000))
      p.event('运维请求过期',r.node+' · '+r.id);
  }
  checkInstance(id,instance) {
    const r=this.p.sql('SELECT instance FROM inventory WHERE node=?').get(id);
    if(r?.instance) check(instance===r.instance,'节点实例不匹配，请重新登记心跳',409);
  }
  heartbeat(body) {
    const {id,instance,receipt}=body;
    const p=this.p;
    check(validId(id),'无效节点');
    const old=p.sql('SELECT i.*,n.lastSeen FROM inventory i LEFT JOIN nodes n ON i.node=n.id WHERE i.node=?').get(id);
    if(!body.machine) {
      check(!old?.fingerprint,'不允许降级到旧版协议',409);
      return p.heartbeat(body);
    }
    const m=sanitize(body.machine);
    check(validId(instance),'请更新执行端');
    check(!old?.fingerprint || old.fingerprint===m.fingerprint,'设备指纹已变化，请重新注册新 ID',409);
    check(!old?.instance || old.instance===instance || p.clock()-old.lastSeen>20_000,'重复运行的 Worker',409);
    check(!p.sql('SELECT node FROM inventory WHERE fingerprint=? AND node<>?').get(m.fingerprint,id),
      '同一台设备不可重复注册',409);
    check(Array.isArray(body.agents) && body.agents.every(a=>m.agents.some(x=>x.id===a)),'授权 Agent 与执行机清单不一致');
    p.sql(`INSERT INTO inventory(node,fingerprint,instance,machine) VALUES(?,?,?,?)
      ON CONFLICT(node) DO UPDATE SET fingerprint=excluded.fingerprint,instance=excluded.instance,machine=excluded.machine`)
      .run(id,m.fingerprint,instance,JSON.stringify(m));
    const reply=p.heartbeat(body);
    if(receipt){
      check(validId(receipt.id) && typeof receipt.ok==='boolean','回执无效');
      const op=p.sql('SELECT status,instance FROM operations WHERE id=? AND node=?').get(receipt.id,id);
      check(op && op.instance===instance,'管理操作不匹配',409);
      if(op.status==='running'){
        const status=receipt.ok?'done':'failed';
        p.sql('UPDATE operations SET status=?,updatedAt=?,message=? WHERE id=?')
          .run(status,p.clock(),short(receipt.message,360),receipt.id);
        if(!receipt.ok) p.sql('UPDATE nodes SET paused=1 WHERE id=?').run(id);
        p.event(receipt.ok?'运维完成':'运维失败，已暂停',id+' · '+receipt.id);
      }
      reply.ack=receipt.id;
      return reply;
    }
    // No automatic re-delivery after a lost response. Unknown outcomes require review.
    const op=p.sql("SELECT id,kind,args FROM operations WHERE node=? AND status='queued'").get(id);
    if(op && !body.running.length && !p.sql("SELECT 1 FROM jobs WHERE node=? AND status='running'").get(id)){
      if(op.kind!=='probe' && !m.managed){
        p.sql("UPDATE operations SET status='cancelled',message='本机已关闭管理权限',updatedAt=? WHERE id=?").run(p.clock(),op.id);
        return reply;
      }
      p.sql("UPDATE operations SET status='running',instance=?,updatedAt=? WHERE id=?").run(instance,p.clock(),op.id);
      p.event('下发运维操作',id+' · '+op.kind+' · '+op.id);
      reply.command={id:op.id,kind:op.kind,args:JSON.parse(op.args)};
    }
    return reply;
  }
  decorate(nodes) {
    const p=this.p;
    const devices=new Map(p.sql('SELECT * FROM inventory').all().map(x=>[x.node,x]));
    const busy=new Set(p.sql("SELECT node FROM operations WHERE status IN ('queued','running','review')").all().map(x=>x.node));
    const policies=this.policies();
    return nodes.map(n=>{
      const r=devices.get(n.id);
      const machine=r?.machine?JSON.parse(r.machine):null;
      const department=r?.department||'', group=r?.groupName||'';
      const allowedAgents=r?.allowed?JSON.parse(r.allowed):null;
      const rules=[policies['*'],policies[group]].filter(Boolean);
      const lists=[allowedAgents,...rules.map(rule=>rule.allowedAgents)].filter(Boolean);
      const agents=n.agents.filter(a=>lists.every(list=>list.includes(a)));
      const nominal=Math.min(n.slots,...rules.map(rule=>rule.maxSlots||64));
      const autoThrottle=!!r?.throttle || rules.some(rule=>rule.autoThrottle);
      const slots=autoThrottle && (n.memory>=88||n.cpu>=92)?Math.max(1,Math.floor(nominal/2)):nominal;
      const fresh=machine && Math.abs(p.clock()-machine.checkedAt)<90000;
      const ready=n.online && !!agents.length && (machine?!!(fresh && machine.ready):p.demo);
      return {...n,agents,reportedAgents:n.agents,allowedAgents,autoThrottle,localThrottle:!!r?.throttle,slots,ready,machine,
        maintenance:busy.has(n.id),department,group,name:r?.name||'',remoteId:r?.remoteId||''};
    });
  }
  settings(id,body) {
    const p=this.p;
    const {name='',group='',department='',allowedAgents=null,autoThrottle=false}=body;
    check([name,group,department].every(label) && group!=='*' && typeof autoThrottle==='boolean','名称、资源池、部门最长 64 字符');
    check(allowedAgents===null || (Array.isArray(allowedAgents) && allowedAgents.length<=256 && allowedAgents.every(agent)),'无效的智能体范围');
    check(p.sql('SELECT id FROM nodes WHERE id=?').get(id),'节点不存在',404);
    const previous=p.sql('SELECT department FROM inventory WHERE node=?').get(id);
    if((previous?.department||'')!==department)
      check(!p.sql("SELECT 1 FROM jobs WHERE node=? AND status='running'").get(id),'更改部门前请先排空任务',409);
    p.sql(`INSERT INTO inventory(node,name,groupName,department,allowed,throttle) VALUES(?,?,?,?,?,?)
      ON CONFLICT(node) DO UPDATE SET name=excluded.name,groupName=excluded.groupName,department=excluded.department,
      allowed=excluded.allowed,throttle=excluded.throttle`).run(id,name,group,department,allowedAgents?JSON.stringify(allowedAgents):null,+autoThrottle);
    p.event('设备设置',id+' · '+group+' · '+department);
    return {ok:true};
  }
  policies() { return Object.fromEntries(this.p.sql('SELECT * FROM policies').all().map(r=>[r.name,JSON.parse(r.settings)])); }
  policy({name,allowedAgents=null,maxSlots=null,autoThrottle=false},actor) {
    check(label(name)&&name && (maxSlots===null||Number.isInteger(maxSlots)&&maxSlots>=1&&maxSlots<=64) &&
      typeof autoThrottle==='boolean' && (allowedAgents===null||Array.isArray(allowedAgents)&&allowedAgents.length<=256&&allowedAgents.every(agent)),'资源池策略无效');
    const data=JSON.stringify({maxSlots,autoThrottle,allowedAgents});
    this.p.sql('INSERT OR REPLACE INTO policies VALUES (?,?)').run(name,data);
    this.p.sql('INSERT INTO policy_log(name,settings,actor,at) VALUES(?,?,?,?)').run(name,data,actor,this.p.clock());
    this.p.event('更新资源策略',name+' · '+actor);
    return {ok:true};
  }
  remote(node,body,connect) {
    const p=this.p;
    const row=p.sql('SELECT remoteId FROM inventory WHERE node=? AND fingerprint IS NOT NULL').get(node);
    check(row && !p.demo,'请先在正式环境启用新版 Worker',409);
    if(connect){
      check(row.remoteId && labelReason(body.reason),'请先绑定 RustDesk 并填写 2 至 120 字的原因');
      p.event('申请远程桌面',node+' · '+body.reason);
      return {id:row.remoteId,url:'rustdesk://connection/new/'+row.remoteId};
    }
    const {remoteId}=body;
    check(typeof remoteId==='string' && (remoteId===''||/^[1-9][0-9]{5,15}$/.test(remoteId)),'RustDesk ID 仅支持 6 至 16 位数字');
    if(remoteId) check(!p.sql('SELECT 1 FROM inventory WHERE remoteId=? AND node<>?').get(remoteId,node),'该 ID 已绑定其他设备',409);
    p.sql('UPDATE inventory SET remoteId=? WHERE node=?').run(remoteId||null,node);
    p.event(remoteId?'绑定远程桌面':'解除远程桌面',node);
    return {ok:true};
  }
  commands() {
    return this.p.sql(`SELECT id,node,kind,args,status,message,actor,createdAt,updatedAt FROM operations
      ORDER BY status IN ('pending','queued','running','review') DESC,createdAt DESC,rowid DESC LIMIT 500`).all()
      .map(r=>({...r,args:JSON.parse(r.args)}));
  }
  submit({nodes,kind,args={}},user) {
    check(Array.isArray(nodes)&&nodes.length>0&&nodes.length<=50&&nodes.every(validId)&&new Set(nodes).size===nodes.length,'请选择 1 至 50 台不同的设备');
    const schema=fields.get(kind);
    check(schema && args && typeof args==='object'&&!Array.isArray(args) &&
      Object.keys(args).every(k=>Object.hasOwn(schema,k)) && Object.entries(schema).every(([k,valid])=>valid(args[k])),'操作或参数不在允许范围');
    const p=this.p, time=p.clock(), status=user.role==='admin'||kind==='probe'?'queued':'pending';
    const ids=[];
    for(const node of nodes) {
      const row=p.sql('SELECT machine FROM inventory WHERE node=?').get(node);
      const m=row?.machine && JSON.parse(row.machine);
      check(m && (kind==='probe'||m.managed),node+' 未开启管理或尚未升级',409);
      check(!p.sql("SELECT 1 FROM operations WHERE node=? AND status IN ('pending','queued','running','review')").get(node),node+' 已有运维操作待处理',409);
      const id=randomUUID();
      p.sql('INSERT INTO operations(id,node,kind,args,status,actor,createdAt,updatedAt) VALUES(?,?,?,?,?,?,?,?)')
        .run(id,node,kind,JSON.stringify(args),status,user.id,time,time);
      ids.push(id);
      p.event('提交运维操作',user.id+' · '+node+' · '+kind+' · '+id);
    }
    return {ids,status};
  }
  decide(id,verb,user) {
    const allowed={approve:['pending'],reject:['pending'],cancel:['queued','pending'],resolve:['review']};
    const result={approve:'queued',reject:'rejected',cancel:'cancelled',resolve:'failed'};
    const r=this.p.sql('SELECT actor,status FROM operations WHERE id=?').get(id);
    check(r && allowed[verb]?.includes(r.status),'该操作已处理或正在运行',409);
    check(user.role==='admin'||(verb==='cancel'&&user.id===r.actor),'无审批权限',403);
    check(verb!=='approve'||r.actor!==user.id,'不能审批自己的请求',403);
    this.p.sql('UPDATE operations SET status=?,updatedAt=?,message=? WHERE id=?')
      .run(result[verb],this.p.clock(),verb==='resolve'?'已人工核查，请手动恢复接单':'',id);
    this.p.event('运维处理',user.id+' · '+verb+' · '+id);
    return {ok:true};
  }
  remove(id) {
    const p=this.p;
    check(!p.sql("SELECT 1 FROM operations WHERE node=? AND status IN ('running','review')").get(id),'请先核查运维结果',409);
    p.sql("UPDATE operations SET status='cancelled',updatedAt=? WHERE node=? AND status IN ('pending','queued')").run(p.clock(),id);
    if(p.sql('SELECT id FROM nodes WHERE id=?').get(id)) {
      p.sql('INSERT OR IGNORE INTO retired VALUES(?)').run(id);
      p.sql("UPDATE jobs SET status='cancelled',updatedAt=? WHERE pin=? AND status='queued'").run(p.clock(),id);
    }
    p.sql('DELETE FROM inventory WHERE node=?').run(id);
  }
}

function labelReason(value) {
  return typeof value==='string' && value.trim().length>=2 && value===short(value,120).trim();
}
