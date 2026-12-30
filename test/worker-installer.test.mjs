// Real ZIP filtering, signatures and boot selection in private test roots.
// No actual login agent, network endpoint, home folder or publisher key.
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash,generateKeyPairSync,randomUUID,sign} from 'node:crypto';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {readdirSync,chmodSync,copyFileSync,existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,symlinkSync,unlinkSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import {releaseVersion} from '../lib/protocol.mjs';
import {workerInstaller,workerSlotRepair} from '../lib/worker-installer.mjs';
import {signingInput,workerVerifier} from '../lib/worker-release.mjs';

function fixture(t){
  const parent=resolve('.local/tmp'),requested=resolve(process.env.TMPDIR||parent);
  const temp=requested.startsWith(parent+'/')?requested:parent;
  mkdirSync(temp,{recursive:true});
  const root=mkdtempSync(join(temp,'installer-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const id='mini-01',ops=join(root,'ops'),updates=join(ops,'.worker-updates');
  const marker=join(updates,id+'.json');
  mkdirSync(updates,{recursive:true,mode:0o700});
  mkdirSync(join(root,'lib'));
  const base=join(root,'lib','worker.mjs');
  writeFileSync(join(root,'lib','protocol.mjs'),'export const releaseVersion='+JSON.stringify(releaseVersion));
  writeFileSync(base,'export const startWorker=()=>"base"');
  writeFileSync(marker,JSON.stringify({id,protocol:1}),{mode:0o600});
  const config=join(ops,id+'.env');
  writeFileSync(config,'local-only',{mode:0o600});
  const {publicKey,privateKey}=generateKeyPairSync('ed25519');
  const input={root,id,configured:true,persistent:true};
  let clock=1000;
  const make=(extras={},controls={})=>workerInstaller({...input,...controls},{
    source:()=>false,platform:'darwin',service:async()=>true,verifyBundle:workerVerifier(publicKey),
    now:()=>clock,...extras
  });
  function update(version='91.0.0',broken=false,runtime=false){
    const source=join(root,'ClawPool-Worker');
    mkdirSync(join(source,'lib'),{recursive:true});
    mkdirSync(join(source,'ops'),{recursive:true});
    writeFileSync(join(source,'lib/protocol.mjs'),'export const releaseVersion='+JSON.stringify(version));
    writeFileSync(join(source,'lib/worker.mjs'),broken?'not javascript':
      'import {releaseVersion} from "./protocol.mjs"; export const startWorker=()=>({version:releaseVersion,where:import.meta.dirname})');
    for(const name of ['worker-installer','worker-release','startup'])
      copyFileSync('lib/'+name+'.mjs',join(source,'lib',name+'.mjs'));
    if(runtime){
      for(const dir of [root,source]){
        for(const name of ['worker-settings','worker-permission'])
          copyFileSync('ops/'+name+'.mjs',join(dir,'ops',name+'.mjs'));
        for(const name of ['worker','upgrade-access','worker-delegation','remote-contract','remote-local','claw-config','device-policy','mac-settings','device-settings','worker-installer','worker-release','startup','dispatch-settings','worker-network','worker-share','managed-operations','native-location','locator-macos','power','protocol','outbox','return-queue','accounting'])
          copyFileSync('lib/'+name+'.mjs',join(dir,'lib',name+'.mjs'));
        writeFileSync(join(dir,'lib/power.mjs'),'export const createPower=()=>({inspect:async()=>null})');
        // The only substituted boundary is local host discovery. No OpenClaw or
        // operating-system service is probed during the Worker lifecycle test.
        writeFileSync(join(dir,'lib/machine.mjs'),`
          export function cliEnvironment(){return {}}
          export function createMachine(){return {roster:['main'],setDispatch(){},async refresh(){
            this.snapshot={ready:true,managed:true,startup:{worker:'ready'}}
          }}}`);
      }
      if(runtime==='repair'){
        // Exercise real signed code and HTTP heartbeats with isolated macOS
        // discovery and the private test key's public half.
        const key=publicKey.export({format:'pem',type:'spki'});
        copyFileSync('lib/worker-installer.mjs',join(source,'lib/slot-engine.mjs'));
        writeFileSync(join(source,'lib/worker-installer.mjs'),`
          import {workerSlotRepair} from './slot-engine.mjs';
          import {workerVerifier} from './worker-release.mjs';
          export {testRepair as workerSlotRepair};
          function testRepair(input){
            return workerSlotRepair(input,{platform:'darwin',source:()=>false,service:async()=>true,
              verifyBundle:workerVerifier(${JSON.stringify(key)})});
          }`);
        writeFileSync(join(source,'lib/native-location.mjs'),'export const nativeMonitor=()=>null;');
      }
      const path=join(source,'lib/protocol.mjs');
      writeFileSync(path,readFileSync(path,'utf8').replace(releaseVersion,version));
    }
    writeFileSync(join(source,'ops',id+'.env'),'must-not-extract');
    writeFileSync(join(source,'ops','root.crt'),'not a CA');
    const bytes=execFileSync('/usr/bin/zip',['-qr','-','ClawPool-Worker'],{cwd:root});
    const sha256=createHash('sha256').update(bytes).digest('hex');
    const args={version,sha256};
    const signature=sign(null,signingInput(version,sha256),privateKey).toString('base64');
    return {kind:'worker.update',args,id:randomUUID(),bundle:{...args,signature,zip:bytes.toString('base64')}};
  }
  return {root,base,updates,marker,config,make,update,verifyBundle:workerVerifier(publicKey),setTime:t=>clock=t};
}

const ready=()=>true;
const stage=async(f,command)=>{
  const loader=f.make();
  await loader.start();
  await loader.stage(command,ready);
};

test('a signed Worker release crosses an instance boundary before activation and preserves the original root',async t=>{
  const f=fixture(t),command=f.update();
  const old=f.make();
  const previous=await old.start();
  assert.equal(previous(),'base');
  assert.deepEqual(old.report('ready'),{protocol:1,enabled:true});
  await old.stage(command,ready);
  assert.equal(old.report('ready').result,undefined);
  const manual=f.make({service:async()=>false});
  assert.equal((await manual.start())(),'base');
  const next=f.make(),loaded=(await next.start())();
  assert.equal(loaded.version,command.args.version);
  assert.equal(existsSync(join(loaded.where,'../ops/mini-01.env')),false);
  assert.equal(existsSync(join(loaded.where,'../ops/root.crt')),false);
  assert.equal(next.trial,true);
  assert.equal(next.report('ready').reason,'activating');
  assert.equal(next.report('ready').result,undefined);
  next.confirm();
  assert.equal(next.trial,false);
  const result={...command.args,id:command.id,outcome:'activated'};
  assert.deepEqual(next.report('ready').result,result);
  // Every boot derives the code from authenticated bytes, never stale JS.
  writeFileSync(join(loaded.where,'worker.mjs'),'throw Error("stale")');
  const persisted=f.make();
  assert.equal((await persisted.start())().version,command.args.version);
  assert.deepEqual(persisted.report('ready').result,result);
  await assert.rejects(persisted.stage({...command,id:randomUUID()},ready));
  assert.equal(readFileSync(f.config,'utf8'),'local-only');
  assert.equal(readFileSync(f.base,'utf8'),'export const startWorker=()=>"base"');
  unlinkSync(f.marker);
  const revoked=f.make();
  assert.equal((await revoked.start())().version,command.args.version);
  assert.equal(revoked.report('ready').reason,'disabled');
});

test('a missing verified heartbeat or a broken candidate rolls back to the last confirmed release, not the oldest one',async t=>{
  const f=fixture(t),working=f.update(),bad=f.update('92.0.0');
  await stage(f,working);
  const good=f.make();await good.start();good.confirm();
  await good.stage(bad,ready);
  let timedOut=false;
  const next=f.make({timeout:8,onTimeout:()=>{timedOut=true}});
  assert.equal((await next.start())().version,bad.args.version);
  await wait(25);
  assert.equal(timedOut,true);
  const recovery=f.make();
  assert.equal((await recovery.start())().version,working.args.version);
  assert.deepEqual(recovery.report('ready').result,{...bad.args,id:bad.id,outcome:'rolledBack'});
  const invalid=f.update('93.0.0',true);
  await recovery.stage(invalid,ready);
  await assert.rejects(f.make({onTimeout:()=>{}}).start(),SyntaxError);
  const fallback=f.make();
  assert.equal((await fallback.start())().version,working.args.version);
  assert.deepEqual(fallback.report('ready').result,{...invalid.args,id:invalid.id,outcome:'rolledBack'});
});

test('revoking the local grant, expiry or tampering after staging prevents a trial boot',async t=>{
  for(const mode of ['revoked','expired','modified']){
    const f=fixture(t),cmd=f.update();
    await stage(f,cmd);
    if(mode==='revoked')unlinkSync(f.marker);
    if(mode==='expired')f.setTime(302000);
    if(mode==='modified'){
      const path=join(f.updates,'mini-01.runtime/state.json');
      const saved=JSON.parse(readFileSync(path,'utf8'));
      saved.pending.bundle.signature='A'.repeat(88);
      writeFileSync(path,JSON.stringify(saved));
    }
    const restart=f.make();
    assert.equal((await restart.start())(),'base');
    assert.deepEqual(restart.report('ready').result,{...cmd.args,id:cmd.id,outcome:'rolledBack'});
  }
});

test('installer rejects unapproved packages, stale commands, channels without outbox and unrelated working trees',async t=>{
  const f=fixture(t),cmd=f.update();
  const old=f.make();await old.start();
  assert.equal(old.report('unknown').reason,'service');
  assert.equal(f.make({platform:'linux'}).report('ready').reason,'platform');
  assert.equal(f.make({},{persistent:false}).report('ready').reason,'outbox');
  assert.equal(f.make({},{configured:false}).report('ready').reason,'service');
  mkdirSync(join(f.root,'.git'));
  assert.equal(f.make({source:undefined}).report('ready').reason,'source');
  await assert.rejects(f.make({service:async()=>false}).stage(cmd,ready));
  await assert.rejects(f.make({verifyBundle:undefined}).stage(cmd,ready));
  let fresh=true;
  await assert.rejects(f.make({service:async()=>{fresh=false;return true}}).stage(cmd,()=>fresh));
  for(const candidate of [
    {...cmd,kind:'upgrade'}, {...cmd,id:'../../bad'}, {...cmd,args:{...cmd.args,sha256:'0'.repeat(64)}},
    {...cmd,args:{...cmd.args,version:'91.0.1'}}, {...cmd,bundle:{...cmd.bundle,zip:'dGVzdA=='}},
    {...cmd,bundle:{...cmd.bundle,signature:'a'.repeat(88)}},f.update(releaseVersion)
  ])await assert.rejects(old.stage(candidate,ready));
  assert.equal(existsSync(join(f.updates,'mini-01.runtime')),false);
  chmodSync(f.marker,0o644);
  assert.equal(old.report('ready').reason,'storage');
  unlinkSync(f.marker);
  symlinkSync(f.config,f.marker);
  await assert.rejects(old.stage(cmd,ready));
  rmSync(f.updates,{recursive:true});
  symlinkSync(f.root,f.updates);
  assert.equal(old.report('ready').reason,'storage');
  assert.equal(readFileSync(f.config,'utf8'),'local-only');
});

test('real polling loop drains on a signed update and waits for an accepted new heartbeat before proving activation',async t=>{
  const f=fixture(t),cmd=f.update('92.0.0',false,true);
  const reports=[],claims=[];
  const server=createServer(async(req,res)=>{
    let raw='';
    for await(const chunk of req)raw+=chunk;
    const body=JSON.parse(raw);
    const reply={ok:true,deliveryProtocol:1};
    if(req.url.endsWith('/heartbeat')){
      reports.push(body);
      if(reports.length===1)reply.command=cmd;
      if(reports.length===2)res.statusCode=409;
      if(reports.length<=4)reply.accessRequest={operation:cmd.id,version:cmd.args.version,
        expiresAt:Date.now()+50000,applyDelegated:true};
    }else claims.push({instance:body.instance,at:reports.length});
    res.end(JSON.stringify(reply));
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  let worker;
  try{
    const endpoint='http://127.0.0.1:'+server.address().port;
    writeFileSync(f.config,'WORKER_ID=mini-01\nPOOL_URL='+endpoint+'\nWORKER_TOKEN='+'a'.repeat(40)+'\nWORKER_MANAGED=1\n');
    const {provisionUpgradeTrust}=await import('../ops/upgrade-trust.mjs');
    provisionUpgradeTrust(['allow-profile-v1',endpoint,f.root]);
    const start=async installer=>(await installer.start())({
      id:'mini-01',agents:['main'],token:'a'.repeat(40),directory:f.root,outboxDirectory:f.root,installer,
      url:'http://127.0.0.1:'+server.address().port,heartbeatMs:30,intervalMs:20,log:()=>{}
    });
    async function until(done){
      for(let i=0;i<250;i++){
        if(done())return;
        await wait(20);
      }
      assert.fail('timed out waiting for Worker lifecycle transition');
    }
    worker=await start(f.make());
    await until(()=>existsSync(join(f.updates,'mini-01.runtime/state.json')));
    await worker.stop();
    assert.equal(reports.length,1);
    assert.equal(reports[0].workerVersion,releaseVersion);
    assert.equal(reports[0].machine.workerUpdate.enabled,true);
    assert.equal(claims.length,0);
    worker=await start(f.make());
    await until(()=>reports.length>=4);
    assert.notEqual(reports[1].instance,reports[0].instance);
    assert.ok(reports.slice(1).every(r=>r.workerVersion===cmd.args.version&&r.instance===reports[1].instance));
    assert.ok(reports.every(r=>r.receipt===undefined));
    assert.deepEqual(reports.slice(1,3).map(r=>r.machine.workerUpdate.reason),['activating','activating']);
    assert.deepEqual(reports[3].machine.workerUpdate.result,{id:cmd.id,...cmd.args,outcome:'activated'});
    assert.ok(reports.slice(0,4).every(row=>!row.machine.workerUpdate.access));
    await until(()=>reports.length>=5);
    assert.equal(reports[4].machine.workerUpdate.delegated,true);
    assert.deepEqual(reports[4].machine.workerUpdate.access,{operation:cmd.id,decision:'applied'});
    assert.ok(claims.every(c=>c.at>=3&&c.instance===reports[1].instance));
  }finally{
    await worker?.stop();
    await new Promise(done=>server.close(done));
  }
});

test('successive signed upgrades keep one runtime, reclaim aborted writes and isolate foreground runs',async t=>{
  const f=fixture(t),slots=join(f.updates,'mini-01.runtime');
  mkdirSync(slots,{mode:0o700});
  const temp=join(slots,'state.json.'+randomUUID()),other=join(slots,'state.json.notes');
  for(const path of [temp,other])writeFileSync(path,'keep unless private scratch',{mode:0o600});
  const link=join(slots,'state.json.'+randomUUID());
  symlinkSync(f.config,link);
  await f.make({service:async()=>false}).start();
  assert.ok(existsSync(temp));
  const count=()=>readdirSync(slots).filter(name=>name.startsWith('code-')).length;
  for(let i=1;i<=5;i++){
    const version='91.0.'+i;
    await stage(f,f.update(version));
    const next=f.make();
    assert.equal((await next.start())().version,version);
    next.confirm();
    const state=JSON.parse(readFileSync(join(slots,'state.json')));
    assert.equal(state.active.version,version);
    assert.equal(state.pending,undefined);
    assert.equal(count(),1);
  }
  let exit;
  const manual=f.make({service:async()=>false,onExit:fn=>{exit=fn;}});
  assert.equal((await manual.start())().version,'91.0.5');
  assert.equal(count(),2);
  exit();
  assert.equal(count(),1);
  assert.ok(!existsSync(temp)&&existsSync(other)&&existsSync(link));
  assert.equal(readFileSync(f.config,'utf8'),'local-only');
});

async function repairFixture(t){
  const f=fixture(t),cmd=f.update('92.0.0');
  await stage(f,cmd);
  const installer=f.make(),slot=(await installer.start())();
  const {workerSlotRepair:fromSlot}=await import(join(slot.where,'worker-installer.mjs'));
  const input={root:f.root,id:'mini-01',configured:true,persistent:true,installer};
  const opts={platform:'darwin',source:()=>false,service:async()=>true,verifyBundle:f.verifyBundle};
  const helper=(extras={},controls={})=>fromSlot({...input,...controls},{...opts,...extras});
  const report=()=>installer.report('ready');
  const repair=helper();
  assert.equal(repair.available(report()),false);
  installer.confirm();
  assert.equal(repair.available(report()),true);
  const command={...cmd,id:randomUUID(),args:{...cmd.args,repair:true}};
  const file=join(f.updates,'mini-01.runtime/state.json');
  return {f,installer,report,repair,helper,input,opts,cmd,command,slot,file};
}

test('same-release repair pins the active signed runtime and only a fresh launch presents its new operation proof',async t=>{
  const {f,report,repair,cmd,command,slot,file}=await repairFixture(t);
  const old=report();
  const before=JSON.parse(readFileSync(file));
  await repair.stage(command,ready);
  assert.deepEqual(report(),old);
  assert.equal(repair.available(report()),false);
  await assert.rejects(repair.stage({...command,id:randomUUID()},ready));
  const result={...cmd.args,id:command.id,outcome:'activated'};
  assert.deepEqual(JSON.parse(readFileSync(file)),{...before,result});
  assert.ok(existsSync(join(slot.where,'worker.mjs')));
  assert.equal(readFileSync(f.config,'utf8'),'local-only');
  assert.equal(readFileSync(f.base,'utf8'),'export const startWorker=()=>"base"');
  const next=f.make(),loaded=(await next.start())();
  assert.notEqual(loaded.where,slot.where);
  assert.equal(loaded.version,cmd.args.version);
  assert.equal(next.trial,false);
  assert.deepEqual(next.report('ready').result,result);
  assert.equal(existsSync(slot.where),false);
});

test('slot repair refuses unrelated trees, missing grants, stale, changed and untrusted same-version requests',async t=>{
  const {f,installer,helper,report,input,opts,repair,cmd,command,file}=await repairFixture(t);
  const original=readFileSync(file);
  assert.equal(workerSlotRepair(input,opts),undefined);
  assert.equal(helper({platform:'linux'}),undefined);
  assert.equal(helper({},{configured:false}),undefined);
  assert.equal(helper({},{persistent:false}),undefined);
  assert.equal(helper({},{id:'mini-02'}),undefined);
  assert.equal(helper({source:()=>true}).available(report()),false);
  assert.equal(repair.available(installer.report('unknown')),false);
  assert.equal(repair.available({...report(),result:undefined}),false);
  assert.equal(repair.available({...report(),result:{...report().result,id:randomUUID()}}),false);
  assert.equal(helper({verifyBundle:undefined}).available(report()),false);
  const {args,bundle}=command;
  const changed=f.update(args.version,true);
  const different={...changed,args:{...changed.args,repair:true}};
  const downgrade=f.update('91.0.0');
  assert.notEqual(changed.args.sha256,args.sha256);
  for(const other of [
    cmd,{...command,id:cmd.id},{...command,kind:'upgrade'},{...command,id:'../base'},
    {...command,args:cmd.args},{...command,args:{...args,repair:false}},
    {...command,args:{...args,unknown:true}},{...command,args:{...args,sha256:'0'.repeat(64)}},
    {...command,bundle:{...bundle,signature:'a'.repeat(88)}},{...command,bundle:{...bundle,zip:'dGVzdA=='}},
    different,{...downgrade,args:{...downgrade.args,repair:true}}
  ])await assert.rejects(repair.stage(other,ready));
  await assert.rejects(helper({service:async()=>false}).stage(command,ready));
  await assert.rejects(repair.stage(command,()=>false));
  let idle=true;
  await assert.rejects(helper({service:async()=>{idle=false;return true;}}).stage(command,()=>idle));
  assert.deepEqual(readFileSync(file),original);
  await assert.rejects(helper({service:async()=>{unlinkSync(f.marker);return true;}}).stage(command,ready));
  assert.equal(repair.available(report()),false);
  assert.deepEqual(readFileSync(file),original);
});

test('slot repair checks private paths and preserves changed, pending or invalid activation state',async t=>{
  const {f,helper,report,repair,command,slot,file}=await repairFixture(t);
  const saved=JSON.parse(readFileSync(file));
  for(const invalid of [
    {...saved,id:'other'},{...saved,active:undefined},{...saved,pending:command},
    {...saved,result:{...saved.result,outcome:'rolledBack'}},
    {...saved,active:{...saved.active,signature:'a'.repeat(88)}}
  ]){
    writeFileSync(file,JSON.stringify(invalid));
    assert.equal(repair.available(report()),false);
    await assert.rejects(repair.stage(command,ready));
    assert.equal(readFileSync(file,'utf8'),JSON.stringify(invalid));
  }
  writeFileSync(file,JSON.stringify(saved));
  for(const path of [slot.where,f.updates,file]){
    chmodSync(path,path===file?0o644:0o755);
    assert.equal(repair.available(report()),false);
    await assert.rejects(repair.stage(command,ready));
    chmodSync(path,path===file?0o600:0o700);
  }
  assert.equal(repair.available(report()),true);
  const conflicting={...saved,pending:command};
  await assert.rejects(helper({service:async()=>{writeFileSync(file,JSON.stringify(conflicting));return true;}}).stage(command,ready));
  assert.deepEqual(JSON.parse(readFileSync(file)),conflicting);
  unlinkSync(file);symlinkSync(f.config,file);
  assert.equal(repair.available(report()),false);
  await assert.rejects(repair.stage(command,ready));
  assert.equal(readFileSync(f.config,'utf8'),'local-only');
});

test('polling advertises repair after activation and drains before the next instance confirms the same signed release',async t=>{
  const f=fixture(t),cmd=f.update('92.0.0',false,'repair');
  const repair={...cmd,id:randomUUID(),args:{...cmd.args,repair:true}};
  await stage(f,cmd);
  const reports=[];
  const server=createServer(async(req,res)=>{
    let raw='';
    for await(const chunk of req)raw+=chunk;
    const reply={ok:true,deliveryProtocol:1};
    if(req.url.endsWith('/heartbeat')){
      const {instance,machine,receipt}=JSON.parse(raw);
      reports.push({instance,update:machine.workerUpdate,receipt});
      if(reports.length===2)reply.command=repair;
    }
    res.end(JSON.stringify(reply));
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  let running;
  const savedIP=process.env.WORKER_REPORT_IP;
  process.env.WORKER_REPORT_IP='0';
  try{
    const start=async installer=>(await installer.start())({
      id:'mini-01',agents:['main'],token:'a'.repeat(40),directory:f.root,outboxDirectory:f.root,installer,
      dispatch:{read:()=>({agents:['main'],tags:[],slots:1,slotCeiling:1,followAgents:false}),notify(){}},
      volumeSource:()=>[],url:'http://127.0.0.1:'+server.address().port,heartbeatMs:40,intervalMs:20,log:()=>{}
    });
    async function until(done){
      for(let i=0;i<250;i++){
        if(done())return;
        await wait(20);
      }
      assert.fail('timed out waiting for slot repair');
    }
    running=await start(f.make());
    const file=join(f.updates,'mini-01.runtime/state.json');
    await until(()=>JSON.parse(readFileSync(file)).result?.id===repair.id);
    await running.stop();
    assert.equal(reports[0].update.repair,undefined);
    assert.equal(reports[0].update.reason,'activating');
    assert.equal(reports[1].update.repair,true);
    assert.equal(reports[1].update.result.id,cmd.id);
    const boundary=reports.length;
    assert.ok(reports.every(r=>!r.receipt&&r.update.result?.id!==repair.id));
    running=await start(f.make());
    await until(()=>reports.length>boundary);
    const fresh=reports[boundary];
    assert.notEqual(fresh.instance,reports[1].instance);
    assert.equal(fresh.update.repair,true);
    assert.deepEqual(fresh.update.result,{...cmd.args,id:repair.id,outcome:'activated'});
  }finally{
    if(savedIP===undefined)delete process.env.WORKER_REPORT_IP;
    else process.env.WORKER_REPORT_IP=savedIP;
    await running?.stop();
    await new Promise(done=>server.close(done));
  }
});
