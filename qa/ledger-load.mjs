// Historical fixtures only. No listeners, model calls, operator settings or disk databases.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {Pool} from '../lib/pool.mjs';
import {Access,master} from '../lib/access.mjs';
import {Accounting} from '../lib/accounting.mjs';
import {Ledger} from '../lib/ledger.mjs';
import {Fleet} from '../lib/fleet.mjs';
import {Budgets} from '../lib/budgets.mjs';
import {exportLedger} from '../lib/ledger-export.mjs';

const zone='America/New_York';
const months=['2025-02','2025-03','2025-04'];
// The spring transition makes March one hour shorter than 31 elapsed days.
// Use independently specified UTC instants, not the implementation under test.
const edges=['2025-02-01T05:00Z','2025-03-01T05:00Z','2025-04-01T04:00Z','2025-05-01T04:00Z'].map(Date.parse);
const series=(prefix,n)=>Array.from({length:n},(_,i)=>prefix+String(i+1).padStart(2,'0'));
const nodes=series('mini-',30),departments=series('dept-',6),models=series('model-',32);
const agents=['main','writer','analyst','planner','reviewer'];
const sources=['manual','app','trial','workflow','integration','schedule','other'];
const groups=['node','department','agent','model','source'];
const combinations=nodes.length*models.length*agents.length*sources.length;
const rounds=[1,3,1];
const historical=rounds.reduce((sum,n)=>sum+n*combinations,0);
const start=performance.now();
let now=edges.at(-1)+86400_000;
const pool=new Pool({file:':memory:',clock:()=>now});
pool.db.exec('PRAGMA temp_store=MEMORY');
const access=new Access(pool),ledger=new Ledger(pool,new Accounting(pool,{}));
new Fleet(pool);
const budgets=new Budgets(pool,ledger,access);
const query=(options={})=>new URLSearchParams({month:months[1],zone,...options});
const report=options=>ledger.report(query(options));
const download=(format,options)=>exportLedger(ledger,access,master,query(options),{format}).content;

// Accumulate the expected invoice independently in whole microdollars.
const empty=()=>({n:0,succeeded:0,failed:0,uncertain:0,tokens:0,micros:0});
const expected=months.map(empty);
const dimensions=Object.fromEntries(groups.map(g=>[g,new Map()]));
const mainByDepartment=new Map();
const shanghai={zone:'Asia/Shanghai',group:'department',month:'2025-03'};
const marchStart=Date.UTC(2025,1,28,16),marchEnd=Date.UTC(2025,2,31,16);
const localTotals=empty(),localDepartments=new Map();
function accumulate(total,ok,tokens,micros){
  total.n++;
  total[ok===1?'succeeded':ok===0?'failed':'uncertain']++;
  total.tokens+=tokens;
  total.micros+=micros;
}
function group(map,key,...values){
  if(!map.has(key))map.set(key,empty());
  accumulate(map.get(key),...values);
}
function exactCost(value,micros){
  assert.ok(Number.isFinite(value));
  assert.equal(Math.round(value*1_000_000),micros);
}
function checkTotals(actual,{n,succeeded,failed,uncertain,tokens,micros}){
  const {key,knownCostUsd,costUsd,...counts}=actual;
  assert.deepEqual(counts,{reported:n,succeeded,failed,uncertain,unreported:0,legacy:0,priced:n,
    unpriced:0,tokens,knownTokens:tokens});
  exactCost(knownCostUsd,micros);
  exactCost(costUsd,micros);
}

function seed(){
  const rates=JSON.stringify(models.map(m=>['fixture/'+m,{input:2,output:7}]));
  const version=createHash('sha256').update(rates).digest('hex');
  pool.sql('INSERT INTO ledger_rates(version,prices) VALUES(?,?)').run(version,rates);
  pool.db.exec(`CREATE TEMP TABLE history(id TEXT,node TEXT,department TEXT,agent TEXT,model TEXT,
    source TEXT,received INTEGER,ok INTEGER,input INTEGER,output INTEGER)`);
  const add=pool.sql('INSERT INTO history VALUES(?,?,?,?,?,?,?,?,?,?)');
  let serial=0;
  for(const [month,totals] of expected.entries()){
    let index=0;
    const size=rounds[month]*combinations;
    for(let round=0;round<rounds[month];round++)
    for(const source of sources)for(const model of models)for(const agent of agents)for(const [i,node] of nodes.entries()){
      const department=departments[i%departments.length];
      // Include the first and last millisecond of each month. The first
      // receipt in each month belongs to an attempt that ended last month.
      const received=edges[month]+Math.floor(index++*(edges[month+1]-edges[month]-1)/(size-1));
      const input=1+(serial*41)%1009,output=1+(serial*7)%157;
      const ok=serial%101===0?null:serial%13===0?0:1;
      add.run('run-'+String(++serial).padStart(6,'0'),node,department,agent,model,source,received,ok,input,output);
      const values=[ok,input+output,input*2+output*7];
      accumulate(totals,...values);
      if(received>=marchStart && received<marchEnd){
        accumulate(localTotals,...values);
        group(localDepartments,department,...values);
      }
      if(month===1){
        const keys={node,department,agent,model:'fixture/'+model,source};
        for(const name of groups)group(dimensions[name],keys[name],...values);
        if(agent==='main')group(mainByDepartment,department,...values);
      }
    }
  }
  pool.db.exec(`
    INSERT INTO job_attempts(jobId,attempt,node,agent,startedAt,endedAt,outcome)
      SELECT id,1,node,agent,received-2000,received-1,
        CASE ok WHEN 1 THEN 'succeeded' WHEN 0 THEN 'failed' ELSE 'uncertain' END FROM history;
    INSERT INTO usage_nodes(jobId,attempt,node) SELECT id,1,node FROM history;
    INSERT INTO usage_runs(jobId,attempt,agent,ok,recordedAt,provider,model,input,output,cacheRead,cacheWrite,tokens)
      SELECT id,1,agent,ok,received,'fixture',model,input,output,0,0,input+output FROM history;`);
  pool.sql(`INSERT INTO ledger_entries(jobId,attempt,node,agent,department,source,claimedAt,rateVersion,recordedAt,costUsd,priceState)
    SELECT id,1,node,agent,department,source,received-2000,?,received,(input*2+output*7)/1000000.0,'priced'
    FROM history`).run(version);
  pool.db.exec('DROP TABLE history');
}

function setLimit(month,department,limitTokens,limitUsd=null,revision=0,warningPct=80){
  budgets.change(master,{action:'set',month,department,limitTokens,limitUsd,revision,warningPct,confirm:true});
}
function budgetMetrics(expected){
  const rows=pool.metrics().split('\n').filter(s=>s.startsWith('clawpool_budget_departments{'));
  assert.deepEqual(rows.sort(),Object.entries(expected).map(([state,n])=>
    'clawpool_budget_departments{state="'+state+'"} '+n).sort());
}

function verifyBudgets(){
  now=marchEnd-120_000;
  const page=report(shanghai);
  assert.equal(page.from,marchStart);
  assert.equal(page.until,marchEnd);
  assert.equal(page.total,departments.length);
  assert.notEqual(page.summary.tokens,expected[1].tokens,'Shanghai and New York monthly cutoffs differ');
  checkTotals(page.summary,localTotals);
  const emptyBudget={configured:0,warning:0,exceeded:0,incomplete:0};
  // Count real ledger reads instead of relying on a machine-specific timing limit.
  let scans=0;
  const totals=ledger.departmentTotals.bind(ledger);
  ledger.departmentTotals=(...args)=>{scans++;return totals(...args);};
  const probes=1000,start=performance.now();
  for(let i=0;i<probes;i++)assert.deepEqual(budgets.summary(),{month:shanghai.month,...emptyBudget});
  const idleMs=performance.now()-start;
  budgetMetrics(emptyBudget);
  assert.equal(scans,0,'monitoring must not scan a populated month without a budget');
  const [a,b,c]=departments;
  setLimit(shanghai.month,a,localDepartments.get(a).tokens);
  setLimit(shanghai.month,b,localDepartments.get(b).tokens*2,null,0,50);
  setLimit(shanghai.month,c,null,localDepartments.get(c).micros/1_000_000);
  const state={configured:3,warning:1,exceeded:2,incomplete:0};
  const expectedSummary={...state,unconfigured:departments.length-3};
  const current={month:shanghai.month,...expectedSummary};
  const cold=performance.now();
  assert.deepEqual(budgets.summary(),current);
  const coldMs=performance.now()-cold;
  assert.equal(scans,1);
  const warm=performance.now();
  for(let i=0;i<probes;i++)assert.deepEqual(budgets.summary(),current);
  const warmMs=performance.now()-warm;
  budgetMetrics(state);
  now+=29_999;
  budgetMetrics(state);
  assert.equal(scans,1,'repeated metric scrapes share the dashboard cache');
  now++;
  budgetMetrics(state);
  assert.equal(scans,2,'the monthly cache expires after 30 seconds');
  const fresh=budgets.list();
  assert.equal(scans,3,'opening the current budget panel bypasses the cache');
  assert.deepEqual(fresh.summary,expectedSummary);
  assert.equal(fresh.items.length,page.total);
  const byDept=new Map(fresh.items.map(r=>[r.department,r]));
  for(const {key,...usage} of page.items){
    const row=byDept.get(key);
    assert.deepEqual(row.usage,usage);
    checkTotals(usage,localDepartments.get(key));
    assert.equal(row.status,key===b?'warning':key===a||key===c?'exceeded':'unconfigured');
  }
  budgetMetrics(state);
  assert.equal(scans,3);
  now=marchEnd;
  budgetMetrics(emptyBudget);
  assert.equal(scans,3);
  delete ledger.departmentTotals;
  return {shanghaiMarchReports:localTotals.n,shanghaiMarchTokens:localTotals.tokens,budgetReads:scans,
    probes,idleMs:Math.round(idleMs),coldMs:Math.round(coldMs),warmMs:Math.round(warmMs)};
}

function verifyLargeDepartmentMonth(){
  const month='2025-01',at=Date.UTC(2025,0,15),last='team-5001';
  const options={...shanghai,month};
  now=at+60_000;
  // One receipt per department; the last key falls past both the UI page
  // boundary and the administrator export limit. Use the same frozen rate card.
  pool.transaction(()=>{
    pool.sql(`WITH RECURSIVE rows(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM rows WHERE i<5001)
      INSERT INTO usage_runs(jobId,attempt,agent,ok,recordedAt,provider,model,input,output,cacheRead,cacheWrite,tokens)
      SELECT printf('large-%04d',i),1,CASE WHEN i=5001 THEN 'writer' ELSE 'main' END,1,?,
        'fixture','model-01',i,0,0,0,i FROM rows`).run(at);
    pool.sql(`INSERT INTO job_attempts(jobId,attempt,node,agent,startedAt,endedAt,outcome)
      SELECT jobId,1,'mini-01',agent,recordedAt-2,recordedAt-1,'succeeded' FROM usage_runs WHERE recordedAt=?`).run(at);
    pool.sql(`INSERT INTO usage_nodes(jobId,attempt,node)
      SELECT jobId,1,'mini-01' FROM usage_runs WHERE recordedAt=?`).run(at);
    pool.sql(`INSERT INTO ledger_entries(jobId,attempt,node,agent,department,source,claimedAt,rateVersion,recordedAt,costUsd,priceState)
      SELECT jobId,1,'mini-01',agent,printf('team-%04d',tokens),'manual',recordedAt-2,
        (SELECT version FROM ledger_rates),recordedAt,2*tokens/1000000.0,'priced'
      FROM usage_runs WHERE recordedAt=?`).run(at);
  });
  const tail=report({...options,page:251});
  assert.equal(tail.total,5001);
  assert.deepEqual(tail.items.map(r=>r.key),[last]);
  for(const format of ['csv','json'])assert.throws(()=>download(format,options),{status:413});
  const {items}=JSON.parse(download('json',{...options,agent:'main'}));
  assert.equal(items.length,5000);
  assert.equal(pool.sql("SELECT count(*) n FROM audits WHERE action='导出用量月报'").get().n,4);
  setLimit(month,last,6000);
  budgetMetrics({configured:1,warning:1,exceeded:0,incomplete:0});
  const start=performance.now();
  const panel=budgets.list(new URLSearchParams({month}));
  const duration=performance.now()-start;
  assert.deepEqual(panel.summary,{configured:1,warning:1,exceeded:0,incomplete:0,unconfigured:5000});
  assert.equal(panel.items.length,5001);
  assert.equal(panel.items[0].department,last);
  assert.equal(panel.items[0].status,'warning');
  const comparison=new Map(panel.items.map(r=>[r.department,r.usage]));
  for(const {key,...usage} of [...items,...tail.items])assert.deepEqual(comparison.get(key),usage);
  assert.equal(comparison.get(last).tokens,5001);
  setLimit(month,last,5001,null,1);
  budgetMetrics({configured:1,warning:0,exceeded:1,incomplete:0});
  return {budgetDepartments:panel.items.length,lastDepartment:tail.items[0].key,largePanelMs:Math.round(duration)};
}

try{
  pool.transaction(seed);
  const seeded=performance.now();
  assert.equal(pool.sql('SELECT count(*) n FROM ledger_entries').get().n,historical);
  for(const i of [0,2]){
    const page=report({month:months[i]});
    assert.equal(page.from,edges[i]);
    assert.equal(page.until,edges[i+1]);
    checkTotals(page.summary,expected[i]);
  }
  const all={};
  for(const name of groups){
    const rows=[],reference=dimensions[name];
    for(let page=1;page<=Math.ceil(reference.size/20);page++){
      const result=report({group:name,page});
      assert.equal(result.total,reference.size);
      assert.equal(result.from,edges[1]);
      assert.equal(result.until,edges[2]);
      checkTotals(result.summary,expected[1]);
      assert.equal(result.items.length,Math.min(20,reference.size-rows.length));
      rows.push(...result.items);
    }
    assert.deepEqual(rows.map(r=>r.key).sort(),[...reference.keys()].sort());
    for(const row of rows)checkTotals(row,reference.get(row.key));
    all[name]=rows;
  }
  const main=report({group:'department',agent:'main'});
  checkTotals(main.summary,dimensions.agent.get('main'));
  assert.equal(main.total,departments.length);
  for(const row of main.items)checkTotals(row,mainByDepartment.get(row.key));
  assert.equal(report({quality:'unreported'}).total,0,'receipts in the next month clear missing attempts');
  const checked=performance.now();

  const json=JSON.parse(download('json',{group:'node'}));
  assert.deepEqual(json.items,all.node);
  checkTotals(json.summary,expected[1]);
  const csv=download('csv',{group:'model'});
  assert.ok(csv.startsWith('\uFEFF'));
  // All fixture labels are comma-free and the filter object is empty.
  const [header,summary,...details]=csv.trim().split('\r\n').map(line=>line.split(','));
  const column=key=>header.indexOf('"'+key+'"');
  assert.equal(details.length,models.length);
  exactCost(+summary[column('完整预估 USD')],expected[1].micros);
  for(const [i,row] of details.entries()){
    const name=JSON.parse(row[column('分组值')]);
    assert.equal(name,all.model[i].key);
    const reference=dimensions.model.get(name);
    assert.equal(+row[column('完整 Token')],reference.tokens);
    exactCost(+row[column('完整预估 USD')],reference.micros);
  }
  // A separate historical month exercises the exact export limit, and
  // verifies a failed export does not silently return a truncated file.
  pool.sql(`WITH RECURSIVE rows(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM rows WHERE i<5001)
    INSERT INTO usage_runs(jobId,attempt,agent,ok,recordedAt,provider,model,tokens)
    SELECT 'old-'||i,1,CASE WHEN i=5001 THEN 'writer' ELSE 'main' END,1,?,'fixture','archive-'||i,i FROM rows`)
    .run(edges[3]);
  const many={group:'model',month:'2025-05'};
  assert.throws(()=>download('csv',many),{status:413});
  const limited=JSON.parse(download('json',{...many,agent:'main'}));
  assert.equal(limited.items.length,5000);
  assert.equal(limited.summary.legacy,5000);
  assert.equal(limited.summary.tokens,5000*5001/2);
  assert.equal(limited.summary.costUsd,null);
  assert.equal(pool.sql("SELECT count(*) n FROM audits WHERE action='导出用量月报'").get().n,3);
  const exported=performance.now();
  const budgetStats=verifyBudgets(),largeStats=verifyLargeDepartmentMonth();
  console.log(JSON.stringify({nodes:nodes.length,departments:departments.length,agents:agents.length,
    models:models.length,sources:sources.length,pricedAttempts:historical,legacy:5001,
    marchReports:expected[1].n,mainReports:main.summary.reported,mainTokens:main.summary.tokens,
    monthTokens:expected[1].tokens,monthMicros:expected[1].micros,exportGroups:limited.total,
    seedMs:Math.round(seeded-start),reportMs:Math.round(checked-seeded),exportMs:Math.round(exported-checked),
    ...budgetStats,...largeStats}));
}finally{
  pool.close();
}
