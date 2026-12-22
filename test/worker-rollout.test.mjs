// Real HTTP, scheduling, expiry and SQLite. The trusted artifact provider is
// replaced locally; no GitHub traffic, package installation or Mac operations.
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,createHash} from 'node:crypto';
import {once} from 'node:events';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';
import {operationDetail,operationHistory} from '../lib/operation-history.mjs';
import {operationBatches} from '../lib/operation-batches.mjs';
import {quarantine} from '../lib/snapshot.mjs';
import {workerCapability} from '../lib/worker-rollout.mjs';

const token=()=>randomBytes(32).toString('base64url');
const from='1.0.0-rc.8',version='1.0.0-rc.10',sha256='a'.repeat(64);
const args={version,sha256},kind='worker.update',update={protocol:1,enabled:true};
const delivery={pending:0,oldestAt:null,expired:0,fault:false,blocked:false};
const input=(nodes=['mac1'],requestId='rollout-1')=>({nodes,kind,args,requestId});
const proof=(id,outcome='activated')=>({id,outcome,...args});

async function fixture(t,count=2){
  t.mock.timers.enable({apis:['setInterval']});
  const admin=token(),nodes=Array.from({length:count},(_,i)=>'mac'+(i+1));
  const workers=Object.fromEntries(nodes.map(id=>[id,token()]));
  let now=Date.UTC(2027,0,1);
  const bundle={...args,zip:token(),signature:token()};
  const workerReleases={current:()=>args,get:(v,s)=>v===version&&s===sha256?bundle:undefined};
  const {pool,fleet,server}=createPoolServer({admin,file:':memory:',workers,clock:()=>now,
    workerReleases,accountingEnv:{},recoveryEnv:{}});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const beatBody=(id,{result,workerUpdate={...update,result},...extra}={})=>({
    id,instance:'initial-'+id,mock:false,agents:['main'],slots:1,tags:[],cpu:1,memory:5,running:[],
    workerVersion:from,delivery,machine:{workerUpdate,managed:false,checkedAt:now,gateway:true,ready:true,
      version:'2026.12.17',agents:[{id:'main'}],skills:[],fingerprint:createHash('sha256').update(id).digest('hex')},...extra});
  const api=async(path,data,who=admin,status=200)=>{
    const resp=await fetch('http://127.0.0.1:'+server.address().port+'/api/'+path,{
      method:data?'POST':'GET',headers:{Authorization:'Bearer '+who,'content-type':'application/json'},
      body:JSON.stringify(data),signal:AbortSignal.timeout(5000)});
    const body=await resp.json();
    assert.equal(resp.status,status,path+' '+(body.error||resp.status));
    return body;
  };
  const beat=(id,extra)=>pool.transaction(()=>fleet.heartbeat(beatBody(id,extra)));
  const send=(id,extra,status)=>api('worker/heartbeat',beatBody(id,extra),workers[id],status);
  const submit=(body=input(nodes))=>pool.transaction(()=>fleet.submit(body,master));
  const detail=id=>operationDetail(pool,id);
  const node=id=>pool.nodes().find(n=>n.id===id);
  const tick=ms=>{now+=ms;pool.expire()};
  const activate=(node,id,extra={})=>beat(node,{instance:'new-'+node,workerVersion:version,result:proof(id),...extra});
  nodes.forEach(id=>beat(id));
  return {nodes,bundle,pool,fleet,api,beat,send,submit,detail,node,tick,activate};
}

test('admin-only update is pinned, replay-safe and carries no artifact in inventory or history',async t=>{
  const {pool,nodes,api,send,bundle,tick}=await fixture(t);
  const operator=pool.access.issue({id:'op',role:'operator',department:'team'},master).token;
  const viewer=pool.access.issue({id:'read',role:'viewer',department:'team'},master).token;
  await api('commands',input(nodes),operator,403);
  await api('commands',input(nodes),viewer,403);
  for(const fields of [{version:'latest',sha256},{version},{...args,url:'local'},bundle])
    await api('commands',{...input(nodes),args:fields},undefined,400);
  await api('commands',{...input(nodes),args:{...args,sha256:'0'.repeat(64)}},undefined,409);
  assert.equal(pool.sql('SELECT count(*) n FROM operations').get().n,0);
  const request=input(nodes);
  const {batchId,ids}=await api('commands',request,undefined,201);
  const replay=await api('commands',request);
  assert.equal(replay.duplicate,true);
  assert.equal(replay.batchId,batchId);
  await api('commands',input(['mac1'],'conflict'),undefined,409);
  assert.equal((await send('mac2')).command,undefined);
  const {command}=await send('mac1');
  assert.deepEqual(command,{id:ids[0],kind,args,bundle});
  assert.equal((await send('mac1')).command,undefined);
  const member=await api('commands/'+ids[0]);
  assert.deepEqual(member.args,args);
  assert.equal(member.status,'running');
  assert.equal((await api('commands/history',{kind,q:'升级 Worker'})).total,2);
  assert.equal((await api('commands/batches',{batchId})).items[0].kind,kind);
  const state=await api('state');
  for(const value of [state,member,pool.sql('SELECT * FROM operations').all()]){
    const text=JSON.stringify(value);
    assert.equal(text.includes(bundle.zip),false);
    assert.equal(text.includes(bundle.signature),false);
  }
  assert.deepEqual(state.nodes[0].machine.workerUpdate,update);
  assert.equal((await api('state',undefined,viewer)).nodes[0].machine.workerUpdate,undefined);
  tick(21000);
  await send('mac1',{instance:'new-1',workerVersion:version,result:proof(ids[0])});
  assert.equal((await api('commands/'+ids[0])).status,'done');
  assert.equal((await send('mac2')).command.id,ids[1]);
});

test('all selected Macs must be eligible and online, with explicit local authorization and a newer version',async t=>{
  const {beat,submit,pool,tick,node,fleet}=await fixture(t);
  for(const denied of [
    {workerUpdate:null},{workerUpdate:{protocol:2,enabled:true}},
    {workerUpdate:{protocol:1,enabled:false,reason:'source'}},
    {workerUpdate:{protocol:1,enabled:true,reason:'disabled'}},
    {workerVersion:version},{workerVersion:'1.0.0'},{workerVersion:undefined},
    {delivery:undefined},{delivery:{...delivery,blocked:true}},{delivery:{...delivery,fault:true}}
  ]){
    beat('mac2',denied);
    assert.throws(()=>submit(),{status:409});
  }
  beat('mac2',{workerUpdate:{protocol:1,enabled:false,reason:'not-public-local-value',extra:token()}});
  assert.deepEqual(node('mac2').machine.workerUpdate,{protocol:1,enabled:false,reason:'disabled'});
  assert.equal(workerCapability({mock:true,machine:{workerUpdate:update}}),undefined);
  assert.throws(()=>fleet.submit(input(),{id:'operator',role:'operator'}),{status:403});
  assert.throws(()=>fleet.submit.call({p:{demo:true,clock:Date.now}},input(),master),{status:403});
  beat('mac2');
  tick(21000);beat('mac1');
  assert.throws(()=>submit(),/上线/);
  beat('mac2');
  pool.workerReleases.get=()=>undefined;
  assert.throws(()=>submit(),/升级包/);
  assert.equal(pool.sql('SELECT count(*) n FROM operations').get().n,0);
});

test('a canary drains before dispatch and only three concurrent Macs drain after it succeeds',async t=>{
  const {beat,submit,nodes,node,detail,pool,tick,activate}=await fixture(t,6);
  const {ids,batchId}=submit();
  assert.deepEqual(nodes.map(id=>node(id).maintenance),[true,false,false,false,false,false]);
  const [first]=nodes;
  assert.equal(beat(first,{running:[{id:'job',lease:'old'}]}).command,undefined);
  assert.equal(beat(first,{delivery:{...delivery,pending:1,oldestAt:10}}).command,undefined);
  assert.equal(beat(first,{delivery:{...delivery,blocked:true}}).command,undefined);
  assert.equal(beat('mac3').command,undefined);
  assert.equal(beat(first).command.id,ids[0]);
  assert.equal(beat('mac2').command,undefined);
  tick(21000);
  activate(first,ids[0]);
  assert.equal(detail(ids[0]).status,'done');
  assert.equal(node(first).paused,false);
  assert.deepEqual(nodes.map(id=>node(id).maintenance),[false,true,true,true,false,false]);
  for(let i=1;i<=3;i++)assert.equal(beat(nodes[i]).command.id,ids[i]);
  assert.equal(beat(nodes[4]).command,undefined);
  tick(21000);
  activate(nodes[1],ids[1]);
  assert.equal(beat(nodes[4]).command.id,ids[4]);
  assert.equal(beat(nodes[5]).command,undefined);
  const stats=operationHistory(pool,'admin',{kind}).counts;
  assert.deepEqual([stats.done,stats.running,stats.queued],[2,3,1]);
  assert.equal(operationBatches(pool,'admin',{batchId}).counts.active,1);
});

test('the controller and Worker must both agree a Mac drained, and future waves still receive jobs',async t=>{
  const {pool,beat,submit,tick,activate}=await fixture(t);
  const work=id=>{
    pool.create({pin:id,agent:'main',prompt:'test'});
    return pool.claim(id).job;
  };
  const finish=(id,job)=>pool.finish({id,jobId:job.id,lease:job.lease,ok:true,output:'ok'});
  const first=work('mac1');
  const {ids}=submit();
  assert.equal(beat('mac1').command,undefined);
  finish('mac1',first);
  assert.equal(work('mac1'),null);
  const second=work('mac2');
  assert.ok(second?.lease);
  assert.equal(beat('mac1').command.id,ids[0]);
  tick(21000);activate('mac1',ids[0]);
  assert.ok(pool.claim('mac1').job);
  assert.equal(beat('mac2').command,undefined);
  finish('mac2',second);
  assert.equal(beat('mac2').command.id,ids[1]);
});

test('a restored batch cannot auto-complete or be dispatched on the strength of an old proof',async t=>{
  const {pool,beat,submit,activate,tick,detail}=await fixture(t);
  const {ids}=submit();
  beat('mac1');
  quarantine(pool.db);
  tick(21000);activate('mac1',ids[0]);
  assert.equal(detail(ids[0]).status,'review');
  assert.equal(detail(ids[1]).status,'cancelled');
  assert.equal(beat('mac2').command,undefined);
});

test('only an exact new-instance proof with a healthy result queue counts as success',async t=>{
  const {beat,submit,detail,node,tick,activate}=await fixture(t);
  const {ids:[id]}=submit();
  beat('mac1');
  const until=detail(id).deadlineAt;
  tick(1000);
  assert.equal(beat('mac1',{receipt:{id,ok:true,message:'premature'}}).ack,id);
  assert.equal(detail(id).deadlineAt,until);
  beat('mac1',{workerVersion:version,result:proof(id)});
  assert.throws(()=>activate('mac1',id),{status:409});
  tick(21000);
  for(const extra of [{result:undefined},{result:proof('other')},{workerVersion:from},
    {result:{...proof(id),sha256:'0'.repeat(64)}},{result:{...proof(id),version:'2.0.0'}},
    {delivery:{...delivery,blocked:true}},{workerUpdate:undefined,result:{...proof(id),outcome:'unverified'}}]){
    activate('mac1',id,extra);
    assert.equal(detail(id).status,'running');
    assert.equal(node('mac1').maintenance,true);
  }
  activate('mac1',id);
  const previous=detail(id);
  assert.equal(previous.status,'done');
  tick(5000);activate('mac1',id);
  assert.deepEqual(detail(id).updatedAt,previous.updatedAt);
});

test('updater rollback pauses the affected Mac and cancels only the undispatched batch remainder',async t=>{
  const {submit,beat,detail,node,tick,activate}=await fixture(t,4);
  const {ids:[first,second,third]}=submit(input(['mac1','mac2','mac3']));
  const {ids:[unrelated]}=submit(input(['mac4'],'other'));
  beat('mac1');tick(21000);
  activate('mac1',first,{workerVersion:from,result:proof(first,'rolledBack')});
  assert.match(detail(first).message,/回退/);
  assert.equal(node('mac1').paused,true);
  for(const id of [second,third])assert.equal(detail(id).status,'cancelled');
  assert.equal(node('mac2').paused,false);
  assert.equal(detail(unrelated).status,'queued');
  assert.equal(beat('mac4').command.id,unrelated);
});

for(const cause of ['withdrawn grant','artifact changed','manual cancellation','installer failure','receipt timeout']){
  test('Worker rollout stops on '+cause,async t=>{
    const {fleet,submit,pool,beat,detail,tick,activate,node}=await fixture(t);
    const {ids:[first,second]}=submit();
    if(cause==='withdrawn grant'){
      assert.equal(beat('mac1',{workerUpdate:{protocol:1,enabled:false}}).command,undefined);
    }else if(cause==='artifact changed'){
      pool.workerReleases.get=()=>undefined;
      assert.equal(beat('mac1').command,undefined);
    }else if(cause==='manual cancellation'){
      pool.transaction(()=>fleet.decide(first,'cancel',master));
    }else{
      beat('mac1');
      if(cause==='installer failure'){
        beat('mac1',{receipt:{id:first,ok:false,message:'未安装'}});
        assert.equal(detail(first).status,'failed');
      }else{
        tick(15*60000);
        assert.equal(detail(first).status,'review');
        activate('mac1',first);
        assert.equal(detail(first).status,'review');
      }
      assert.equal(node('mac1').paused,true);
    }
    assert.equal(detail(second).status,'cancelled');
    assert.equal(beat('mac2').command,undefined);
  });
}
