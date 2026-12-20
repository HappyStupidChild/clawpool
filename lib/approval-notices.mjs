import {check} from './pool.mjs';
import {approvalWindow} from './approvals.mjs';
import {waitMs} from './operation-history.mjs';
import {NoticeDelivery,token,version,interval,maxAge,exact} from './notice-delivery.mjs';

const eligible=user=>user?.role==='admin';
const topics={test:'approvalTest',apps:'approvalApps',operations:'approvalOperations',both:'approvalBoth'};

// One row per pending request, independent of the subscriber count. A
// nullable cursor means "off". A sequence (never a timestamp) distinguishes
// requests accepted on opposite sides of a consent change in the same ms.
function prepare(p){
  p.db.exec(`CREATE TABLE IF NOT EXISTS approval_notices(
      owner TEXT PRIMARY KEY,binding TEXT NOT NULL,revision TEXT NOT NULL,
      apps INTEGER,operations INTEGER,testAt INTEGER,
      testAfter INTEGER NOT NULL DEFAULT 0,nextAt INTEGER NOT NULL DEFAULT 0,
      lastKind TEXT,lastStatus TEXT,lastAt INTEGER,attempt TEXT
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS approval_notice_events(
      seq INTEGER PRIMARY KEY AUTOINCREMENT,kind TEXT NOT NULL,ref TEXT NOT NULL,at INTEGER NOT NULL,
      UNIQUE(kind,ref)
    );
    CREATE INDEX IF NOT EXISTS approval_notice_latest ON approval_notice_events(kind,seq);
    CREATE TRIGGER IF NOT EXISTS approval_notice_app AFTER UPDATE OF status ON jobs
    WHEN new.status='pending' AND old.status<>'pending' AND EXISTS(SELECT 1 FROM approval_notices WHERE apps IS NOT NULL)
         AND EXISTS(SELECT 1 FROM app_jobs WHERE job=new.id)
    BEGIN
      INSERT INTO approval_notice_events(kind,ref,at) VALUES('apps',new.id,new.createdAt);
    END;
    CREATE TRIGGER IF NOT EXISTS approval_notice_operation AFTER INSERT ON operations
    WHEN new.status='pending' AND new.kind NOT LIKE 'power.%'
         AND EXISTS(SELECT 1 FROM approval_notices WHERE operations IS NOT NULL)
    BEGIN
      INSERT INTO approval_notice_events(kind,ref,at) VALUES('operations',new.id,new.createdAt);
    END;
    CREATE TRIGGER IF NOT EXISTS approval_notice_app_end AFTER UPDATE OF status ON jobs
    WHEN old.status='pending' AND new.status<>'pending'
    BEGIN
      DELETE FROM approval_notice_events WHERE kind='apps' AND ref=new.id;
    END;
    CREATE TRIGGER IF NOT EXISTS approval_notice_operation_end AFTER UPDATE OF status ON operations
    WHEN old.status='pending' AND new.status<>'pending'
    BEGIN
      DELETE FROM approval_notice_events WHERE kind='operations' AND ref=new.id;
    END;`);
}

export class ApprovalNotices {
  #p;
  #delivery;
  constructor(p,transport=null){
    this.#p=p;
    prepare(p);
    this.#delivery=new NoticeDelivery(p,transport,'approval_notices');
    this.#delivery.reconcile(eligible);
  }
  #settings(owner){
    return this.#p.sql('SELECT * FROM approval_notices WHERE owner=?').get(owner);
  }
  #context(user){
    const actor=this.#p.access.identity(user?.id);
    check(eligible(user)&&eligible(actor)&&actor.department===user.department,'仅管理员可设置审批提醒',403);
    const owner=actor.id,binding=this.#delivery.binding(owner);
    if(!binding)return {owner,binding:null};
    const existing=this.#settings(owner);
    const row=existing?.binding===binding?existing:null;
    const revision=row?.revision??this.#delivery.revision(owner,binding);
    return {owner,binding,row,revision};
  }
  #heads(){
    return this.#p.sql(`SELECT
      coalesce((SELECT max(seq) FROM approval_notice_events WHERE kind='apps'),0) apps,
      coalesce((SELECT max(seq) FROM approval_notice_events WHERE kind='operations'),0) operations`).get();
  }
  // Expiration can precede the periodic status sweep. Consult the live
  // request and grant, not merely the last transition recorded in the queue.
  #pending(row,now){
    if(!row)return null;
    if(row.testAt!==null&&row.testAt>=now-maxAge)return {kind:'test',at:row.testAt};
    const apps=row.apps!==null&&this.#p.sql(`SELECT e.at FROM approval_notice_events e
      JOIN app_jobs a ON a.job=e.ref JOIN jobs j ON j.id=e.ref JOIN apps x ON x.id=a.appId
      WHERE e.kind='apps' AND e.seq>? AND e.at>=? AND j.status='pending'
        AND j.createdAt>? AND x.secret IS NOT NULL AND x.revokedAt IS NULL AND x.expiresAt>?
      ORDER BY e.seq DESC LIMIT 1`).get(row.apps,now-maxAge,now-approvalWindow,now);
    const operations=row.operations!==null&&this.#p.sql(`SELECT e.at FROM approval_notice_events e
      JOIN operations o ON o.id=e.ref WHERE e.kind='operations' AND e.seq>? AND e.at>=?
        AND o.status='pending' AND o.updatedAt>? AND o.actor<>?
      ORDER BY e.seq DESC LIMIT 1`).get(row.operations,now-maxAge,now-waitMs,row.owner);
    if(!apps&&!operations)return null;
    return {kind:apps&&operations?'both':apps?'apps':'operations',at:Math.max(apps?.at??0,operations?.at??0)};
  }

  read(user){
    const {binding,row,revision}=this.#context(user),now=this.#p.clock();
    if(!binding)return {available:false,apps:false,operations:false,revision:null,last:null,testAfter:0,now};
    let last=row?.lastStatus?{kind:row.lastKind,status:row.lastStatus,at:row.lastAt}:null;
    const pending=this.#pending(row,now);
    if(pending&&(pending.kind==='test'||!last||
      last.status!=='sending'&&(last.kind!=='test'||pending.at>last.at)))last={...pending,status:'queued'};
    return {available:true,apps:row?.apps!=null,operations:row?.operations!=null,
      revision,last,testAfter:row?.testAfter??0,now};
  }

  change(user,body){
    const p=this.#p;
    return p.transaction(()=>{
      const {owner,binding,row,revision}=this.#context(user);
      check(binding&&!this.#delivery.closed,'当前账号没有可用的审批提醒通道',403);
      const testing=body?.action==='test';
      check(exact(body,testing?['action','revision']:['action','revision','apps','operations'])&&
        (testing||body.action==='set'&&typeof body.apps==='boolean'&&typeof body.operations==='boolean')&&
        version(body.revision),'请核对审批类别和设置版本');
      check(body.revision===revision,'审批提醒设置已变化，请刷新后重新确认',409);
      const now=p.clock();
      if(testing)check(!(row?.testAfter>now||row?.lastStatus==='sending'&&row.lastKind==='test'),
        '请稍后再测试，每分钟最多一次',429);
      if(!row){
        p.sql('DELETE FROM approval_notices WHERE owner=?').run(owner);
        p.sql('INSERT INTO approval_notices(owner,binding,revision) VALUES(?,?,?)').run(owner,binding,token());
      }
      if(testing){
        p.sql('UPDATE approval_notices SET testAt=?,testAfter=?,revision=? WHERE owner=?')
          .run(now,now+interval,token(),owner);
      }else{
        const heads=this.#heads();
        // Keep outstanding requests for categories that remain enabled.
        const cursor=key=>body[key]?row?.[key]??heads[key]:null;
        p.sql('UPDATE approval_notices SET apps=?,operations=?,testAt=NULL,revision=? WHERE owner=?')
          .run(cursor('apps'),cursor('operations'),token(),owner);
      }
      return this.read(user);
    });
  }

  #due(now,limit){
    const heads=this.#heads();
    return this.#p.sql(`SELECT owner FROM approval_notices WHERE testAt IS NOT NULL
      OR (nextAt<=? AND (apps<? OR operations<?))
      ORDER BY coalesce(testAt,nextAt),owner LIMIT ?`).all(now,heads.apps,heads.operations,limit);
  }
  #reserve(owner,now){
    const p=this.#p;
    return p.transaction(()=>{
      const row=this.#settings(owner);
      if(!row||!eligible(p.access.identity(owner))||this.#delivery.binding(owner)!==row.binding){
        p.sql('DELETE FROM approval_notices WHERE owner=?').run(owner);
        return;
      }
      const pending=this.#pending(row,now);
      if(pending?.kind==='test'){
        p.sql('UPDATE approval_notices SET testAt=NULL,testAfter=? WHERE owner=?').run(now+interval,owner);
      }else{
        if(row.testAt!==null)p.sql('UPDATE approval_notices SET testAt=NULL WHERE owner=?').run(owner);
        if(row.nextAt>now)return;
        // Consume only the events that were visible at reservation time.
        // An arrival during the network request retains a higher sequence.
        const heads=this.#heads();
        const advance=key=>row[key]===null?null:Math.max(row[key],heads[key]);
        p.sql('UPDATE approval_notices SET apps=?,operations=?,nextAt=? WHERE owner=?')
          .run(advance('apps'),advance('operations'),pending?now+interval:row.nextAt,owner);
        if(!pending)return;
      }
      const attempt=token();
      p.sql(`UPDATE approval_notices SET lastKind=?,lastStatus='sending',lastAt=?,attempt=? WHERE owner=?`)
        .run(pending.kind,now,attempt,owner);
      return {kind:topics[pending.kind],attempt};
    });
  }

  tick(){
    return this.#delivery.tick((now,limit)=>this.#due(now,limit),(owner,now)=>this.#reserve(owner,now));
  }
  close(){this.#delivery.close();}
}
