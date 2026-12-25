import {randomUUID} from 'node:crypto';
import {check} from './pool.mjs';
import {only} from './device-settings.mjs';
import {normalizeCalendar,nextSlots,localDate} from './calendar.mjs';

const days=[1,2,3,4,5,6,7];
const day=86400000;
export function prepareReports(p){
  p.db.exec(`CREATE TABLE IF NOT EXISTS duty_schedule(owner TEXT PRIMARY KEY,revision TEXT,enabled INTEGER,calendar TEXT,due INTEGER,lastDay TEXT);
    CREATE TABLE IF NOT EXISTS duty_reports(owner TEXT,date TEXT,zone TEXT,at INTEGER,summary TEXT,details TEXT,
    PRIMARY KEY(owner,date,zone));`);
}
export function getReports(p,user){
  const r=p.sql('SELECT * FROM duty_schedule WHERE owner=?').get(user.id);
  const history=p.sql('SELECT date,zone,at,summary FROM duty_reports WHERE owner=? ORDER BY at DESC LIMIT 30').all(user.id);
  return {revision:r?.revision||'initial',enabled:!!r?.enabled,calendar:r?JSON.parse(r.calendar):{time:'09:00',zone:'Asia/Shanghai',days},due:r?.due,history};
}
export function configureReport(p,user,d){
  const old=getReports(p,user);
  check(only(d,['revision','enabled','calendar'])&&typeof d.enabled==='boolean','请核对汇报参数');
  check(d.revision===old.revision,'汇报计划已变化，请刷新',409);
  const calendar=normalizeCalendar(d.calendar);
  const due=d.enabled?nextSlots(calendar,p.clock(),1)[0]:null;
  p.sql(`INSERT INTO duty_schedule(owner,revision,enabled,calendar,due) VALUES(?,?,?,?,?)
    ON CONFLICT(owner) DO UPDATE SET revision=excluded.revision,enabled=excluded.enabled,calendar=excluded.calendar,due=excluded.due`)
    .run(user.id,randomUUID(),+d.enabled,JSON.stringify(calendar),due);
  p.access.audit(user,'oncall/briefing',d.enabled?calendar.zone+' '+calendar.time:'off');
  return {note:d.enabled?'已保存部门汇报计划':'已关闭部门汇报'};
}
export function parseSchedule(text){
  const m=/^(?:请|帮我)?每天\s*(上午|下午|晚上|早上)?\s*(\d{1,2}|[一二三四五六七八九十]|十[一二])(?:点(?:整|半)?|[:：]\d\d)\s*(?:向我|给我)?(?:汇总|汇报|总结|发送)(?:所有|各|全部)?部门(?:昨天|昨日|前一天)(?:完成)?的?(?:工作|任务)(?:情况|日报)?(?:[，,]?并?发送给我)?[。！]?$/.exec(text);
  if(!m)return;
  let hour=Number(m[2]);
  if(Number.isNaN(hour))hour=['零','一','二','三','四','五','六','七','八','九','十','十一','十二'].indexOf(m[2]);
  if(m[1]){
    check(hour>=1&&hour<=12,'请核对上午或下午时间');
    hour=hour%12+(['下午','晚上'].includes(m[1])?12:0);
  }
  const min=text.match(/[:：](\d\d)/)?.[1]||(text.includes('点半')?'30':'00');
  return normalizeCalendar({time:String(hour).padStart(2,'0')+':'+min,zone:'Asia/Shanghai',days});
}

// Count completed attempts by the department frozen at claim time. A failed
// attempt followed by a successful retry must not count as two deliveries.
export function buildReport(p,calendar,at){
  const today=localDate(calendar,at),wall=Date.parse(today+'T00:00:00Z');
  const date=new Date(wall-day).toISOString().slice(0,10);
  const groups=new Map();
  for(const d of p.sql('SELECT id,name FROM org_departments WHERE archived=0').all()){
    groups.set(d.id,{id:d.id,name:d.name,completed:0,failed:0,uncertain:0});
  }
  const rows=p.sql(`SELECT a.endedAt,a.outcome,coalesce(l.department,g.department,'') department
    FROM job_attempts a LEFT JOIN ledger_entries l ON a.jobId=l.jobId AND a.attempt=l.attempt
    LEFT JOIN grants g ON g.job=a.jobId WHERE a.endedAt>=? AND a.endedAt<?`).iterate(wall-2*day,wall+day);
  for(const row of rows){
    if(localDate(calendar,row.endedAt)!==date)continue;
    const id=row.department;
    if(!groups.has(id))groups.set(id,{id,name:id||'未归属',completed:0,failed:0,uncertain:0});
    const bucket=groups.get(id);
    if(row.outcome==='succeeded')bucket.completed++;
    else if(row.outcome==='failed')bucket.failed++;
    else bucket.uncertain++;
  }
  const details=[...groups.values()].sort((a,b)=>b.completed-a.completed||b.failed-a.failed||a.id.localeCompare(b.id));
  const total=k=>details.reduce((s,r)=>s+r[k],0);
  const summary=date+' · '+details.length+' 个部门分组，完成 '+total('completed')+' 项，失败 '+total('failed')+' 次，结果不明 '+total('uncertain')+' 次。';
  return {date,zone:calendar.zone,summary,details};
}
export function readReport(p,user,d){
  check(only(d,['date','zone'])&&typeof d.date==='string'&&typeof d.zone==='string','请核对汇报日期');
  const r=p.sql('SELECT * FROM duty_reports WHERE owner=? AND date=? AND zone=?').get(user.id,d.date,d.zone);
  check(r,'报告不存在或已经过期',404);
  return {...r,details:JSON.parse(r.details)};
}
export function deliverReports(duty,now){
  const p=duty.p;
  const rows=p.sql('SELECT * FROM duty_schedule WHERE enabled=1 AND due<=? ORDER BY due LIMIT 50').all(now);
  if(!rows.length)return;
  p.transaction(()=>{
    const cache=new Map();
    for(const r of rows){
      if(p.access.identity(r.owner)?.role!=='admin'){
        p.sql('UPDATE duty_schedule SET enabled=0,due=NULL,revision=? WHERE owner=?').run(randomUUID(),r.owner);
        continue;
      }
      const calendar=JSON.parse(r.calendar);
      // After downtime deliver the latest missed scheduled day only.
      let due=r.due;
      if(localDate(calendar,now)!==localDate(calendar,due)){
        // A new local reporting day may be only 23 hours away. Include a
        // second week when a weekly slot was skipped by a daylight-saving gap.
        for(const window of [9,18]){
          const latest=nextSlots(calendar,now-window*day,10).filter(t=>t<=now).at(-1);
          if(latest!=null){due=Math.max(due,latest);break;}
        }
      }
      const key=calendar.zone+'|'+localDate(calendar,due);
      if(!cache.has(key))cache.set(key,buildReport(p,calendar,due));
      const v=cache.get(key);
      const insert=p.sql('INSERT OR IGNORE INTO duty_reports VALUES(?,?,?,?,?,?)')
        .run(r.owner,v.date,v.zone,now,v.summary,JSON.stringify(v.details));
      if(insert.changes){
        duty.dialogue(r.owner,'部门日报',v.summary,'main','report');
        p.sql(`DELETE FROM duty_reports WHERE owner=? AND rowid NOT IN
          (SELECT rowid FROM duty_reports WHERE owner=? ORDER BY at DESC,rowid DESC LIMIT 30)`).run(r.owner,r.owner);
      }
      p.sql('UPDATE duty_schedule SET due=?,lastDay=? WHERE owner=?').run(nextSlots(calendar,now,1)[0],v.date,r.owner);
    }
  });
}
