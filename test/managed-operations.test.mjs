import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {randomBytes} from 'node:crypto';
import {createMachine} from '../lib/machine.mjs';
import {readDelegation,saveDelegation} from '../lib/worker-delegation.mjs';
import {cleanDelegation,managementIssue} from '../lib/managed-operations.mjs';

import {readConfig,saveConfig} from '../ops/worker-settings.mjs';

function fixture(t){
  const parent=resolve('.local/tmp');
  mkdirSync(parent,{recursive:true});
  const directory=mkdtempSync(join(parent,'managed-settings-'));
  t.after(()=>rmSync(directory,{recursive:true,force:true}));
  const dir=join(directory,'ops'),file=join(directory,'config.json'),id='test';
  mkdirSync(dir,{mode:0o700});
  writeFileSync(file,'{}',{mode:0o600});
  const env={WORKER_ID:id,POOL_URL:'http://127.0.0.1:4310',WORKER_TOKEN:randomBytes(32).toString('hex'),
    WORKER_MANAGED:'1',AGENTS:'main',SLOTS:'2',WORKER_UPGRADES:'2026.12.19'};
  writeFileSync(join(dir,id+'.env'),Object.entries(env).map(([k,v])=>k+'='+v).join('\n'),{mode:0o600});
  function grant(patch){
    const {revision,grants}=readDelegation(dir,id);
    saveDelegation(dir,id,revision,{...grants,...patch});
  }
  const writes=[],state={latest:'2026.12.20',channel:'stable',stable:'2026.12.17',model:'local/start'};
  const runFile=async(exe,args)=>{
    const [cmd,verb]=args;
    const out=value=>({stdout:JSON.stringify(value)});
    if(cmd==='--version')return {stdout:'OpenClaw '+state.stable};
    if(cmd==='agents')return out([{id:'main',isDefault:true,model:'local/alternate'}]);
    if(cmd==='health'){
      if(state.healthError)throw state.healthError;
      return out({ok:state.gateway!==false});
    }
    if(cmd==='skills')return out({agentId:'main',skills:[{name:'search',enabled:true,eligible:true,blockedByAgentFilter:false}]});
    if(cmd==='models'&&verb==='status')return out({defaultModel:state.model});
    if(cmd==='config'&&verb==='file')return out({path:file});
    if(cmd==='config'&&verb==='get')return out(state.model);
    if(cmd==='update'&&verb==='status')return out({channel:{channel:state.channel},update:{registry:{latestVersion:state.latest}},
      releaseStatus:{split:false,cli:{version:state.stable},gateway:{kind:'responding',version:state.stable}}});
    writes.push(args);
    if(cmd==='gateway'&&verb==='restart')state.gateway=true;
    if(cmd==='models'&&verb==='set')state.model=args[2];
    return out({});
  };
  const machine=createMachine({id,directory,delegateDispatch:true,agents:['main'],env:{...env,HOME:directory},
    startup:async()=>({gateway:state.startup||'ready'}),identify:async()=>({fingerprint:'a'.repeat(64)}),runFile});
  const submit=async(kind,args)=>machine.command({id:'check',kind,args});
  const pin=list=>saveConfig(dir,id,readConfig(dir,id),{WORKER_UPGRADES:list});
  return {machine,grant,submit,state,writes,env,pin,dir,id};
}

test('delegation only adds models on this Mac and installed skills while granted',async t=>{
  const {machine,grant,submit,writes,env}=fixture(t);
  assert.equal((await submit('skill.disable',{skill:'search'})).ok,false);
  assert.equal((await submit('model.set',{model:'local/alternate'})).ok,false);
  assert.equal(writes.length,0);
  grant({models:true,skills:true});
  const {delegation:d}=await machine.refresh();
  assert(d.availableModels.includes('local/alternate'));
  assert.equal(JSON.stringify(d).includes(env.WORKER_TOKEN),false);
  assert.equal(cleanDelegation({...d,other:'private'}).other,undefined);
  assert(!cleanDelegation({...d,allowedAgents:['bad id']}));
  assert.equal((await submit('model.set',{model:'local/not-installed'})).ok,false);
  assert.equal((await submit('skill.enable',{skill:'not-installed'})).ok,false);
  assert.equal((await submit('model.set',{model:'local/alternate'})).ok,true);
  assert.equal((await submit('skill.disable',{skill:'search'})).ok,true);
  assert.equal(writes.length,2);
  grant({skills:false,models:false});
  assert.equal((await submit('skill.disable',{skill:'search'})).ok,false);
  assert.equal(writes.length,2);
  assert(managementIssue({delegation:d},'agent.remove',{agent:'main'}));
});

test('only the observed newer stable OpenClaw version supplements fixed permissions, checked again at execution',async t=>{
  const {machine,grant,submit,state,writes}=fixture(t);
  const versions=async()=>(await machine.refresh(undefined,{checkUpgrade:true})).upgradeVersions;
  assert.deepEqual(await versions(),['2026.12.19']);
  grant({upgrades:true});
  assert.equal((await machine.refresh()).managedStable,'2026.12.20');
  assert.deepEqual(await versions(),['2026.12.20','2026.12.19']);
  state.latest='2026.12.21';
  assert.equal((await submit('upgrade',{version:'2026.12.20'})).ok,false);
  assert.equal(writes.length,0);
  state.channel='beta';
  assert.deepEqual(await versions(),['2026.12.19']);
  state.channel='stable';state.latest='2026.12.22-beta.1';
  assert.deepEqual(await versions(),['2026.12.19']);
  grant({upgrades:false});
  state.latest='2026.12.22';
  assert.deepEqual(await versions(),['2026.12.19']);
});

test('pinned upgrades follow saved settings on each heartbeat, including removal and failed reads',async t=>{
  const {machine,grant,submit,pin,dir,id,writes}=fixture(t);
  const initial=await machine.refresh();
  const report=()=>machine.heartbeatSnapshot();
  assert.deepEqual(report().fixedUpgradeVersions,['2026.12.19']);
  pin('2026.12.19,2026.12.21');
  assert.deepEqual(report().upgradeVersions,['2026.12.19','2026.12.21']);
  assert.equal(report().checkedAt,initial.checkedAt);
  pin('2026.12.21');
  assert.deepEqual(report().upgradeVersions,['2026.12.21']);
  assert.equal((await submit('upgrade',{version:'2026.12.19'})).ok,false);
  grant({upgrades:true});
  await machine.refresh();
  assert.deepEqual(report().upgradeVersions,['2026.12.20','2026.12.21']);
  const full=Array.from({length:128},(_,i)=>'2026.12.21-'+(i+1));
  pin(full.join(','));
  assert.deepEqual(report().upgradeVersions,['2026.12.20',...full]);
  pin('');
  assert.deepEqual(report().fixedUpgradeVersions,[]);
  assert.deepEqual(report().upgradeVersions,['2026.12.20']);
  grant({upgrades:false});
  assert.deepEqual(report().upgradeVersions,[]);
  assert.equal(report().managedStable,undefined);
  assert.equal((await submit('upgrade',{version:'2026.12.21'})).ok,false);
  pin('2026.12.19');
  rmSync(join(dir,id+'.env'));
  assert.deepEqual(report().upgradeVersions,[]);
  assert.equal((await submit('upgrade',{version:'2026.12.19'})).ok,false);
  assert.equal(writes.length,0);
});

test('changing fixed permissions during command validation blocks CLI writes',async t=>{
  const {machine,pin,writes}=fixture(t);
  let changed=false;
  const result=await machine.command({id:'race',kind:'upgrade',args:{version:'2026.12.19'}},()=>{
    if(!changed){pin('');changed=true;}
    return true;
  });
  assert.equal(changed,true);
  assert.equal(result.ok,false);
  assert.equal(writes.length,0);
});

test('local probe errors never trigger a restart, a fresh negative Gateway check still permits healing',async t=>{
  const {machine,state,writes}=fixture(t);
  const recover=()=>machine.command({id:'recover',kind:'gateway.restart',healing:true});
  for(const error of [
    Object.assign(Error('private path'),{signal:'SIGKILL',killed:true}),
    Object.assign(Error('private path'),{code:'EACCES'}),
    Object.assign(Error('private path'),{code:'EAGAIN'}),
    new SyntaxError('private path')
  ]){
    state.healthError=error;
    const result=await recover();
    assert.equal(result.ok,false);
    assert.match(result.message,/已阻止自动重启/);
    assert.doesNotMatch(result.message,/private path/);
    assert.equal(writes.length,0);
    assert.equal(machine.snapshot.ready,false);
  }
  state.healthError=null;
  state.gateway=false;
  assert.equal((await recover()).ok,true);
  assert.deepEqual(writes.map(a=>a.slice(0,2)),[['gateway','restart']]);
});

test('automated restart rechecks actual Gateway status, startup and live grants before acting',async t=>{
  const {machine,state,writes,dir,id}=fixture(t);
  const recover=()=>machine.command({id:'recover',kind:'gateway.restart',healing:true});
  assert.equal((await recover()).ok,true);
  assert.equal(writes.length,0);
  state.gateway=false;
  state.startup='disabled';
  assert.equal((await recover()).ok,false);
  assert.equal(writes.length,0);
  state.startup='stopped';
  assert.equal((await recover()).ok,true);
  assert.deepEqual(writes.map(a=>a.slice(0,2)),[['gateway','restart']]);
  state.gateway=false;
  saveConfig(dir,id,readConfig(dir,id),{WORKER_MANAGED:'0'});
  assert.equal((await recover()).ok,false);
  assert.equal(writes.length,1);
});
test('remote read grants stay separate from management, are live, and only affect current enrollment',async t=>{
  const {machine,submit,dir,id}=fixture(t);
  const {localRemote,saveRemote}=await import('../lib/remote-local.mjs');
  await machine.refresh();
  const orig=localRemote(dir,id);
  assert.deepEqual(machine.remoteGrant().scopes,[]);
  assert.throws(()=>saveRemote(dir,id,orig.revision,{...orig.grants,agents:true}));
  saveRemote(dir,id,orig.revision,{...orig.grants,claw:true});
  const {revision,scopes}=machine.remoteGrant();
  assert.deepEqual(scopes,['claw']);
  const args={topic:'agents',query:{},op:'scan',fingerprint:'a'.repeat(64),revision};
  const report=await submit('remote.scan',args);
  assert(report.ok,report.message);assert.equal(report.inventory.rows[0].title,'main');
  assert.deepEqual(report.inventory.rows[0].ops,[]);
  assert.throws(()=>saveRemote(dir,id,orig.revision,orig.grants));
  saveRemote(dir,id,revision,orig.grants);
  assert(!(await submit('remote.scan',args)).ok);
});
