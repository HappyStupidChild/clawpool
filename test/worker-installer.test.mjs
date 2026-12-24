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
import {workerInstaller} from '../lib/worker-installer.mjs';
import {signingInput,workerVerifier} from '../lib/worker-release.mjs';

function fixture(t){
  const temp=resolve('.local/tmp');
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
    if(runtime){
      for(const dir of [root,source]){
        for(const name of ['worker','worker-network','worker-share','managed-operations','native-location','locator-macos','power','protocol','outbox','return-queue','accounting'])
          copyFileSync('lib/'+name+'.mjs',join(dir,'lib',name+'.mjs'));
        writeFileSync(join(dir,'lib/power.mjs'),'export const createPower=()=>({inspect:async()=>null})');
        // The only substituted boundary is local host discovery. No OpenClaw or
        // operating-system service is probed during the Worker lifecycle test.
        writeFileSync(join(dir,'lib/machine.mjs'),`
          export function cliEnvironment(){return {}}
          export function createMachine(){return {roster:['main'],setDispatch(){},async refresh(){
            this.snapshot={ready:true,startup:{worker:'ready'}}
          }}}`);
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
  return {root,base,updates,marker,config,make,update,setTime:t=>clock=t};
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
    }else claims.push({instance:body.instance,at:reports.length});
    res.end(JSON.stringify(reply));
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  let worker;
  try{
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
