import {check,validId,onlineMs} from './pool.mjs';
import {NoticeDelivery,token,version,interval,maxAge,exact} from './notice-delivery.mjs';

const day=86_400_000;
const eligible=user=>user?.role==='admin'||user?.role==='operator';
const testing=(row,now)=>row?.testAt!=null&&row.testAt>=now-maxAge;
const registered=(p,id)=>!p.enabled||p.enabled.has(id);
const offline=`n.lastSeen>0 AND n.lastSeen<=:now AND n.paused=0
  AND NOT EXISTS(SELECT 1 FROM operations WHERE node=n.id AND status IN ('queued','running','review'))`;
const active=`e.detectedAt<=:now AND e.lastSeen=n.lastSeen AND ${offline}`;
const visible=`(e.recoveredAt IS NULL AND ${active}) OR
  (e.recoveredAt>:now-${day} AND e.recoveredAt<=:now AND n.lastSeen>0 AND n.lastSeen<=:now)`;

// The unique open event survives maintenance and controller restarts. Only
// the accepted heartbeat transaction may record recovery. A clock rollback
// cannot produce a negative duration or keep a stale outage open forever.
function prepare(p){
  p.db.exec(`CREATE TABLE IF NOT EXISTS outage_policy(
      id INTEGER PRIMARY KEY CHECK(id=1), minutes INTEGER NOT NULL CHECK(minutes BETWEEN 1 AND 60),
      revision INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS outage_notices(
      owner TEXT PRIMARY KEY,binding TEXT NOT NULL,revision TEXT NOT NULL,
      enabledAt INTEGER,cursor INTEGER NOT NULL DEFAULT 0,deferred TEXT,testAt INTEGER,
      testAfter INTEGER NOT NULL DEFAULT 0,nextAt INTEGER NOT NULL DEFAULT 0,
      lastKind TEXT,lastStatus TEXT,lastAt INTEGER,attempt TEXT
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS outage_events(
      seq INTEGER PRIMARY KEY AUTOINCREMENT,node TEXT NOT NULL,lastSeen INTEGER NOT NULL,
      detectedAt INTEGER NOT NULL,recoveredAt INTEGER
    );
    CREATE TABLE IF NOT EXISTS outage_reviews(
      owner TEXT NOT NULL,node TEXT NOT NULL,seq INTEGER NOT NULL,revision INTEGER NOT NULL,
      acknowledged INTEGER NOT NULL,PRIMARY KEY(owner,node)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS outage_review_event ON outage_reviews(seq);
    CREATE TRIGGER IF NOT EXISTS outage_review_cleanup AFTER DELETE ON outage_events
    BEGIN DELETE FROM outage_reviews WHERE seq=old.seq; END;
    CREATE UNIQUE INDEX IF NOT EXISTS outage_open ON outage_events(node) WHERE recoveredAt IS NULL;
    CREATE INDEX IF NOT EXISTS outage_latest ON outage_events(seq) WHERE recoveredAt IS NULL;
    CREATE INDEX IF NOT EXISTS outage_history ON outage_events(node,seq);
    CREATE INDEX IF NOT EXISTS outage_recovered ON outage_events(recoveredAt) WHERE recoveredAt IS NOT NULL;
    CREATE TRIGGER IF NOT EXISTS outage_heartbeat AFTER UPDATE OF lastSeen ON nodes
    WHEN new.lastSeen>0 AND EXISTS (SELECT 1 FROM outage_events WHERE node=new.id AND recoveredAt IS NULL)
    BEGIN
      UPDATE outage_events SET recoveredAt=new.lastSeen
        WHERE node=new.id AND recoveredAt IS NULL AND detectedAt<=new.lastSeen;
      DELETE FROM outage_events WHERE node=new.id AND recoveredAt IS NULL;
    END;
    CREATE TRIGGER IF NOT EXISTS outage_reset AFTER UPDATE OF lastSeen ON nodes
    WHEN new.lastSeen=0 BEGIN DELETE FROM outage_events WHERE node=new.id; END;
    CREATE TRIGGER IF NOT EXISTS outage_remove AFTER DELETE ON nodes
    BEGIN DELETE FROM outage_events WHERE node=old.id; END;`);
  // A static registration may have been removed between controller runs.
  if(p.enabled)p.sql('DELETE FROM outage_events WHERE node NOT IN (SELECT value FROM json_each(?))')
    .run(JSON.stringify([...p.enabled]));
}

export function outageFeed(p,now){
  return p.sql(`SELECT e.* FROM outage_events e JOIN nodes n ON n.id=e.node
    WHERE (${visible}) ORDER BY e.recoveredAt IS NULL DESC,e.seq DESC LIMIT 100`)
    .all({now}).filter(e=>registered(p,e.node));
}

export function visibleOutages(p,now,id){
  if(!validId(id)||!registered(p,id))return [];
  return p.sql(`SELECT e.* FROM outage_events e JOIN nodes n ON n.id=e.node
    WHERE e.node=:id AND (${visible}) ORDER BY e.seq DESC`).all({now,id});
}

export class OutageNotices {
  #p;
  #delivery;
  #start;
  constructor(p,transport=null){
    this.#p=p;
    this.#start=p.clock();
    prepare(p);
    this.#delivery=new NoticeDelivery(p,transport,'outage_notices');
    this.#delivery.reconcile(eligible);
  }

  policy(){
    return this.#p.sql('SELECT minutes,revision FROM outage_policy WHERE id=1').get()??{minutes:2,revision:0};
  }

  setPolicy(user,body){
    const p=this.#p;
    check(!p.demo&&user?.role==='admin'&&p.access.identity(user.id)?.role==='admin','仅管理员可修改离线告警阈值',403);
    check(exact(body,['minutes','revision'])&&Number.isSafeInteger(body.revision)&&body.revision>=0&&
      Number.isInteger(body.minutes)&&body.minutes>=1&&body.minutes<=60,'请提供当前修订号和 1 至 60 分钟的整数');
    return p.transaction(()=>{
      const prior=this.policy();
      check(body.revision===prior.revision,'离线告警阈值已被修改，请关闭窗口并刷新后重试',409);
      if(body.minutes!==prior.minutes){
        p.sql('INSERT OR REPLACE INTO outage_policy(id,minutes,revision) VALUES(1,?,?)').run(body.minutes,prior.revision+1);
        p.access.audit(user,'调整离线告警阈值',prior.minutes+' → '+body.minutes+' 分钟');
      }
      return this.policy();
    });
  }

  sweep(now=this.#p.clock()){
    const p=this.#p;
    if(this.#delivery.closed||p.db.isTransaction)return;
    const expired=p.sql('SELECT 1 FROM outage_events WHERE recoveredAt<=? LIMIT 1').get(now-day);
    // Apply the current threshold only when opening an incident. Existing
    // incidents retain their detection time until a heartbeat arrives.
    const threshold=this.policy().minutes*60_000;
    const newEvents=now<this.#start+threshold?[]:p.sql(`SELECT id,lastSeen FROM nodes n
      WHERE NOT EXISTS(SELECT 1 FROM outage_events WHERE node=n.id AND recoveredAt IS NULL)
        AND n.lastSeen<=:cutoff AND ${offline}`).all({now,cutoff:now-threshold}).filter(row=>registered(p,row.id));
    if(!expired&&!newEvents.length)return;
    p.transaction(()=>{
      if(expired)p.sql('DELETE FROM outage_events WHERE recoveredAt<=?').run(now-day);
      const insert=p.sql('INSERT INTO outage_events(node,lastSeen,detectedAt) VALUES(?,?,?)');
      for(const row of newEvents)insert.run(row.id,row.lastSeen,now);
    });
  }

  snapshot(now=this.#p.clock(),user=null){
    const p=this.#p;
    const rows=p.sql(`SELECT e.node id,e.lastSeen,e.detectedAt,e.recoveredAt,m.occurrences,
        e.seq,r.revision,r.acknowledged,
        CASE WHEN m.occurrences>=2 AND e.recoveredAt IS NOT NULL THEN
          (SELECT h.recoveredAt FROM outage_events h WHERE h.node=e.node AND h.recoveredAt<=:now
            ORDER BY h.recoveredAt DESC LIMIT 1 OFFSET 1)
        END AS priorRecovery
      FROM outage_events e JOIN (
        SELECT max(e.seq) latest,count(*) occurrences
        FROM outage_events e JOIN nodes n ON n.id=e.node
        WHERE ${visible} GROUP BY e.node
      ) m ON e.seq=m.latest
      LEFT JOIN outage_reviews r ON r.seq=e.seq AND r.node=e.node AND r.owner=:owner
      ORDER BY e.seq DESC`).all({now,owner:user?.id??''});
    return rows.filter(row=>registered(p,row.id)).map(({seq,revision,acknowledged,priorRecovery,...row})=>{
      if(!p.demo&&eligible(user)&&priorRecovery!=null)
        row.review={seq,revision:revision??0,acknowledged:!!acknowledged,expiresAt:priorRecovery+day};
      return row;
    });
  }

  // Reviewing the latest recovery only affects this account's overview.
  // Keep the revision on undo to reject stale confirmations from another tab.
  review(user,id,body){
    const p=this.#p;
    check(!p.demo&&eligible(user)&&p.access.identity(user.id)?.role===user.role,'仅管理员和运维员可核对中断',403);
    check(validId(id)&&registered(p,id),'未找到已登记设备',404);
    check(exact(body,['seq','revision','acknowledged'])&&Number.isSafeInteger(body.seq)&&body.seq>0&&
      Number.isSafeInteger(body.revision)&&body.revision>=0&&typeof body.acknowledged==='boolean','请核对中断序号、修订号和确认状态');
    const {seq,revision,acknowledged}=body;
    return p.transaction(()=>{
      const now=p.clock();
      const latest=p.sql(`SELECT e.seq,e.recoveredAt,n.lastSeen,r.revision,r.acknowledged FROM outage_events e
        JOIN nodes n ON n.id=e.node
        LEFT JOIN outage_reviews r ON r.node=e.node AND r.owner=? AND r.seq=e.seq
        WHERE e.node=? ORDER BY e.seq DESC LIMIT 1`).get(user.id,id);
      check(latest?.seq===seq&&latest.recoveredAt!=null&&latest.recoveredAt<=now&&
        (latest.revision??0)===revision&&!!latest.acknowledged!==acknowledged&&
        visibleOutages(p,now,id).length>=2,'中断记录或确认状态已变化，请刷新后重新核对',409);
      check(!acknowledged||now-latest.lastSeen<=onlineMs,'设备当前离线，恢复心跳后再确认',409);
      p.sql('INSERT OR REPLACE INTO outage_reviews(owner,node,seq,revision,acknowledged) VALUES(?,?,?,?,?)')
        .run(user.id,id,seq,revision+1,+acknowledged);
      p.access.audit(user,acknowledged?'核对反复中断':'撤回中断确认',id+' · '+seq);
      return {id,seq,revision:revision+1,acknowledged};
    });
  }

  #settings(owner){
    return this.#p.sql('SELECT * FROM outage_notices WHERE owner=?').get(owner);
  }
  #context(user){
    const actor=this.#p.access.identity(user?.id);
    check(eligible(actor)&&actor.role===user?.role&&actor.department===user.department,
      '仅管理员或运维员可设置离线提醒',403);
    const owner=actor.id,binding=this.#delivery.binding(owner);
    if(!binding)return {owner,binding:null};
    const existing=this.#settings(owner),row=existing?.binding===binding?existing:null;
    const revision=row?.revision??this.#delivery.revision(owner,binding);
    return {owner,binding,row,revision};
  }

  read(user){
    const {binding,row,revision}=this.#context(user),now=this.#p.clock();
    if(!binding)return {available:false,enabled:false,revision:null,last:null,testAfter:0,now};
    const enabled=row?.enabledAt!=null;
    let last=row?.lastStatus?{kind:row.lastKind,status:row.lastStatus,at:row.lastAt}:null;
    if(testing(row,now))last={kind:'test',status:'queued',at:row.testAt};
    else if(enabled&&last?.status!=='sending'){
      const pending=this.#pending(now,row);
      if(pending){
        const at=Math.max(row.enabledAt,pending.detectedAt);
        if(last?.kind!=='test'||at>last.at)last={kind:'outage',status:'queued',at};
      }
    }
    return {available:true,enabled,revision,last,testAfter:row?.testAfter??0,now};
  }

  change(user,body){
    const p=this.#p;
    return p.transaction(()=>{
      const {owner,binding,row,revision}=this.#context(user);
      check(binding&&!this.#delivery.closed,'当前账号没有可用的离线提醒通道',403);
      const test=body?.action==='test';
      check(exact(body,test?['action','revision']:['action','revision','enabled'])&&
        (test||body.action==='set'&&typeof body.enabled==='boolean')&&version(body.revision),
        '请核对离线提醒开关和设置版本');
      check(body.revision===revision,'离线提醒设置已变化，请刷新后重新确认',409);
      const now=p.clock();
      if(test)check(!(row?.testAfter>now||row?.lastStatus==='sending'&&row.lastKind==='test'),
        '请稍后再测试，每分钟最多一次',429);
      if(!row){
        p.sql('DELETE FROM outage_notices WHERE owner=?').run(owner);
        p.sql('INSERT INTO outage_notices(owner,binding,revision) VALUES(?,?,?)').run(owner,binding,token());
      }
      if(test){
        p.sql('UPDATE outage_notices SET testAt=?,testAfter=?,revision=? WHERE owner=?')
          .run(now,now+interval,token(),owner);
      }else{
        p.sql('UPDATE outage_notices SET enabledAt=?,testAt=NULL,revision=? WHERE owner=?')
          .run(body.enabled?row?.enabledAt??now:null,token(),owner);
      }
      return this.read(user);
    });
  }

  #pending(now,{cursor=0,deferred=null}={}){
    const p=this.#p;
    const query=p.sql(`SELECT e.seq,e.node,e.detectedAt FROM outage_events e JOIN nodes n ON n.id=e.node
      WHERE e.recoveredAt IS NULL AND e.seq>:cursor AND ${active} ORDER BY e.seq DESC`);
    for(const row of query.iterate({now,cursor}))if(registered(p,row.node))return row;
    if(!deferred)return;
    const held=p.sql(`SELECT e.seq,e.node,e.detectedAt FROM outage_events e JOIN nodes n ON n.id=e.node
      WHERE e.recoveredAt IS NULL AND e.seq IN (SELECT value FROM json_each(:deferred)) AND ${active}
      ORDER BY e.seq DESC`);
    for(const row of held.iterate({now,deferred}))if(registered(p,row.node))return row;
  }
  #due(now,limit){
    const p=this.#p;
    if(!p.sql('SELECT 1 FROM outage_notices WHERE enabledAt IS NOT NULL OR testAt IS NOT NULL LIMIT 1').get())return [];
    const head=this.#pending(now)?.seq??0;
    const due=p.sql(`SELECT owner,testAt,cursor,deferred FROM outage_notices WHERE testAt IS NOT NULL
      OR (enabledAt IS NOT NULL AND nextAt<=:now AND (cursor<:head OR (:head>0 AND deferred IS NOT NULL)))
      ORDER BY coalesce(testAt,nextAt),owner`);
    const result=[];
    for(const row of due.iterate({now,head})){
      if(row.testAt!==null||row.cursor<head||this.#pending(now,row))result.push(row);
      if(result.length===limit)break;
    }
    return result;
  }
  #reserve(owner,now){
    const p=this.#p;
    return p.transaction(()=>{
      const row=this.#settings(owner);
      if(!row||!eligible(p.access.identity(owner))||this.#delivery.binding(owner)!==row.binding){
        p.sql('DELETE FROM outage_notices WHERE owner=?').run(owner);
        return;
      }
      const test=testing(row,now);
      if(test){
        p.sql('UPDATE outage_notices SET testAt=NULL,testAfter=? WHERE owner=?').run(now+interval,owner);
      }else{
        if(row.testAt!==null)p.sql('UPDATE outage_notices SET testAt=NULL WHERE owner=?').run(owner);
        if(row.enabledAt===null||row.nextAt>now)return;
        const pending=this.#pending(now,row);
        if(!pending)return;
        // Advancing over another Mac in maintenance must not acknowledge its
        // suppressed outage. Keep only those gaps until recovery or delivery.
        const head=Math.max(pending.seq,row.cursor);
        const held=p.sql(`SELECT e.seq FROM outage_events e JOIN nodes n ON n.id=e.node
          WHERE e.recoveredAt IS NULL AND e.seq<=:head
            AND (e.seq>:cursor OR e.seq IN (SELECT value FROM json_each(:deferred)))
            AND NOT (${active})`).all({now,head,cursor:row.cursor,deferred:row.deferred});
        const deferred=held.length?JSON.stringify(held.map(e=>e.seq)):null;
        p.sql('UPDATE outage_notices SET cursor=?,deferred=?,nextAt=? WHERE owner=?')
          .run(head,deferred,now+interval,owner);
      }
      const attempt=token();
      p.sql(`UPDATE outage_notices SET lastKind=?,lastStatus='sending',lastAt=?,attempt=? WHERE owner=?`)
        .run(test?'test':'outage',now,attempt,owner);
      return {kind:test?'outageTest':'outage',attempt};
    });
  }

  async tick(){
    this.sweep();
    await this.#delivery.tick((now,limit)=>this.#due(now,limit),(owner,now)=>this.#reserve(owner,now));
  }
  close(){this.#delivery.close();}
}
