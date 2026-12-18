// Smoke-test both distribution archives on loopback with isolated homes and a fake CLI.
import {spawn,execFileSync} from 'node:child_process';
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
  for(const name of ['Controller','Worker']){
    const archive=join(base,'dist','ClawPool-'+name+'.zip');
    execFileSync('unzip',['-tq',archive],{env});
    execFileSync('unzip',['-q',archive,'-d',root],{env});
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
  const api=async (path,body)=>{
    const res=await fetch(url+'/api/'+path,{method:body?'POST':'GET',headers:{authorization:'Bearer '+ADMIN_TOKEN,'content-type':'application/json'},body:JSON.stringify(body)});
    assert.ok(res.ok,path+' '+res.status);
    return res.json();
  };
  writeFileSync(join(root,'openclaw'),`#!/usr/bin/env node
const first=process.argv[2];
const output={'--version':'OpenClaw 2026.12.14',health:{ok:true},agents:[{id:'main',model:'fixture/ok'}],
 models:{defaultModel:'fixture/ok'},skills:{skills:[]},agent:{status:'ok',result:{payloads:[{text:'archived worker'}]}}};
if(!Object.hasOwn(output,first)) process.exit(2);
console.log(JSON.stringify(output[first]));
`,{mode:0o700});
  start(control,'ops/server.env','server.mjs');
  await waitFor(()=>fetch(url+'/healthz').then(r=>r.ok,()=>false));
  const {invitations:[ticket]}=await api('invitations',{ids:['verified']});
  run(worker,'ops/enroll.mjs',['--url',url,'--id','verified','--agents','main'],ticket.code+'\n');
  start(worker,'ops/verified.env','worker.mjs');
  const {id}=await api('jobs',{agent:'main',pin:'verified',prompt:'fixture'});
  await waitFor(async()=>(await api('jobs/'+id)).status==='succeeded');
  assert.equal((await api('jobs/'+id)).output,'archived worker');
  await waitFor(async()=>(await api('state')).evidence.lastBackup?.kind==='备份完成');
  const files=readdirSync(join(control,'data/snapshots')).filter(x=>x.endsWith('.cps'));
  assert.ok(files.length);
  const result=run(control,'--env-file=ops/server.env',['ops/recovery.mjs','verify','data/snapshots/'+files[0]]);
  assert.match(result,/检查通过/);
  console.log('Controller and Worker ZIPs verified: registration, discovery, simulated job, encrypted snapshot and verification.');
} finally {
  for(const child of children.reverse()) if(child.exitCode===null && child.signalCode===null) {
    const done=once(child,'exit');child.kill('SIGTERM');await done;
  }
  rmSync(root,{recursive:true,force:true});
}
