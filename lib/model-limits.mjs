import {randomUUID} from 'node:crypto';
import {check} from './pool.mjs';
import {only} from './device-settings.mjs';
import {monthRange,currentMonth} from './calendar.mjs';

const zone='Asia/Shanghai';
const tokenField=v=>v===null||Number.isSafeInteger(v)&&v>0;
const amount=v=>v===null||Number.isFinite(v)&&v>=0.000001&&v<=1000000000;
const fields=['runs','tokens','usd'];
const hit=(rule,used)=>fields.filter(k=>rule[k]!=null&&used[k]>=rule[k]-(k==='usd'?1e-10:0));
const key=(type,id)=>type+':'+id;
const empty=()=>({runs:0,tokens:0,usd:0,missingTokens:0,missingCost:0});

// A claim consumes one attempt immediately. Token and USD checks only use
// reconciled receipts, never the budget reminder setting or an estimated prompt.
export class ModelLimits{
  constructor(p){
    this.p=p;p.modelLimits=this;
    p.db.exec(`CREATE TABLE IF NOT EXISTS model_limits(
      type TEXT, subject TEXT, revision TEXT, runs INTEGER, tokens INTEGER, usd REAL, actor TEXT, at INTEGER,
      PRIMARY KEY(type,subject)) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS model_claim_month ON ledger_entries(claimedAt);
      CREATE TABLE IF NOT EXISTS studio_calls(
        id TEXT PRIMARY KEY, actor TEXT, provider TEXT, model TEXT, started INTEGER, rate TEXT,
        ended INTEGER, ok INTEGER, tokens INTEGER, usd REAL);
      CREATE INDEX IF NOT EXISTS studio_calls_month ON studio_calls(started);
      CREATE TEMP TABLE IF NOT EXISTS model_meter(
        month TEXT, type TEXT, subject TEXT, runs INTEGER, tokens INTEGER, usd REAL, missingTokens INTEGER, missingCost INTEGER,
        PRIMARY KEY(month,type,subject)) WITHOUT ROWID;
      CREATE TEMP TABLE IF NOT EXISTS meter_ready(month TEXT PRIMARY KEY);
      CREATE TEMP TRIGGER IF NOT EXISTS meter_invalidate AFTER DELETE ON main.ledger_entries BEGIN
        DELETE FROM meter_ready;
      END;`);
    for(const [kind,id] of [['department','NEW.department'],['agent',"NEW.node||'/'||NEW.agent"],['user',"(SELECT substr(owner,6) FROM grants WHERE job=NEW.jobId AND owner GLOB 'user:*')"]]){
      for(const op of ['INSERT','UPDATE']){
        const delta=op==='INSERT'?['1','0','0','1','1']:
          ['0','COALESCE((SELECT tokens FROM usage_runs WHERE jobId=NEW.jobId AND attempt=NEW.attempt),0)','coalesce(NEW.costUsd,0)',
            '-EXISTS(SELECT 1 FROM usage_runs WHERE jobId=NEW.jobId AND attempt=NEW.attempt AND tokens IS NOT NULL)','-(NEW.costUsd IS NOT NULL)'];
        // Asia/Shanghai has been UTC+08 throughout the supported billing period.
        p.db.exec(`CREATE TEMP TRIGGER IF NOT EXISTS meter_${kind}_${op} AFTER ${op} ON main.ledger_entries
          WHEN ${op==='INSERT'?'1':'OLD.recordedAt IS NULL AND NEW.recordedAt IS NOT NULL'} AND EXISTS(SELECT 1 FROM meter_ready) BEGIN
          INSERT INTO model_meter SELECT month,'${kind}',${id},${delta.join(',')} FROM meter_ready
            WHERE month=strftime('%Y-%m',NEW.claimedAt/1000,'unixepoch','+8 hours') AND ${id} IS NOT NULL
          ON CONFLICT(month,type,subject) DO UPDATE SET
            runs=runs+excluded.runs,tokens=tokens+excluded.tokens,usd=usd+excluded.usd,
            missingTokens=missingTokens+excluded.missingTokens,missingCost=missingCost+excluded.missingCost;
          END;`);
      }
    }
  }
  // Build an in-memory per-month index only when a limit exists. Its updates
  // participate in the same SQLite transaction as claims and receipts.
  prepare(now){
    const p=this.p,month=currentMonth(zone,now);
    if(p.sql('SELECT 1 FROM meter_ready WHERE month=?').get(month))return month;
    const {from,until}=monthRange(month,zone);
    p.transaction(()=>{
      p.db.exec('DELETE FROM model_meter;DELETE FROM meter_ready;');
      for(const [kind,value] of [['department','e.department'],['agent',"e.node||'/'||e.agent"],['user',"CASE WHEN g.owner GLOB 'user:*' THEN substr(g.owner,6) END"]]){
        p.sql(`INSERT INTO model_meter SELECT ?,'${kind}',${value},count(*),total(u.tokens),total(e.costUsd),
          count(*)-count(u.tokens),count(*)-count(e.costUsd)
          FROM ledger_entries e LEFT JOIN usage_runs u USING(jobId,attempt) LEFT JOIN grants g ON g.job=e.jobId
          WHERE e.claimedAt>=? AND e.claimedAt<? AND (${value}) IS NOT NULL GROUP BY 3`).run(month,from,until);
      }
      p.sql(`INSERT INTO model_meter
        SELECT ?,'user',actor,count(*),total(tokens),total(usd),count(*)-count(tokens),count(*)-count(usd)
        FROM studio_calls WHERE started>=? AND started<? GROUP BY actor
        ON CONFLICT(month,type,subject) DO UPDATE SET
          runs=runs+excluded.runs,tokens=tokens+excluded.tokens,usd=usd+excluded.usd,
          missingTokens=missingTokens+excluded.missingTokens,missingCost=missingCost+excluded.missingCost`)
        .run(month,from,until);
      p.sql('INSERT INTO meter_ready VALUES(?)').run(month);
    });
    return month;
  }
  rules(now){
    const p=this.p;
    if(!p.sql('SELECT 1 FROM model_limits LIMIT 1').get())return [];
    const month=this.prepare(now);
    return p.sql('SELECT * FROM model_limits ORDER BY at DESC,type,subject').all().map(rule=>{
      const used=p.sql('SELECT runs,tokens,usd,missingTokens,missingCost FROM model_meter WHERE month=? AND type=? AND subject=?')
        .get(month,rule.type,rule.subject)??empty();
      return {...rule,used,reached:hit(rule,used)};
    });
  }
  blocker(now){
    const p=this.p;
    if(!p.sql('SELECT 1 FROM model_limits LIMIT 1').get())return;
    const month=this.prepare(now);
    const stopped=new Set(p.sql(`SELECT r.type,r.subject FROM model_limits r JOIN model_meter m USING(type,subject)
      WHERE m.month=? AND (m.runs>=r.runs OR m.tokens>=r.tokens OR m.usd>=r.usd-1e-10)`)
      .all(month).map(v=>key(v.type,v.subject)));
    if(!stopped.size)return;
    const account=this.p.ledger.accounting;
    return (job,n,agent)=>{
      const id=n.id+'/'+agent;
      const dept=job.department||account.nodeDepartments.get(id)||account.departments.get(agent)||n.department;
      return stopped.has(job.owner)||stopped.has(key('agent',id))||!!dept&&stopped.has(key('department',dept));
    };
  }
  targets(){
    const p=this.p,a=p.ledger.accounting,nodes=p.nodes({readOnly:true}),users=p.access.users(true);
    const departments=new Set([...a.departments.values(),...a.nodeDepartments.values(),...users.map(u=>u.department),...nodes.map(n=>n.department)]);
    return {
      user:[{id:'admin',label:'admin'},...users.filter(u=>u.role!=='viewer').map(u=>({id:u.id,label:u.displayName?u.displayName+' · '+u.id:u.id}))],
      department:[...departments].filter(Boolean).sort().map(id=>({id,label:id})),
      agent:nodes.filter(n=>!n.mock&&p.enabled.has(n.id)).flatMap(n=>(n.machine?.agents||n.agents.map(id=>({id}))).map(a=>({
        id:n.id+'/'+a.id,label:n.id+'/'+a.id+(a.name?' · '+a.name:'')
      })))
    };
  }
  view(){
    const now=this.p.clock();
    return {month:currentMonth(zone,now),zone,targets:this.targets(),items:this.rules(now)};
  }
  change(u,d){
    const p=this.p,{type,subject,revision,runs,tokens,usd}=d;
    check(only(d,['type','subject','revision','runs','tokens','usd','remove'])&&
      ['agent','department','user'].includes(type)&&typeof subject==='string'&&!!subject&&
      (d.remove===undefined||d.remove===true),'请检查限额对象');
    const old=p.sql('SELECT * FROM model_limits WHERE type=? AND subject=?').get(type,subject);
    check((old?.revision??'initial')===revision,'限额已经变更，请刷新',409);
    if(d.remove){
      check(old,'未找到对应限额',404);
      p.sql('DELETE FROM model_limits WHERE type=? AND subject=?').run(type,subject);
    }else{
      check(this.targets()[type].some(x=>x.id===subject),'请选择在用账号、部门或设备智能体',409);
      check(tokenField(runs)&&tokenField(tokens)&&amount(usd)&&[runs,tokens,usd].some(v=>v!==null),'至少填写一个正数，次数和 Token 必须为整数，费用范围为 0.000001 至 10 亿美元');
      p.sql('INSERT OR REPLACE INTO model_limits VALUES(?,?,?,?,?,?,?,?)').run(type,subject,randomUUID(),runs,tokens,usd,u.id,p.clock());
    }
    p.access.audit(u,d.remove?'models/limit/remove':'models/limit',key(type,subject)+(d.remove?'':` · ${runs??'-'} 次 · ${tokens??'-'} Token · ${usd??'-'} USD`));
    return {ok:true};
  }
}
