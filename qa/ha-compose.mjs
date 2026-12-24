// Exercise the shipping edge, SQL role, two supervisors and the real Worker.
// The isolated OpenClaw fixture counts CLI invocations and performs no external work.
import {execFileSync,spawnSync} from 'node:child_process';
import {appendFileSync,chmodSync,copyFileSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {randomBytes} from 'node:crypto';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import assert from 'node:assert/strict';
const image=process.env.CLAWPOOL_TEST_HA_IMAGE;
assert(image,'Build the enterprise image and supply CLAWPOOL_TEST_HA_IMAGE');
const root=join(import.meta.dirname,'..'),tmp=join(root,'.local/tmp');
mkdirSync(tmp,{recursive:true,mode:0o700});
const dir=mkdtempSync(join(tmp,'compose-ha-'));
const project='cp-ha-qa-'+randomBytes(6).toString('hex'),worker=project+'-worker';
const env={PATH:process.env.PATH,HOME:process.env.HOME,DOCKER_CONFIG:process.env.DOCKER_CONFIG,
  HA_IMAGE:image,HA_ADMIN_PORT:'0',HA_WORKER_PORT:'0'};
const run=(cmd,...args)=>execFileSync(cmd,args,{cwd:dir,env,stdio:'pipe',timeout:75000,encoding:'utf8'}).trim();
const dc=(...args)=>run('docker','compose','-p',project,'-f','compose.yaml',...args);
const wait=async(fn,stage,timeout=45000)=>{
  const start=Date.now();
  do{
    const value=await fn();
    if(value)return value;
    await sleep(350);
  }while(Date.now()-start<timeout);
  throw Error('Timeout at '+stage);
};
const launched=()=>run('docker','ps','-a','-q','--filter','name=^/'+worker+'$');
let created=false,browser;
try{
  for(const name of ['setup.mjs','compose.yaml','Caddyfile','role.sql'])copyFileSync(join(root,'enterprise',name),join(dir,name));
  run(process.execPath,'setup.mjs');
  const member=join(dir,'member.env');
  const token=randomBytes(32).toString('base64url');
  writeFileSync(member,readFileSync(member,'utf8').replace('WORKER_TOKENS={}',"WORKER_TOKENS='"+JSON.stringify({lab:token})+"'"));
  appendFileSync(member,'CLAWPOOL_WORKER_RELEASE_OFFLINE=1\n');
  const admin=readFileSync(member,'utf8').match(/^ADMIN_TOKEN=(.+)$/m)[1];
  dc('config','--quiet');
  created=true;
  dc('run','--rm','--pull','never','init');
  dc('up','-d','--pull','never','alpha','bravo','edge');
  const base='http://'+dc('port','edge','4310');
  async function api(path,data,requestId){
    const res=await fetch(base+'/api/'+path,{method:data?'POST':'GET',body:data?JSON.stringify(data):undefined,
      headers:{authorization:'Bearer '+admin,'content-type':'application/json',...(requestId?{'idempotency-key':requestId}:{})},signal:AbortSignal.timeout(3500)});
    if(!res.ok)throw Error(path+' '+res.status);
    return res.json();
  }
  const state=()=>api('state').catch(()=>null);
  const initial=await wait(async()=>{const s=await state();return s?.ha?.members.filter(r=>r.recent).length===2&&s;},'initial election');
  const old=initial.ha.owner;
  assert.ok(['alpha','bravo'].includes(old));
  console.log('PASS unified entry, leader',old,'epoch',initial.ha.epoch);
  const fixture=join(dir,'fixture');mkdirSync(fixture,{mode:0o755});
  writeFileSync(join(fixture,'machine-id'),randomBytes(16).toString('hex')+'\n',{mode:0o644});
  chmodSync(join(fixture,'machine-id'),0o644);
  const edge=dc('ps','-q','edge');
  run('docker','cp',edge+':/data/caddy/pki/authorities/local/root.crt',join(fixture,'root.crt'));
  chmodSync(join(fixture,'root.crt'),0o644);
  writeFileSync(join(fixture,'openclaw'),`#!/usr/bin/env node
const fs=require('node:fs');
const command=process.argv[2];
if(command==='agent'){
  fs.readFileSync(0);
  fs.appendFileSync('/tmp/calls','once\\n');
  setTimeout(()=>console.log(JSON.stringify({result:{payloads:[{text:'qa complete'}]}})),7000);
}else if(command==='--version')console.log('OpenClaw 2026.12.18');
else console.log(JSON.stringify(({health:{ok:true},agents:[{id:'main',isDefault:true,model:'local/fixture'}],
  models:{defaultModel:'local/fixture'},skills:{skills:[]}})[command]||{}));
`,{mode:0o755});
  writeFileSync(join(fixture,'start.mjs'),`import {startWorker} from '/app/lib/worker.mjs';
import {mkdirSync} from 'node:fs';
mkdirSync('/tmp/outbox',{mode:0o700});
const url='https://localhost:9443';
const blocked=await fetch(url+'/api/state');
if(blocked.status!==404)throw Error('unexpected worker restriction status '+blocked.status);
startWorker({url,id:'lab',agents:['main'],slots:1,token:process.env.WORKER_TOKEN,
 startupLog:console.log,intervalMs:450,heartbeatMs:1500,outboxDirectory:'/tmp/outbox'});
`,{mode:0o644});
  for(const name of ['openclaw','start.mjs'])chmodSync(join(fixture,name),name==='openclaw'?0o755:0o644);
  writeFileSync(join(dir,'worker.env'),'WORKER_TOKEN='+token+'\n',{mode:0o600});
  run('docker','run','--name',worker,'--pull','never','-d','--cap-drop','ALL','--read-only','--tmpfs','/tmp:uid=1000,gid=1000,mode=700',
    '--network','container:'+edge,'--env-file','worker.env','-e','NODE_EXTRA_CA_CERTS=/fixture/root.crt','-e','HOME=/tmp',
    '-e','PATH=/fixture:/usr/local/bin:/usr/bin:/bin','-v',fixture+':/fixture:ro','-v',fixture+'/machine-id:/etc/machine-id:ro',image,'node','--dns-result-order=ipv4first','/fixture/start.mjs');
  await wait(async()=>{
    const s=await state(),n=s?.nodes?.find(n=>n.id==='lab');
    if(n&&!n.ready&&n.machine?.error)console.log('not ready',n.machine.error);
    return n?.ready;
  },'worker enrollment',18000);
  // Issue a tracking goal and an unconfirmed policy change before killing the leader.
  const view=()=>api('oncall/view',{});
  const duty=await view(),scope=duty.devices.map(({id,identity})=>({id,identity}));
  assert.deepEqual(scope.map(d=>d.id),['lab']);
  await api('oncall/settings',{revision:duty.revision,policy:{...duty.policy,scope,enabled:true,interval:30}});
  const chat=text=>api('oncall/chat',{text});
  await chat('记住 先汇报离线设备');
  await chat('跟踪 lab 每 5 分钟 持续 1 小时');
  const goal=(await view()).goals[0].id;
  const proposal=(await chat('授权助手调整并发')).plan;
  assert.equal(proposal.policy,true);
  const workflow=await api('studio/save',{name:'交接记录',nodes:[{
    id:'n1',type:'notify',name:'记录交接',x:40,y:40,from:[]
  }]},'qa-flow');
  const trigger={id:'',revision:0,config:{name:'完成后交接',kind:'job.succeeded',source:'agent:main',threshold:0,
    hold:0,calendar:null,limit:5,cooldown:0,version:workflow.id,body:'{{subject}} · {{event}}'}};
  const {confirmation}=await api('automation/preview',trigger);
  const issueRule=()=>api('automation/save',{...trigger,enable:true,confirmation},'qa-auto');
  const rule=await issueRule();
  const personal={title:'交接后复核',at:Date.now()+3600000};
  const draftApp={id:'',revision:0,config:{name:'值班交接',description:'交接材料整理',category:'办公',
    target:'agent:main',instructions:'汇总交接内容',fields:[{type:'text',label:'交接内容',options:[],required:true}],
    attachments:'off',departments:[]}};
  const previewApp=await api('marketplace/preview',draftApp);
  const publishApp=()=>api('marketplace/publish',{...draftApp,confirmation:previewApp.confirmation},'qa-market');
  const published=await publishApp();
  const personalReceipt=await api('messages/remind',personal,'qa-personal');
  const pendingReminders=()=>api('messages/list',{tab:'future',type:'reminder'});
  const activity=async()=> (await api('automation/history',{id:rule.id})).items;
  const job=await api('jobs',{agent:'main',pin:'lab',prompt:'isolated takeover'});
  const calls=()=>run('docker','exec',worker,'cat','/tmp/calls').split('\n').length;
  await wait(async()=>{try{return calls()===1;}catch{return false;}},'first execution');
  dc('stop','-t','0',old);
  const took=await wait(async()=>{const s=await state();return s?.ha&&s.ha.owner!==old&&s;},'edge failover');
  assert.ok(+took.ha.epoch>+initial.ha.epoch);
  const find=s=>s?.jobs?.find(r=>r.id===job.id);
  await wait(async()=>find(await state())?.status==='succeeded','original Worker receipt');
  assert.equal(calls(),1);
  console.log('PASS Worker via Caddy TLS, one CLI invocation, takeover by',took.ha.owner);
  const finished=async()=> (await api('analytics/report',{group:'person',node:'lab'})).summary;
  assert.equal((await finished()).success,1);
  const triggered=await wait(async()=>{
    const rows=await activity();
    return rows[0]?.runStatus==='done'&&rows[0];
  },'workflow launched after takeover');
  assert.equal(triggered.subject,job.id);
  assert.equal(triggered.outcome,'started');
  assert.equal((await activity()).length,1);
  assert.equal((await pendingReminders()).items[0].id,personalReceipt.id);
  const inbox=(await api('messages/list',{type:'studio'})).items;
  assert.equal(inbox.length,1);
  const {item,revision}=inbox[0];
  await api('messages/seen',{items:[{item,revision}]},'qa-read');
  const resumed=await view();
  assert.equal(resumed.goals[0].id,goal);
  assert.equal(resumed.notes.length,1);
  assert.deepEqual(resumed.policy.grants,[]);
  const confirm=()=>api('oncall/confirm',{id:proposal.id,confirmed:true});
  await confirm();
  assert.ok((await view()).policy.grants.includes('capacity'));
  dc('start',old);
  const before=await wait(async()=>{const s=await state();return s?.ha?.members.filter(r=>r.recent).length===2&&s;},'rejoin');
  dc('restart','postgres');
  const after=await wait(async()=>{const s=await state();return +s?.ha?.epoch>+before.ha.epoch&&s;},'database reconnection',65000);
  assert.equal(find(after).status,'succeeded');
  assert.equal(find(after).attempts,1);
  await wait(async()=> (await state())?.nodes?.some(n=>n.online&&n.lastSeen>new Date(after.ha.activated).getTime()),'heartbeat after PG restart');
  assert.equal(calls(),1);
  console.log('PASS database restart, automatic re-election, Worker reconnection, original result retained');
  assert.equal((await confirm()).duplicate,true);
  const dutyAfter=await view();
  assert.equal(dutyAfter.goals[0].id,goal);
  assert.deepEqual(dutyAfter.policy.grants,['capacity']);
  console.log('PASS on-call goal, preference, scoped approval and duplicate confirmation across both failovers');
  const stable=await wait(async()=>{const s=await state();return s?.ha?.members.filter(m=>m.recent).length===2&&!s.ha.busy&&s;},'two controllers online');
  const target=stable.ha.members.find(m=>m.node!==stable.ha.owner).node;
  const epoch=stable.ha.epoch;
  const request={target,epoch,confirm:target};
  await assert.rejects(api('ha/handoff',{...request,confirm:'wrong'}),/409/);
  if(process.argv.includes('--browser')){
    const {launchPhone}=await import('./phone-browser.mjs');
    browser=await launchPhone(dir);
    const touch=process.argv.includes('--webkit');
    const p=await browser.newPage({hasTouch:touch,viewport:{width:1440,height:1000},serviceWorkers:'block'});
    const press=s=>touch?p.tap(s):p.click(s),errors=[];
    p.on('pageerror',e=>errors.push(e.message));
    p.setDefaultTimeout(13000);
    await p.goto(base+'/#management/availability');
    await p.fill('#login [name=token]',admin);
    await press('#login [type=submit]');
    await p.waitForSelector('#haStatus [data-ha]');
    for(const [width,height] of [[1440,1050],[768,900],[320,640],[390,844]]){
      await p.setViewportSize({width,height});
      await p.evaluate(()=>window.scrollTo(0,0));
      assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);
      if(process.argv.includes('--screenshots')&&[1440,390].includes(width))
        await p.screenshot({path:join(root,'docs/images/availability'+(width===390?'-mobile':'')+'.png')});
    }
    await press('#haStatus [data-ha]');
    await p.fill('#fields input[name=confirm]',target);
    const [ack]=await Promise.all([p.waitForResponse(r=>r.url().endsWith('/api/ha/handoff')),press('#save')]);
    assert.equal(ack.status(),202);
    await p.waitForFunction(owner=>document.querySelector('#haStatus .haStats strong')?.textContent===owner,target,{timeout:30000});
    assert.deepEqual(errors,[]);
  }else await api('ha/handoff',request);
  const switched=await wait(async()=>{const s=await state();return s?.ha?.owner===target&&s;},'requested takeover');
  assert.equal(switched.ha.history[0].actor,'admin');
  assert.equal(switched.ha.history[0].requested,target);
  await assert.rejects(api('ha/handoff',request),/409/);
  assert.equal(find(switched).attempts,1);
  await wait(async()=>{const v=await view();return v.checked>new Date(switched.ha.activated).getTime()&&v.goals.length===1&&v.goals[0].id===goal;},'on-call scan after handoff');
  console.log('PASS planned handoff, stale confirmation rejected and timeline persisted');
  assert.deepEqual(await issueRule(),rule);
  const retained=await activity();
  assert.equal(retained.length,1);
  assert.equal(retained[0].run,triggered.run);
  const studio=await api('studio/list',{refresh:true});
  assert.equal(studio.runs.length,1);
  assert.equal(studio.inbox.length,1);
  assert.equal(studio.inbox[0].run,triggered.run);
  assert.equal(studio.inbox[0].seen,1);
  assert.deepEqual(await api('messages/remind',personal,'qa-personal'),personalReceipt);
  assert.equal((await pendingReminders()).count,1);
  assert.equal((await api('messages/list',{type:'studio',tab:'unread'})).count,0);
  const performance=await finished();
  assert.equal(performance.jobs,1);
  assert.equal(performance.success,1);
  assert.equal(performance.attempts,1);
  assert.deepEqual(await publishApp(),published);
  assert.deepEqual((await api('marketplace/list',{})).items.map(x=>x.id),[published.id]);
  console.log('PASS internal catalog and idempotent publication survive leader takeover');
  console.log('PASS analytics retains a single execution and delivery across failover and handoff');
  console.log('PASS message receipt, personal reminder and read state persisted across takeover');
  console.log('PASS one persisted automation event, workflow and inbox entry across both failovers and handoff');
}catch(e){
  if(created){
    try{console.error(dc('logs','--tail','5','alpha','bravo').slice(-900));}catch{}
    try{
      if(launched()){
        const r=spawnSync('docker',['logs','--tail','8',worker],{encoding:'utf8',env});
        console.error((r.stdout+r.stderr).replace(/[a-zA-Z0-9_-]{28,}/g,'[redacted]').slice(-820));
      }
    }catch{}
  }
  console.error(e.status?String(e.stderr||'').slice(-550):e.message);
  process.exitCode=1;
}finally{
  await browser?.close();
  if(created){
    if(launched())run('docker','rm','-f',worker);
    dc('down','--volumes','--remove-orphans');
  }
  rmSync(dir,{recursive:true,force:true,maxRetries:4});
}
