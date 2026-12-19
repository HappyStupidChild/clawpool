import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync,
  rmSync, existsSync, statSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { Applications } from '../lib/apps.mjs';
import { Pool } from '../lib/pool.mjs';
import { Fleet } from '../lib/fleet.mjs';
import { Workflows } from '../lib/business.mjs';
import { Devices } from '../lib/devices.mjs';
import { Access, master } from '../lib/access.mjs';
import { snapshot, startSnapshots, recover } from '../lib/snapshot.mjs';

function fixture(t) {
  const temp=join(import.meta.dirname,'../.local/tmp');
  mkdirSync(temp,{recursive:true,mode:0o700});
  const dir=mkdtempSync(join(temp,'recovery-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,'live.db');
  function open(db=file) {
    const p=new Pool({file:db,enabled:new Set(['n1','n2','n3'])});
    t.after(()=>p.close());
    const fleet=new Fleet(p), devices=new Devices(p,{}), access=new Access(p), flows=new Workflows(p);
    return {p,fleet,devices,access,flows};
  }
  const env={SNAPSHOT_DIR:join(dir,'store'),SNAPSHOT_KEEP:'2',SNAPSHOT_KEY:randomBytes(32).toString('hex')};
  return {dir,file,open,env,cmd(...args) {
    const result=spawnSync(process.execPath,[join(import.meta.dirname,'../ops/recovery.mjs'),...args],{
      cwd:dir,env:{...env,TMPDIR:temp,PATH:process.env.PATH},encoding:'utf8'
    });
    assert.equal(result.status,0,result.stderr);
    assert.ok(!result.stdout.includes(env.SNAPSHOT_KEY));
  }};
}
const task={agent:'main',prompt:'保密资料',pin:'n1'};
function heartbeat(id) {
  return {id,agents:['main'],tags:[],slots:2,cpu:1,memory:5,running:[],mock:false,instance:'instance-'+id,
    machine:{agents:[{id:'main'}],skills:[],ready:true,gateway:true,managed:true,checkedAt:Date.now(),
      fingerprint:id.at(-1).repeat(64)}};
}
test('encrypted online snapshot restores files and history, quarantines unsafe work and revokes old credentials',async t=>{
  const {dir,env,open}=fixture(t);
  const src=open();
  const user=src.access.issue({id:'ops',role:'operator'},master);
  const file=src.access.upload(master,{name:'report.txt',kind:'knowledge',data:Buffer.from('秘密附件').toString('base64')});
  const invites=src.devices.issue(['dynamic','pending']).invitations;
  const {token}=src.devices.enroll(invites[0]);
  for (const node of ['n1','n2','n3']) src.fleet.heartbeat(heartbeat(node));
  const apps=new Applications(src.p,src.access);
  const grant=apps.issue({id:'external',name:'Report',capabilities:[
    {id:'brief',agent:'main',nodes:['n1'],description:'draft',approval:true}
  ]});
  const app=apps.authenticate('Bearer '+grant.token);
  const pending=apps.submit(app,{capability:'brief',requestId:'sample',prompt:'pending sample'});
  assert.equal(pending.status,'pending');
  src.p.create(task);
  const first=src.p.claim('n1').job;
  src.p.finish({id:'n1',jobId:first.id,lease:first.lease,ok:true,output:'安全记录'});
  src.p.create({...task,safeToReplay:true,maxAttempts:3},'once');
  const leased=src.p.claim('n1').job;
  src.flows.start({name:'在途流程',steps:[task,task]},'ops');
  const queued=src.flows.list()[0].jobId;
  src.fleet.submit({nodes:['n1','n2'],kind:'backup'},master);
  src.fleet.submit({nodes:['n3'],kind:'backup'},{role:'operator',id:'ops'});
  assert.ok(src.fleet.heartbeat(heartbeat('n2')).command);
  src.fleet.agentSettings('n1','main',{paused:false,roles:['analyst'],limit:1},'admin');
  src.p.sql('INSERT INTO vault_refs VALUES(?,?)').run('n1','{}');
  const archive=await snapshot(src.p.db,env);
  assert.equal(statSync(archive).mode&0o777,0o600);
  assert.equal(statSync(env.SNAPSHOT_DIR).mode&0o777,0o700);
  assert.ok(!readFileSync(archive).includes(Buffer.from('秘密附件')));
  const target=join(dir,'restored');
  const report=await recover(archive,target,env);
  assert.equal(report.operations,3);
  assert.equal(report.jobs,3);
  assert.deepEqual(readdirSync(target),['clawpool.db']);
  assert.equal(statSync(report.output).mode&0o777,0o600);
  const recovered=open(report.output);
  const {p,fleet,flows,access,devices}=recovered;
  assert.equal(p.sql('SELECT count(*) n FROM vault_refs').get().n,0);
  assert.equal(p.sql('SELECT count(*) n FROM agent_policies').get().n,0);
  const restoredApps=new Applications(p,access);
  assert.throws(()=>restoredApps.authenticate('Bearer '+grant.token),{status:401});
  assert.throws(()=>restoredApps.rotate('external',{days:1}),{status:409});
  assert.equal(p.get(pending.id).status,'cancelled');
  assert.equal(access.authenticate('Bearer '+user.token),null);
  assert.equal(devices.authenticated('dynamic','Bearer '+token),false);
  assert.throws(()=>devices.enroll(invites[1]));
  assert.equal(devices.issue(['dynamic']).invitations.length,1);
  assert.equal(access.read(master,file.id,true).data,Buffer.from('秘密附件').toString('base64'));
  assert.equal(p.get(first.id).output,'安全记录');
  p.expire(); flows.tick();
  assert.equal(p.get(leased.id).status,'review');
  assert.equal(p.get(queued).status,'cancelled');
  assert.equal(flows.list()[0].status,'cancelled');
  assert.equal(p.create({...task,safeToReplay:true,maxAttempts:3},'once').id,leased.id);
  assert.throws(()=>p.finish({id:'n1',jobId:leased.id,lease:leased.lease,ok:true,output:'late'}));
  assert.ok(p.nodes().every(n=>n.paused && !n.online));
  assert.deepEqual(fleet.commands().map(c=>c.status).sort(),['cancelled','cancelled','review']);
  for (const id of ['n1','n2','n3','n4']) assert.equal(fleet.heartbeat(heartbeat(id)).command,undefined);
  assert.ok(p.nodes().every(n=>n.paused));
  p.create(task);
  assert.equal(p.claim('n1').job,null);
  p.action('n1','resume');
  assert.ok(p.claim('n1').job);
  assert.equal(src.p.get(leased.id).status,'running');
  assert.ok(src.devices.authenticated('dynamic','Bearer '+token));
  assert.equal(src.p.get(queued).status,'queued');
});
test('wrong key, tampering and existing targets fail safely; CLI supports a live WAL and verification',async t=>{
  const {dir,env,open,cmd,file}=fixture(t);
  const {p}=open();
  p.create(task);
  cmd('backup',file);
  const archive=join(env.SNAPSHOT_DIR,readdirSync(env.SNAPSHOT_DIR)[0]);
  cmd('verify',archive);
  const target=join(dir,'recovered');
  await assert.rejects(recover(archive,target,{...env,SNAPSHOT_KEY:'0'.repeat(64)}));
  assert.ok(!existsSync(target));
  const bytes=readFileSync(archive);
  bytes[64]^=1;
  const broken=join(dir,'bad.cps');
  writeFileSync(broken,bytes);
  await assert.rejects(recover(broken,target,env));
  assert.ok(!existsSync(target));
  cmd('restore',archive,target);
  const before=readFileSync(join(target,'clawpool.db'));
  await assert.rejects(recover(archive,target,env),{code:'EEXIST'});
  assert.deepEqual(before,readFileSync(join(target,'clawpool.db')));
  assert.equal(p.state().counts.queued,1);
});
test('scheduler is opt-in and keeps a bounded set per key without deleting unrelated files',async t=>{
  const {dir,env,open}=fixture(t);
  const {p}=open();
  await startSnapshots(p,{})();
  assert.ok(!existsSync(env.SNAPSHOT_DIR));
  assert.throws(()=>startSnapshots(p,{SNAPSHOT_DIR:env.SNAPSHOT_DIR}));
  assert.throws(()=>startSnapshots(p,{...env,SNAPSHOT_MINUTES:'0'}));
  const other=await snapshot(p.db,{...env,SNAPSHOT_KEY:'a'.repeat(64)});
  const placeholder=join(dir,'other');
  writeFileSync(placeholder,'safe');
  const first=await snapshot(p.db,env);
  const link=first.replace(/[a-f0-9]{24}\.cps$/,'000000000000000000000000.cps');
  symlinkSync(placeholder,link);
  const second=await snapshot(p.db,env);
  const stop=startSnapshots(p,env);
  await stop();
  assert.equal(readdirSync(env.SNAPSHOT_DIR).length,4);
  assert.ok(existsSync(other) && existsSync(second) && existsSync(link));
  assert.equal(readFileSync(placeholder,'utf8'),'safe');
  assert.equal(existsSync(first),false);
  assert.ok(p.state().events.some(e=>e.kind==='备份完成'));
});
