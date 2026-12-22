// Controller, synthetic authenticated Worker reports and a deterministic clock.
// No CLI, model, package installation or real database.
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';
import {operationDetail,operationHistory} from '../lib/operation-history.mjs';
import {operationBatches} from '../lib/operation-batches.mjs';
import {quarantine} from '../lib/snapshot.mjs';
import {releaseReport} from '../lib/upgrade-evidence.mjs';
import {once} from 'node:events';

const token=()=>randomBytes(32).toString('base64url');
const start=Date.UTC(2026,11,22,2),minute=60000;
const before='2026.12.16',after='2026.12.17';
const mismatch='更新结果与指定版本不一致，请在本机核查';
const upgrade={nodes:['mac'],kind:'upgrade',args:{version:after}};
const probe={nodes:['mac'],kind:'probe'};
const report=(overrides={})=>({cliVersion:after,gatewayVersion:after,checkedAt:start+5*minute,latestVersion:after,
  split:false,pending:false,healthy:true,lastRun:{before,after,createdAtMs:start+9000,finishedAtMs:start+191000},...overrides});
async function setup(t){
  t.mock.timers.enable({apis:['setInterval']});
  const admin=token(),worker=token();
  let now=start;
  const {pool,fleet,server}=createPoolServer({file:':memory:',clock:()=>now,admin,workers:{mac:worker},accountingEnv:{},recoveryEnv:{}});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const beat=(receipt,upgradeCheck,version=upgradeCheck?after:before,instance='runtime')=>pool.transaction(()=>fleet.heartbeat({
    id:'mac',instance,receipt,mock:false,slots:2,agents:['main'],cpu:10,memory:12,tags:[],running:[],
    machine:{version,upgradeCheck,upgradeVersions:[after],fingerprint:'a'.repeat(64),agents:[{id:'main'}],
      checkedAt:now,skills:[],managed:true,gateway:true,ready:true}}));
  const submit=(body=upgrade)=>pool.transaction(()=>fleet.submit(body,master)).ids[0];
  const paused=()=>pool.sql('SELECT paused FROM nodes WHERE id=?').get('mac').paused;
  const detail=id=>operationDetail(pool,id);
  const state=async key=>{
    const response=await fetch('http://127.0.0.1:'+server.address().port+'/api/state',{headers:{Authorization:'Bearer '+key}});
    assert.equal(response.status,200);
    return response.json();
  };
  beat();
  return {admin,pool,fleet,beat,submit,paused,detail,state,at:value=>{now=start+value;fleet.expire(now);}};
}

test('a delayed local success corrects exactly one legacy receipt and preserves the audit trail and pause',async t=>{
  const {pool,beat,at,submit,detail,state,admin,paused}=await setup(t);
  const denied=submit();beat();
  at(3000);beat({id:denied,ok:false,message:'必须指定本机 WORKER_UPGRADES 授权的固定版本'});
  const previous=submit();beat();
  at(6000);beat({id:previous,ok:false,message:mismatch});
  const id=submit();beat();
  at(50000);beat({id,ok:false,message:mismatch});
  pool.db.exec('DELETE FROM upgrade_dispatch'); // earlier build did not store a send time
  assert.equal(detail(id).status,'failed');
  at(5*minute);
  const actual=report();
  beat(undefined,actual,after,'new-runtime');
  const current=detail(id);
  assert.equal(current.status,'done');
  assert.equal(current.upgradeEvidence.originalAt,start+50000);
  assert.equal(current.upgradeEvidence.originalMessage,mismatch);
  assert.equal(current.upgradeEvidence.finishedAtMs,start+191000);
  assert.equal(detail(previous).status,'failed');
  assert.equal(detail(denied).status,'failed');
  assert.equal(operationHistory(pool,'admin',{}).counts.done,1);
  assert.equal(operationBatches(pool,'admin',{batchId:current.batchId}).counts.done,1);
  assert.equal(paused(),1);
  beat(undefined,report({checkedAt:start+5*minute+1}),after,'new-runtime');
  assert.equal(pool.sql('SELECT count(*) n FROM upgrade_evidence').get().n,1);
  assert.equal((await state(admin)).nodes[0].machine.upgradeCheck.latestVersion,after);
  const viewer=pool.access.issue({id:'read',role:'viewer',department:'team'},master);
  assert.equal((await state(viewer.token)).nodes[0].machine.upgradeCheck,undefined);
});

test('a probe can verify an uncertain upgrade without permitting writes or resuming intake',async t=>{
  const {beat,at,submit,detail,paused}=await setup(t);
  const id=submit();beat();
  at(60000);beat({id,ok:false,uncertain:true,message:'尚待确认'});
  assert.equal(detail(id).status,'review');
  assert.equal(paused(),1);
  assert.throws(()=>submit({kind:'backup',nodes:['mac']}),{status:409});
  const query=submit(probe);
  assert.throws(()=>submit(probe),{status:409});
  assert.equal(beat().command.id,query);
  at(5*minute);beat({id:query,ok:true,message:'信息已刷新'},report());
  assert.equal(detail(query).status,'done');
  assert.equal(detail(id).status,'done');
  assert.equal(paused(),1);
});

test('same CLI alone, stale checks, another run, pending activation, ambiguous or restored work never overwrite history',async t=>{
  const {beat,at,submit,detail,pool}=await setup(t);
  const id=submit();beat();at(50000);beat({id,ok:false,message:mismatch});
  at(5*minute);
  for(const change of [{lastRun:undefined},{pending:true},{split:true},{healthy:false},{gatewayVersion:before},
    {checkedAt:start+1000},{lastRun:{...report().lastRun,createdAtMs:start+60000}},
    {lastRun:{...report().lastRun,before:'2026.12.15'}}]){
    beat(undefined,report(change));
    assert.equal(detail(id).status,'failed');
  }
  const extra=pool.sql("INSERT INTO operations SELECT 'another',node,kind,args,status,message,actor,createdAt,updatedAt,instance FROM operations WHERE id=?");
  extra.run(id);beat(undefined,report({checkedAt:start+5*minute+1}));
  assert.equal(detail(id).status,'failed');
  pool.sql("DELETE FROM operations WHERE id='another'").run();
  quarantine(pool.db);beat(undefined,report({checkedAt:start+5*minute+2}));
  assert.equal(detail(id).status,'failed');
});

test('upgrades wait thirty minutes while ordinary probes keep the fifteen minute receipt deadline',async t=>{
  const {beat,at,submit,detail,paused}=await setup(t);
  const id=submit();beat();
  assert.equal(detail(id).deadlineAt,start+30*minute);
  at(15*minute);assert.equal(detail(id).status,'running');
  at(30*minute);assert.equal(detail(id).status,'review');
  assert.equal(paused(),1);
  const query=submit(probe);beat();
  assert.equal(detail(query).deadlineAt,start+45*minute);
  at(45*minute);assert.equal(detail(query).status,'review');
});

test('version evidence excludes extra fields and contradictory receipts are held for review',async t=>{
  const {beat,at,submit,detail}=await setup(t);
  const proof=report();
  const limited=releaseReport({...proof,path:'private',lastRun:{...proof.lastRun,log:'private'}});
  assert.deepEqual(limited,proof);
  const id=submit();beat();
  at(5*minute);beat({id,ok:true,message:'安装结束'},report({gatewayVersion:before}));
  assert.equal(detail(id).status,'review');
});
