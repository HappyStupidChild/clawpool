import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync, copyFileSync, statSync } from 'node:fs';
import { createServer } from 'node:net';
import { resolve, delimiter } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseEnv } from 'node:util';
import { readConfig, saveConfig } from '../ops/worker-settings.mjs';
import { readDispatchNotice } from '../lib/dispatch-settings.mjs';

test('production entrypoints, generated credentials and local OpenClaw protocol fixture', {timeout:70000}, async t=>{
  mkdirSync('.local/tmp',{recursive:true});
  const root = resolve(mkdtempSync('.local/tmp/entry-'));
  const children = [];
  t.after(async()=>{
    for (const child of children.reverse()) {
      if (child.exitCode === null && child.signalCode === null) {
        const done = once(child,'exit');
        child.kill('SIGTERM');
        await done;
      }
    }
    rmSync(root,{recursive:true,force:true});
  });
  const probe = createServer();
  probe.listen(0,'127.0.0.1');
  await once(probe,'listening');
  const port = probe.address().port;
  await new Promise(r=>probe.close(r));
  const url = 'http://127.0.0.1:'+port;
  copyFileSync('ops/init.mjs',root+'/init.mjs');
  execFileSync(process.execPath,[root+'/init.mjs',url,'mini-01']);
  assert.equal(statSync(root+'/server.env').mode & 0o777,0o600);
  const {ADMIN_TOKEN:admin} = parseEnv(readFileSync(root+'/server.env','utf8'));
  // No installed OpenClaw binary, user home, provider keys or Gateway are used.
  writeFileSync(root+'/openclaw',`#!/usr/bin/env node
import {readFileSync} from 'node:fs';
const args = process.argv.slice(2);
if (process.env.WORKER_TOKEN || args.includes('--deliver')) process.exit(1);
const stats = {
  '--version': 'OpenClaw 2026.12.14',
  health: {ok:true},
  agents: [{id:'main',model:'fixture/test',isDefault:true},{id:'qc',name:'质检',model:'fixture/test',isDefault:false}],
  models: {defaultModel:'fixture/test'},
  skills: {skills:[{name:'sample',disabled:false}]},
};
if (Object.hasOwn(stats,args[0])) {
  console.log(JSON.stringify(stats[args[0]]));
  process.exit(0);
}
if (!args.includes('--session-key')) process.exit(1);
const text = 'fixture: ' + readFileSync(0,'utf8');
console.log(JSON.stringify({status:'ok',result:{payloads:[{text}]}}));`,{mode:0o700});
  function start(script,envFile) {
    const child = spawn(process.execPath,['--env-file='+root+'/'+envFile,script], {
      env:{ PORT:String(port), DB_PATH:root+'/state.db', SNAPSHOT_DIR:root+'/snapshots', HOME:root, TMPDIR:root,
        PATH:[root,resolve(process.execPath,'..'),'/usr/bin','/bin'].join(delimiter) },
      stdio:'ignore'
    });
    children.push(child);
  }
  async function until(fn) {
    for (let i=0;i<200;i++) {
      assert.ok(children.every(c=>c.exitCode===null),'unexpected CLI exit');
      if (await fn()) return;
      await sleep(100);
    }
    assert.fail('timeout');
  }
  start('server.mjs','server.env');
  await until(()=>fetch(url+'/healthz').then(r=>r.ok,()=>false));
  const headers = {authorization:'Bearer '+admin,'content-type':'application/json'};
  const r = await fetch(url+'/api/jobs',{headers,method:'POST',body:JSON.stringify({agent:'main',prompt:'验证'})});
  assert.equal(r.status,201);
  const {id} = await r.json();
  const fixture=root+'/execution';
  mkdirSync(fixture+'/lib',{recursive:true});
  for(const name of ['worker.mjs',...['worker','upgrade-access','remote-contract','remote-local','worker-network','worker-share','native-location','locator-macos','worker-installer','worker-release','dispatch-settings','protocol','outbox','return-queue','startup','machine','managed-operations','worker-delegation','worker-management','power','accounting','claw-config','mac-settings','device-policy','device-settings','device-apply'].map(m=>'lib/'+m+'.mjs')]){
    copyFileSync(name,fixture+'/'+name);
  }
  const dir=fixture+'/ops', nodeId='mini-01';
  mkdirSync(dir,{mode:0o700});
  copyFileSync('ops/worker-settings.mjs',dir+'/worker-settings.mjs');
  copyFileSync('ops/worker-permission.mjs',dir+'/worker-permission.mjs');
  copyFileSync(root+'/mini-01.env',dir+'/mini-01.env');
  start(fixture+'/worker.mjs','execution/ops/mini-01.env');
  let result;
  await until(async()=>{
    result = await (await fetch(url+'/api/jobs/'+id,{headers})).json();
    return !['running','queued'].includes(result.status);
  });
  assert.equal(result.status,'succeeded');
  assert.equal(result.output,'fixture: 验证');
  assert.equal(result.node,'mini-01');
  const report=await (await fetch(url+'/api/readiness',{headers})).json();
  assert.equal(report.controllerVersion,JSON.parse(readFileSync('package.json','utf8')).version);
  assert.equal(report.nodes[0].workerVersion,report.controllerVersion);
  assert.equal(report.nodes[0].openClawVersion,'2026.12.14');
  assert.equal(statSync(fixture+'/data/worker-results/outbox.sqlite').mode&0o777,0o600);
  assert.equal(statSync(fixture+'/ops/worker-results.key').mode&0o777,0o600);
  const current=async()=> (await(await fetch(url+'/api/state',{headers})).json()).nodes[0];
  const edit=changes=>saveConfig(dir,nodeId,readConfig(dir,nodeId),changes);
  const post=async(path,body,status=200)=>{
    const response=await fetch(url+'/api/'+path,{headers,method:'POST',body:JSON.stringify(body)});
    assert.equal(response.status,status,path);
    return response.json();
  };
  await post('nodes/mini-01/capacity',{limit:5,expected:null,defer:true});
  await post('nodes/mini-01/settings',{allowedAgents:['main','qc']});
  await until(()=>readDispatchNotice(dir,nodeId)?.slots===5);
  assert.deepEqual(readDispatchNotice(dir,nodeId).agents,['qc']);
  assert.equal((await current()).slots,2);
  assert.deepEqual((await current()).agents,['main']);
  const queued=await post('jobs',{agent:'qc',pin:nodeId,prompt:'核对质检'},201);
  const detail=async()=> (await(await fetch(url+'/api/jobs/'+queued.id,{headers})).json());
  assert.equal((await detail()).status,'queued');
  edit({WORKER_SLOT_CEILING:'5',WORKER_FOLLOW_AGENTS:'1'});
  await until(async()=>{
    const s=await current();
    return s.slots===5&&s.agents.includes('qc')&&!readDispatchNotice(dir,nodeId);
  });
  await until(async()=> (await detail()).status==='succeeded');
  assert.equal((await detail()).output,'fixture: 核对质检');
  edit({WORKER_SLOT_CEILING:'2',WORKER_FOLLOW_AGENTS:'0'});
  await until(async()=>{
    const s=await current();
    return s.slots===2&&!s.agents.includes('qc')&&s.cap===5;
  });
  assert.deepEqual((await current()).agents,['main']);
});
