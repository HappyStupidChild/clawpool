import {createHash,randomBytes} from 'node:crypto';
import {check} from './pool.mjs';
import {followList} from './follows.mjs';

const interval=60_000, maxAge=15*60_000, concurrency=16;
const token=()=>randomBytes(32).toString('hex');
const version=value=>typeof value==='string'&&/^[0-9a-f]{64}$/.test(value);
const eligible=user=>user&&['employee','operator','admin'].includes(user.role)&&
  (user.role!=='employee'||!!user.department);
const exact=(body,keys)=>body&&typeof body==='object'&&!Array.isArray(body)&&
  Object.keys(body).length===keys.length&&keys.every(key=>Object.hasOwn(body,key));

// A test has an empty job key. The rest of the queue is bounded by the 30
// personal follows. Store only IDs and coarse notification kinds here. The
// destination and credential are owned exclusively by the server transport.
function prepare(pool){
  pool.db.exec(`CREATE TABLE IF NOT EXISTS follow_notices(
      owner TEXT PRIMARY KEY,binding TEXT NOT NULL,revision TEXT NOT NULL,
      mode TEXT NOT NULL CHECK(mode IN ('off','attention','finished')),
      testAfter INTEGER NOT NULL DEFAULT 0,nextAt INTEGER NOT NULL DEFAULT 0,
      lastKind TEXT,lastStatus TEXT,lastAt INTEGER,attempt TEXT
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS follow_notice_queue(
      owner TEXT NOT NULL,job TEXT NOT NULL,kind TEXT NOT NULL,at INTEGER NOT NULL,due INTEGER NOT NULL,
      PRIMARY KEY(owner,job)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS notice_due ON follow_notice_queue(due,owner);
    CREATE INDEX IF NOT EXISTS notice_job ON follow_notice_queue(job);
    CREATE TRIGGER IF NOT EXISTS notice_owner_removed AFTER DELETE ON follow_notices BEGIN
      DELETE FROM follow_notice_queue WHERE owner=old.owner;
    END;
    CREATE TRIGGER IF NOT EXISTS notice_unfollow AFTER DELETE ON job_follows BEGIN
      DELETE FROM follow_notice_queue WHERE owner=old.owner AND job=old.job;
    END;
    CREATE TRIGGER IF NOT EXISTS notice_seen AFTER UPDATE OF unread ON job_follows WHEN new.unread=0 BEGIN
      DELETE FROM follow_notice_queue WHERE owner=new.owner AND job=new.job;
    END;
    CREATE TRIGGER IF NOT EXISTS notice_resolved AFTER INSERT ON resolutions BEGIN
      DELETE FROM follow_notice_queue WHERE job=new.job;
    END;
    CREATE TRIGGER IF NOT EXISTS notice_transition AFTER UPDATE OF status ON jobs
    WHEN old.status IS NOT new.status AND EXISTS(SELECT 1 FROM job_follows WHERE job=new.id)
    BEGIN
      DELETE FROM follow_notice_queue WHERE job=new.id;
      INSERT INTO follow_notice_queue(owner,job,kind,at,due)
        SELECT f.owner,new.id,CASE WHEN new.status IN ('failed','review') THEN 'attention' ELSE 'finished' END,
          new.updatedAt,max(n.nextAt,new.updatedAt)
        FROM job_follows f JOIN follow_notices n ON n.owner=f.owner
        WHERE f.job=new.id AND n.mode<>'off' AND
          (new.status IN ('failed','review') OR (n.mode='finished' AND new.status IN ('succeeded','cancelled')));
    END;`);
}

export class FollowNotices {
  #pool;
  #transport;
  #salt=token();
  #active=new Map();
  #closed=false;

  constructor(pool,transport=null){
    this.#pool=pool;
    this.#transport=pool.demo?null:transport;
    prepare(pool);
    pool.transaction(()=>{
      const entries=pool.sql('SELECT owner,binding FROM follow_notices WHERE owner>? ORDER BY owner LIMIT 256');
      let cursor='';
      // Reconcile every saved opt-in on startup, including idle accounts.
      // A later reconfiguration back to an old topic must not restore consent.
      for(;;){
        const rows=entries.all(cursor);
        for(const row of rows)if(this.#binding(row.owner)!==row.binding||
          !eligible(pool.access.identity(row.owner)))this.#forget(row.owner);
        if(rows.length<256)break;
        cursor=rows.at(-1).owner;
      }
      // The provider may already have accepted a request during shutdown.
      pool.sql(`UPDATE follow_notices SET lastStatus='unknown',attempt=NULL WHERE lastStatus='sending'`).run();
    });
  }

  #binding(owner){
    const value=this.#transport?.binding(owner);
    return version(value)?value:null;
  }
  #forget(owner){
    this.#pool.sql('DELETE FROM follow_notices WHERE owner=?').run(owner);
  }
  #settings(owner){
    return this.#pool.sql('SELECT * FROM follow_notices WHERE owner=?').get(owner);
  }
  #context(user){
    const actor=this.#pool.access.identity(user?.id);
    check(eligible(actor)&&actor.role===user.role&&actor.department===user.department,
      '当前账号无权设置任务提醒',403);
    const owner=actor.id,binding=this.#binding(owner);
    if(!binding)return {owner,binding:null};
    const existing=this.#settings(owner);
    const row=existing?.binding===binding?existing:null;
    // A GET does not register an account. An unsaved version is bound to
    // this controller process, account and destination without revealing it.
    const revision=row?.revision??createHash('sha256').update(this.#salt+owner+binding).digest('hex');
    return {owner,binding,row,revision};
  }

  read(user){
    const {owner,binding,row,revision}=this.#context(user),now=this.#pool.clock();
    if(!binding)return {available:false,mode:'off',revision:null,last:null,testAfter:0,now};
    let last=row?.lastStatus?{kind:row.lastKind,status:row.lastStatus,at:row.lastAt}:null;
    const pending=row&&this.#pool.sql(`SELECT kind,at FROM follow_notice_queue WHERE owner=? AND at>=?
      ORDER BY job='' DESC,kind='attention' DESC,at DESC LIMIT 1`).get(owner,now-maxAge);
    // A second task can finish in the same millisecond as a prior delivery
    // or while it is in flight. Show the new batch even when the earlier
    // receipt arrives later. A test takes precedence over that older work.
    if(pending&&(pending.kind==='test'||!last||
      last.status!=='sending'&&(last.kind!=='test'||pending.at>last.at)))
      last={kind:pending.kind,status:'queued',at:pending.at};
    return {available:true,mode:row?.mode??'off',revision,last,testAfter:row?.testAfter??0,now};
  }

  change(user,body){
    const p=this.#pool;
    return p.transaction(()=>{
      const {owner,binding,row,revision}=this.#context(user);
      check(binding&&!this.#closed,'当前账号没有可用的手机提醒通道',403);
      const testing=body?.action==='test';
      check(exact(body,testing?['action','revision']:['action','revision','mode'])&&
        (testing||body.action==='set'&&['off','attention','finished'].includes(body.mode))&&
        version(body.revision),'请核对提醒方式和设置版本');
      check(revision===body.revision,'提醒设置已变化，请刷新后重新确认',409);
      const now=p.clock(),mode=testing?row?.mode??'off':body.mode;
      if(testing)check(!(row?.testAfter>now||row?.lastStatus==='sending'&&row.lastKind==='test'),
        '请稍后再测试，每分钟最多一次',429);
      if(!row){
        this.#forget(owner);
        p.sql('INSERT INTO follow_notices(owner,binding,revision,mode) VALUES(?,?,?,?)')
          .run(owner,binding,token(),mode);
      }else{
        if(mode!==row.mode||!testing&&mode==='off')
          p.sql('DELETE FROM follow_notice_queue WHERE owner=?').run(owner);
        p.sql('UPDATE follow_notices SET revision=?,mode=? WHERE owner=?').run(token(),mode,owner);
      }
      if(testing){
        p.sql('UPDATE follow_notices SET testAfter=? WHERE owner=?').run(now+interval,owner);
        p.sql(`INSERT OR REPLACE INTO follow_notice_queue VALUES(?,'','test',?,?)`).run(owner,now,now);
      }
      return this.read(user);
    });
  }

  #reserve(owner,now){
    const p=this.#pool;
    return p.transaction(()=>{
      const row=this.#settings(owner),actor=p.access.identity(owner);
      if(!row||!eligible(actor)||this.#binding(owner)!==row.binding){
        this.#forget(owner);
        return;
      }
      const due=p.sql('SELECT job,kind,at FROM follow_notice_queue WHERE owner=? AND due<=?').all(owner,now);
      const fresh=due.filter(item=>item.at>=now-maxAge);
      let kind;
      if(fresh.some(item=>item.kind==='test')){
        kind='test';
        p.sql("DELETE FROM follow_notice_queue WHERE owner=? AND job=''").run(owner);
        p.sql('UPDATE follow_notices SET testAfter=? WHERE owner=?').run(now+interval,owner);
      }else{
        // A clock adjustment may leave out-of-order due times in a batch.
        if(row.nextAt>now){
          p.sql("UPDATE follow_notice_queue SET due=? WHERE owner=? AND job<>'' AND due<?")
            .run(row.nextAt,owner,row.nextAt);
          return;
        }
        // Consume the whole batch before any network call. Recheck the
        // caller's current grants and unread versions at the last moment.
        p.sql('DELETE FROM follow_notice_queue WHERE owner=? AND due<=?').run(owner,now);
        if(!fresh.length||row.mode==='off')return;
        const unread=new Set(followList(p,actor,true).items.filter(j=>j.unread).map(j=>j.id));
        const items=fresh.filter(item=>unread.has(item.job));
        if(!items.length)return;
        kind=items.some(item=>item.kind==='attention')?'attention':'finished';
        if(kind==='finished'&&row.mode!=='finished')return;
        p.sql('UPDATE follow_notices SET nextAt=? WHERE owner=?').run(now+interval,owner);
      }
      const attempt=token();
      p.sql(`UPDATE follow_notices SET lastKind=?,lastStatus='sending',lastAt=?,attempt=?
         WHERE owner=?`).run(kind,now,attempt,owner);
      return {kind,attempt};
    });
  }

  async #send(owner,now){
    if(this.#closed||this.#active.has(owner)||this.#active.size>=concurrency)return;
    const item=this.#reserve(owner,now);
    if(!item)return;
    const controller=new AbortController();
    this.#active.set(owner,controller);
    let status='unknown';
    try{
      const result=await this.#transport.publish(owner,item.kind,controller.signal);
      if(result==='accepted'||result==='rejected')status=result;
    }catch{
      // Do not log or persist transport errors. They may include credentials.
    }finally{
      this.#active.delete(owner);
    }
    if(this.#closed)return;
    const p=this.#pool;
    p.sql(`UPDATE follow_notices SET lastStatus=?,lastAt=?,attempt=NULL WHERE owner=? AND attempt=?`)
      .run(status,p.clock(),owner,item.attempt);
  }

  async tick(){
    if(this.#closed||!this.#transport||this.#active.size>=concurrency||this.#pool.db.isTransaction)return;
    const now=this.#pool.clock();
    const owners=this.#pool.sql(`SELECT DISTINCT owner FROM follow_notice_queue
      WHERE due<=? ORDER BY due,owner LIMIT ?`).all(now,concurrency);
    await Promise.all(owners.map(({owner})=>this.#send(owner,now)));
  }

  close(){
    this.#closed=true;
    for(const controller of this.#active.values())controller.abort();
    this.#active.clear();
  }
}
