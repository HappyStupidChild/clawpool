// Smoke-test all distribution archives on loopback with isolated homes and a fake CLI.
import {spawn,execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {createServer} from 'node:net';
import {readFileSync,writeFileSync,mkdtempSync,mkdirSync,rmSync,statSync,readdirSync} from 'node:fs';
import {join,dirname,delimiter} from 'node:path';
import {parseEnv} from 'node:util';
import {setTimeout as sleep} from 'node:timers/promises';
import assert from 'node:assert/strict';

const base=join(import.meta.dirname,'..');
const tmp=join(base,'.local/tmp');
mkdirSync(tmp,{recursive:true,mode:0o700});
const root=mkdtempSync(join(tmp,'release-'));
const worker=join(root,'ClawPool-Worker'), control=join(root,'ClawPool-Controller');
const apps=join(root,'ClawPool-Apps');
const children=[];
const run=(cwd,script,args=[],input)=>execFileSync(process.execPath,[script,...args],{cwd,env,input,encoding:'utf8',timeout:12000});
const env={HOME:root,TMPDIR:root,PATH:[root,dirname(process.execPath),'/usr/bin','/bin'].join(delimiter)};
function start(cwd,settings,script){
  const child=spawn(process.execPath,['--env-file='+settings,script],{cwd,env,stdio:'ignore'});
  children.push(child);
}
async function waitFor(f) {
  for(let i=0;i<140;i++){
    assert.ok(children.every(c=>c.exitCode===null),'child exited');
    if(await f())return;
    await sleep(100);
  }
  assert.fail('timeout');
}
try {
  const sums=readFileSync(join(base,'dist/SHA256SUMS'),'utf8').trim().split('\n');
  assert.equal(sums.length,3);
  for(const name of ['Controller','Worker','Apps']){
    const archive=join(base,'dist','ClawPool-'+name+'.zip');
    const digest=createHash('sha256').update(readFileSync(archive)).digest('hex');
    assert.ok(sums.includes(digest+'  ClawPool-'+name+'.zip'));
    execFileSync('unzip',['-tq',archive],{env});
    execFileSync('unzip',['-q',archive,'-d',root],{env});
  }
  assert.deepEqual(readdirSync(apps).sort(),['docs','integrations','lib']);
  assert.deepEqual(readdirSync(join(apps,'lib')),['mcp.mjs']);
  for(const f of ['配置远程入口.command','启动局域网控制台.command','启动演示.command']){
    assert.ok(statSync(join(control,f)).mode&0o100);
    execFileSync('zsh',['-n',join(control,f)],{env});
  }
  for(const f of ['接入或启动执行机.command','配置执行机.command']){
    assert.ok(statSync(join(worker,f)).mode&0o100);
    execFileSync('zsh',['-n',join(worker,f)],{env});
  }
  const probe=createServer();
  probe.listen(0,'127.0.0.1');await once(probe,'listening');
  env.PORT=String(probe.address().port);
  await new Promise(r=>probe.close(r));
  const url='http://127.0.0.1:'+env.PORT;
  run(control,'ops/init.mjs',[url]);
  const {ADMIN_TOKEN}=parseEnv(readFileSync(join(control,'ops/server.env'),'utf8'));
  const api=async (path,body,key)=>{
    const res=await fetch(url+'/api/'+path,{method:body?'POST':'GET',headers:{authorization:'Bearer '+ADMIN_TOKEN,'content-type':'application/json',...(key?{'idempotency-key':key}:{})},body:body?JSON.stringify(body):undefined});
    assert.ok(res.ok,path+' '+res.status);
    return res.json();
  };
  writeFileSync(join(root,'openclaw'),`#!/usr/bin/env node
const first=process.argv[2];
const index=process.argv.indexOf('--agent');
const target=index>=0?process.argv[index+1]:'';
const output={'--version':'OpenClaw 2026.12.14',health:{ok:true},agents:[{id:'main',model:'fixture/ok',isDefault:true},{id:'editor',model:'fixture/edit',isDefault:false}],
 models:{defaultModel:'fixture/ok'},skills:{agentId:target,skills:target==='editor'?[{name:'copy.edit',blockedByAgentFilter:false,modelVisible:true,eligible:true}]:[]},
 agent:{status:'ok',result:{payloads:[{text:'archived worker '+target}]}}};
if(!Object.hasOwn(output,first)) process.exit(2);
console.log(JSON.stringify(output[first]));
`,{mode:0o700});
  start(control,'ops/server.env','server.mjs');
  await waitFor(()=>fetch(url+'/healthz').then(r=>r.ok,()=>false));
  for(const path of ['audit.js','audit.css','duty.js','duty.css','dispatch.js','dispatch.css','blueprints.js','blueprints.css']){
    const asset=await fetch(url+'/'+path);
    assert.equal(asset.status,200);
    assert.ok((await asset.text()).length);
  }
  const {invitations:[ticket]}=await api('invitations',{ids:['verified']});
  run(worker,'ops/enroll.mjs',['--url',url,'--id','verified','--agents','main,editor'],ticket.code+'\n');
  start(worker,'ops/verified.env','worker.mjs');
  const template=await api('templates',{name:'Weekly',prompt:'fixture'});
  const {prompt}=await api('templates/'+template.id);
  assert.equal(prompt,'fixture');
  const {id}=await api('jobs',{agent:'main',pin:'verified',prompt},'archive-one');
  assert.equal((await api('jobs/receipt',null,'archive-one')).id,id);
  assert.equal((await api('jobs',{agent:'main',pin:'verified',prompt},'archive-one')).duplicate,true);
  assert.deepEqual((await api('jobs?q=FIXTURE')).jobs.map(j=>j.id),[id]);
  await api('templates/'+template.id+'/delete',{});
  assert.deepEqual(await api('templates'),[]);
  await waitFor(async()=>(await api('jobs/'+id)).status==='succeeded');
  assert.equal((await api('jobs/'+id)).output,'archived worker main');
  for(const paused of [true,false]){
    const change=await api('nodes/intake',{ids:['verified'],paused});
    assert.deepEqual(change,{changed:1,unchanged:0});
  }
  for (const a of ['main','editor']) await api('nodes/verified/agents/'+a,{limit:1,paused:false,roles:['office']});
  const plan=await api('blueprints',{name:'Editorial team',roles:['office','draft'],limit:1,skills:['copy.edit']});
  const path='blueprints/'+plan.id;
  const {targets}=await api(path);
  assert.ok(targets.find(t=>t.agent==='main').blocked.length);
  const {node,agent,version}=targets.find(t=>t.agent==='editor');
  const update=await api(path+'/apply',{targets:[{node,agent,version}]});
  assert.equal((await api('state')).blueprintSummary.assigned,1);
  const routed=await api('jobs',{agent:'draft',byRole:true,skill:'copy.edit',pin:'verified',prompt:'role test'});
  await waitFor(async()=>(await api('jobs/'+routed.id)).status==='succeeded');
  const job=await api('jobs/'+routed.id);
  assert.equal(job.agent,'draft');
  assert.equal(job.assignedAgent,'editor');
  assert.equal(job.output,'archived worker editor');
  assert.deepEqual(await api(path+'/undo',{changeId:update.changeId}),{changed:1});
  assert.equal((await api('state')).blueprintSummary.assigned,0);
  const {token}=await api('apps',{id:'demo',name:'测试',capabilities:[{
    id:'brief',agent:'office',byRole:true,skill:'copy.edit',nodes:['verified'],description:'summary',approval:true
  }]});
  assert.ok(token);
  const cli=(args,input)=>JSON.parse(execFileSync(process.execPath,['integrations/agent-cli.mjs',...args],{
    cwd:apps,env:{...env,CLAWPOOL_URL:url,CLAWPOOL_APP_TOKEN:token},input,encoding:'utf8',timeout:22000
  }));
  const {capabilities}=cli(['capabilities']);
  assert.equal(capabilities[0].id,'brief');
  const submit=()=>cli(['submit','--capability','brief','--request-id','demo-001'],'operator approved fixture');
  const pending=submit();
  assert.equal(pending.status,'pending');
  assert.equal(submit().id,pending.id);
  const state=await api('state');
  assert.equal(state.appApprovalCount,1);
  assert.ok(state.attention.backup.enabled);
  assert.equal(state.attention.queue.total,0);
  assert.equal((await api('queue')).jobs.length,0);
  const checkRoute=await api('jobs',{agent:'office',byRole:true,skill:'unlisted',pin:'verified',prompt:'queue verification'});
  const diagnostic=await api('jobs/'+checkRoute.id+'/diagnostics');
  assert.equal(diagnostic.availability,'unavailable');
  assert.equal(diagnostic.options.length,1);
  await api('jobs/'+checkRoute.id+'/cancel',{expectedAttempt:0});
  const audit=await api('audit/history?actor=device%3Averified');
  assert.ok(audit.rows.some(row=>row.action==='enroll' && row.target==='verified'));
  assert.ok(!JSON.stringify(audit.rows).includes(ticket.code));
  assert.ok(!JSON.stringify(state).includes(token));
  await api('apps/demo/jobs/'+pending.id+'/approve',{});
  const done=cli(['wait','--id',pending.id,'--seconds','15']);
  assert.equal(done.status,'succeeded');
  assert.equal(done.output,'archived worker editor');
  assert.equal(done.node,undefined);
  assert.equal(done.assignedAgent,undefined);
  await waitFor(async()=>(await api('state')).evidence.lastBackup?.kind==='备份完成');
  const fresh=(await api(path)).targets.find(t=>t.agent===agent);
  const last=await api(path+'/apply',{targets:[{node,agent,version:fresh.version}]});
  const acceptance=JSON.parse(run(control,'--env-file=ops/server.env',['ops/acceptance.mjs','--url',url,'--all-agents','--require-blueprints','--json']));
  await api(path+'/undo',{changeId:last.changeId});
  assert.equal(acceptance.nodes[0].agentsPassed,2);
  assert.deepEqual(acceptance.blueprintSummary,{assigned:1,drift:0,unavailable:0});
  assert.equal(acceptance.requireBlueprints,true);
  const files=readdirSync(join(control,'data/snapshots')).filter(x=>x.endsWith('.cps'));
  assert.ok(files.length);
  const result=run(control,'--env-file=ops/server.env',['ops/recovery.mjs','verify','data/snapshots/'+files[0]]);
  assert.match(result,/检查通过/);
  console.log('Controller, Worker and Apps ZIPs verified: SHA256, templates, receipts, history, batch scheduling, blueprint apply and undo, application approval, CLI retry, registration, discovery, simulated direct + role assignments, per-agent skills and acceptance, encrypted snapshot and verification.');
} finally {
  for(const child of children.reverse()) if(child.exitCode===null && child.signalCode===null) {
    const done=once(child,'exit');child.kill('SIGTERM');await done;
  }
  rmSync(root,{recursive:true,force:true});
}
