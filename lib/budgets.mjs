import {currentMonth,monthRange} from './calendar.mjs';
import {check} from './pool.mjs';

const zone='Asia/Shanghai';
const editable=s=>typeof s==='string' && s.length>0 && s.length<=100 && s===s.trim() &&
  s.isWellFormed() && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(s);
const defaults={revision:0,limitUsd:null,limitTokens:null,warningPct:80};
const emptyUsage={reported:0,succeeded:0,failed:0,uncertain:0,unreported:0,legacy:0,priced:0,
  unpriced:0,tokens:0,knownTokens:0,knownCostUsd:0,costUsd:0};
const priority={exceeded:0,warning:1,incomplete:2,ok:3,unconfigured:4};

// USD is an estimate from SQLite total(). Absorb floating point noise at
// decimal boundaries. Integer token comparisons stay exact up to MAX_SAFE_INTEGER.
function level(usage,policy){
  const {limitUsd,limitTokens,warningPct}=policy;
  if(limitUsd===null && limitTokens===null)return {status:'unconfigured',incomplete:false};
  const incomplete=(limitUsd!==null && usage.costUsd===null)||(limitTokens!==null && usage.tokens===null);
  const reached=pct=>{
    if(limitUsd!==null && usage.knownCostUsd!==null){
      const threshold=limitUsd*pct/100;
      if(usage.knownCostUsd>=threshold*(1-4*Number.EPSILON))return true;
    }
    return limitTokens!==null && usage.knownTokens!==null &&
      BigInt(usage.knownTokens)*100n>=BigInt(limitTokens)*BigInt(pct);
  };
  return {incomplete,status:reached(100)?'exceeded':reached(warningPct)?'warning':incomplete?'incomplete':'ok'};
}

export class Budgets{
  #cached;
  constructor(pool,ledger,access){
    this.pool=pool;
    this.ledger=ledger;
    this.access=access;
    // An append-only history retains revision numbers even across removal
    // and recreation. The revision is scoped to the exact month + department.
    pool.db.exec(`CREATE TABLE IF NOT EXISTS budget_changes(
      month TEXT NOT NULL,department TEXT NOT NULL,revision INTEGER NOT NULL,
      action TEXT NOT NULL,limitUsd REAL,limitTokens INTEGER,warningPct INTEGER,
      actor TEXT NOT NULL,at INTEGER NOT NULL,PRIMARY KEY(month,department,revision)
    ) WITHOUT ROWID`);
    this.heads=pool.sql(`SELECT department,revision,limitUsd,limitTokens,coalesce(warningPct,80) warningPct
      FROM budget_changes JOIN (
        SELECT month,department,max(revision) revision FROM budget_changes WHERE month=? GROUP BY department
      ) USING(month,department,revision)`);
    this.previous=pool.sql(`SELECT action,revision,limitUsd,limitTokens,warningPct,actor,at
      FROM budget_changes WHERE month=? AND department=? ORDER BY revision DESC LIMIT 30`);
    this.names=pool.sql(`SELECT department FROM inventory WHERE department<>''
      UNION SELECT department FROM members WHERE revokedAt IS NULL AND token IS NOT NULL AND department<>''`);
    pool.budgets=this;
  }
  #rows(now,month,current,policies){
    const {items:totals,generatedAt}=this.ledger.departmentTotals(month,zone);
    const byDept=new Map(totals.map(({key,...usage})=>[key,usage]));
    const account=this.ledger.accounting;
    const plans=new Map(policies.map(({department,...policy})=>[department,policy]));
    const departments=new Set([...plans.keys(),...byDept.keys(),...this.names.all().map(r=>r.department),
      ...account.nodeDepartments.values(),...account.departments.values()]);
    if(this.pool.organization)
      for(const {id} of this.pool.sql('SELECT id FROM org_departments WHERE archived=0').iterate())departments.add(id);
    const summary={configured:0,warning:0,exceeded:0,incomplete:0,unconfigured:0};
    const items=[];
    for(const department of departments){
      const policy=plans.get(department)??defaults,usage=byDept.get(department)??emptyUsage;
      const {status,incomplete}=level(usage,policy);
      items.push({department,editable:editable(department),...policy,status,incomplete,usage});
      if(status==='unconfigured')summary.unconfigured++;
      else summary.configured++;
      if(status==='exceeded'||status==='warning')summary[status]++;
      if(incomplete)summary.incomplete++;
    }
    if(month===current && !this.pool.db.isTransaction)this.#cached={at:now,summary:{month,...summary}};
    items.sort((a,b)=>priority[a.status]-priority[b.status] || Number(b.incomplete)-Number(a.incomplete) ||
      (b.usage.knownCostUsd??0)-(a.usage.knownCostUsd??0) || (b.usage.knownTokens??0)-(a.usage.knownTokens??0) ||
      Number(a.department===null)-Number(b.department===null) || (a.department<b.department?-1:a.department>b.department?1:0));
    return {month,currentMonth:current,zone,generatedAt,summary,items};
  }
  list(params=new URLSearchParams()){
    check(!params.size || (params.size===1 && params.has('month')),'预算查询只接受单个月份');
    const now=this.pool.clock(),current=currentMonth(zone,now),month=params.get('month')??current;
    monthRange(month,zone);
    return this.#rows(now,month,current,this.heads.all(month));
  }
  summary(){
    // Frequent state polls and metrics scrapes share a short-lived summary.
    // Opening the panel refreshes it immediately. Unconfigured installations
    // never scan a month of execution records in the background.
    const now=this.pool.clock(),month=currentMonth(zone,now),cache=this.#cached;
    if(cache?.summary.month===month && now>=cache.at && now-cache.at<30_000)return cache.summary;
    const policies=this.heads.all(month);
    if(!policies.some(p=>p.limitUsd!==null || p.limitTokens!==null))
      return {month,configured:0,warning:0,exceeded:0,incomplete:0};
    return {month,...this.#rows(now,month,month,policies).summary};
  }
  history(params){
    const month=params.get('month'),department=params.get('department');
    check(params.size===2 && editable(department),'请指定预算月份和部门');
    monthRange(month,zone);
    return {month,department,items:this.previous.all(month,department)};
  }
  change(user,body){
    check(user?.role==='admin' && this.access.identity(user.id)?.role==='admin','仅管理员能维护预算',403);
    const {action,month,department,limitUsd,limitTokens,warningPct,revision,confirm}=body??{};
    const setting=action==='set';
    const keys=['month','department','revision','confirm','action',...(setting?['limitUsd','limitTokens','warningPct']:[])];
    check((setting || action==='remove') && confirm===true && Number.isSafeInteger(revision) && revision>=0 &&
      Object.keys(body).every(k=>keys.includes(k)),'请核对预算操作、版本并明确确认');
    monthRange(month,zone);
    check(editable(department),'部门名需为 1 至 100 字符，不能含控制字符或首尾空白');
    if(setting){
      check(limitUsd!==null || limitTokens!==null,'请至少设置一项额度');
      check(limitUsd===null || (Number.isFinite(limitUsd) && limitUsd>0 && limitUsd<=1e9 &&
        Math.round(limitUsd*1e6)/1e6===limitUsd),'美元额度应大于 0、不超过 10 亿，最多 6 位小数');
      check(limitTokens===null || (Number.isSafeInteger(limitTokens) && limitTokens>0),'Token 额度必须是正安全整数');
      check(Number.isInteger(warningPct) && warningPct>=1 && warningPct<=99,'预警百分比应为 1 至 99 的整数');
    }
    const p=this.pool;
    check(!p.db.isTransaction,'变更预算需要独立事务',409);
    const result=p.transaction(()=>{
      const last=this.previous.get(month,department);
      check((last?.revision??0)===revision,'部门预算已变化，请刷新后重新核对',409);
      if(!setting)check(last?.action==='set','该部门当月没有可移除的预算',409);
      else check(last?.action!=='set'||last.limitUsd!==limitUsd||last.limitTokens!==limitTokens||
        last.warningPct!==warningPct,'已保存相同的预算',409);
      const next=revision+1;
      p.sql(`INSERT INTO budget_changes(month,department,revision,action,limitUsd,limitTokens,warningPct,actor,at)
        VALUES(?,?,?,?,?,?,?,?,?)`).run(month,department,next,action,limitUsd??null,limitTokens??null,
          warningPct??null,user.id,p.clock());
      this.access.audit(user,setting?'设置部门预算':'移除部门预算',`${month} / ${department} / v${next}`);
      return {ok:true,revision:next};
    });
    this.#cached=undefined;
    return result;
  }
}
