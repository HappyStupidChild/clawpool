import {SkillMarket} from './skill-market.mjs';
import {marketInventory} from './skill-bundle.mjs';
import {randomUUID} from 'node:crypto';
import {check,validId} from './pool.mjs';
import {batchRequest,saveBatch} from './operation-history.mjs';
import {canRead,canWrite,remoteGrant,validAction,validInventory,digest,topics,workspaceFiles} from './remote-contract.mjs';

const lifetime=10*60_000;
const changed='授权、清单或设备状态已变化，请重新读取';
const kinds=['remote.scan','remote.apply'];
const same=(x,y)=>x.agent===y.agent&&x.file===y.file&&x.backup===y.backup;
function identity(n,grant){
  return digest([n.id,n.machine?.fingerprint,n.department,grant?.revision,grant?.scopes,n.machine?.share?.revision]);
}
// Only non-sensitive summaries survive a restart. An old command may never be
// reconstructed from an operation log. Fresh inventory is delivered on demand.
export class RemoteCenter{
  constructor(p){
    this.p=p;
    p.market=new SkillMarket(p);
    p.db.exec(`CREATE TEMP TABLE IF NOT EXISTS remote_live(node TEXT PRIMARY KEY,grantData TEXT);
      CREATE TEMP TABLE IF NOT EXISTS remote_writes(operation TEXT PRIMARY KEY,body TEXT,guard TEXT,actor TEXT,expires INTEGER);
      CREATE TEMP TABLE IF NOT EXISTS remote_rows(operation TEXT PRIMARY KEY,node TEXT,topic TEXT,actor TEXT,guard TEXT,query TEXT,content TEXT,expires INTEGER);
      CREATE TEMP TRIGGER IF NOT EXISTS remote_withdraw AFTER DELETE ON main.inventory BEGIN
        DELETE FROM remote_live WHERE node=OLD.node;
        DELETE FROM remote_rows WHERE node=OLD.node;
      END;
      CREATE TEMP TRIGGER IF NOT EXISTS remote_purge AFTER UPDATE OF status ON main.operations
        WHEN NEW.kind IN ('remote.scan','remote.apply') AND NEW.status<>'queued' BEGIN
          DELETE FROM remote_writes WHERE operation=NEW.id;
      END;`);
    p.sql(`UPDATE operations SET status='cancelled',updatedAt=?,message='调度端重启，请核对授权并重新提交'
      WHERE kind IN ('remote.scan','remote.apply') AND status='queued'`).run(p.clock());
  }
  observe(body,m){
    const p=this.p,grant=!p.demo&&body.mock===false&&m.managed&&remoteGrant(body.remote);
    const old=this.grant(body.id);
    if(old&&JSON.stringify(old)!==JSON.stringify(grant)){
      p.sql("DELETE FROM remote_rows WHERE node=?").run(body.id);
      p.sql("UPDATE operations SET status='cancelled',message=?,updatedAt=? WHERE node=? AND kind IN ('remote.scan','remote.apply') AND status='queued'").run(changed,p.clock(),body.id);
    }
    if(grant){
      p.sql(`INSERT INTO remote_live VALUES(?,?) ON CONFLICT(node) DO UPDATE SET grantData=excluded.grantData
        WHERE grantData<>excluded.grantData`).run(body.id,JSON.stringify(grant));
    }else p.sql('DELETE FROM remote_live WHERE node=?').run(body.id);
    if(body.remote||body.receipt){
      p.sql('DELETE FROM remote_rows WHERE expires<=?').run(p.clock());
      if(!grant)p.sql('DELETE FROM remote_rows WHERE node=?').run(body.id);
    }
  }
  grant(id){
    const row=this.p.sql('SELECT grantData FROM remote_live WHERE node=?').get(id);
    return row&&JSON.parse(row.grantData);
  }
  read(u){
    const p=this.p;
    this.authorize(u);
    const devices=p.nodes({readOnly:true}).filter(n=>!n.mock&&n.machine?.fingerprint&&p.enabled.has(n.id)).map(n=>{
      const m=n.machine,grant=this.grant(n.id);
      const pending=p.sql(`SELECT id,kind,status FROM operations WHERE node=? AND status IN ('running','queued','pending','review') ORDER BY createdAt DESC LIMIT 1`).get(n.id);
      return {id:n.id,name:n.name,group:n.group,department:n.department,managed:m.managed,online:n.online,setup:n.setupPending,
        identity:identity(n,grant),scopes:grant?.scopes||[],supported:!!grant,workerVersion:n.workerVersion,
        agents:m.agents.map(a=>({id:a.id,name:a.name})),spaces:m.share?.spaces||[],backups:m.backups||[],pending};
    });
    const history=p.sql(`SELECT id,node,kind,args,status,message,updatedAt,EXISTS(SELECT 1 FROM remote_rows rr WHERE rr.operation=o.id AND rr.content IS NOT NULL AND rr.expires>?) available FROM operations o
      WHERE actor=? AND kind IN ('remote.scan','remote.apply') AND NOT EXISTS(SELECT 1 FROM skill_operations WHERE operation=o.id) ORDER BY createdAt DESC,rowid DESC LIMIT 120`).all(p.clock(),u.id)
      .map(r=>{
        const args=JSON.parse(r.args);
        return {...r,args,available:!!r.available&&devices.some(n=>n.id===r.node&&n.online&&n.identity===args.identity)};
      });
    return {devices,history,topics,workspaceFiles};
  }
  authorize(u){
    const p=this.p;
    check(!p.demo&&u?.role==='admin'&&p.access.identity(u.id)?.role==='admin'&&p.access.active(u.id),'仅正式管理员可管理远程设备',403);
  }
  verify(u,node,key,d){
    const p=this.p;this.authorize(u);
    const n=p.nodes({readOnly:true}).find(n=>n.id===node),grant=this.grant(node);
    check(n?.online&&n.machine?.managed&&n.machine.fingerprint&&!n.mock&&p.enabled.has(node)&&!n.setupPending&&grant&&
      identity(n,grant)===key&&!n.machine.power?.pendingPower&&!n.delivery?.blocked&&!n.delivery?.fault,changed,409);
    if(d.topic==='market'){
      p.market.verify(n,grant,d);
      return {n,grant};
    }
    check(validAction(d)&&canRead(grant.scopes,d.topic)&&(d.op==='scan'||canWrite(grant.scopes,d.topic,d.op)),
      '请核对本机授权和操作参数',403);
    if(d.topic==='workspace'){
      const mode=n.machine.share?.spaces?.find(a=>a.agent===d.query.agent)?.mode;
      check(mode&&(d.op==='scan'||mode==='write'),'请先核对执行机共享名单与读写权限',403);
    }
    if(d.query.backup)check(n.machine.backups.includes(d.query.backup),changed,409);
    return {n,grant};
  }
  submit(u,d,key){
    const p=this.p;
    this.authorize(u);
    check(d&&validId(key)&&validAction(d)&&Array.isArray(d.targets)&&d.targets.length>=1&&d.targets.length<=50&&
      d.targets.every(t=>validId(t?.node)&&typeof t.identity==='string'&&Object.keys(t).length===2)&&new Set(d.targets.map(t=>t.node)).size===d.targets.length&&
      Object.keys(d).every(k=>['topic','op','targets','ref','source','value','query','confirmed'].includes(k)),'请核对设备、操作与请求号');
    const nodes=d.targets.map(t=>t.node),scan=d.op==='scan',kind=scan?'remote.scan':'remote.apply';
    check(scan?d.source===undefined&&d.confirmed===undefined:nodes.length===1&&d.confirmed===true&&validId(d.source),'更改操作需单独选择设备并确认');
    check(nodes.length===1||!Object.keys(d.query).length,'指定工作区和备份需逐台读取');
    const batch=batchRequest(p,u.id,{nodes,kind,args:d,requestId:key},key);
    if(batch.prior)return batch.prior;
    p.ensureIntake();
    const ids=[],batchId=randomUUID(),now=p.clock();
    for(const {node,identity:key} of d.targets){
      const {n,grant}=this.verify(u,node,key,d);
      check(!p.sql("SELECT 1 FROM operations WHERE node=? AND status IN ('pending','queued','running','review')").get(node),node+' 有未完成的操作',409);
      if(!scan){
        const cached=p.sql('SELECT * FROM remote_rows WHERE operation=? AND actor=? AND node=? AND topic=? AND guard=? AND expires>?')
          .get(d.source,u.id,node,d.topic,key,now);
        check(cached?.content&&same(d.query,JSON.parse(cached.query))&&JSON.parse(cached.content).rows.some(x=>x.ref===d.ref&&x.ops.includes(d.op)),changed,409);
      }
      const id=randomUUID(),summary={topic:d.topic,action:d.op,identity:key,...(scan?{}:{source:d.source,item:d.ref.slice(0,12)})};
      const payload={topic:d.topic,op:d.op,query:d.query,ref:d.ref,value:d.value,revision:grant.revision,fingerprint:n.machine.fingerprint};
      ids.push(id);
      p.sql(`INSERT INTO operations(id,node,kind,args,status,actor,createdAt,updatedAt)
        VALUES(?,?,?,?,'queued',?,?,?)`).run(id,node,kind,JSON.stringify(summary),u.id,now,now);
      p.sql('INSERT INTO remote_writes VALUES(?,?,?,?,?)').run(id,JSON.stringify(payload),key,u.id,now+lifetime);
      if(scan)p.sql('INSERT INTO remote_rows VALUES(?,?,?,?,?,?,NULL,?)').run(id,node,d.topic,u.id,key,JSON.stringify(d.query),now+lifetime);
      else p.sql('DELETE FROM remote_rows WHERE node=? AND topic=?').run(node,d.topic);
      p.access.audit(u,'remote/'+d.topic+'/'+d.op,node+' · '+id);
    }
    saveBatch(p,batch,u.id,batchId,'queued',ids);
    return {ids,status:'queued',batchId};
  }
  take(op,node){
    const p=this.p,row=p.sql('SELECT * FROM remote_writes WHERE operation=?').get(op.id);
    try{
      check(row&&row.expires>p.clock(),changed,409);
      const d=JSON.parse(row.body);
      this.verify(p.access.identity(row.actor),node,row.guard,d);
      return d;
    }catch(e){
      if(!e.status)throw e;
      p.sql("UPDATE operations SET status='cancelled',message=?,updatedAt=? WHERE id=?").run(changed,p.clock(),op.id);
      return null;
    }
  }
  accept(op,receipt,node){
    const p=this.p;
    if(!kinds.includes(op.kind)||!receipt.ok||op.kind!=='remote.scan')return true;
    const row=p.sql('SELECT * FROM remote_rows WHERE operation=? AND node=?').get(receipt.id,node);
    if(!row||row.expires<=p.clock()||!(row.topic==='market'?marketInventory(receipt.inventory,JSON.parse(row.query)):validInventory(row.topic,receipt.inventory)))return false;
    try{this.verify(p.access.identity(row.actor),node,row.guard,{topic:row.topic,op:'scan',query:JSON.parse(row.query)});}
    catch(e){if(e.status)return false;throw e;}
    p.sql('DELETE FROM remote_rows WHERE node=? AND topic=? AND actor=? AND operation<>?').run(node,row.topic,row.actor,receipt.id);
    p.sql('UPDATE remote_rows SET content=?,expires=? WHERE operation=?').run(JSON.stringify(receipt.inventory),p.clock()+lifetime,receipt.id);
    return true;
  }
  result(u,id){
    this.authorize(u);
    const row=validId(id)&&this.p.sql('SELECT * FROM remote_rows WHERE operation=? AND actor=? AND expires>?').get(id,u.id,this.p.clock());
    check(row?.content&&row.topic!=='market',changed,409);
    const query=JSON.parse(row.query);
    this.verify(u,row.node,row.guard,{topic:row.topic,op:'scan',query});
    return {node:row.node,topic:row.topic,query,expires:row.expires,identity:row.guard,...JSON.parse(row.content)};
  }
}
