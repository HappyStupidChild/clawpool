// Synthetic OpenClaw status envelopes only. No host installation or cloud calls.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {resolve, join} from 'node:path';
import {createMachine} from '../lib/machine.mjs';

const previous='2026.12.16', target='2026.12.17';
const runId='local-run', now=Date.UTC(2026,11,22,2,9);
const stage = () => ({
  activeRun:{runId,phase:'activating',status:'running',target:{kind:'package',version:target},before:{version:previous}},
  releaseStatus:{
    trial:{phase:'pending',runId,version:target,acceptCapabilities:false},
    split:false,cli:{version:previous},gateway:{version:previous}
  }
});
const committed = () => ({
  releaseStatus:{
    cli:{version:target,path:'/tmp/private-cli'}, selectedRelease:{version:target,build:'private-build'},
    split:false,gatewayScope:'local',gateway:{kind:'responding',version:target,buildId:'private-build'},
    trial:{phase:'committed',runId,target:'private-trial'}
  },
  lastRun:{runId,phase:'finished',status:'succeeded',createdAtMs:now-60_000,finishedAtMs:now-1000,
    before:{version:previous},target:{kind:'package',version:target},after:{version:target},origin:{private:'private-value'}},
  update:{registry:{latestVersion:'2026.12.18',url:'private-url'}}
});
const evidence={
  cliVersion:target,gatewayVersion:target,split:false,healthy:true,pending:false,checkedAt:now,
  lastRun:{before:previous,after:target,createdAtMs:now-60_000,finishedAtMs:now-1000},
  latestVersion:'2026.12.18'
};

function fixture(t){
  mkdirSync('.local/tmp',{recursive:true});
  const directory=resolve(mkdtempSync('.local/tmp/upgrade-'));
  t.after(()=>rmSync(directory,{recursive:true,force:true}));
  const path=join(directory,'openclaw.json');
  writeFileSync(path,'{"private":"private-data"}',{mode:0o600});
  const state={time:now,version:previous,healthy:true,reads:0,waited:0,writes:0,restarts:0,
    response:()=>({runId}),status:committed};
  const runFile=async(exe,args,options)=>{
    assert.equal(exe,'synthetic-openclaw');
    const [cmd,verb]=args;
    const json=value=>({stdout:JSON.stringify(value)});
    if(cmd==='--version')return {stdout:'Notice: updated 2025.12.25\nOpenClaw '+state.version+' (abcdef)'};
    if(cmd==='health')return json({ok:state.healthy});
    if(cmd==='agents')return json([{id:'main',isDefault:true}]);
    if(cmd==='skills')return json({skills:[],agentId:'main'});
    if(cmd==='models')return json({defaultModel:'synthetic/model'});
    if(cmd==='config'&&verb==='file')return json({path});
    if(cmd==='gateway'&&verb==='restart'){
      state.restarts++;
      if(state.restartError)throw Error('private-restart');
      return json({ok:true});
    }
    if(cmd==='update'&&verb==='status'){
      state.reads++;
      return json(state.status());
    }
    if(cmd==='update'){
      state.writes++;
      state.args=args;
      state.timeout=options.timeout;
      return json(state.response());
    }
    throw Error('unexpected CLI');
  };
  const machine=createMachine({
    id:'mac',agents:['main'],directory,runFile,executable:'synthetic-openclaw',
    env:{HOME:directory,WORKER_MANAGED:'1',WORKER_UPGRADES:target},
    identify:async()=>({fingerprint:'f'.repeat(64)}),clock:()=>state.time,
    waitForUpgrade:async ms=>{state.time+=ms;state.waited+=ms;}
  });
  const upgrade=()=>machine.command({id:'op',kind:'upgrade',args:{version:target}});
  const probe=()=>machine.command({id:'probe',kind:'probe'});
  return {machine,state,upgrade,probe};
}

test('first discovery and on-demand probes publish only bounded observed metadata with its actual sample time',async t=>{
  const {machine,state,probe}=fixture(t);
  state.version=target;
  const initial=await machine.refresh(undefined,{checkUpgrade:true});
  assert.deepEqual(initial.upgradeCheck,evidence);
  assert.equal(initial.version,target);
  assert.doesNotMatch(JSON.stringify(initial),/local-run|private-/);
  state.time+=45_000;
  assert.deepEqual((await machine.refresh()).upgradeCheck,evidence);
  assert.equal(state.reads,1);
  assert.equal((await probe()).ok,true);
  assert.equal(state.reads,2);
  assert.equal(machine.snapshot.upgradeCheck.checkedAt,state.time);
  state.healthy=false;
  assert.equal((await machine.refresh()).upgradeCheck,undefined);
  state.healthy=true;
  state.status=()=>{throw Error('private-error');};
  assert.equal((await probe()).ok,true);
  assert.equal(machine.snapshot.upgradeCheck,undefined);
  assert.equal(machine.snapshot.ready,true);
  assert.equal(state.writes+state.restarts,0);
});

test('probe never attests a pending, mixed, invalid, private or unavailable version as a completed transition',async t=>{
  const {machine,state,probe}=fixture(t);
  state.version=target;
  for(const alter of [
    v=>v.lastRun.status='failed', v=>v.lastRun.after.version=previous,
    v=>v.lastRun.createdAtMs=now, v=>v.lastRun.finishedAtMs=now+1,
    v=>v.lastRun.target.version=previous, v=>v.lastRun.phase='activating',
    v=>v.releaseStatus.selectedRelease.version=previous, v=>v.releaseStatus.gateway.version=previous,
    v=>v.releaseStatus.gateway.buildId='different', v=>v.releaseStatus.trial.phase='restoring',
    v=>v.activeRun={phase:'restarting'}, v=>v.packageActivation={phase:'switching'},
    v=>v.runStatusError='private-error'
  ]){
    const changed=committed();
    alter(changed);
    changed.update.registry.latestVersion='private-tag';
    state.status=()=>changed;
    await probe();
    const report=machine.snapshot.upgradeCheck;
    assert.ok(report);
    assert.equal(report.lastRun,undefined);
    assert.equal(report.latestVersion,undefined);
    assert.doesNotMatch(JSON.stringify(report),/private/);
  }
  for (const alter of [v=>v.releaseStatus.gatewayScope='remote',v=>delete v.releaseStatus.split,
    v=>v.releaseStatus.gateway.kind='unavailable',v=>v.releaseStatus.cli.version='2026.12.17-rc.1']){
    const changed=committed();
    alter(changed);
    state.status=()=>changed;
    await probe();
    assert.equal(machine.snapshot.upgradeCheck,undefined);
  }
  assert.equal(state.writes+state.restarts,0);
});

test('an update lasting eleven minutes then delayed activation, stale CLI and cold Gateway are confirmed without replay',async t=>{
  const {machine,state,upgrade}=fixture(t);
  state.response=()=>{ state.time+=11*60_000;return {runId,status:'running'}; };
  state.restartError=true;
  state.status=()=>{
    if(state.reads===1)throw Error('private-transient');
    if(state.reads===2)return {activeRun:{runId,status:'running',phase:'staging'}};
    if(state.reads<=5)return stage();
    if(state.reads===6)return {...stage(),activeRun:{runId,status:'running',phase:'restarting'}};
    if(state.reads===7)return {...committed(),releaseStatus:{cli:{version:target},gateway:{version:previous},split:false}};
    if(state.reads>=9)state.version=target;
    state.healthy=state.reads>=10;
    return committed();
  };
  const receipt=await upgrade();
  assert.equal(receipt.ok,true);
  assert.match(receipt.message,/已激活/);
  assert.equal(state.writes,1);
  assert.equal(state.restarts,1);
  assert.equal(state.reads,10);
  assert.ok(state.waited>0);
  assert.equal(state.timeout,15*60_000);
  assert.deepEqual(state.args,['update','--tag',target,'--no-restart','--yes','--json']);
  assert.deepEqual(machine.snapshot.upgradeCheck,{...evidence,checkedAt:state.time});
  assert.equal(machine.snapshot.ready,true);
});

test('a nonzero update exit can be superseded by the finished matching run and both observed versions',async t=>{
  const {upgrade,state}=fixture(t);
  state.response=()=>{throw Object.assign(Error('private-timeout'),{stdout:JSON.stringify({status:'unknown',runId})});};
  state.status=()=>{
    if(state.reads<4)return {activeRun:{runId,phase:'verifying'}};
    state.version=target;
    return committed();
  };
  assert.equal((await upgrade()).ok,true);
  assert.equal(state.writes,1);
  assert.equal(state.restarts,0);
});

test('missing evidence after the deadline returns an uncertain receipt, never success based on a CLI banner alone',async t=>{
  for(const partial of ['wrong-gateway','unknown','foreign-run','unhealthy','abandoned']){
    const {state,upgrade}=fixture(t);
    state.status=()=>{
      const value=committed();
      state.version=target;
      if(partial==='wrong-gateway')value.releaseStatus.gateway.version=previous;
      if(partial==='unknown')delete value.releaseStatus;
      if(partial==='foreign-run')value.lastRun.runId='other';
      if(partial==='unhealthy')state.healthy=false;
      if(partial==='abandoned')value.abandonedRun={runId};
      return value;
    };
    const receipt=await upgrade();
    assert.equal(receipt.ok,false);
    assert.equal(receipt.uncertain,true);
    assert.match(receipt.message,/勿重复/);
    assert.equal(state.waited,300000);
    assert.equal(state.writes,1);
    assert.equal(state.restarts,0);
  }
});

test('conflicting activation is never restarted and a matching rollback remains a failure',async t=>{
  for(const response of ['missing-id','foreign','broader','rolled-back','failed']){
    const {upgrade,state}=fixture(t);
    if(response==='missing-id')state.response=()=>({ok:true});
    state.status=()=>{
      const value=stage();
      if(response==='broader')value.releaseStatus.trial.acceptCapabilities=true;
      if(response==='foreign')value.activeRun.runId='other';
      if(response==='rolled-back'||response==='failed')return {lastRun:{runId,status:response}};
      return value;
    };
    const receipt=await upgrade();
    assert.equal(receipt.ok,false);
    assert.equal(!!receipt.uncertain,!['rolled-back','failed'].includes(response));
    assert.equal(state.writes,1);
    assert.equal(state.restarts,0);
    assert.equal(state.waited,0);
  }
});
