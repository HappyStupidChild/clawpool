import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';
import {configureReport,getReports,deliverReports} from '../lib/oncall-reports.mjs';

const token=()=>randomBytes(32).toString('base64url');
const calendar={zone:'UTC',days:[1,2,3,4,5,6,7],time:'09:00'};
function lab(t,initial='2027-01-04T08:59Z'){
  let now=Date.parse(initial);
  const {server,pool:p}=createPoolServer({file:':memory:',admin:token(),workers:{lab:token()},clock:()=>now,
    accountingEnv:{},recoveryEnv:{}});
  t.after(()=>server.close());
  const call=module=>(op,d={})=>module.handle(master,op,d,randomUUID());
  return {p,studio:call(p.studio),auto:call(p.automation),msg:call(p.messages),at:value=>{now=Date.parse(value);}};
}
test('an unread or deferred canvas failure is renewed only when a fresh attempt fails',t=>{
  const {p,studio,msg}=lab(t);
  const v=studio('save',{name:'验证',nodes:[
    {id:'n1',name:'取字段',type:'transform',from:[],x:30,y:30,mode:'json',value:'missing'}]});
  const {id}=studio('start',{version:v.id,input:'{}',confirmed:true});
  const next=()=>studio('retry',{id,step:'n1',revision:p.studio.row(id).revision,confirmed:true});
  const ref=()=>msg('list',{tab:'unread'}).items.map(({item,revision})=>({item,revision}));
  p.studio.tick();
  const first=ref();
  msg('seen',{items:first});
  p.studio.tick();assert.equal(ref().length,0);
  next();p.studio.tick();
  const second=ref();
  assert.equal(second.length,1);assert.notEqual(second[0].revision,first[0].revision);
  msg('later',{items:second,at:p.clock()+60000});assert.equal(msg('list').summary.future,1);
  next();p.studio.tick();
  assert.equal(msg('list').summary.future,0);
  assert.equal(ref().length,1);
  assert.throws(()=>msg('seen',{items:second}),{status:409});
});
test('calendar recovery honors the most recent slot and the inclusive 10 minute window, once',t=>{
  const {p,auto,at}=lab(t);
  const spec={id:'',revision:0,config:{name:'定时通知',kind:'clock',calendar,source:'',threshold:0,hold:0,
    cooldown:0,limit:4,version:'',body:'计划 {{time}}'}};
  const {id}=auto('save',{...spec,enable:true,confirmation:auto('preview',spec).confirmation});
  const items=()=>auto('history',{id}).items;
  at('2027-01-06T09:10:00.000Z');p.automation.tick();p.automation.tick();
  assert.equal(items().filter(r=>r.outcome==='message').length,1);
  assert.equal(items()[0].occurred,Date.parse('2027-01-06T09:00Z'));
  at('2027-01-10T09:10:00.001Z');p.automation.tick();p.automation.tick();
  assert.equal(items()[0].outcome,'skipped');
  assert.equal(p.automation.rule(master,id).used,1);
  at('2027-01-15T08:59Z');p.automation.tick();
  assert.equal(p.automation.rule(master,id).used,1);
  at('2027-01-15T09:00Z');p.automation.tick();
  assert.equal(p.automation.rule(master,id).used,2);
});
for(const [zone,from,to,expected] of [
  ['UTC','2027-01-04T08:59Z','2027-01-05T09:00Z','2027-01-04'],
  ['America/New_York','2027-03-13T13:59Z','2027-03-14T13:01Z','2027-03-13']
])test('daily briefing recovers only the last due local day in '+zone,t=>{
  const {p,at}=lab(t,from);
  configureReport(p,master,{revision:'initial',enabled:true,calendar:{...calendar,zone}});
  at(to);deliverReports(p.duty,p.clock());deliverReports(p.duty,p.clock());
  const reports=getReports(p,master);
  assert.deepEqual(reports.history.map(r=>r.date),[expected]);
  assert.ok(reports.due>p.clock());
});
test('weekly briefing falls back across a missing local hour without inventing a scheduled day',t=>{
  const {p,at}=lab(t,'2027-02-01T12:00Z');
  configureReport(p,master,{revision:'initial',enabled:true,calendar:{zone:'America/New_York',days:[7],time:'02:30'}});
  at('2027-03-20T20:00Z');deliverReports(p.duty,p.clock());
  const report=getReports(p,master);
  assert.deepEqual(report.history.map(r=>r.date),['2027-03-06']);
  assert.equal(report.due,Date.parse('2027-03-21T06:30Z'));
});
