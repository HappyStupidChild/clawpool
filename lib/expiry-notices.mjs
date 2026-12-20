import {check} from './pool.mjs';
import {NoticeDelivery,token,version,interval,maxAge,exact} from './notice-delivery.mjs';

const day=86_400_000,week=7*day;
const eligible=user=>user?.role==='admin';
const testing=(row,now)=>row?.testAt!=null&&row.testAt>=now-maxAge;

// A single calendar entry per application, independent of subscriber count.
// It starts at stage 0. Each boundary replaces it with a higher sequence.
// Keep the subscriber's cursor when disabled, remove it with the account.
function prepare(p){
  const schedule=`INSERT INTO expiry_notice_events(app,tokenVersion,expiresAt,stage,dueAt)
    SELECT new.id,new.tokenVersion,new.expiresAt,0,new.expiresAt-${week}
    WHERE new.revokedAt IS NULL AND EXISTS(SELECT 1 FROM expiry_notices WHERE cursor IS NOT NULL);`;
  p.db.exec(`CREATE TABLE IF NOT EXISTS expiry_notices(
      owner TEXT PRIMARY KEY,binding TEXT NOT NULL,revision TEXT NOT NULL,
      enabledAt INTEGER,cursor INTEGER,testAt INTEGER,
      testAfter INTEGER NOT NULL DEFAULT 0,nextAt INTEGER NOT NULL DEFAULT 0,
      lastKind TEXT,lastStatus TEXT,lastAt INTEGER,attempt TEXT
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS expiry_notice_events(
      seq INTEGER PRIMARY KEY AUTOINCREMENT,app TEXT UNIQUE NOT NULL,tokenVersion INTEGER NOT NULL,
      expiresAt INTEGER NOT NULL,stage INTEGER NOT NULL,dueAt INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS expiry_notice_tracking ON expiry_notices(cursor) WHERE cursor IS NOT NULL;
    CREATE INDEX IF NOT EXISTS expiry_notice_due ON expiry_notice_events(dueAt);
    CREATE INDEX IF NOT EXISTS expiry_notice_latest ON expiry_notice_events(seq) WHERE stage>0;
    CREATE TRIGGER IF NOT EXISTS expiry_notice_issue AFTER INSERT ON apps BEGIN
      ${schedule}
    END;
    CREATE TRIGGER IF NOT EXISTS expiry_notice_change AFTER UPDATE OF tokenVersion,expiresAt,revokedAt ON apps
    WHEN new.tokenVersion<>old.tokenVersion OR new.expiresAt<>old.expiresAt OR new.revokedAt IS NOT old.revokedAt BEGIN
      DELETE FROM expiry_notice_events WHERE app=old.id;
      ${schedule}
    END;
    CREATE TRIGGER IF NOT EXISTS expiry_notice_remove AFTER DELETE ON apps BEGIN
      DELETE FROM expiry_notice_events WHERE app=old.id;
    END;
    CREATE TRIGGER IF NOT EXISTS expiry_notice_forget AFTER DELETE ON expiry_notices
    WHEN NOT EXISTS(SELECT 1 FROM expiry_notices WHERE cursor IS NOT NULL) BEGIN
      DELETE FROM expiry_notice_events;
    END;`);
}

export class ExpiryNotices {
  #p;
  #delivery;
  constructor(p,transport=null){
    this.#p=p;
    prepare(p);
    this.#delivery=new NoticeDelivery(p,transport,'expiry_notices');
    this.#delivery.reconcile(eligible);
  }

  #settings(owner){
    return this.#p.sql('SELECT * FROM expiry_notices WHERE owner=?').get(owner);
  }
  #context(user){
    const actor=this.#p.access.identity(user?.id);
    check(eligible(actor)&&eligible(user)&&actor.department===user.department,'仅管理员可设置到期提醒',403);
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
      // Project the same window even before the next controller tick. GET
      // must not advance a phase, create a subscription or clear a receipt.
      const pending=this.#p.sql(`SELECT expiresAt FROM expiry_notice_events
        WHERE (dueAt<=:now OR (stage>0 AND seq>:cursor))
        AND expiresAt>:now-${day} AND expiresAt<=:now+${week}
        ORDER BY seq DESC LIMIT 1`).get({now,cursor:row.cursor});
      if(pending){
        const end=pending.expiresAt;
        const at=Math.max(row.enabledAt,end-(end<=now?0:end<=now+day?day:week));
        if(last?.kind!=='test'||at>last.at)last={kind:'expiry',status:'queued',at};
      }
    }
    return {available:true,enabled,revision,last,testAfter:row?.testAfter??0,now};
  }

  change(user,body){
    const p=this.#p;
    return p.transaction(()=>{
      const {owner,binding,row,revision}=this.#context(user);
      check(binding&&!this.#delivery.closed,'当前账号没有可用的到期提醒通道',403);
      const test=body?.action==='test';
      check(exact(body,test?['action','revision']:['action','revision','enabled'])&&
        (test||body.action==='set'&&typeof body.enabled==='boolean')&&version(body.revision),
        '请核对到期提醒开关和设置版本');
      check(body.revision===revision,'到期提醒设置已变化，请刷新后重新确认',409);
      const now=p.clock();
      if(test)check(!(row?.testAfter>now||row?.lastStatus==='sending'&&row.lastKind==='test'),
        '请稍后再测试，每分钟最多一次',429);
      if(!row){
        p.sql('DELETE FROM expiry_notices WHERE owner=?').run(owner);
        p.sql('INSERT INTO expiry_notices(owner,binding,revision) VALUES(?,?,?)').run(owner,binding,token());
      }
      if(test){
        p.sql('UPDATE expiry_notices SET testAt=?,testAfter=?,revision=? WHERE owner=?')
          .run(now,now+interval,token(),owner);
      }else{
        // A null cursor means this account has never opted in. Build the
        // shared calendar only on first opt-in, then keep it current even
        // while muted. A clock rollback and a toggle must never repopulate
        // an expired stage already aged out of the calendar.
        if(body.enabled&&!p.sql('SELECT 1 FROM expiry_notices WHERE cursor IS NOT NULL LIMIT 1').get())
          p.sql(`INSERT INTO expiry_notice_events(app,tokenVersion,expiresAt,stage,dueAt)
            SELECT id,tokenVersion,expiresAt,0,expiresAt-${week} FROM apps
            WHERE revokedAt IS NULL AND expiresAt>?`).run(now-day);
        p.sql('UPDATE expiry_notices SET enabledAt=?,cursor=?,testAt=NULL,revision=? WHERE owner=?')
          .run(body.enabled?row?.enabledAt??now:null,row?.cursor??(body.enabled?0:null),token(),owner);
      }
      return this.read(user);
    });
  }

  #due(now,limit){
    const p=this.#p;
    // In steady state this is one indexed probe. Jump directly to the
    // current phase after downtime. Never replay missed phases or move a
    // calendar entry backwards if the controller's wall clock is adjusted.
    if(p.sql('SELECT 1 FROM expiry_notice_events WHERE dueAt<=? LIMIT 1').get(now)){
      p.transaction(()=>{
        p.sql('DELETE FROM expiry_notice_events WHERE dueAt<=? AND expiresAt<=?').run(now,now-day);
        p.sql(`INSERT OR REPLACE INTO expiry_notice_events(app,tokenVersion,expiresAt,stage,dueAt)
          SELECT app,tokenVersion,expiresAt,
            CASE WHEN expiresAt<=:now THEN 3 WHEN expiresAt<=:now+${day} THEN 2 ELSE 1 END,
            CASE WHEN expiresAt<=:now THEN expiresAt+${day} WHEN expiresAt<=:now+${day} THEN expiresAt
              ELSE expiresAt-${day} END
          FROM expiry_notice_events WHERE dueAt<=:now`).run({now});
      });
    }
    const head=this.#head(now);
    return p.sql(`SELECT owner FROM expiry_notices WHERE testAt IS NOT NULL
      OR (enabledAt IS NOT NULL AND nextAt<=? AND cursor<?)
      ORDER BY coalesce(testAt,nextAt),owner LIMIT ?`).all(now,head,limit);
  }

  #head(now){
    return this.#p.sql(`SELECT coalesce(max(seq),0) seq FROM expiry_notice_events
      WHERE stage>0 AND expiresAt>? AND expiresAt<=?`).get(now-day,now+week).seq;
  }
  #reserve(owner,now){
    const p=this.#p;
    return p.transaction(()=>{
      const row=this.#settings(owner);
      if(!row||!eligible(p.access.identity(owner))||this.#delivery.binding(owner)!==row.binding){
        p.sql('DELETE FROM expiry_notices WHERE owner=?').run(owner);
        return;
      }
      const test=testing(row,now);
      if(test){
        p.sql('UPDATE expiry_notices SET testAt=NULL,testAfter=? WHERE owner=?').run(now+interval,owner);
      }else{
        if(row.testAt!==null)p.sql('UPDATE expiry_notices SET testAt=NULL WHERE owner=?').run(owner);
        if(row.enabledAt===null||row.nextAt>now)return;
        // A grant may be rotated or revoked after selection but before this
        // recipient's turn. Consume only events still present at reservation.
        const head=this.#head(now);
        if(head<=row.cursor)return;
        p.sql('UPDATE expiry_notices SET cursor=?,nextAt=? WHERE owner=?').run(head,now+interval,owner);
      }
      const attempt=token();
      p.sql(`UPDATE expiry_notices SET lastKind=?,lastStatus='sending',lastAt=?,attempt=? WHERE owner=?`)
        .run(test?'test':'expiry',now,attempt,owner);
      return {kind:test?'expiryTest':'expiry',attempt};
    });
  }

  tick(){
    return this.#delivery.tick((now,limit)=>this.#due(now,limit),(owner,now)=>this.#reserve(owner,now));
  }
  close(){this.#delivery.close();}
}
