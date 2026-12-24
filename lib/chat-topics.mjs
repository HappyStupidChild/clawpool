import {randomUUID} from 'node:crypto';
import {check} from './pool.mjs';

// Topic IDs belong to a single private room. Worker session keys never leave
// the assignment path. Keep each topic's exact roster for drift checks.
export class ChatTopics {
  constructor(p){
    this.p=p;
    p.db.exec(`CREATE TABLE IF NOT EXISTS chat_topics(
      room TEXT REFERENCES chat_rooms(id),epoch TEXT,title TEXT,members TEXT,updated INTEGER,
      PRIMARY KEY(room,epoch)) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS chat_topics_order ON chat_topics(room,updated DESC);
      CREATE INDEX IF NOT EXISTS chat_topic_turns ON chat_turns(room,epoch,created);`);
  }
  current(r){
    return {id:r.epoch,title:this.p.sql('SELECT title FROM chat_topics WHERE room=? AND epoch=?').get(r.id,r.epoch)?.title||'初始话题'};
  }
  remember(r,title=this.current(r).title){
    const p=this.p;
    p.sql(`INSERT INTO chat_topics VALUES(?,?,?,?,?)
      ON CONFLICT(room,epoch) DO UPDATE SET title=excluded.title,updated=excluded.updated`)
      .run(r.id,r.epoch,title,JSON.stringify(r.members),p.clock());
  }
  eligible(r,roster,members){
    if(members!==JSON.stringify(r.members))return false;
    return r.members.every(m=>roster.some(a=>a.key===m.key&&(a.device??null)===m.device));
  }
  list(r,roster,page=1){
    const p=this.p;
    check(Number.isSafeInteger(page)&&page>=1&&page<=10000,'请核对话题页码');
    const rows=p.sql(`SELECT epoch,title,members,updated FROM chat_topics WHERE room=? AND epoch<>?
      ORDER BY updated DESC,epoch LIMIT 11 OFFSET ?`).all(r.id,r.epoch,(page-1)*10);
    const stats=p.sql(`SELECT a.target,count(*) requests,sum(j.status='succeeded') done,
      sum(a.session IS NOT NULL AND j.attempts>0) nativeRuns,max(j.updatedAt) lastAt
      FROM chat_turns t JOIN chat_answers a ON a.turn=t.id JOIN jobs j ON j.id=a.job
      WHERE t.room=? AND t.epoch=? GROUP BY a.target ORDER BY a.target`);
    const item=x=>({id:x.epoch,title:x.title,updated:x.updated,current:x.epoch===r.epoch,
      compatible:this.eligible(r,roster,x.members),agents:stats.all(r.id,x.epoch)});
    return {revision:r.revision,page,more:rows.length>10,items:[
      item({epoch:r.epoch,title:this.current(r).title,members:JSON.stringify(r.members),updated:r.updated}),
      ...rows.slice(0,10).map(item)]};
  }
  change(r,d,roster,isTitle){
    const p=this.p;
    check(!r.archived,'请先恢复已归档的会话',409);
    check(['new','rename','resume'].includes(d.action),'请选择话题操作');
    if(d.action==='resume'){
      const next=typeof d.topic==='string'&&p.sql('SELECT * FROM chat_topics WHERE room=? AND epoch=?').get(r.id,d.topic);
      check(next&&next.epoch!==r.epoch&&this.eligible(r,roster,next.members),'话题不存在、成员或设备身份已变化',409);
      this.remember(r);
      r.epoch=next.epoch;
    }else{
      check(isTitle(d.title),'请输入 1 至 64 字的话题名称');
      if(d.action==='new'){
        check(this.eligible(r,roster,JSON.stringify(r.members)),'请先更新成员与设备',409);
        this.remember(r);
        r.epoch=randomUUID();
      }
      this.remember(r,d.title.trim());
    }
    p.sql('UPDATE chat_rooms SET epoch=?,updated=?,revision=revision+1 WHERE id=?').run(r.epoch,p.clock(),r.id);
    return {room:r.id};
  }
}
