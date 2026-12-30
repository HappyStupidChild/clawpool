import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';

async function rig(t,kind='worker.update',count=2){
  t.mock.timers.enable({apis:['setInterval']});
  const key=()=>randomBytes(36).toString('hex'),admin=key();
  let now=Date.UTC(2027,1,1);
  const version='1.0.0-rc.32',sha256='f'.repeat(64),release={version,sha256},bundle={...release,zip:'fixture',signature:'test'};
  const workerReleases={current:()=>release,get:()=>bundle};
  const nodes=Array.from({length:count},(_,i)=>'test-'+i);
  const workers=Object.fromEntries(nodes.map(id=>[id,key()]));
  const {pool:p,server,fleet}=createPoolServer({admin,workers,file:':memory:',clock:()=>now,
    workerReleases,accountingEnv:{},recoveryEnv:{}});
  const operator=p.access.issue({id:'shift',role:'operator'},master).token;
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>new Promise(r=>server.close(r)));
  const api=async(path,data={},status=200,token=admin)=>{
    const resp=await fetch('http://127.0.0.1:'+server.address().port+'/api/rollouts/'+path,{method:'POST',
      headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify(data)});
    const body=await resp.json();
    assert.equal(resp.status,status,JSON.stringify(body).slice(0,180));
    return body;
  };
  const done=new Set();
  const beat=(i,{receipt,model='local/default',cpu=21,extra={},workerUpdate,delivery={},...rest}={})=>{
    const id=nodes[i];
    const active=done.has(i),updated=kind==='upgrade'&&active;
    const open=updated?'2026.12.18':'2026.12.17';
    return p.transaction(()=>fleet.heartbeat({id,instance:(active&&kind==='worker.update'?'v2-':'v1-')+id,
      mock:false,agents:['main'],slots:2,tags:[],running:[],cpu,memory:24,receipt,
      workerVersion:active&&kind==='worker.update'?version:'1.0.0-rc.30',
      delivery:{pending:0,oldestAt:null,expired:0,fault:false,blocked:false,...delivery},
      machine:{workerUpdate:{enabled:true,protocol:1,...workerUpdate},fingerprint:(i+1).toString(16).repeat(64),
        checkedAt:now,gateway:true,ready:true,managed:true,model,agents:[{id:'main'}],skills:[{name:'report',enabled:true,eligible:true}],
        version:open,upgradeVersions:['2026.12.18'],upgradeCheck:{cliVersion:open,gatewayVersion:open,healthy:true,
          split:false,pending:false,checkedAt:now},...extra},...rest}));
  };
  nodes.forEach((_,i)=>beat(i));
  const spec={nodes,phases:[{count:1,minutes:1},{count:count-1,minutes:1}],kind,
    version:kind==='upgrade'?'2026.12.18':version};
  const tick=(seconds=0)=>{now+=seconds*1000;p.expire();p.stages.tick();};
  const finish=(i,op)=>{
    if(kind==='worker.update'){
      now+=11000;
      nodes.forEach((_,peer)=>{if(peer!==i)beat(peer);});
      now+=10000;
    }
    done.add(i);
    return beat(i,kind==='upgrade'?{receipt:{id:op.id,ok:true}}:{workerUpdate:{result:{...release,id:op.id,outcome:'activated'}}});
  };
  const draft=async()=>{
    const view=await api('preview',spec);
    assert.ok(!('sha256' in view.spec)&&!('baseline' in view.targets[0]));
    return {requestId:randomUUID(),spec:view.spec,revision:view.revision};
  };
  const create=async()=>api('create',await draft());
  const state=()=>p.stages.list().items[0];
  const wait=()=>{for(let i=0;i<6;i++){tick(10);nodes.forEach((_,j)=>beat(j));}tick();};
  return {api,p,fleet,operator,create,draft,beat,finish,spec,tick,state,wait,release};
}

for(const kind of ['worker.update','upgrade']){
  test(kind+' holds future machines idle until the exact stage completes with fresh proof',async t=>{
    const {api,p,draft,beat,finish,tick,state,wait}=await rig(t,kind);
    const request=await draft();
    const result=await api('create',request);
    assert.equal((await api('create',request)).id,result.id);
    assert.equal(beat(1).command,undefined);
    assert.equal(p.nodes()[1].maintenance,false);
    const lead=beat(0).command;assert.equal(lead.kind,kind);
    finish(0,lead);tick();
    assert.equal(state().state,'observing',state().reason);
    assert.equal(beat(1).command,undefined);
    wait();assert.equal(state().phase,1,state().reason);
    tick();finish(1,beat(1).command);tick();
    assert.equal(state().state,'observing');
    wait();assert.equal(state().state,'done');
    assert.equal(p.sql('SELECT count(*) n FROM operations').get().n,2);
  });
}
test('admin, version, policy and fingerprint checks precede the first wave',async t=>{
  const {api,p,operator,draft,beat,spec,create}=await rig(t);
  await api('preview',spec,403,operator);
  await api('preview',{...spec,phases:[{count:2,minutes:1}]},400);
  await api('preview',{...spec,extra:'bad'},400);
  const plan=await draft();
  beat(0,{model:'other/changed'});
  await api('create',plan,409);
  assert.equal(p.sql('SELECT count(*) n FROM operations').get().n,0);
  await create();
  await api('preview',spec,409);
});
for(const [name,extra] of Object.entries({cpu:{cpu:95},memory:{memory:93},skills:{extra:{skills:[]}},
  gateway:{extra:{gateway:false}},agents:{extra:{agents:[{id:'main'},{id:'other'}]}},
  model:{model:'other/new'},delivery:{delivery:{fault:true}}})){
  test('halt on '+name+' drift during observation',async t=>{
    const {create,beat,finish,tick,state}=await rig(t);
    await create();finish(0,beat(0).command);tick();
    beat(0,extra);tick();
    assert.equal(state().state,'stopped');
    assert.equal(beat(1).command,undefined);
  });
}
test('an interrupted monitoring interval cannot silently advance a stage',async t=>{
  const {create,beat,finish,tick,state}=await rig(t);
  await create();finish(0,beat(0).command);tick();tick(90);
  assert.equal(state().state,'stopped');assert.match(state().reason,/中断/);
  assert.equal(beat(1).command,undefined);
});
test('explicit stop cancels only unsent work, in-flight proof is still processed',async t=>{
  const {api,p,create,beat,finish,tick,state}=await rig(t);
  const {id}=await create();const cmd=beat(0).command;
  await api('stop',{id});finish(0,cmd);tick();
  assert.equal(state().state,'stopped');assert.equal(beat(1).command,undefined);
  assert.equal(p.sql('SELECT status FROM operations WHERE id=?').get(cmd.id).status,'done');
});
test('a failed task in an observation window prevents dispatch to later machines',async t=>{
  const {p,create,beat,finish,tick,state}=await rig(t);
  await create();finish(0,beat(0).command);tick();
  p.create({pin:'test-0',prompt:'health',agent:'main'});
  const {job}=p.claim('test-0');
  p.finish({id:'test-0',jobId:job.id,lease:job.lease,ok:false,output:'failed'});
  tick();assert.equal(state().state,'stopped');assert.match(state().reason,/成功率/);
});

test('a late Worker proof never reopens the timed-out canary or starts a later phase',async t=>{
  const {create,beat,tick,state,finish,release,p}=await rig(t);
  await create();
  const op=beat(0).command;
  tick(900);
  assert.equal(state().state,'stopped');
  assert.match(state().reason,/Worker.*超时/);
  finish(0,op);
  tick(4);
  beat(0,{workerUpdate:{result:{...release,id:op.id,outcome:'activated'}}});
  tick();
  assert.equal(p.sql('SELECT status FROM operations WHERE id=?').get(op.id).status,'done');
  assert.equal(state().state,'stopped');
  assert.equal(beat(1).command,undefined);
  assert.equal(p.sql('SELECT count(*) n FROM operations').get().n,1);
});
