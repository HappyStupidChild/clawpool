import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {master} from '../lib/access.mjs';
import {createPoolServer} from '../lib/http.mjs';
import {analytics,exportAnalytics} from '../lib/analytics.mjs';
import {trackClaim,finishDelivery} from '../lib/deliveries.mjs';

const key=()=>randomBytes(32).toString('base64url');
const sample={provider:'test',model:'compact',input:1000,output:500};
const day=86400000;
function setup(t){
  let now=Date.UTC(2027,0,8,8);
  const admin=key();
  const {server,pool:p,fleet,ledger}=createPoolServer({file:':memory:',admin,workers:{mini:key(),spare:key()},clock:()=>now,
    recoveryEnv:{},accountingEnv:{MODEL_RATES:JSON.stringify({'test/compact':{input:2,output:6},'test/free':{input:0,output:0}}),
      NODE_AGENT_DEPARTMENTS:JSON.stringify({'mini/main':'文案部','spare/main':'校审部'})}});
  t.after(()=>{server.closeAllConnections();server.close();});
  const beat=(node='mini',fingerprint=node==='mini'?'a':'b')=>fleet.heartbeat({id:node,instance:node,slots:2,
    agents:['main'],mock:false,running:[],tags:[],cpu:42,memory:30,machine:{managed:true,ready:true,gateway:true,
      hostname:'hidden-host',fingerprint:fingerprint.repeat(64),checkedAt:now,agents:[{id:'main',name:'文档助理',skills:[]}],skills:[]}});
  beat();beat('spare');
  const run=({node='mini',usage=sample,ms=600,wait=100,ok=true,retry=false,resume=false,skip=false}={})=>{
    beat(node);
    if(!resume)p.access.job(master,{agent:'main',prompt:'机密正文',...(retry?{maxAttempts:2,safeToReplay:true}:{pin:node})});
    now+=wait;
    const {job}=p.claim(node);assert.ok(job);
    trackClaim(p,node,job);
    now+=ms;
    const d={id:node,instance:node,jobId:job.id,lease:job.lease,ok,usage,output:'结果原文'};
    if(skip)p.finish(d);
    else finishDelivery(p,ledger.accounting,d);
    return job.id;
  };
  return {p,fleet,server,admin,run,beat,ledger,report:(q={})=>analytics(p,q),advance:ms=>now+=ms};
}

test('same-named agents are separated, retries count once per job and costs include both attempts',t=>{
  const {run,report}=setup(t);
  const id=run({ok:false,retry:true,ms:200});
  assert.equal(run({node:'spare',resume:true,ms:900}),id);
  const result=report({group:'person'}),s=result.summary;
  assert.equal(s.jobs,1);assert.equal(s.success,1);assert.equal(s.retries,1);
  assert.equal(s.attempts,2);assert.equal(s.failures,1);assert.equal(s.rate,.5);
  assert.equal(s.cost,.01);assert.equal(s.tokens,3000);assert.equal(s.wait,100);assert.equal(s.waits,1);
  assert.equal(s.mean,550);assert.equal(s.p95,900);
  assert.equal(result.items.length,2);assert.equal(result.items[0].name,result.items[1].name);
  assert.notEqual(result.items[0].filter.identity,result.items[1].filter.identity);
  for(const x of result.items)assert.equal(report({...x.filter,mode:'details'}).total,1);
  assert.equal(report({department:'文案部'}).summary.failures,1);
  assert.equal(report({quality:'retry'}).summary.attempts,1);
  assert.equal(report({source:'manual'}).summary.attempts,2);
  assert.doesNotMatch(JSON.stringify(report({mode:'details'})),/机密正文|结果原文|hidden-host/);
});

test('freeze historical price, unknown reports and real zero have distinct states',t=>{
  const {run,report,ledger}=setup(t);
  run();
  run({usage:{...sample,model:'free'}});
  run({usage:{...sample,model:'unknown'}});
  run({usage:{total:500}});
  run({skip:true});
  ledger.accounting.rates=new Map([['test/compact',{input:900,output:800}]]);
  const {summary:s,items}=report({group:'model'});
  assert.equal(s.cost,.005);assert.equal(s.gaps,3);
  assert.equal(s.unreported,1);assert.equal(s.missingRate,1);assert.equal(s.incomplete,1);
  assert.equal(items.find(r=>r.name==='test/free').cost,0);
  assert.equal(report({model:null}).summary.attempts,2);
  assert.equal(report({quality:'missing'}).summary.cost,null);
  assert.equal(report({model:'test/unknown'}).summary.cost,null);
  assert.equal(report({group:'department'}).items[0].cost,.005);
});

test('adjacent half-open periods and trend totals use end time, never duplicate boundaries',t=>{
  const {p,run,advance,report}=setup(t);
  const base=p.clock();
  run();advance(day-700);run();advance(day-700);run();advance(1000);
  const x=report({period:'custom',from:base+day+700,until:base+2*day+700});
  assert.equal(x.summary.attempts,1);assert.equal(x.previous.attempts,1);
  assert.equal(x.series[0].attempts,1);assert.equal(x.series.at(-1).attempts,0);
  assert.equal(x.series.reduce((n,r)=>n+r.attempts,0),1);
  assert.equal(report({period:'24h'}).summary.attempts,1);
  for(const d of [{page:0},{period:'custom',from:1,until:base},{model:[]},{period:'bad'},{group:'__proto__'},{get:'private'},{quality:'lost'},{node:null},{identity:'spoof'}])
    assert.throws(()=>report(d));
});

test('staff rating, empty roster, audited spreadsheet-safe export and pagination',t=>{
  const {p,run,report}=setup(t);
  const idle=report({group:'person'});
  assert.equal(idle.items.length,2);assert.equal(idle.summary.rate,null);
  const jobId=run();
  const identity=report({group:'person'}).items[0].filter.identity;
  p.staff.rate(master,{jobId,attempt:1,identity,score:4,note:'不导出反馈备注',revision:'initial'});
  assert.equal(report({group:'person'}).items[0].score,4);
  assert.equal(report({quality:'unrated'}).summary.attempts,0);
  p.sql('UPDATE ledger_entries SET department=? WHERE jobId=?').run('=SUM(5,5)',jobId);
  for(let i=0;i<22;i++)run({usage:{...sample,model:'model'+i}});
  assert.equal(report({mode:'details',page:2}).items.length,3);
  assert.equal(report({group:'model',page:2}).items.length,11);
  const file=exportAnalytics(p,master,{group:'department',mode:'export'});
  assert.match(file.content,/"'=SUM\(5,5\)"/);assert.doesNotMatch(file.content,/机密正文|结果原文|反馈备注/);
  assert.equal(p.sql("SELECT count(*) n FROM audits WHERE action='导出数据分析'").get().n,1);
});

test('management HTTP is staff only and exports require admin',async t=>{
  const {p,server,admin}=setup(t);
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const request=(token,d={},method='POST')=>fetch('http://127.0.0.1:'+server.address().port+'/api/analytics/report',
    {method,headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:method==='POST'?JSON.stringify(d):undefined});
  for(const role of ['operator','employee','viewer']){
    const {token}=p.access.issue({role,id:'qa-'+role,...(role==='employee'?{department:'编辑部',agents:['main']}: {})},master);
    assert.equal((await request(token)).status,role==='operator'?200:403);
    assert.equal((await request(token,{mode:'export'})).status,403);
  }
  assert.equal((await request(admin,{mode:'export'})).status,200);
  assert.equal((await request(admin,{},'GET')).status,400);
});

test('late evidence repairs pricing in the original execution window and never changes a lost attempt to success',t=>{
  const {p,advance,ledger,report}=setup(t);
  const start=p.clock();
  p.access.job(master,{agent:'main',pin:'mini',prompt:'保密的晚到回执'});
  const {job}=p.claim('mini');
  trackClaim(p,'mini',job);
  advance(46000);p.expire();advance(25000);
  const period={period:'custom',from:start,until:start+60000};
  assert.equal(report(period).summary.unreported,1);
  assert.equal(report(period).summary.uncertain,1);
  const late=finishDelivery(p,ledger.accounting,{id:'mini',instance:'mini',durable:true,jobId:job.id,lease:job.lease,ok:true,usage:sample,output:'内部'});
  assert.equal(late.late,true);
  const s=report(period).summary;
  assert.equal(s.uncertain,1);assert.equal(s.success,0);assert.equal(s.cost,.005);
  assert.equal(s.gaps,0);assert.equal(report({quality:'uncertain'}).summary.attempts,1);
});

test('replacement hardware is rejected and department transfers separate staff history',t=>{
  const {p,fleet,run,beat,report}=setup(t);
  run();
  const old=report({group:'person'}).items[0];
  assert.throws(()=>beat('mini','d'),e=>e.code==='fingerprint_changed');
  fleet.settings('mini',{department:'research'});
  const all=report({group:'person',node:'mini'}).items;
  assert.equal(all.length,2);
  assert.equal(all[0].current,false);assert.equal(all[1].current,true);
  assert.notEqual(old.filter.identity,all[1].filter.identity);
  assert.equal(report({...old.filter,mode:'details'}).total,1);
  assert.equal(report({...all[1].filter,mode:'details'}).total,0);
  assert.equal(p.sql('SELECT count(*) n FROM staff_attempts').get().n,1);
});
