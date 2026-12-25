import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';

const token=()=>randomBytes(32).toString('base64url');
const node=(id,type,extra={})=>({id,name:type,type,from:[],x:30,y:30,...extra});
function lab(t){
  const admin=token();
  const {server,pool:p}=createPoolServer({file:':memory:',admin,workers:{lab:token()},accountingEnv:{},recoveryEnv:{}});
  t.after(()=>server.close());
  const a=p.studio,api=(op,d,key=randomUUID())=>a.handle(master,op,d,key);
  const save=nodes=>api('save',{name:'审批流程',nodes});
  const start=(v,input='申请',single='')=>api('start',{version:v.id,input,single,confirmed:true}).id;
  const approve=(id,step)=>api('approve',{id,revision:a.row(id).revision,step,accept:true});
  return {p,a,api,save,start,approve,admin,server};
}
test('terminal approval commits completion, including single-step debug and concurrent approvals',t=>{
  const {a,save,start,approve}=lab(t),v=save([node('n1','approval'),node('n2','approval')]);
  const id=start(v),single=start(v,'单步','n2');
  a.tick();
  approve(id,'n1');assert.equal(a.row(id).status,'active');
  approve(id,'n2');assert.equal(a.row(id).status,'done');
  approve(single,'n2');assert.equal(a.row(single).status,'done');
  assert.equal(a.row(single).states.n2.output,'单步');
  const before=a.row(id).revision;
  a.tick();assert.equal(a.row(id).revision,before);
});
test('loop of approval-only subflows returns to its parent once in input order',t=>{
  const {a,api,save,start,approve}=lab(t);
  const v=save([node('n1','approval')]);
  const id=start(save([node('n1','loop',{target:v.id,guard:v.flow,separator:'、'}),
    node('n2','notify',{from:[{id:'n1'}]})]),'甲\n乙');
  a.tick();a.tick();
  const [first,last]=a.row(id).states.n1.children;
  approve(last,'n1');a.tick();assert.equal(a.row(id).status,'active');
  approve(first,'n1');a.tick();a.tick();
  assert.equal(a.row(id).status,'done');
  assert.equal(a.row(id).states.n2.output,'甲、乙');
  assert.equal(api('list',{}).inbox.length,1);
});
test('legacy approved run needs explicit confirmation, revision and idempotency without replaying nodes',async t=>{
  const {a,p,api,save,start,approve,admin,server}=lab(t);
  const v=save([node('n1','notify'),node('n2','approval',{from:[{id:'n1'}]})]);
  const id=start(v);
  a.tick();
  const wrong={id,revision:a.row(id).revision,confirmed:true};
  assert.throws(()=>api('complete',wrong),{status:409});
  approve(id,'n2');
  p.sql("UPDATE studio_runs SET status='active' WHERE id=?").run(id);
  const auto=(op,d)=>p.automation.handle(master,op,d,randomUUID());
  const spec={id:'',revision:0,config:{name:'完成通知',kind:'flow.done',source:v.flow,threshold:0,hold:0,calendar:null,
    cooldown:0,limit:3,version:'',body:'{{event}}'}};
  const rule=auto('save',{...spec,enable:true,confirmation:auto('preview',spec).confirmation});
  const run=a.row(id);
  a.tick();assert.deepEqual(a.row(id),run);
  assert.equal(p.automation.list(master,{}).rules[0].pending,0);
  const body={id,revision:run.revision,confirmed:true};
  assert.throws(()=>api('complete',{...body,confirmed:false}));
  assert.throws(()=>api('complete',wrong),{status:409});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const key=randomUUID();
  for(let i=0;i<2;i++){
    const response=await fetch('http://127.0.0.1:'+server.address().port+'/api/studio/complete',{
      method:'POST',headers:{Authorization:'Bearer '+admin,'Content-Type':'application/json','Idempotency-Key':key},
      body:JSON.stringify(body)});
    assert.equal(response.status,200);assert.equal((await response.json()).id,id);
  }
  assert.equal(a.row(id).status,'done');assert.equal(a.row(id).revision,run.revision+1);
  assert.deepEqual(a.row(id).states,run.states);
  assert.equal(api('list',{}).inbox.length,1);
  p.automation.tick();
  assert.equal(auto('history',{id:rule.id}).items.length,1);
});
test('all pending approvals remain reachable when more than 150 runs are active',t=>{
  const {api,save,start}=lab(t),v=save([node('n1','approval')]);
  const oldest=start(v);
  for(let i=0;i<150;i++)start(v);
  const runs=api('list',{}).runs;
  assert.equal(runs.length,151);
  assert.ok(runs.some(r=>r.id===oldest));
});
