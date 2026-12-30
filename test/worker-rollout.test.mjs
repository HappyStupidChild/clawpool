// Real HTTP, scheduling, expiry and SQLite. The trusted artifact provider is
// replaced locally; no GitHub traffic, package installation or Mac operations.
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,createHash,randomUUID} from 'node:crypto';
import {mkdirSync,mkdtempSync,readdirSync,readFileSync,statSync,chmodSync,renameSync,symlinkSync,rmSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {decideAccessRequest,readAccessRequest,writeAccessRequest} from '../lib/dispatch-settings.mjs';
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

async function fixture(t,count=2,target=args){
  t.mock.timers.enable({apis:['setInterval']});
  const admin=token(),nodes=Array.from({length:count},(_,i)=>'mac'+(i+1));
  const workers=Object.fromEntries(nodes.map(id=>[id,token()]));
  let now=Date.UTC(2027,0,1);
  const bundle={...target,zip:token(),signature:token()};
  const workerReleases={current:()=>target,get:(v,s)=>v===target.version&&s===target.sha256?bundle:undefined};
  const {pool,fleet,server}=createPoolServer({admin,file:':memory:',workers,clock:()=>now,
    workerReleases,accountingEnv:{},recoveryEnv:{}});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const beatBody=(id,{result,managed=false,workerUpdate={...update,result},...extra}={})=>({
    id,instance:'initial-'+id,mock:false,agents:['main'],slots:1,tags:[],cpu:1,memory:5,running:[],
    workerVersion:from,delivery,machine:{workerUpdate,managed,checkedAt:now,gateway:true,ready:true,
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

test('Worker diagnostics identify the waiting stage without exposing reports or extending the deadline',async t=>{
  const {beat,submit,detail,tick,activate,node}=await fixture(t);
  const {ids:[id]}=submit();
  beat('mac1');
  const initial=detail(id),secret=token();
  assert.match(initial.message,/已下发/);
  tick(21000);
  for(const [extra,re] of [
    [{workerUpdate:{protocol:1,enabled:false,reason:'activating'}},/试运行/],
    [{result:null},/等待本次/],
    [{result:proof('earlier')},/操作号/],
    [{result:{...proof(id),sha256:secret}},/摘要/],
    [{workerVersion:from},/运行版本/],
    [{delivery:{...delivery,pending:1,oldestAt:1}},/补传/]
  ]){
    activate('mac1',id,extra);
    const c=detail(id);
    assert.equal(c.deadlineAt,initial.deadlineAt);
    assert.equal(c.updatedAt,initial.updatedAt);
    assert.match(c.message,re);
    assert.equal(JSON.stringify([c,node('mac1')]).includes(secret),false);
    tick(1000);
  }
  activate('mac1',id);
  assert.equal(detail(id).status,'done');
});

test('two consecutive exact proofs after timeout verify the replacement without resuming or reissuing a batch',async t=>{
  const {submit,beat,tick,activate,node,detail}=await fixture(t);
  const {ids:[first,second]}=submit();
  beat('mac1');
  tick(15*60000);
  const timeout=detail(first);
  assert.equal(timeout.status,'review');
  assert.equal(detail(second).status,'cancelled');
  for(const invalid of [
    {delivery:{...delivery,fault:true}},
    {delivery:{...delivery,blocked:true}},
    {delivery:{...delivery,pending:1,oldestAt:1}},
    {result:proof('other')},
    {result:{...proof(first),sha256:'b'.repeat(64)}},
    {workerVersion:from},
    {workerVersion:from,result:proof(first,'rolledBack')},
    {result:null}
  ]){
    activate('mac1',first);
    tick(4000);
    activate('mac1',first,invalid);
    tick(4000);
    assert.equal(detail(first).status,'review');
  }
  activate('mac1',first);
  activate('mac1',first); // A duplicate at the same instant cannot settle a review.
  tick(21000);
  activate('mac1',first);
  assert.equal(detail(first).status,'review');
  tick(4000);
  activate('mac1',first);
  assert.equal(detail(first).status,'done');
  assert.match(detail(first).message,/超时.*两次.*暂停/);
  assert.equal(node('mac1').maintenance,false);
  assert.equal(node('mac1').paused,true);
  assert.equal(detail(second).status,'cancelled');
  assert.equal(beat('mac2').command,undefined);
});

for(const cause of ['restored','expired','different review']){
  test('late Worker activation leaves the review open for '+cause,async t=>{
    const {pool,submit,beat,tick,activate,detail}=await fixture(t);
    const {ids:[id]}=submit();
    beat('mac1');
    if(cause==='different review'){
      beat('mac1',{receipt:{id,ok:false,uncertain:true,message:'unknown'}});
    }
    tick(15*60000);
    if(cause==='restored')quarantine(pool.db);
    if(cause==='expired')tick(86400_000+1);
    const prior=detail(id);
    assert.equal(prior.status,'review');
    activate('mac1',id);
    tick(4000);
    activate('mac1',id);
    assert.deepEqual(detail(id),{...prior,now:pool.clock()});
  });
}

test('a manually closed timeout keeps its decision and shows only current admin-scoped activation evidence',async t=>{
  const {submit,beat,pool,tick,activate,detail,api,node}=await fixture(t);
  const viewer=pool.access.issue({id:'read',role:'viewer',department:'team'},master).token;
  const {ids:[id]}=submit();
  beat('mac1');
  tick(15*60000);
  await api('commands/'+id+'/resolve',{expectedStatus:'review'});
  const original=detail(id);
  assert.equal(original.status,'failed');
  assert.equal(original.decisions[0].verb,'resolve');
  const current=()=>node('mac1').machine.workerUpdate.verifiedOperation;
  beat('mac1',{workerVersion:version,workerUpdate:{...update,verifiedOperation:id,result:proof(id)}});
  assert.equal(current(),undefined);
  tick(21000);
  activate('mac1',id);
  assert.equal(current(),id);
  assert.equal((await api('state')).nodes.find(n=>n.id==='mac1').machine.workerUpdate.verifiedOperation,id);
  assert.equal((await api('state',undefined,viewer)).nodes.find(n=>n.id==='mac1').machine.workerUpdate,undefined);
  for(const extra of [
    {delivery:{...delivery,fault:true}},{workerVersion:from},{result:proof(id,'rolledBack')},
    {result:{...proof(id),sha256:'b'.repeat(64)}},
    {workerUpdate:{...update,verifiedOperation:id}},{result:null}
  ]){
    activate('mac1',id,extra);
    assert.equal(current(),undefined);
  }
  activate('mac1',id);
  assert.equal(current(),id);
  assert.equal(node('mac1').paused,true);
  assert.deepEqual(detail(id),{...original,now:pool.clock()});
  tick(21000);
  assert.equal(current(),undefined);
  activate('mac1',id);
  assert.equal(current(),id);
  submit({nodes:['mac1'],kind:'probe',args:{},requestId:'later'});
  assert.equal(current(),undefined);
  activate('mac1',id);
  assert.equal(current(),undefined);
});

test('no stale marker may survive restore or be supplied through worker capabilities',async t=>{
  const {submit,beat,tick,activate,api,node,pool}=await fixture(t);
  const {ids:[id]}=submit();
  beat('mac1');
  tick(15*60000);
  await api('commands/'+id+'/resolve',{expectedStatus:'review'});
  quarantine(pool.db);
  activate('mac1',id);
  assert.equal(node('mac1').machine.workerUpdate.verifiedOperation,undefined);
  const report=fields=>workerCapability({machine:{workerUpdate:{...update,verifiedOperation:id, ...fields}},mock:false});
  assert.deepEqual(report({repair:true}),{...update,repair:true});
  assert.deepEqual(report({repair:'true'}),update);
  assert.deepEqual(report({enabled:false,repair:true}),{protocol:1,enabled:false,reason:'disabled'});
});

test('explicit same-version repair requires a replacement and distinguishes a rollback from activation',async t=>{
  const {submit,beat,tick,activate,detail,node}=await fixture(t);
  const workerUpdate={...update,repair:true};
  const report={workerVersion:version,workerUpdate};
  beat('mac1',report);
  const target={...args,repair:true};
  const {ids:[first]}=submit({...input(),args:target});
  assert.deepEqual(beat('mac1',report).command.args,target);
  beat('mac1',{workerVersion:version,result:proof(first)});
  assert.equal(detail(first).status,'running');
  tick(21000);
  activate('mac1',first,{workerUpdate:{...workerUpdate,result:proof(first,'rolledBack')}});
  assert.equal(detail(first).status,'failed');
  assert.equal(node('mac1').paused,true);
  assert.match(detail(first).message,/回退/);
  const {ids:[retry]}=submit({...input(['mac1'],'manual-repair'),args:{...target,retryOf:first}});
  const command=beat('mac1',{...report,instance:'new-mac1'}).command;
  assert.deepEqual(command.args,target);
  assert.equal(detail(retry).args.retryOf,first);
  tick(21000);
  activate('mac1',retry,{instance:'third-mac1'});
  assert.equal(detail(retry).status,'done');
  assert.equal(node('mac1').paused,true);
});

test('closing an unrelated installer review later is never mistaken for a manually closed timeout',async t=>{
  const {submit,beat,pool,tick,activate,api,node,detail}=await fixture(t);
  const {ids:[id]}=submit();
  beat('mac1');
  beat('mac1',{receipt:{id,ok:false,uncertain:true,message:'unknown'}});
  tick(20*60000);
  await api('commands/'+id+'/resolve',{expectedStatus:'review'});
  activate('mac1',id);
  assert.equal(detail(id).status,'failed');
  assert.equal(node('mac1').machine.workerUpdate.verifiedOperation,undefined);
  assert.equal(pool.sql("SELECT count(*) n FROM operation_decisions WHERE operation=? AND verb='resolve'").get(id).n,1);
});

const retryRequest=(id,requestId='worker-retry')=>({...input(['mac1'],requestId),args:{...args,retryOf:id}});
function limitedAccounts(pool){
  return ['operator','viewer'].map(role=>pool.access.issue({id:'limited-'+role,role,department:'team'},master).token);
}

test('HTTP retry atomically closes only a timed-out Worker and never sends controller references to the installer',async t=>{
  const {pool,api,nodes,send,tick,detail,node,bundle}=await fixture(t);
  const {ids:[id,peer]}=await api('commands',input(nodes),undefined,201);
  const retry=retryRequest(id);
  await api('commands',retry,undefined,409); // queued
  assert.equal((await send('mac1')).command.id,id);
  await api('commands',retry,undefined,409); // running
  tick(15*60000);
  assert.equal(detail(id).status,'review');
  assert.equal(detail(peer).status,'cancelled');
  assert.equal((await send('mac1')).command,undefined);
  assert.equal((await send('mac2')).command,undefined);
  for(const account of limitedAccounts(pool))await api('commands',retry,account,403);
  for(const request of [{...retry,nodes},{...retry,nodes:['mac2']},{...retry,requestId:undefined},
    {...retry,requestId:'rollout-1'},retryRequest(peer),retryRequest('missing')]){
    await api('commands',request,undefined,409);
  }
  assert.equal(detail(id).status,'review');
  assert.deepEqual(detail(id).decisions,[]);
  await send('mac1',{delivery:{...delivery,pending:1,oldestAt:1}});
  await api('commands',retry,undefined,409);
  await send('mac1');
  const {batchId,ids:[next]}=await api('commands',retry,undefined,201);
  assert.notEqual(next,id);
  assert.equal(detail(id).status,'failed');
  assert.deepEqual(detail(id).decisions.map(d=>d.verb),['resolve']);
  assert.equal(detail(next).status,'queued');
  assert.deepEqual(detail(next).args,retry.args);
  assert.equal(node('mac1').paused,true);
  const duplicate=await api('commands',retry);
  assert.equal(duplicate.duplicate,true);
  assert.equal(duplicate.batchId,batchId);
  assert.deepEqual(duplicate.ids,[next]);
  await api('commands',retryRequest(id,'stale'),undefined,409);
  assert.deepEqual((await send('mac1')).command,{id:next,kind,args,bundle});
  assert.equal((await send('mac1')).command,undefined);
  tick(21000);
  const fresh={instance:'retry-instance',workerVersion:version};
  await send('mac1',{...fresh,result:proof(id)});
  assert.equal(detail(next).status,'running');
  await send('mac1',{...fresh,result:proof(next)});
  assert.equal(detail(next).status,'done');
  assert.equal(node('mac1').maintenance,false);
  assert.equal(node('mac1').paused,true);
  assert.equal((await send('mac2')).command,undefined);
  assert.equal(detail(peer).status,'cancelled');
  assert.deepEqual((await api('commands',retry)).ids,[next]);
  assert.equal(detail(id).decisions.length,1);
  assert.equal(pool.sql('SELECT count(*) n FROM operations').get().n,3);
});

test('a failed requeue rolls back the review decision and allows the same request to be submitted safely',async t=>{
  const {pool,submit,beat,tick,node,detail}=await fixture(t);
  const {ids:[id]}=submit(input());
  beat('mac1');
  tick(15*60000);
  beat('mac1');
  const prior=detail(id),retry=retryRequest(id);
  pool.db.exec("CREATE TEMP TRIGGER reject_retry BEFORE INSERT ON operations BEGIN SELECT RAISE(ABORT,'retry fixture'); END;");
  assert.throws(()=>submit(retry),/retry fixture/);
  pool.db.exec('DROP TRIGGER reject_retry');
  assert.deepEqual(detail(id),prior);
  assert.equal(node('mac1').paused,true);
  assert.equal(node('mac1').maintenance,true);
  assert.equal(pool.sql('SELECT count(*) n FROM operation_batches').get().n,1);
  const {ids:[next]}=submit(retry);
  assert.equal(detail(next).status,'queued');
  assert.equal(detail(id).decisions.length,1);
});

test('HTTP retry preserves a failed installer result and rejects stale, uncertain and restored requests',async t=>{
  const {pool,api,send,detail,node,beat}=await fixture(t);
  const {ids:[first]}=await api('commands',input(),undefined,201);
  await send('mac1');
  await send('mac1',{receipt:{id:first,ok:false,message:'not installed'}});
  const failed=detail(first);
  assert.equal(failed.status,'failed');
  const request=retryRequest(first);
  const {ids:[second]}=await api('commands',request,undefined,201);
  assert.deepEqual(detail(first),failed);
  assert.equal(node('mac1').paused,true);
  assert.equal((await send('mac1')).command.id,second);
  await send('mac1',{receipt:{id:second,ok:false,message:'uncertain',uncertain:true}});
  assert.equal(detail(second).status,'review');
  await api('commands',retryRequest(second,'second'),undefined,409);
  await api('commands',retryRequest(first,'stale'),undefined,409);
  assert.equal(detail(second).status,'review');
  await api('commands/'+second+'/resolve',{expectedStatus:'review'});
  assert.equal(detail(second).status,'failed');
  quarantine(pool.db);
  beat('mac1');
  await api('commands',retryRequest(second,'archived'),undefined,409);
  assert.equal(pool.sql('SELECT count(*) n FROM operations').get().n,2);
});

test('HTTP repair requires one capable device already at the signed release and rechecks on dispatch',async t=>{
  const {pool,api,send,detail,bundle,nodes}=await fixture(t);
  const report={workerVersion:version,workerUpdate:{...update,repair:true}};
  const request={...input(),args:{...args,repair:true}};
  for(const current of [{workerUpdate:report.workerUpdate},{workerVersion:'1.0.0',workerUpdate:report.workerUpdate},
    {workerVersion:version},{workerVersion:version,workerUpdate:{...update,repair:1}},{...report,delivery:{...delivery,fault:true}}]){
    await send('mac1',current);
    await api('commands',request,undefined,409);
  }
  for(const id of nodes)await send(id,report);
  for(const account of limitedAccounts(pool))await api('commands',request,account,403);
  await api('commands',{...request,nodes},undefined,409);
  for(const repair of [false,'true',1,null])await api('commands',{...request,args:{...args,repair}},undefined,400);
  await api('commands',{...request,args:{...request.args,sha256:'b'.repeat(64)}},undefined,409);
  await api('commands',input(),undefined,409);
  const {ids:[first]}=await api('commands',request,undefined,201);
  assert.equal((await send('mac1',{workerVersion:version})).command,undefined);
  assert.equal(detail(first).status,'cancelled');
  await send('mac1',report);
  const {ids:[second]}=await api('commands',{...request,requestId:'confirmed-repair'},undefined,201);
  assert.deepEqual((await send('mac1',report)).command,{id:second,kind,args:request.args,bundle});
  assert.equal((await send('mac1',report)).command,undefined);
});

test('an exact late activation cannot be retried as a failed same-version repair after manual review',async t=>{
  const {api,send,tick,detail,node}=await fixture(t);
  const {ids:[id]}=await api('commands',input(),undefined,201);
  await send('mac1');
  tick(15*60000);
  await api('commands/'+id+'/resolve',{expectedStatus:'review'});
  await send('mac1',{instance:'updated',workerVersion:version,workerUpdate:{...update,repair:true,result:proof(id)}});
  assert.equal(node('mac1').machine.workerUpdate.verifiedOperation,id);
  const before=detail(id);
  const retry=retryRequest(id);
  await api('commands',{...retry,args:{...retry.args,repair:true}},undefined,409);
  assert.deepEqual(detail(id),before);
});

test('retry rejects a replacement digest and lower target, and rechecks authorization before sending a newer release',async t=>{
  const {pool,api,send,detail,node,bundle}=await fixture(t);
  const {ids:[id]}=await api('commands',input(),undefined,201);
  await send('mac1');
  await send('mac1',{receipt:{id,ok:false,message:'not installed'}});
  const failed=detail(id);
  const retry=async (version,status)=>{
    const release={version,sha256:'b'.repeat(64)};
    pool.workerReleases.current=()=>release;
    pool.workerReleases.get=(v,s)=>v===version&&s===release.sha256?{...bundle,...release}:undefined;
    return api('commands',{...retryRequest(id),args:{...release,retryOf:id}},undefined,status);
  };
  await retry(version,409);
  await retry('1.0.0-rc.9',409);
  const {ids:[newer]}=await retry('1.0.0-rc.11',201);
  const revoked={workerUpdate:{protocol:1,enabled:false,reason:'disabled'}};
  assert.equal((await send('mac1',revoked)).command,undefined);
  assert.equal(detail(newer).status,'cancelled');
  assert.deepEqual(detail(id),failed);
  assert.equal(node('mac1').paused,true);
});

const accessUpgrade=()=>({...input(),args:{...args,requestFullAccess:true}});
const managed={managed:true};
const upgraded=(op,extra={})=>({...managed,instance:'new-mac1',workerVersion:version,result:proof(op),...extra});
const day=24*60*60*1000;

test('the controller only accepts an explicit proposal on managed devices and never folds it into ordinary updates',async t=>{
  const {pool,api,nodes,send,detail,tick,node}=await fixture(t);
  const request=accessUpgrade();
  await api('commands',request,undefined,409);
  await send('mac1',managed);
  await api('commands',{...request,nodes},undefined,409);
  for(const account of limitedAccounts(pool))await api('commands',request,account,403);
  for(const requestFullAccess of [false,1,'true',null,{}])
    await api('commands',{...request,args:{...args,requestFullAccess}},undefined,400);
  assert.equal(pool.sql('SELECT count(*) n FROM operations').get().n,0);
  const {ids:[id]}=await api('commands',input(),undefined,201);
  await api('commands',request,undefined,409);
  assert.equal((await send('mac1',managed)).accessRequest,undefined);
  tick(21000);
  const workerUpdate={...update,result:proof(id),access:{operation:id,decision:'accepted'}};
  assert.equal((await send('mac1',upgraded(id,{workerUpdate}))).accessRequest,undefined);
  assert.equal(detail(id).status,'done');
  assert.equal(node('mac1').machine.workerUpdate.access,undefined);
});

test('a management proposal follows only the exact fresh activated release, with no change to trusted permissions',async t=>{
  const {api,pool,send,tick,detail,node,bundle}=await fixture(t);
  const request=accessUpgrade();
  await send('mac1',managed);
  const {ids:[id]}=await api('commands',request,undefined,201);
  assert.deepEqual((await api('commands',request)).ids,[id]);
  const dispatch=await send('mac1',managed);
  assert.deepEqual(dispatch.command,{id,kind,args,bundle});
  assert.equal(dispatch.accessRequest,undefined);
  assert.equal(detail(id).args.requestFullAccess,true);
  const access=()=>node('mac1').machine.workerUpdate.access;
  assert.equal((await send('mac1',{...managed,workerVersion:version,result:proof(id)})).accessRequest,undefined);
  tick(21000);
  for(const fields of [
    {result:null},{result:proof(randomUUID())},{result:{...proof(id),sha256:'b'.repeat(64)}},
    {result:{...proof(id),version:from}},{workerVersion:from},{delivery:{...delivery,fault:true}},
    {workerUpdate:{...update,access:{operation:id,decision:'accepted'}}}
  ]){
    assert.equal((await send('mac1',upgraded(id,fields))).accessRequest,undefined);
    assert.equal(detail(id).status,'running');
    assert.equal(access(),undefined);
  }
  const {accessRequest}=await send('mac1',upgraded(id));
  assert.equal(detail(id).status,'done');
  const expiresAt=pool.clock()+day;
  assert.deepEqual(accessRequest,{operation:id,version,expiresAt});
  assert.deepEqual(access(),{operation:id,decision:'sent',expiresAt});
  assert.equal((await send('mac2',upgraded(id))).accessRequest,undefined);
  tick(4000);
  assert.deepEqual((await send('mac1',upgraded(id))).accessRequest,accessRequest);
  for(const fields of [{managed:false},{result:proof(randomUUID())},{workerVersion:from},
    {result:proof(id,'rolledBack')},{result:{...proof(id),sha256:'c'.repeat(64)}}]){
    assert.equal((await send('mac1',upgraded(id,fields))).accessRequest,undefined);
    assert.equal(access(),undefined);
  }
  const report=decision=>send('mac1',upgraded(id,{workerUpdate:{...update,result:proof(id),access:decision}}));
  for(const invalid of [{operation:randomUUID(),decision:'accepted'},{operation:id,decision:'granted'}]){
    assert.deepEqual((await report(invalid)).accessRequest,accessRequest);
    assert.equal(access().decision,'sent');
  }
  for(const decision of ['pending','accepted']){
    assert.equal((await report({operation:id,decision,extra:'private',expiresAt:1})).accessRequest,undefined);
    assert.deepEqual(access(),{operation:id,decision,expiresAt});
    assert.equal(node('mac1').machine.delegation,undefined);
    assert.equal(node('mac1').machine.share,undefined);
  }
  const viewer=limitedAccounts(pool)[1];
  assert.equal((await api('state',undefined,viewer)).nodes.find(n=>n.id==='mac1').machine.workerUpdate,undefined);
  tick(day-4000);
  assert.equal((await report({operation:id,decision:'accepted'})).accessRequest,undefined);
  assert.equal(access(),undefined);
  assert.equal((await send('mac1',upgraded(id))).accessRequest,undefined);
  assert.equal(access(),undefined);
});

test('declined proposals stop prompting and restored upgrades never send a new proposal',async t=>{
  const {api,send,beat,pool,tick,node}=await fixture(t);
  await send('mac1',managed);
  const {ids:[id]}=await api('commands',accessUpgrade(),undefined,201);
  await send('mac1',managed);
  tick(21000);
  assert.equal((await send('mac1',upgraded(id))).accessRequest.operation,id);
  const workerUpdate={...update,result:proof(id),access:{operation:id,decision:'declined'}};
  assert.equal((await send('mac1',upgraded(id,{workerUpdate}))).accessRequest,undefined);
  assert.equal(node('mac1').machine.workerUpdate.access.decision,'declined');
  quarantine(pool.db);
  assert.equal(beat('mac1',upgraded(id)).accessRequest,undefined);
  assert.equal(node('mac1').machine.workerUpdate.access,undefined);
});

test('a management proposal is not delivered for rollback or for manually closed timeouts',async t=>{
  const {api,send,tick,node}=await fixture(t);
  const request=accessUpgrade();
  await send('mac1',managed);
  await send('mac2',managed);
  const {ids:[first]}=await api('commands',request,undefined,201);
  const {ids:[second]}=await api('commands',{...request,nodes:['mac2'],requestId:'proposal-two'},undefined,201);
  await send('mac1',managed);
  await send('mac2',managed);
  tick(21000);
  const rollback=upgraded(first,{workerVersion:from,result:proof(first,'rolledBack')});
  assert.equal((await send('mac1',rollback)).accessRequest,undefined);
  assert.equal((await send('mac1',upgraded(first))).accessRequest,undefined);
  tick(15*60000);
  await api('commands/'+second+'/resolve',{expectedStatus:'review'});
  assert.equal((await send('mac2',upgraded(second))).accessRequest,undefined);
  assert.equal(node('mac2').machine.workerUpdate.verifiedOperation,second);
  assert.equal(node('mac2').machine.workerUpdate.access,undefined);
});

function accessDirectory(t){
  const parent=resolve('.local/tmp'),requested=resolve(process.env.TMPDIR||parent);
  const base=requested.startsWith(parent+'/')?requested:parent;
  mkdirSync(base,{recursive:true,mode:0o700});
  const dir=mkdtempSync(join(base,'access-notice-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  t.mock.timers.enable({apis:['Date'],now:Date.UTC(2027,0,1)});
  const id='mac1',url='https://controller.example.test:9443',key=token();
  const args=[dir,id,url,key];
  const request={operation:randomUUID(),version,expiresAt:Date.now()+day};
  const read=()=>readAccessRequest(...args);
  const write=data=>writeAccessRequest(...args,data);
  const decide=(decision,operation=request.operation)=>decideAccessRequest(...args,operation,decision);
  return {dir,id,url,key,request,read,write,decide};
}

test('a local access notice is a private pending proposal bound to the exact Worker registration',t=>{
  const {dir,id,url,key,request,read,write,decide}=accessDirectory(t);
  assert.equal(read(),null);
  for(const bad of [{operation:'../bad'},{version:'latest'},{expiresAt:Date.now()},
    {expiresAt:Date.now()+day+60001},{expiresAt:'forever'}])assert.throws(()=>write({...request,...bad}));
  assert.deepEqual(readdirSync(dir),[]);
  write({...request,decision:'accepted',untrusted:key,grants:{all:true}});
  const expected={...request,decision:'pending'};
  assert.deepEqual(read(),expected);
  assert.deepEqual(readdirSync(dir),['.worker-notices']);
  const folder=join(dir,'.worker-notices'),files=readdirSync(folder);
  assert.equal(files.length,1);
  assert.equal(files[0].includes(key),false);
  const file=join(folder,files[0]);
  assert.equal(statSync(folder).mode&0o777,0o700);
  assert.equal(statSync(file).mode&0o777,0o600);
  assert.deepEqual(JSON.parse(readFileSync(file,'utf8')),expected);
  for(const other of [['mac2',url,key],[id,'https://elsewhere.example.test:9443',key],
    [id,'https://controller.example.test',key],[id,url,token()]]){
    assert.equal(readAccessRequest(dir,...other),null);
    assert.throws(()=>decideAccessRequest(dir,...other,request.operation,'accepted'));
  }
  assert.throws(()=>decide('accepted',randomUUID()));
  assert.throws(()=>decide('approve'));
  assert.deepEqual(read(),expected);
  decide('declined');
  write({...request,decision:'accepted'});
  assert.throws(()=>decide('accepted'));
  assert.deepEqual(read(),{...request,decision:'declined'});
  assert.deepEqual(readdirSync(dir),['.worker-notices']);
});

test('replay, replacement and expiry never extend or override a local access decision',t=>{
  const {request,read,write,decide}=accessDirectory(t);
  write(request);
  decide('accepted');
  t.mock.timers.tick(5000);
  write({...request,expiresAt:Date.now()+day});
  assert.deepEqual(read(),{...request,decision:'accepted'});
  const next={...request,operation:randomUUID(),expiresAt:Date.now()+day};
  write(next);
  write(request);
  assert.throws(()=>decide('declined'));
  assert.deepEqual(read(),{...next,decision:'pending'});
  t.mock.timers.tick(day);
  assert.equal(read(),null);
  assert.throws(()=>decide('accepted',next.operation));
  assert.throws(()=>write(next));
});

test('weak permissions and symlinks prevent a local access decision or replacement',t=>{
  const {dir,request,read,write,decide}=accessDirectory(t);
  write(request);
  const folder=join(dir,'.worker-notices'),file=join(folder,readdirSync(folder)[0]);
  const original=readFileSync(file);
  const deny=()=>{
    assert.throws(read);
    assert.throws(()=>decide('accepted'));
    assert.throws(()=>write({...request,operation:randomUUID()}));
  };
  chmodSync(folder,0o755);
  deny();
  chmodSync(folder,0o700);
  chmodSync(file,0o644);
  deny();
  chmodSync(file,0o600);
  const target=join(dir,'untouched.json');
  renameSync(file,target);
  symlinkSync(target,file);
  deny();
  assert.deepEqual(readFileSync(target),original);
});

test('an explicit preset follows verified activation only and the dashboard sees the local outcome',async t=>{
  const target={version:'1.0.0-rc.117',sha256};
  const {api,send,tick,node,bundle}=await fixture(t,1,target);
  const workerUpdate={...update,delegated:true};
  const before={...managed,workerUpdate};
  await send('mac1',before);
  assert.equal(node('mac1').machine.workerUpdate.delegated,true);
  const request=accessUpgrade();
  await api('commands',{...request,args:{...target,applyDelegated:true}},undefined,409);
  await api('commands',{...request,args:{...target,requestFullAccess:true,applyDelegated:'yes'}},undefined,400);
  const {ids:[id]}=await api('commands',{...request,args:{...target,requestFullAccess:true,applyDelegated:true}},undefined,201);
  const response=await send('mac1',before);
  assert.deepEqual(response.command,{id,kind,args:target,bundle});
  assert.equal(response.accessRequest,undefined);
  tick(21000);
  const result={...proof(id),...target};
  const after={...upgraded(id),workerVersion:target.version,workerUpdate:{...workerUpdate,result}};
  const {accessRequest}=await send('mac1',after);
  assert.equal(accessRequest.applyDelegated,true);
  assert.equal(accessRequest.operation,id);
  for(const decision of ['applied','covered','pending','declined']){
    const report={...after.workerUpdate,access:{operation:id,decision}};
    assert.equal((await send('mac1',{...after,workerUpdate:report})).accessRequest,undefined);
    assert.equal(node('mac1').machine.workerUpdate.access.decision,decision);
  }
});

test('older signed packages and plain upgrades cannot opt into auto-application',async t=>{
  const {api,send}=await fixture(t);
  await send('mac1',managed);
  const req=accessUpgrade();
  await api('commands',{...req,args:{...req.args,applyDelegated:true}},undefined,409);
  assert.deepEqual(workerCapability({mock:false,machine:{managed:false,workerUpdate:{...update,delegated:true}}}),update);
});
