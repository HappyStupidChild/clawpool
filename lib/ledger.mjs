// Month-end estimates use the allocation and rate card that existed at claim.
// The live /report view deliberately keeps its own repricing semantics.
import {createHash} from 'node:crypto';
import {currentMonth,monthRange} from './calendar.mjs';
import {check,validId} from './pool.mjs';

const buckets=['input','output','cacheRead','cacheWrite'];
const groups=['department','node','agent','model','source'];
const sources=['manual','schedule','trial','app','workflow','integration','other'];
const queries=['month','zone','group','page','quality',...groups];
const quality={unpriced:'reported=1 AND costUsd IS NULL',unreported:'reported=0',legacy:'legacy=1'};
const count=n=>Number.isSafeInteger(n)&&n>=0;
const money=n=>Number.isFinite(n)&&n>=0&&n<=Number.MAX_SAFE_INTEGER;

function freezeRates(ref){
  // Order-insensitive: rearranging the same JSON must not create a new version.
  const lines=[...ref].sort(([a],[b])=>a<b?-1:a>b?1:0).map(([key,row])=>
    [key,Object.fromEntries(buckets.filter(k=>row[k]!==undefined).map(k=>[k,row[k]]))]);
  const prices=JSON.stringify(lines);
  return {ref,prices,version:createHash('sha256').update(prices).digest('hex'),rates:new Map(lines)};
}

function charge(run,rates){
  if(!buckets.every(k=>count(run[k])) || !count(run.tokens) ||
    run.tokens!==buckets.reduce((sum,k)=>sum+run[k],0))return [null,'incomplete_usage'];
  const rate=run.provider && run.model && rates.get(run.provider+'/'+run.model);
  if(!rate || buckets.some(k=>run[k]>0 && rate[k]===undefined))return [null,'missing_rate'];
  const cost=buckets.reduce((sum,k)=>sum+run[k]*(rate[k]??0),0)/1_000_000;
  // A tiny positive amount can also be rounded all the way down to zero.
  if(!money(cost) || (cost===0 && buckets.some(k=>run[k]>0 && rate[k]>0)))return [null,'overflow'];
  return [cost,'priced'];
}

function validateFilter(key,value){
  if(value==='')return;
  if(key==='source')check(sources.includes(value),'执行来源无效');
  else if(key==='department')check(value.length<=100 && value.trim() && value.isWellFormed() &&
    !/[\x00-\x1f\x7f]/.test(value),'部门名称无效');
  else if(key==='model')check(/^[a-zA-Z0-9_.:-]{1,100}\/[a-zA-Z0-9_.:/@+-]{1,200}$/.test(value),'模型名称无效');
  else check(validId(value),'设备或智能体 ID 无效');
}

function options(params,now,all){
  for(const k of params.keys())check(queries.includes(k)&&params.getAll(k).length===1,'未知或重复的月报参数');
  const zone=params.get('zone')??'Asia/Shanghai';
  const range=monthRange(params.get('month')??currentMonth(zone,now),zone);
  const group=params.get('group')??'department';
  check(groups.includes(group),'月报分组无效');
  const raw=all?'1':params.get('page')??'1',page=Number(raw);
  check(/^[1-9]\d{0,14}$/.test(raw)&&Number.isSafeInteger(page*20),'月报页码无效');
  const conditions=[],values=[];
  if(params.has('quality')){
    const key=params.get('quality');
    check(Object.hasOwn(quality,key),'用量完整性筛选无效');
    conditions.push(quality[key]);
  }
  for(const key of groups){
    if(!params.has(key))continue;
    const value=params.get(key);
    validateFilter(key,value);
    if(value==='')conditions.push(key+' IS NULL');
    else{conditions.push(key+'=?');values.push(value);}
  }
  return {range,group,page,where:conditions.length?' WHERE '+conditions.join(' AND '):'',values};
}

function summary(row){
  const {n,reported,succeeded,failed,legacy,priced}=row;
  const knownTokens=count(row.tokenSum)?row.tokenSum:null;
  const knownCostUsd=money(row.costSum)&&!row.overflow?row.costSum:null;
  return {reported,succeeded,failed,uncertain:reported-succeeded-failed,unreported:n-reported,
    legacy,priced,unpriced:reported-priced,tokens:row.tokenCount===n?knownTokens:null,
    knownTokens,knownCostUsd,costUsd:priced===n?knownCostUsd:null};
}

export class Ledger{
  #snapshot;
  #previous;
  #context;
  #schema;
  constructor(pool,accounting){
    this.pool=pool;
    this.accounting=accounting;
    pool.db.exec(`
      CREATE TABLE IF NOT EXISTS ledger_rates (
        version TEXT PRIMARY KEY,prices TEXT NOT NULL
      ) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS ledger_entries (
        jobId TEXT NOT NULL,attempt INTEGER NOT NULL,node TEXT NOT NULL,agent TEXT NOT NULL,
        department TEXT,source TEXT NOT NULL,claimedAt INTEGER NOT NULL,
        rateVersion TEXT NOT NULL REFERENCES ledger_rates(version),
        recordedAt INTEGER,costUsd REAL,priceState TEXT,
        PRIMARY KEY(jobId,attempt)
      ) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS usage_month ON usage_runs(recordedAt);
      CREATE INDEX IF NOT EXISTS attempt_month ON job_attempts(endedAt) WHERE endedAt IS NOT NULL;
    `);
    this.schema=pool.sql('PRAGMA schema_version');
    this.hasRate=pool.sql('SELECT 1 FROM ledger_rates WHERE version=?');
    this.addRate=pool.sql('INSERT OR IGNORE INTO ledger_rates(version,prices) VALUES(?,?)');
    this.add=pool.sql(`INSERT INTO ledger_entries(jobId,attempt,node,agent,department,source,claimedAt,rateVersion)
      VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(jobId,attempt) DO NOTHING`);
    this.usage=pool.sql(`SELECT e.rateVersion,u.provider,u.model,u.input,u.output,u.cacheRead,u.cacheWrite,u.tokens
      FROM ledger_entries e JOIN usage_runs u USING(jobId,attempt)
      WHERE e.jobId=? AND e.attempt=? AND e.recordedAt IS NULL AND u.recordedAt=?`);
    this.post=pool.sql(`UPDATE ledger_entries SET recordedAt=?,costUsd=?,priceState=?
      WHERE jobId=? AND attempt=? AND recordedAt IS NULL`);
    pool.ledger=this;
  }
  #allocation(jobId,node){
    // Standalone pools and upgrades can install optional services in any order.
    const schema=this.schema.get().schema_version;
    if(this.#schema!==schema){
      const p=this.pool;
      const tables=new Set(p.sql("SELECT name FROM sqlite_schema WHERE type='table'").all().map(r=>r.name));
      const test=(table,source)=>tables.has(table)?
        "WHEN EXISTS(SELECT 1 FROM "+table+" WHERE jobId=x.job) THEN '"+source+"'":'';
      this.#context=p.sql(`SELECT g.department,
        ${tables.has('inventory')?'(SELECT department FROM inventory WHERE node=x.node)':'NULL'} deviceDepartment,
        CASE ${test('trial_items','trial')} ${test('schedule_runs','schedule')} ${test('workflow_jobs','workflow')}
          WHEN g.owner GLOB 'app:*' THEN 'app'
          WHEN g.owner GLOB 'integration:*' THEN 'integration'
          WHEN g.owner GLOB 'user:*' THEN 'manual' ELSE 'other' END source
        FROM (SELECT ? job,? node) x LEFT JOIN grants g ON g.job=x.job`);
      this.#schema=schema;
    }
    return this.#context.get(jobId,node);
  }
  claim(jobId,attempt,node,agent,now){
    const account=this.accounting;
    if(this.#snapshot?.ref!==account.rates)this.#snapshot=freezeRates(account.rates);
    const {version,prices}=this.#snapshot;
    // A transaction may roll back after caching this rate card in memory.
    if(!this.hasRate.get(version))this.addRate.run(version,prices);
    const context=this.#allocation(jobId,node);
    const department=context.department || account.nodeDepartments?.get(node+'/'+agent) ||
      account.departments.get(agent) || context.deviceDepartment || null;
    this.add.run(jobId,attempt,node,agent,department,context.source,now,version);
  }
  record(jobId,attempt,recordedAt){
    const run=this.usage.get(jobId,attempt,recordedAt);
    if(!run)return; // No retroactive pricing of a pre-upgrade claim.
    let card=this.#snapshot;
    if(card?.version!==run.rateVersion){
      if(this.#previous?.version!==run.rateVersion){
        const {prices}=this.pool.sql('SELECT prices FROM ledger_rates WHERE version=?').get(run.rateVersion);
        this.#previous={version:run.rateVersion,rates:new Map(JSON.parse(prices))};
      }
      card=this.#previous;
    }
    const [cost,state]=charge(run,card.rates);
    this.post.run(recordedAt,cost,state,jobId,attempt);
  }
  departmentTotals(month,zone){
    // Internal consumers must see every department, even beyond the export cap.
    return this.#aggregate(new URLSearchParams({month,zone}),true,-1);
  }
  report(params=new URLSearchParams(),{all=false}={}){
    return this.#aggregate(params,all,all?5001:20);
  }
  #aggregate(params,all,limit){
    const generatedAt=this.pool.clock();
    const {range,group,page,where,values}=options(params,generatedAt,all);
    // Some month boundaries briefly cross back into the previous month.
    const windows=range.segments??[range],dates=windows.flatMap(r=>[r.from,r.until]);
    const within=field=>windows.map(()=>('('+field+'>=? AND '+field+'<?)')).join(' OR ');
    const totals=['n','reported','succeeded','failed','legacy','priced','tokenCount','tokenSum','costSum','overflow'];
    // Keep full-month aggregation in SQL. Late usage removes an unreported
    // attempt regardless of the month in which the report was received.
    const rows=this.pool.sql(`WITH entries AS NOT MATERIALIZED (
        SELECT e.department,coalesce(e.node,(SELECT n.node FROM usage_nodes n
          WHERE n.jobId=u.jobId AND n.attempt=u.attempt)) node,coalesce(e.agent,u.agent) agent,
          u.provider||'/'||u.model model,e.source,1 reported,u.ok,e.jobId IS NULL legacy,u.tokens,e.costUsd,
          e.priceState='overflow' overflow
        FROM usage_runs u LEFT JOIN ledger_entries e USING(jobId,attempt)
        WHERE ${within('u.recordedAt')}
        UNION ALL
        SELECT e.department,a.node,a.agent,NULL,e.source,0,NULL,0,NULL,NULL,0
        FROM job_attempts a LEFT JOIN ledger_entries e USING(jobId,attempt)
        WHERE a.endedAt IS NOT NULL AND (${within('a.endedAt')}) AND NOT EXISTS (
          SELECT 1 FROM usage_runs u WHERE u.jobId=a.jobId AND u.attempt=a.attempt)
      ), grouped AS MATERIALIZED (
        SELECT ${group} dimension,count(*) n,total(reported) reported,count(*) FILTER(WHERE ok=1) succeeded,
          count(*) FILTER(WHERE ok=0) failed,total(legacy) legacy,count(costUsd) priced,
          count(tokens) tokenCount,total(tokens) tokenSum,total(costUsd) costSum,total(overflow) overflow
        FROM entries${where} GROUP BY 1
      ), selected AS (
        SELECT * FROM grouped ORDER BY n DESC,dimension IS NULL,dimension LIMIT ? OFFSET ?
      )
      SELECT count(*) groupCount,NULL dimension,${totals.map(k=>'total('+k+') '+k).join(',')} FROM grouped
      UNION ALL SELECT NULL,dimension,${totals.join(',')} FROM selected`)
      .all(...dates,...dates,...values,limit,(page-1)*20);
    const [overall,...items]=rows;
    const total=overall.groupCount;
    check(!all||limit===-1||total<=5000,'导出超过 5000 行，请先缩小筛选范围',413);
    const {month,zone,from,until}=range;
    return {month,zone,from,until,group,page,total,summary:summary(overall),
      items:items.map(row=>({key:row.dimension,...summary(row)})),generatedAt};
  }
}
