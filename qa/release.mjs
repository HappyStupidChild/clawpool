// Smoke-test all distribution archives on loopback with isolated homes and a fake CLI.
import {spawn,execFileSync} from 'node:child_process';
import {verifyWorkerBundle,workerBundleName} from '../lib/worker-release.mjs';
import {trialPrompt,releaseVersion} from '../lib/protocol.mjs';
import {envExamples,verifyExample} from '../ops/env-examples.mjs';
import {createHash,randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {createServer} from 'node:net';
import {createServer as httpServer} from 'node:http';
import {readFileSync,writeFileSync,mkdtempSync,mkdirSync,rmSync,statSync,lstatSync,readdirSync} from 'node:fs';
import {join,dirname,delimiter} from 'node:path';
import {parseEnv} from 'node:util';
import {runInNewContext} from 'node:vm';
import {setTimeout as sleep} from 'node:timers/promises';
import assert from 'node:assert/strict';

const base=join(import.meta.dirname,'..');
const tmp=join(base,'.local/tmp');
mkdirSync(tmp,{recursive:true,mode:0o700});
const root=mkdtempSync(join(tmp,'release-'));
const worker=join(root,'ClawPool-Worker'), control=join(root,'ClawPool-Controller');
const apps=join(root,'ClawPool-Apps');
const children=[];
let receiver;
const run=(cwd,script,args=[],input)=>execFileSync(process.execPath,[script,...args],{cwd,env,input,encoding:'utf8',timeout:12000});
const env={CLAWPOOL_WORKER_RELEASE_OFFLINE:'1',HOME:root,TMPDIR:root,XDG_CACHE_HOME:root,PATH:[root,dirname(process.execPath),'/usr/bin','/bin'].join(delimiter)};
function verifyContents(archive,name){
  const prefix='ClawPool-'+name+'/';
  const entries=execFileSync('unzip',['-Z1',archive],{env,encoding:'utf8'}).trimEnd().split('\n');
  assert.ok(entries.length);
  const templates=name==='Controller'?envExamples:name==='Worker'?['ops/worker.env.example']:[];
  for(const file of templates){
    assert.equal(entries.filter(path=>path===prefix+file).length,1,'missing or duplicate '+file);
    verifyExample(file,execFileSync('unzip',['-p',archive,prefix+file],{env,encoding:'utf8'}));
  }
  for(const path of entries){
    assert.ok(path.startsWith(prefix) && !path.split('/').includes('..'),'unexpected archive path');
    if(templates.includes(path.slice(prefix.length)))continue;
    if(path.startsWith(prefix+'upstream/src/'))assert(path.endsWith('/'),'unexpected third-party source');
    assert.doesNotMatch(path,/\/ntfy\.json(?:\.|$)/);
    assert.doesNotMatch(path,/(^|\/)(?:\.git|\.local|\.env|\.DS_Store|node_modules|data|dist)(?:\/|$)|\.(?:key|crt|db|sqlite3?|pem|log|env|cps)(?:[.-].*)?$/i);
  }
  if(name==='Worker')for(const file of ['lib/worker-installer.mjs','lib/worker-release.mjs','lib/worker-catalog.mjs','ops/worker-bootstrap.mjs','ops/worker-permission.mjs','docs/worker-updates.md','lib/protocol.mjs','lib/startup.mjs','ops/worker-service.mjs','ops/login-agent.mjs','ops/worker-panel.mjs','ops/worker-preflight.mjs','lib/worker-network.mjs','lib/worker-share.mjs','lib/dispatch-settings.mjs','ops/worker-ui/index.html','ops/worker-ui/app.js','ops/worker-ui/style.css','lib/outbox.mjs','lib/return-queue.mjs','ops/onboard.mjs','ops/enroll.mjs','docs/delivery.md']){
    assert.ok(entries.includes(prefix+file),'missing '+file);
  }
}
// Check the extracted archives individually. A relative guide link that works
// in the repository can still be broken in the smaller Worker or Apps ZIP.
function verifyGuides(directory){
  const files=new Set(readdirSync(directory,{recursive:true}));
  for(const file of files){
    if(!file.endsWith('.md'))continue;
    const markdown=readFileSync(join(directory,file),'utf8');
    for(const [,raw] of markdown.matchAll(/(?:\]\(|(?:src|srcset|href)=")([^)"\s]+)/g)){
      const path=raw.split('#')[0];
      if(!path||path.includes(':'))continue;
      const target=join(dirname(file),path).replace(/\/$/,'');
      assert.ok(files.has(target),file+' missing link target in this distribution: '+path);
    }
  }
}
function verifyOutbox(){
  const dir=join(worker,'data/worker-results');
  const directory=lstatSync(dir);
  assert.ok(directory.isDirectory());
  assert.equal(directory.uid,process.getuid());
  assert.equal(directory.mode&0o777,0o700);
  const key=join(worker,'ops/worker-results.key'),database=join(dir,'outbox.sqlite');
  for(const path of [key,database]){
    const info=lstatSync(path);
    assert.ok(info.isFile());
    assert.equal(info.uid,process.getuid());
    assert.equal(info.nlink,1);
    assert.equal(info.mode&0o777,0o600);
    if(path===key)assert.equal(info.size,32);
    else assert.ok(info.size>=512);
  }
  const bytes=readFileSync(database);
  for(const text of ['archived worker main','archived worker editor','incomplete fixture'])
    assert.ok(!bytes.includes(text),'plaintext fixture in Worker outbox');
}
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
async function checkRelease(){
  const sums=readFileSync(join(base,'dist/SHA256SUMS'),'utf8').trim().split('\n');
  if(sums.length===5){
    const path=join(base,'dist','ClawPool-Worker-Bootstrap.zip');
    verifyContents(path,'Worker');
    for(const name of [workerBundleName,'ClawPool-Worker-Bootstrap.zip']){
      const digest=createHash('sha256').update(readFileSync(join(base,'dist',name))).digest('hex');
      assert(sums.includes(digest+'  '+name));
    }
    const bytes=readFileSync(join(base,'dist',workerBundleName));
    assert.deepEqual(bytes,execFileSync('unzip',['-p',path,'ClawPool-Worker/'+workerBundleName],{env,maxBuffer:2100000}));
    const bundle=JSON.parse(bytes);
    assert.equal(bundle.version,releaseVersion);
    assert.deepEqual(verifyWorkerBundle(bundle),readFileSync(join(base,'dist/ClawPool-Worker.zip')));
    console.log('PASS signed publisher artifact and offline bootstrap ZIP');
  }else assert.equal(sums.length,3);
  for(const name of ['Controller','Worker','Apps']){
    const archive=join(base,'dist','ClawPool-'+name+'.zip');
    const digest=createHash('sha256').update(readFileSync(archive)).digest('hex');
    assert.ok(sums.includes(digest+'  ClawPool-'+name+'.zip'));
    execFileSync('unzip',['-tq',archive],{env});
    verifyContents(archive,name);
    execFileSync('unzip',['-q',archive,'-d',root],{env});
  }
  const {verifyIngressTemplate}=await import('../ops/verify-ingress.mjs');
  verifyIngressTemplate(path=>readFileSync(join(control,path)));
  for(const directory of [control,worker,apps]){
    verifyGuides(directory);
    for(const file of ['LICENSE','NOTICE'])assert.deepEqual(readFileSync(join(directory,file)),readFileSync(join(base,file)));
  }
  assert.deepEqual(readFileSync(join(control,'THIRD_PARTY_NOTICES.md')),readFileSync(join(base,'THIRD_PARTY_NOTICES.md')));
  assert.deepEqual(readdirSync(apps).sort(),['LICENSE','NOTICE','docs','integrations','lib']);
  assert.deepEqual(readdirSync(join(apps,'lib')),['mcp.mjs','protocol.mjs']);
  for(const f of ['配置手机提醒.command','配置远程入口.command','启动局域网控制台.command','启动演示.command']){
    assert.ok(statSync(join(control,f)).mode&0o100);
    execFileSync('zsh',['-n',join(control,f)],{env});
  }
  // The system unzip can replace non-ASCII names in -Z1 output. Verify the extracted scripts.
  for(const f of ['接入或启动执行机.command','配置执行机.command','管理自启.command','执行机控制台.command','启用远程升级.command']){
    assert.ok(statSync(join(worker,f)).mode&0o100);
    execFileSync('zsh',['-n',join(worker,f)],{env});
  }
  if(process.argv.includes('--archives-only')){
    console.log('PASS static checks for all three archives, checksums, guide links and installation scripts');
    return;
  }
  run(control,'ops/lan.mjs',['192.168.1.50']);
  const offline=JSON.parse(run(control,'ops/lan-status.mjs',['--json']));
  assert.equal(offline.status,'ok');
  assert.deepEqual(offline.entries,[{kind:'WORKER',port:9443,url:'https://192.168.1.50:9443'}]);
  assert.ok(Object.values(offline.checks).every(v=>v===true));
  const probe=createServer();
  probe.listen(0,'127.0.0.1');await once(probe,'listening');
  env.PORT=String(probe.address().port);
  await new Promise(r=>probe.close(r));
  const url='http://127.0.0.1:'+env.PORT;
  run(control,'ops/init.mjs',[url]);
  const {ADMIN_TOKEN}=parseEnv(readFileSync(join(control,'ops/server.env'),'utf8'));
  const api=async (path,body,key,credential=ADMIN_TOKEN)=>{
    const res=await fetch(url+'/api/'+path,{method:body?'POST':'GET',headers:{authorization:'Bearer '+credential,'content-type':'application/json',...(key?{'idempotency-key':key}:{})},body:body?JSON.stringify(body):undefined});
    assert.ok(res.ok,path+' '+res.status);
    return res.json();
  };
  const verifyDelivery=async()=>{
    const state=await api('state');
    const node=state.nodes.find(n=>n.id==='verified');
    assert.equal(state.controllerVersion,releaseVersion);
    assert.equal(node.workerVersion,releaseVersion);
    assert.ok(node.machine.agents.length>0);
    for(const a of node.machine.agents){
      assert.ok(['ready','busy','unavailable'].includes(a.dispatch.availability));
      assert.ok(a.dispatch.freeSlots>=0&&a.dispatch.freeSlots<=node.freeSlots);
      assert.ok(a.dispatch.reason);
    }
    assert.deepEqual(node.delivery,{pending:0,oldestAt:null,expired:0,blocked:false,fault:false});
    assert.ok(!Object.hasOwn(node.machine,'delivery'));
    assert.deepEqual(state.attention.late,{total:0,latestAt:null});
    const page=await api('jobs/late');
    assert.ok(Number.isSafeInteger(page.now));
    assert.deepEqual(page,{now:page.now,items:[],nextBefore:null});
    verifyOutbox();
  };
  const verifyRun=async(jobId,agent)=>{
    const history=await api('jobs/'+jobId+'/attempts');
    assert.equal(history.id,jobId);
    assert.equal(history.status,'succeeded');
    assert.equal(history.missing,0);
    assert.equal(history.attempts,1);
    assert.equal(history.nextBefore,null);
    const {startedAt,endedAt}=history.runs[0];
    assert.ok(Number.isSafeInteger(startedAt)&&Number.isSafeInteger(endedAt)&&endedAt>=startedAt);
    assert.deepEqual(history.runs,[{attempt:1,node:'verified',agent,startedAt,endedAt,
      outcome:'succeeded',requeued:false,tokens:8}]);
  };
  writeFileSync(join(root,'openclaw'),`#!/usr/bin/env node
import {readFileSync} from 'node:fs';
const first=process.argv[2];
if(first==='agent'&&process.argv[3]==='--help'){
  console.log('agent --message-file FILE --session-key KEY --timeout N --json');
  process.exit(0);
}
const index=process.argv.indexOf('--agent');
const target=index>=0?process.argv[index+1]:'';
const output={'--version':'OpenClaw 2026.12.14',health:{ok:true},agents:[{id:'main',model:'fixture/ok',isDefault:true},{id:'editor',model:'fixture/edit',isDefault:false}],
 models:{defaultModel:'fixture/ok'},skills:{agentId:target,skills:target==='editor'?[{name:'copy.edit',blockedByAgentFilter:false,modelVisible:true,eligible:true}]:[]},
 agent:{status:'ok',result:{payloads:[{text:'archived worker '+target}],
   meta:{agentMeta:{provider:'fixture',model:'ok',usage:{input:5,output:3,total:8}}}}}};
if(!Object.hasOwn(output,first)) process.exit(2);
const input=first==='agent'?readFileSync(0,'utf8').trim():'';
if(input===${JSON.stringify(trialPrompt)})output.agent.result.payloads=[{text:' CLAWPOOL_OK '}];
if(input==='incomplete fixture'){
  process.stdout.write('{"status":"ok","result":');
  process.exit(0);
}
console.log(JSON.stringify(output[first]));
`,{mode:0o700});
  // Catch fixture startup errors before polling the worker for a completion.
  const probeCli=input=>execFileSync(join(root,'openclaw'),['agent','--agent','main'],{env,cwd:worker,
    input,encoding:'utf8',timeout:5000});
  assert.equal(JSON.parse(probeCli('fixture')).result.payloads[0].text,'archived worker main');
  assert.equal(probeCli('incomplete fixture'),'{"status":"ok","result":');
  // A loopback-only ntfy fixture verifies the stock packaged server. It has
  // no access to a real notification channel, account or mobile device.
  const approvalMessages=[],approvalTopic='approval-'+randomUUID();
  const notifications=[],publishToken='tk_'+randomUUID().replaceAll('-','').slice(0,29);
  const noticeTopic='test-'+randomUUID(),noticePath='follows/notifications';
  receiver=httpServer(async(req,res)=>{
    const chunks=[];
    for await(const chunk of req)chunks.push(chunk);
    const body=JSON.parse(Buffer.concat(chunks).toString());
    (body.topic===approvalTopic?approvalMessages:notifications).push({method:req.method,path:req.url,authorized:req.headers.authorization==='Bearer '+publishToken,body});
    res.writeHead(200,{'Content-Type':'application/json'});
    res.end(JSON.stringify({...body,event:'message',id:'testReceipt',time:Math.round(Date.now()/1000)}));
  });
  receiver.listen(0,'127.0.0.1');
  await once(receiver,'listening');
  assert.match(run(control,'ops/ntfy.mjs',['--check']),/未配置/);
  writeFileSync(join(control,'ops/ntfy.json'),JSON.stringify({
    url:'http://127.0.0.1:'+receiver.address().port,token:publishToken,bindings:[{user:'author',topic:noticeTopic},{user:'approver',topic:approvalTopic}]
  }),{mode:0o600});
  const checkChannel=run(control,'ops/ntfy.mjs',['--check']);
  assert.match(checkChannel,/2 个账号/);
  assert.ok(!checkChannel.includes(publishToken)&&!checkChannel.includes(noticeTopic)&&!checkChannel.includes(approvalTopic));
  assert.equal(notifications.length,0);
  start(control,'ops/server.env','server.mjs');
  await waitFor(()=>fetch(url+'/healthz').then(r=>r.ok,()=>false));
  for(const path of ['enrollment-inbox.js','enrollment-inbox.css','outage-history.js','approval-notices.js','approval-notices.css','target-picker.js','target-picker.css','target-guides.js','target-guides.css','trial-coverage.js','trial-coverage.css','node-list.js','node-list.css','node-filter.js','sent.js','sent.css','follows.js','follows.css','notices.js','notices.css','roster.js','roster.css','drafts.js','drafts.css','certificates.js','certificates.css','qrcode.js','passage.js','passage.css','library.js','library.css','reuse.js','reuse.css','knowledge-budget.js','knowledge-budget.css','results.js','results.css','result-text.js','result-text.css','audit.js','audit.css','duty.js','duty.css','dispatch.js','dispatch.css','blueprints.js','blueprints.css',
    'attempts.js','attempts.css','impact.js','impact.css','late.js','late.css','readiness.js','readiness.css','schedules.js','schedules.css','onboard.js','onboard.css','account.js','account.css','members.js','members.css','employee.js','employee.css','enroll-history.js','enroll-history.css','pricing.js','pricing.css','ledger.js','ledger.css','budgets.js','budgets.css','preflight.js','preflight.css','maintenance.js','maintenance.css','app-grants.js','app-grants.css','quick.js','quick-items.js','quick.css','coverage.js','coverage.css','connections.js','connections.css','executions.js','executions.css','progress.js','progress.css','receipts.js','receipts.css','queue.js','queue.css','operations.js','operations.css','app-orders.js','app-orders.css','operation-batches.js','operation-batches.css','flows.js','flows.css','directory.js','directory.css','approvals.js','approvals.css']){
    const asset=await fetch(url+'/'+path);
    assert.equal(asset.status,200);
    assert.ok((await asset.text()).length);
  }
  const expected={agents:['main','editor'],tags:[],slots:2};
  const order={ids:['verified'],expected};
  const enrollment=await api('invitations/preview',order);
  assert.deepEqual(enrollment.items,[{id:'verified',state:'new'}]);
  const {batchId,invitations:[ticket]}=await api('invitations',{...order,revision:enrollment.revision,replace:false,confirm:true});
  const setup=JSON.stringify({format:'clawpool-worker-v1',id:'verified',url,...expected,internal:false})+'\nyes\n';
  const historyUrl='invitations/batches/'+batchId;
  const v2=JSON.stringify({format:'clawpool-worker-v2',id:'verified',url,internal:false})+'\nyes\n';
  assert.match(run(worker,'ops/onboard.mjs',['--check'],v2),/预检通过/);
  assert.match(run(worker,'ops/onboard.mjs',['--check'],setup),/预检通过/);
  assert.equal((await api(historyUrl)).counts.waiting,1);
  assert.equal(run(worker,'ops/onboard.mjs',[],setup+ticket.code+'\n').trim(),'verified');
  assert.equal((await api(historyUrl)).counts.claimed,1);
  // A registered device can fail its first heartbeat. Its accepted inventory
  // must stay empty while the administration snapshot explains the rejection.
  const {WORKER_TOKEN}=parseEnv(readFileSync(join(worker,'ops/verified.env'),'utf8'));
  const invalidBeat=await fetch(url+'/api/worker/heartbeat',{method:'POST',headers:{
    'Content-Type':'application/json',Authorization:'Bearer '+WORKER_TOKEN},
    body:JSON.stringify({id:'verified',instance:'fixture',machine:{},workerVersion:releaseVersion})});
  assert.equal(invalidBeat.status,400);
  assert.equal(invalidBeat.headers.get('x-clawpool-heartbeat'),'invalid_report');
  await invalidBeat.text();
  const firstContact=await api('state');
  assert.equal(firstContact.nodes.length,0);
  assert.deepEqual(firstContact.workerConnections.map(d=>[d.id,d.code,d.version]),[['verified','invalid_report',releaseVersion]]);
  start(worker,'ops/verified.env','worker.mjs');
  await waitFor(async()=>(await api('state')).nodes.some(n=>n.id==='verified' && n.online && n.delivery));
  await verifyDelivery();
  await waitFor(async()=>(await api(historyUrl)).counts.ready===1);
  assert.deepEqual((await api(historyUrl)).expected,expected);
  {
    const check=await api('readiness?sourceBatch='+batchId+'&nodes=verified&trialDetails=1');
    assert.equal(check.sourceBatch,batchId);
    assert.deepEqual(check.nodes.map(n=>n.id),['verified']);
    assert.deepEqual(check.nodes[0].coverage.map(m=>m.id).sort(),['editor','main']);
    assert.deepEqual((await api('state')).enrollments,[]);
    console.log('PASS archived enrollment batch scopes two-agent coverage to one ready Worker');
  }
  {
    const home=await (await fetch(url+'/')).text();
    for(const name of ['node-list.js','target-picker.js','target-picker.css','target-guides.js','target-guides.css','node-list.css','node-filter.js','sent.js','sent.css','follows.js','follows.css','roster.js','roster.css'])assert.ok(home.includes('/'+name+'"'));
    const model=runInNewContext(readFileSync(join(control,'web/node-filter.js'),'utf8')+'\nnodeFilter');
    const {nodes,controllerVersion}=await api('state');
    const matches=model.query(nodes,{worker:releaseVersion,agent:'editor',signal:'free'},controllerVersion);
    assert.deepEqual(matches.map(n=>n.id),['verified']);
    assert.equal(model.free(matches[0]),2);
    assert.equal(model.query(nodes,{signal:'different'},controllerVersion).length,0);
    console.log('PASS archived node list, effective worker version, authorized editor and capacity');
  }
  const template=await api('templates',{name:'Weekly',prompt:'fixture'});
  const {prompt}=await api('templates/'+template.id);
  assert.equal(prompt,'fixture');
  assert.deepEqual((await api('schedules')).items,[]);
  const future=new Date(Date.now()+3_600_000);
  const schedule={name:'Weekly',prompt,agent:'main',pin:'verified',zone:'UTC',time:future.toISOString().slice(11,16),
    days:[future.getUTCDay()||7],limit:3};
  const {slots}=await api('schedules/preview',schedule);
  assert.equal(slots.length,3);
  const confirmed={...schedule,confirm:true,expectedNextAt:slots[0]};
  const active=await api('schedules',confirmed,'archive-plan');
  assert.equal((await api('schedules',confirmed,'archive-plan')).duplicate,true);
  assert.equal((await api('schedules/receipt',null,'archive-plan')).id,active.id);
  const planPath='schedules/'+active.id;
  const paused=await api(planPath+'/pause',{revision:active.revision});
  assert.equal(paused.status,'paused');
  const archived=await api(planPath+'/archive',{revision:paused.revision});
  assert.equal(archived.status,'archived');
  assert.equal((await api(planPath)).used,0);
  const prices=await api('pricing');
  const price=await api('pricing',{model:'fixture/ok',action:'set',revision:prices.revision,rate:{input:1,output:5},confirm:true});
  assert.equal(price.origin,'override');
  const {id}=await api('jobs',{agent:'main',pin:'verified',prompt,title:'华东周报'},'archive-one');
  assert.equal((await api('jobs/receipt',null,'archive-one')).id,id);
  const sentPage=await api('jobs/sent',{q:'华东周报'});
  assert.deepEqual(sentPage.items.map(j=>[j.id,j.title]),[[id,'华东周报']]);
  assert.ok(!JSON.stringify(sentPage).includes(prompt));
  assert.ok(!Object.hasOwn(await api('jobs/'+id),'title'));
  await assert.rejects(api('jobs',{agent:'main',pin:'verified',prompt,title:'另一份周报'},'archive-one'),/jobs 409/);
  assert.equal((await api('jobs',{agent:'main',pin:'verified',prompt,title:'华东周报'},'archive-one')).duplicate,true);
  assert.deepEqual((await api('jobs?q=FIXTURE')).jobs.map(j=>j.id),[id]);
  await api('templates/'+template.id+'/delete',{});
  assert.deepEqual(await api('templates'),[]);
  await waitFor(async()=>(await api('jobs/'+id)).status==='succeeded');
  assert.equal((await api('jobs/'+id)).output,'archived worker main');
  await verifyRun(id,'main');
  const original=await api('jobs/'+id+'/draft');
  assert.equal(original.prompt,prompt);
  assert.equal(original.pin,'verified');
  assert.equal(original.missing,0);
  const month=new Date((await api('jobs/'+id)).updatedAt).toISOString().slice(0,7);
  const filter='?month='+month+'&zone=UTC&group=model&agent=main';
  const ledger=await api('ledger'+filter);
  assert.equal(ledger.items[0].key,'fixture/ok');
  assert.equal(ledger.summary.priced,1);
  assert.equal(ledger.summary.costUsd,20/1_000_000);
  const budgetMonth=(await api('budgets')).month;
  const budget={action:'set',month:budgetMonth,department:'archive-check',limitUsd:1,limitTokens:null,
    warningPct:75,revision:0,confirm:true};
  assert.equal((await api('budgets',budget)).revision,1);
  assert.equal((await api('budgets?month='+budgetMonth)).summary.configured,1);
  assert.equal((await api('budgets/history?department=archive-check&month='+budgetMonth)).items[0].warningPct,75);
  const reset=await api('pricing',{model:'fixture/ok',action:'reset',revision:price.revision,confirm:true});
  assert.equal(reset.origin,'unknown');
  const exported=await api('ledger/export'+filter,{format:'json'});
  assert.deepEqual(JSON.parse(exported.content).summary,ledger.summary);
  const csv=await api('ledger/export'+filter,{format:'csv'});
  assert.match(csv.content,/fixture\/ok/);
  for(const paused of [true,false]){
    const selected={ids:['verified']};
    const inspect=()=>api('nodes/maintenance/preview',selected);
    const {confirmation}=await inspect();
    const change=paused?await api('nodes/maintenance/confirm-pause',{...selected,confirmation,confirm:true}):
      await api('nodes/intake',{...selected,paused});
    assert.deepEqual(change,{changed:1,unchanged:0});
    if(paused){
      const held=await api('jobs',{agent:'main',pin:'verified',prompt:'paused fixture'});
      await waitFor(async()=>(await inspect()).summary.drained===1);
      const observed=await inspect();
      assert.equal(observed.nodes[0].workerRunning,0);
      assert.equal(observed.nodes[0].pending,0);
      assert.equal(observed.confirmation,null);
      assert.equal(observed.impact.summary.pinned,1);
      assert.equal(observed.impact.items[0].id,held.id);
      const affected=await api('nodes/impact');
      assert.deepEqual(affected.items.map(n=>[n.id,n.counts.queued]),[['verified',1]]);
      assert.ok(affected.items[0].reasons.includes('paused'));
      const pinned=await api('nodes/verified/impact?group=queued');
      assert.deepEqual(pinned.jobs.map(j=>j.id),[held.id]);
      assert.equal((await api('jobs/'+held.id+'/attempts')).attempts,0);
      await api('jobs/'+held.id+'/cancel',{expectedAttempt:0});
    }
  }
  for (const a of ['main','editor']) await api('nodes/verified/agents/'+a,{limit:1,paused:false,roles:['office']});
  const plan=await api('blueprints',{name:'Editorial team',roles:['office','draft'],limit:1,skills:['copy.edit']});
  const path='blueprints/'+plan.id;
  const {targets}=await api(path);
  assert.ok(targets.find(t=>t.agent==='main').blocked.length);
  const {node,agent,version}=targets.find(t=>t.agent==='editor');
  const update=await api(path+'/apply',{targets:[{node,agent,version}]});
  assert.equal((await api('state')).blueprintSummary.assigned,1);
  const routePath='dispatch/preview';
  const beforeRoute=await api(routePath,{agent:'draft',byRole:true,skill:'copy.edit',pin:'verified'});
  assert.equal(beforeRoute.summary.ready,1);
  assert.equal(beforeRoute.options[0].candidate,'editor');
  const directory='agents/directory';
  const editors=await api(directory,{role:'draft',skill:'copy.edit',node:'verified'});
  assert.deepEqual(editors.items.map(a=>a.agent),[beforeRoute.options[0].candidate]);
  assert.equal(editors.summary.freeSlots,beforeRoute.summary.freeSlots);
  const office=await api(directory,{view:'roles',role:'office'});
  assert.deepEqual(office.items.map(r=>[r.agents,r.nodes,r.coverage]),[[2,1,'single']]);
  const routed=await api('jobs',{agent:'draft',byRole:true,skill:'copy.edit',pin:'verified',prompt:'role test'});
  await waitFor(async()=>(await api('jobs/'+routed.id)).status==='succeeded');
  const job=await api('jobs/'+routed.id);
  assert.equal(job.agent,'draft');
  assert.equal(job.assignedAgent,'editor');
  assert.equal(job.output,'archived worker editor');
  await verifyRun(routed.id,'editor');
  assert.deepEqual(await api(path+'/undo',{changeId:update.changeId}),{changed:1});
  assert.equal((await api('state')).blueprintSummary.assigned,0);
  const draft=await api(routePath,{agent:'office',byRole:true,skill:'copy.edit',nodes:['verified']});
  assert.equal(draft.scope.kind,'draft');
  assert.equal(draft.options[0].candidate,'editor');
  const {token}=await api('apps',{id:'demo',name:'测试',days:3,maxActive:1,capabilities:[{
    id:'brief',agent:'office',byRole:true,skill:'copy.edit',nodes:['verified'],description:'summary',approval:true
  }]});
  assert.ok(token);
  const cli=(args,input)=>JSON.parse(execFileSync(process.execPath,['integrations/agent-cli.mjs',...args],{
    cwd:apps,env:{...env,CLAWPOOL_URL:url,CLAWPOOL_APP_TOKEN:token},input,encoding:'utf8',timeout:22000
  }));
  const published=await api(routePath,{appId:'demo',capability:'brief'});
  assert.equal(published.scope.limits.today,0);
  assert.equal(published.scope.approval,true);
  assert.deepEqual(published.query,draft.query);
  const coveragePath='dispatch/coverage';
  const beforeSubmit=await api(coveragePath,{kind:'application',owner:'demo',exclude:['verified']});
  assert.deepEqual(beforeSubmit.items.map(r=>[r.capability,r.limits.today,r.current.only,r.current.freeSlots,
    r.after.eligible,r.approval,r.lost]),[['brief',0,'verified',published.summary.freeSlots,0,true,true]]);
  assert.equal(beforeSubmit.counts.lost,1);
  assert.ok(!JSON.stringify(beforeSubmit).includes(token));
  const binding=async()=>(await api('state')).apps.find(a=>a.id==='demo').catalogReadAt;
  const {capabilities,quota}=cli(['capabilities']);
  assert.equal(await binding(),null);
  const appScope=['--app-id','demo'];
  assert.equal(cli(['capabilities',...appScope]).appId,'demo');
  assert.ok(Number.isSafeInteger(await binding()));
  assert.throws(()=>cli(['capabilities','--app-id','DEMO']),e=>e.status===1);
  assert.equal(cli(['capacity',...appScope,'--capability','brief']).appId,'demo');
  const capacity=()=>cli(['capacity','--capability','brief']);
  assert.deepEqual(quota.blockers,[]);
  assert.equal(quota.activeRemaining,1);
  assert.equal(capacity().ready,true);
  assert.equal(capabilities[0].id,'brief');
  const submit=()=>cli(['submit',...appScope,'--capability','brief','--request-id','demo-001'],'operator approved fixture');
  const {token:approver}=await api('users',{id:'approver',role:'admin'});
  const alertSettings=body=>api('approval-notifications',body,undefined,approver);
  const initialAlerts=await alertSettings();
  assert.deepEqual([initialAlerts.available,initialAlerts.apps,initialAlerts.operations],[true,false,false]);
  assert.equal((await alertSettings({action:'set',apps:true,operations:false,revision:initialAlerts.revision})).apps,true);
  assert.equal(approvalMessages.length,0);
  const pending=submit();
  assert.equal(pending.status,'pending');
  const occupied=capacity();
  assert.deepEqual([occupied.ready,occupied.availability,occupied.activeRemaining,occupied.blockers],[false,'ready',0,['active']]);
  console.log('PASS archived application capacity, ready equipment, pending approval blocks new requests');
  const recoverReceipt=async status=>{
    const requestIds=['absent','demo-001'];
    const report=cli(['receipts','--request-id','absent','--request-id','demo-001']);
    assert.deepEqual(report,await api('apps/demo/receipts',{requestIds}));
    assert.deepEqual(report.items,[{requestId:'absent',found:false},
      {requestId:'demo-001',found:true,id:pending.id,capability:'brief',status,needsReview:false,
        createdAt:pending.createdAt,updatedAt:report.items[1].updatedAt}]);
    assert.ok(report.items[1].updatedAt>=pending.createdAt);
    const lookup=await api('jobs/lookup',{mode:'request',q:'demo-001'});
    assert.deepEqual(lookup.items.map(j=>[j.id,j.appId,j.capability,j.status]),[[pending.id,'demo','brief',status]]);
    assert.doesNotMatch(JSON.stringify(lookup),/demo-001|operator approved|prompt|output|verified/);
    const exact=await api('jobs?appId=demo&appRequestId=demo-001');
    assert.deepEqual(exact.jobs.map(j=>j.id),[pending.id]);
  };
  await recoverReceipt('pending');
  assert.equal(submit().id,pending.id);
  await waitFor(async()=>(await alertSettings()).last?.status==='accepted');
  assert.equal(approvalMessages.length,1);
  const notification=approvalMessages[0];
  assert.deepEqual([notification.method,notification.path,notification.authorized],['POST','/',true]);
  assert.deepEqual(Object.keys(notification.body).sort(),['message','title','topic']);
  assert.equal(notification.body.title,'ClawPool');
  assert.match(notification.body.message,/应用请求待审批/);
  for(const value of [token,approver,pending.id,'demo-001','operator approved fixture','verified','office','brief'])
    assert.ok(!notification.body.message.includes(value));
  console.log('PASS archived external CLI request, one alert for original and duplicate, awaiting a human decision');
  const expirySettings=body=>api('expiry-notifications',body,undefined,approver);
  const outageSettings=body=>api('outage-notifications',body,undefined,approver);
  const readyForOutages=await outageSettings();
  assert.deepEqual([readyForOutages.enabled,readyForOutages.available,readyForOutages.last],[false,true,null]);
  const watching=await outageSettings({action:'set',revision:readyForOutages.revision,enabled:true});
  assert.equal(watching.enabled,true);
  assert.deepEqual((await api('state')).workerOutages,[]);
  const history=await api('nodes/verified/outages');
  assert.deepEqual([history.id,history.total,history.nextBefore,history.events],['verified',0,null,[]]);
  await outageSettings({action:'set',enabled:false,revision:watching.revision});
  console.log('PASS archived outage watch, healthy Worker, exact node history and opt-out');
  const quiet=await expirySettings();
  assert.deepEqual([quiet.available,quiet.enabled,quiet.last],[true,false,null]);
  assert.equal((await expirySettings({action:'set',enabled:true,revision:quiet.revision})).enabled,true);
  await waitFor(async()=>(await expirySettings()).last?.status==='accepted');
  assert.equal(approvalMessages.length,2);
  const expiryAlert=approvalMessages[1];
  assert.deepEqual([expiryAlert.method,expiryAlert.path,expiryAlert.authorized],['POST','/',true]);
  assert.deepEqual(Object.keys(expiryAlert.body).sort(),['message','title','topic']);
  assert.equal(expiryAlert.body.title,'ClawPool');
  assert.match(expiryAlert.body.message,/到期巡检/);
  for(const value of [token,approver,pending.id,'demo','测试','verified','office','brief'])
    assert.ok(!expiryAlert.body.message.includes(value));
  const latest=await expirySettings();
  assert.equal((await expirySettings({action:'set',enabled:false,revision:latest.revision})).enabled,false);
  assert.equal((await alertSettings()).apps,true);
  console.log('PASS archived expiration consent, redacted notification, opt-out independent from approvals');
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
  const approvals='apps/approvals?appId=demo&requestId=demo-001';
  const target='apps/demo/jobs/'+pending.id+'/';
  const inbox=await api(approvals);
  assert.equal(inbox.total,1);
  assert.equal(inbox.items[0].id,pending.id);
  assert.equal(inbox.items[0].prompt,undefined);
  const openOrders=await api('apps/orders',{appId:'demo',requestId:'demo-001',filter:'pending'});
  assert.deepEqual(openOrders.items.map(j=>[j.id,j.decision]),[[pending.id,null]]);
  const detail=await api(target+'review');
  assert.equal(detail.prompt,'operator approved fixture');
  assert.equal(detail.rule.id,'brief');
  const decisionId=randomUUID();
  const approved=await api(target+'approve',{decisionId});
  assert.equal(approved.decision.decisionId,decisionId);
  assert.equal(approved.decision.action,'approve');
  const done=cli(['wait','--id',pending.id,'--seconds','15']);
  assert.equal(done.status,'succeeded');
  assert.equal(done.output,'archived worker editor');
  const orders=await api('apps/orders',{mine:true,action:'approve',decisionId,filter:'done'});
  assert.equal(orders.total,1);
  const [archivedOrder]=orders.items;
  assert.deepEqual([archivedOrder.id,archivedOrder.appId,archivedOrder.requestId,archivedOrder.capability,archivedOrder.status,archivedOrder.outputWarning],
    [pending.id,'demo','demo-001','brief','succeeded','']);
  assert.deepEqual(archivedOrder.decision,approved.decision);
  assert.ok(!Object.hasOwn(archivedOrder,'prompt')&&!Object.hasOwn(archivedOrder,'output'));
  console.log('PASS archived external order from pending to approved and complete, matched by original request and decision');
  assert.equal(execFileSync(process.execPath,['integrations/agent-cli.mjs','result','--id',pending.id],{
    cwd:apps,env:{...env,CLAWPOOL_URL:url,CLAWPOOL_APP_TOKEN:token},encoding:'utf8',timeout:22000
  }),done.output);
  const personalStar='jobs/'+pending.id+'/star';
  const resultsQuery={q:pending.id,source:'app',starred:true};
  assert.deepEqual(await api(personalStar,{starred:true}),{id:pending.id,starred:true});
  const results=await api('jobs/results',resultsQuery);
  assert.equal(results.total,1);
  assert.equal(results.items[0].appId,'demo');
  assert.equal(results.items[0].assignedAgent,'editor');
  assert.equal(results.items[0].outputWarning,'');
  assert.equal(Object.hasOwn(results.items[0],'output'),false);
  assert.deepEqual(await api('jobs/'+pending.id+'/result'),{...results.items[0],output:done.output});
  await api(personalStar,{starred:false});
  assert.equal((await api('jobs/results',resultsQuery)).total,0);
  assert.equal(done.node,undefined);
  assert.equal(done.assignedAgent,undefined);
  await verifyRun(pending.id,'editor');
  assert.equal((await api(approvals)).total,0);
  const outcome=await api(target+'review');
  assert.equal(outcome.status,'succeeded');
  assert.equal(outcome.prompt,'');
  assert.deepEqual(outcome.decision,approved.decision);
  assert.equal(done.decision,undefined);
  const grantPath='apps/demo/grants/';
  const updateApp={revision:0,dailyLimit:25,maxActive:3,capabilities:[{
    id:'digest',agent:'editor',nodes:['verified'],description:'digest',approval:true
  }]};
  const grantReview=await api(grantPath+'preview',updateApp);
  assert.deepEqual(grantReview.changes.map(c=>c.kind).sort(),['add','remove']);
  const changeId=randomUUID();
  const applied=await api(grantPath+'apply',{...updateApp,confirmation:grantReview.confirmation,confirmId:'demo',confirm:true,changeId});
  assert.equal(applied.revision,1);
  assert.equal((await api(grantPath+'history?changeId='+changeId)).items[0].revision,1);
  assert.equal(await binding(),null);
  const refreshed=cli(['capabilities',...appScope]);
  assert.equal(refreshed.appId,'demo');
  assert.ok(Number.isSafeInteger(await binding()));
  console.log('PASS archived client checks exact app ID, grant change clears bound catalog evidence');
  assert.deepEqual(refreshed.capabilities.map(c=>c.id),['digest']);
  assert.equal(refreshed.limits.today,1);
  assert.equal(refreshed.limits.dailyLimit,25);
  assert.equal(refreshed.quota.dailyRemaining,24);
  assert.deepEqual(refreshed.quota.blockers,[]);
  const afterGrant=await api(coveragePath,{kind:'application',owner:'demo'});
  assert.deepEqual(afterGrant.items.map(r=>[r.capability,r.limits.dailyLimit,r.limits.today,r.current.only]),
    [['digest',25,1,'verified']]);
  await recoverReceipt('succeeded');
  const prior=submit();
  assert.ok(prior.duplicate && prior.id===pending.id && prior.status==='succeeded');
  const appMonth=new Date((await api('jobs/'+pending.id)).updatedAt).toISOString().slice(0,7);
  const appQuery='?zone=UTC&month='+appMonth+'&app=demo&group=capability';
  const appUsage=await api('ledger'+appQuery);
  assert.deepEqual(appUsage.items.map(r=>[r.key,r.succeeded]),[['demo/brief',1]]);
  const appEntries=await api('ledger/entries'+appQuery+'&capability=demo%2Fbrief');
  assert.deepEqual(appEntries.items.map(r=>[r.jobId,r.attempt,r.agent,r.capability,r.outcome]),
    [[pending.id,1,'editor','demo/brief','succeeded']]);
  assert.doesNotMatch(JSON.stringify(appEntries),/demo-001|operator approved|archived worker|requestId|lease/);
  const billing=JSON.parse((await api('ledger/export'+appQuery,{format:'json'})).content);
  assert.deepEqual(billing.filters,{app:'demo'});
  assert.deepEqual(billing.items,appUsage.items);
  const next=cli(['submit','--capability','digest','--request-id','demo-002'],'new capability fixture');
  assert.equal(next.status,'pending');
  await api('apps/demo/jobs/'+next.id+'/reject',{});
  const combined=cli(['receipts','--request-id','demo-002','--request-id','demo-001']);
  const inspected=cli(['receipts','--include-output-warnings','--request-id','demo-002','--request-id','demo-001']);
  assert.deepEqual(inspected.items,[combined.items[0],{...combined.items[1],outputWarning:''}]);
  console.log('PASS archived Apps CLI and controller query result warnings with no output or default receipt changes');
  assert.deepEqual(combined.items.map(row=>[row.id,row.status]),[[next.id,'cancelled'],[pending.id,'succeeded']]);
  assert.deepEqual((await api('jobs?appId=demo')).jobs.map(j=>j.id),[next.id,pending.id]);
  const legacyResponse=await api('apps/demo/jobs/'+next.id+'/review');
  assert.equal(legacyResponse.decision.action,'reject');
  assert.equal(legacyResponse.decision.decisionId,null);
  assert.deepEqual((await api(target+'review')).decision,approved.decision);
  const succeeded=await api('nodes/verified/impact?group=succeeded');
  assert.equal(succeeded.counts.succeeded,3);
  assert.deepEqual(succeeded.jobs.map(j=>j.id).sort(),[id,routed.id,pending.id].sort());
  assert.equal(succeeded.jobs.find(j=>j.id===routed.id).assignedAgent,'editor');
  assert.deepEqual((await api('nodes/impact')).items,[]);
  await waitFor(async()=>(await api('state')).evidence.lastBackup?.kind==='备份完成');
  const fresh=(await api(path)).targets.find(t=>t.agent===agent);
  const last=await api(path+'/apply',{targets:[{node,agent,version:fresh.version}]});
  await waitFor(async()=>(await api('state')).nodes.some(n=>n.id==='verified' && n.delivery?.pending===0));
  const before=await api('readiness?requireTrials=1&requireBlueprints=1&trialDetails=1');
  assert.deepEqual(before.nodes[0].coverage.filter(r=>r.eligible).map(r=>r.state),['missing','missing']);
  assert.equal(before.nodes[0].agentsPassed,0);
  assert.equal(before.automaticPass,false);
  assert.equal(before.nodes[0].trialReady,true);
  const proof={confirm:true,targets:before.nodes[0].agents.map(({id,version})=>({node:'verified',agent:id,version}))};
  assert.equal(proof.targets.length,2);
  const check=await api('trials',proof,'verify-rc');
  assert.equal((await api('trials',proof,'verify-rc')).duplicate,true);
  assert.equal((await api('trials')).items.length,1);
  await waitFor(async()=>(await api('trials/'+check.id)).items.every(t=>t.matched===true));
  await waitFor(async()=>(await api('readiness?requireTrials=1&requireBlueprints=1')).automaticPass===true);
  const recent=await api('readiness?requireTrials=1&trialDetails=1');
  assert.deepEqual(recent.nodes[0].coverage.filter(r=>r.eligible).map(r=>r.state),['passed','passed']);
  assert.ok(recent.nodes[0].agents.every(a=>proof.targets.find(t=>t.agent===a.id)?.version!==a.version));
  assert.equal((await api('trials',proof,'verify-rc')).duplicate,true);
  assert.equal((await api('trials')).items.length,1);
  console.log('PASS archived coverage, two distinct members certified, changed versions, one exact batch');
  const acceptance=JSON.parse(run(control,'--env-file=ops/server.env',['ops/acceptance.mjs','--url',url,'--all-agents','--require-blueprints','--require-attempts','--require-outbox','--require-trials','--require-version','--json']));
  await api(path+'/undo',{changeId:last.changeId});
  assert.equal(acceptance.nodes[0].agentsPassed,2);
  assert.deepEqual(acceptance.blueprintSummary,{assigned:1,drift:0,unavailable:0});
  assert.equal(acceptance.requireBlueprints,true);
  assert.equal(acceptance.requireAttempts,true);
  assert.equal(acceptance.requireTrials,true);
  assert.equal(acceptance.requireVersion,true);
  assert.equal(acceptance.controllerVersion,releaseVersion);
  assert.equal(acceptance.requireOutbox,true);
  assert.deepEqual(acceptance.nodes[0].outbox,{pending:0,expired:0,blocked:false,fault:false});
  const uncertain=await api('jobs',{agent:'main',pin:'verified',prompt:'incomplete fixture',maxAttempts:2});
  await waitFor(async()=>(await api('jobs/'+uncertain.id)).status==='review');
  const uncertainTrace=await api('jobs/'+uncertain.id+'/attempts');
  assert.deepEqual(uncertainTrace.runs.map(r=>[r.outcome,r.requeued]),[['uncertain',false]]);
  const review=await api('nodes/verified/impact?group=review');
  assert.deepEqual(review.jobs.map(j=>j.id),[uncertain.id]);
  assert.equal((await api('report')).find(r=>r.agent==='main').uncertain,1);
  const executions='executions/history',reviewed={node:'verified',agent:'main',filter:'review',q:uncertain.id};
  const beforeClose=await api(executions,reviewed);
  assert.deepEqual(beforeClose.items.map(x=>[x.id,x.status,x.outcome,x.attempt]),[[uncertain.id,'review','uncertain',1]]);
  const load=await api('executions/load',{view:'agents',node:'verified',period:'24h'});
  const memberLoad=load.items.find(row=>row.agent==='main');
  assert.equal(memberLoad.uncertain,1);
  assert.equal(memberLoad.registered,true);
  assert.ok(memberLoad.attempts>=1 && memberLoad.workMs>=memberLoad.busyMs);
  assert.equal(load.summary.workMs,load.series.reduce((n,b)=>n+b.workMs,0));
  assert.doesNotMatch(JSON.stringify(load),/incomplete fixture|prompt|output|lease/);
  await api('jobs/'+uncertain.id+'/resolve',{expectedAttempt:1,note:'checked simulated output'});
  const afterClose=await api(executions,{...reviewed,filter:'uncertain'});
  assert.equal(afterClose.counts.review,0);
  assert.equal(afterClose.items[0].status,'cancelled');
  assert.ok(afterClose.items[0].resolvedAt>0);
  assert.doesNotMatch(JSON.stringify(afterClose),/checked simulated output|incomplete fixture|lease|prompt|output/);
  // Wait for a fresh heartbeat after the explicit uncertain result. A normal
  // report should leave no backlog or evidence in the late-delivery inbox.
  await waitFor(async()=>(await api('state')).nodes.some(n=>n.id==='verified' &&
    n.lastSeen>uncertainTrace.runs[0].endedAt && n.delivery?.pending===0));
  await verifyDelivery();
  // Use an employee credential against the extracted controller and an actual
  // extracted Worker process (with only the local fake OpenClaw CLI).
  await api('nodes/verified/settings',{department:'editorial'});
  await api('nodes/verified/agents/editor',{roles:['draft'],limit:1,paused:false});
  const {token:personal}=await api('users',{id:'author',role:'employee',department:'editorial',roles:['draft']});
  const asEmployee=(path,body,key)=>api(path,body,key,personal);
  assert.equal((await api(noticePath)).available,false);
  const pref=await asEmployee(noticePath);
  assert.equal(pref.mode,'off');
  const tested=await asEmployee(noticePath,{action:'test',revision:pref.revision});
  assert.equal(tested.last.status,'queued');
  await waitFor(async()=>(await asEmployee(noticePath)).last?.status==='accepted');
  assert.equal(notifications.length,1);
  assert.match(notifications[0].body.message,/测试提醒/);
  const enabled=await asEmployee(noticePath,{action:'set',mode:'finished',revision:tested.revision});
  assert.equal(enabled.mode,'finished');
  await waitFor(async()=>(await asEmployee('state')).employeeTargets[0].status==='ready');
  {
    const list='users/target-guides/list',save='users/target-guides/save';
    const query={department:'editorial',q:'draft',page:1,filter:'role'};
    const target={agent:'draft',byRole:true};
    const label={name:'编辑部初稿',description:'按选题整理第一版文稿'};
    const before=await asEmployee('state');
    assert.deepEqual(before.user,{id:'author',role:'employee',department:'editorial',agents:[],roles:['draft'],revision:1});
    const checkEmployee=async fields=>{
      const current=await asEmployee('state');
      assert.deepEqual(current.user,before.user);
      assert.deepEqual(current.employeeTargets.map(({status,...row})=>row),[{...target,...fields}]);
    };
    const empty={...target,name:'',description:'',revision:0,active:true};
    assert.deepEqual((await api(list,query)).items,[empty]);
    const publish={department:query.department,...target,...label,revision:0};
    const published=await api(save,publish);
    assert.deepEqual(published,{...publish,revision:1,active:true});
    assert.deepEqual((await api(list,query)).items,[{...empty,...label,revision:1}]);
    await checkEmployee(label);
    const cleared=await api(save,{...publish,name:'',description:'',revision:published.revision});
    assert.deepEqual(cleared,{department:query.department,...empty,revision:2});
    assert.deepEqual((await api(list,query)).items,[{...empty,revision:2}]);
    await checkEmployee({});
    console.log('PASS archived role guide publish, read and clear with unchanged employee scope');
  }
  const personalRoute=await api(routePath,{employeeId:'author',byRole:true,agent:'draft'});
  assert.equal(personalRoute.scope.department,'editorial');
  assert.equal(personalRoute.options[0].candidate,'editor');
  const coverageOptions={kind:'employee',owner:'author',target:'role',exclude:['verified'],filter:'lost'};
  const trialScope=await api(coveragePath,coverageOptions);
  assert.deepEqual(trialScope.items.map(r=>[r.agent,r.current.only,r.current.freeSlots,r.after.eligible]),
    [['draft','verified',personalRoute.summary.freeSlots,0]]);
  assert.equal((await api('state')).nodes[0].paused,false);
  const written=await asEmployee('jobs',{agent:'draft',byRole:true,prompt:'employee report'},'report');
  await waitFor(async()=>(await asEmployee('jobs/'+written.id)).status==='succeeded');
  const own=await asEmployee('jobs/'+written.id);
  assert.equal(own.output,'archived worker editor');
  const found=await asEmployee('jobs/lookup',{q:'DRAFt'});
  assert.deepEqual(found.items.map(j=>[j.id,j.agent,j.byRole]),[[written.id,'draft',true]]);
  assert.doesNotMatch(JSON.stringify(found),/employee report|archived worker|editor|verified|prompt|output/);
  assert.equal((await asEmployee('jobs/lookup',{q:pending.id})).total,0);
  assert.equal(own.agent,'draft');
  assert.equal(own.byRole,true);
  assert.equal(own.node,'');
  assert.equal(own.assignedAgent,undefined);
  const progressURL='jobs/progress';
  assert.equal(own.progress.code,'succeeded');
  assert.equal(own.progress.totalRuns,1);
  assert.deepEqual(own.progress.runs,[{attempt:1,outcome:'succeeded',requeued:false,
    startedAt:own.progress.startedAt,endedAt:own.progress.endedAt}]);
  assert.ok(own.progress.startedAt>0&&own.progress.endedAt>=own.progress.startedAt);
  assert.doesNotMatch(JSON.stringify(own.progress),/verified|editor/);
  await verifyRun(written.id,'editor');
  const executionScope={node:'verified',agent:'editor',target:'role',period:'24h',q:written.id};
  const executed=await api(executions,executionScope);
  assert.deepEqual(executed.items.map(x=>[x.id,x.target,x.byRole,x.agent,x.outcome,x.startedAt,x.endedAt]),
    [[written.id,'draft',true,'editor','succeeded',own.progress.startedAt,own.progress.endedAt]]);
  assert.doesNotMatch(JSON.stringify(executed),/employee report|archived worker|prompt|output/);
  assert.equal((await api(executions,{...executionScope,agent:'main'})).total,0);
  const flowKey={requestId:'release-check'};
  const flow={...flowKey,name:'Archived workflow',steps:[
    {agent:'draft',byRole:true,pin:'verified',skill:'copy.edit',desktop:true,prompt:'draft text'},
    {agent:'main',pin:'verified',prompt:'review text'}]};
  const created=await api('workflows',flow,flowKey.requestId);
  assert.deepEqual(await api('workflows/receipt',flowKey),created);
  assert.deepEqual(await api('workflows',flow),{...created,duplicate:true});
  const flowURL='workflows/'+created.id;
  await waitFor(async()=>(await api(flowURL)).status==='succeeded');
  const {steps}=await api(flowURL);
  assert.deepEqual(steps.map(s=>[s.agent,s.node,s.assignedAgent,s.status]),
    [['draft','verified','editor','succeeded'],['main','verified','main','succeeded']]);
  assert.equal(steps[0].desktop,true);
  assert.equal(steps[0].skill,'copy.edit');
  assert.doesNotMatch(JSON.stringify(steps),/draft text|review text|archived worker/);
  assert.ok((await api('jobs/'+steps[1].jobId)).prompt.endsWith('archived worker editor'));
  const lookup=await api('workflows/history',{q:steps[0].jobId,status:'succeeded'});
  assert.deepEqual(lookup.items.map(w=>w.id),[created.id]);
  for(const step of steps){
    await verifyRun(step.jobId,step.assignedAgent);
    const info=await api('jobs/'+step.jobId);
    assert.deepEqual([info.workflowId,info.workflowStep,info.workflowTotal],[created.id,step.step,2]);
  }
  const keyProbe={requestId:'verify-archived-probe'};
  const probeBody={kind:'probe',nodes:['verified']};
  const probeReceipt=await api('commands',probeBody,keyProbe.requestId);
  const probePath='commands/'+probeReceipt.ids[0];
  assert.deepEqual(await api('commands/receipt',keyProbe),probeReceipt);
  assert.deepEqual(await api('commands/receipt',{...keyProbe,includeNodes:true}),
    {...probeReceipt,...keyProbe,nodes:['verified']});
  await waitFor(async()=>(await api(probePath)).status==='done');
  const batchPage=await api('commands/history',{batchId:probeReceipt.batchId,mine:true});
  assert.equal(batchPage.counts.done,1);
  const tracked=await api('commands/batches',{batchId:probeReceipt.batchId,mine:true,filter:'done'});
  assert.equal(tracked.total,1);
  assert.deepEqual(tracked.items[0].members.map(m=>[m.node,m.id,m.status,m.deadlineAt]),[['verified',probeReceipt.ids[0],'done',null]]);
  console.log('PASS archived operation batches and ordered device receipt match completed Worker probe');
  assert.deepEqual(batchPage.items.map(op=>[op.id,op.node,op.deadlineAt]),[[probeReceipt.ids[0],'verified',null]]);
  assert.deepEqual(await api('commands',{...probeBody,...keyProbe}),{...probeReceipt,duplicate:true});
  assert.equal((await api('state')).commandCounts.done,1);
  await api('nodes/verified/pause',{});
  const waiting=await asEmployee('jobs',{agent:'draft',byRole:true,prompt:'withdraw test'});
  assert.equal((await asEmployee('jobs/'+waiting.id)).canFollow,true);
  assert.equal((await api('jobs/'+waiting.id)).canFollow,false);
  assert.deepEqual(await asEmployee('follows',{action:'follow',id:waiting.id}),{ok:true,action:'follow',changed:1});
  const queuedFollow=(await asEmployee('follows')).items[0];
  assert.equal(queuedFollow.id,waiting.id);
  assert.equal(queuedFollow.unread,false);
  assert.equal(queuedFollow.status,'queued');
  assert.deepEqual((await api('state')).following.items,[]);
  const personalWait=await asEmployee(progressURL,{filter:'attention',target:'role'});
  assert.equal(personalWait.counts.succeeded,1);
  assert.deepEqual(personalWait.items.map(j=>[j.id,j.progress.code]),[[waiting.id,'unavailable']]);
  assert.doesNotMatch(JSON.stringify(personalWait),/withdraw test|verified|editor|archived worker/);
  const waitingMatch={q:waiting.id,source:'employee',byRole:true};
  const waitingPage=await api('queue/analysis',waitingMatch);
  assert.deepEqual(waitingPage.items.map(j=>[j.id,j.cause,j.agent]),[[waiting.id,'paused','draft']]);
  const queued=await api('queue/'+waiting.id+'/inspection');
  assert.equal(queued.summary.freeSlots,0);
  assert.deepEqual(queued.options.map(n=>[n.id,n.agents.map(a=>a.id)]),[['verified',['editor']]]);
  assert.doesNotMatch(JSON.stringify([waitingPage,queued]),/withdraw test|fingerprint|requestKey/);
  const scope='users/author/scope',range={revision:1,agents:['main'],roles:[]};
  const preview=await api(scope+'/preview',range);
  assert.deepEqual(preview.impact,{queued:1,running:0,schedules:0});
  await api(scope,{...range,confirmation:preview.confirmation});
  const closed=await asEmployee('jobs/'+waiting.id);
  assert.equal(closed.status,'cancelled');
  assert.equal(closed.progress.code,'cancelled');
  const freshFollow=(await asEmployee('follows')).items[0];
  assert.equal(freshFollow.unread,true);
  assert.equal(freshFollow.status,'cancelled');
  assert.notEqual(freshFollow.revision,queuedFollow.revision);
  await waitFor(async()=>{
    const state=await asEmployee(noticePath);
    return state.last?.kind==='finished'&&state.last.status==='accepted';
  });
  assert.equal(approvalMessages.length,2);
  assert.equal(notifications.length,2);
  for(const {method,path,authorized,body} of notifications){
    assert.deepEqual([method,path,authorized],['POST','/',true]);
    assert.deepEqual(Object.keys(body).sort(),['message','title','topic']);
    assert.equal(body.topic,noticeTopic);
    assert.equal(body.title,'ClawPool');
    for(const value of [waiting.id,personal,publishToken,'withdraw test','editorial','author','https:'])
      assert.ok(!body.message.includes(value));
  }
  assert.match(notifications[1].body.message,/已有结果/);
  assert.equal((await asEmployee('follows')).unread,1);
  console.log('PASS archived ntfy configuration, explicit test and single notification after real cancellation, notification kept unread');
  const ack=revision=>asEmployee('follows',{action:'seen',items:[{id:waiting.id,revision}]});
  await assert.rejects(ack(queuedFollow.revision),/follows 409/);
  assert.equal((await asEmployee('state')).following.unread,1);
  assert.equal((await ack(freshFollow.revision)).changed,1);
  assert.equal((await ack(freshFollow.revision)).changed,0);
  assert.equal((await asEmployee('state')).following.unread,0);
  await asEmployee('follows',{action:'unfollow',items:[{id:waiting.id,revision:freshFollow.revision}]});
  assert.equal((await asEmployee('follows')).total,0);
  console.log('PASS archived private follows, scope withdrawal, stale acknowledgment rejected and no task change');
  assert.equal(closed.output,'');
  assert.equal((await asEmployee(progressURL,{filter:'attention'})).total,0);
  assert.equal((await api(executions,{...executionScope,q:waiting.id})).total,0);
  assert.deepEqual((await api(executions,executionScope)).items,executed.items);
  assert.equal((await api('queue/analysis',waitingMatch)).total,0);
  assert.deepEqual((await asEmployee('state')).user,{id:'author',role:'employee',department:'editorial',...range,revision:2});
  await api('nodes/verified/resume',{});
  const owner='users/author/',confirmId='author';
  const currentAccount=await api(owner+'lifecycle');
  assert.equal(currentAccount.version,1);
  const updated=await api(owner+'rotate',{confirmId,version:currentAccount.version});
  assert.equal(updated.version,2);
  const checkLogin=async credential=>{
    const response=await fetch(url+'/api/state',{headers:{authorization:'Bearer '+credential},redirect:'error'});
    await response.arrayBuffer();
    return response.status;
  };
  assert.equal(await checkLogin(personal),401);
  const retained=await api('jobs/receipt',null,'report',updated.token);
  assert.equal(retained.id,written.id);
  const afterRotation=await api(progressURL,{filter:'succeeded'},undefined,updated.token);
  assert.deepEqual(afterRotation.items.map(j=>j.id),[written.id]);
  const reviewAccount=await api(owner+'lifecycle');
  assert.equal(reviewAccount.version,2);
  await api(owner+'revoke',{confirmId,version:reviewAccount.version,confirmation:reviewAccount.confirmation});
  assert.equal(await checkLogin(updated.token),401);
  const note=await api('files',{name:'report.md',kind:'knowledge',data:Buffer.from('🌱 quarterly plan').toString('base64')});
  const knowledge=[note.id];
  const lengths=await api('jobs/knowledge',{knowledge});
  const catalogSearch=await api('files/search',{mode:'content',q:'Quarterly',mine:true});
  assert.equal(catalogSearch.total,1);
  assert.equal(catalogSearch.items[0].id,note.id);
  assert.equal(catalogSearch.items[0].match,'excerpt');
  const previewRef=await api('files/'+note.id+'/reference');
  assert.equal(previewRef.units,lengths.units);
  assert.equal(lengths.limit,16000);
  assert.equal(lengths.items[0].truncated,false);
  const fork={agent:'main',tag:'hold-fixture',prompt:'Review 🌱',knowledge,
    copyOf:{id,updatedAt:original.updatedAt,attempts:original.attempts}};
  const copy=await api('jobs',fork,'archive-fork');
  assert.notEqual(copy.id,id);
  const forkDetail=await api('jobs/'+copy.id);
  assert.equal(forkDetail.copiedFrom,id);
  assert.equal(forkDetail.prompt,fork.prompt+previewRef.text);
  assert.equal(forkDetail.prompt.length,fork.prompt.length+lengths.units);
  await api('jobs/'+copy.id+'/cancel',{expectedAttempt:0});
  const again=await api('jobs/'+copy.id+'/draft');
  assert.equal(again.prompt,fork.prompt);
  assert.deepEqual(again.knowledge.map(item=>item.id),knowledge);
  await api('files/'+note.id+'/delete',{});
  assert.equal((await api('files/search',{q:note.id})).total,0);
  assert.equal((await api('jobs/'+copy.id+'/draft')).missing,1);
  assert.equal((await api('jobs',fork,'archive-fork')).duplicate,true);
  assert.deepEqual(await api('jobs/'+id+'/draft'),original);
  const line='本月缺货天数为 2 天。🌱';
  const historical=await api('files',{name:'archive.md',kind:'knowledge',data:
    Buffer.from('缺货天数为 9 天。\r\n'+'旧记录'.repeat(1450)+'\r\n'+line+'\r\n结尾').toString('base64')});
  const pathToExcerpt='files/'+historical.id+'/passage';
  const chosen=await api(pathToExcerpt,{q:'缺货天数',index:2,span:'line'});
  assert.equal(chosen.match.total,2);
  assert.equal(chosen.text.split('\n').at(-1),line);
  const {start:begin,end:stopAt}=chosen;
  assert.deepEqual(await api(pathToExcerpt,{start:begin,end:stopAt}),{...chosen,match:null});
  const point={id:historical.id,start:begin,end:stopAt};
  const pendingId=randomUUID();
  const savedPath='drafts/'+pendingId;
  const saved=await api(savedPath+'/save',{title:'复核缺货记录',agent:'main',byRole:false,pin:'',tag:'hold-fixture',
    prompt:'只整理本次记录',knowledge:[point],skill:'',desktop:false,priority:1,timeoutSec:120,revision:0,missing:0});
  assert.deepEqual((await api('drafts')).items,[saved]);
  assert.equal(saved.revision,1);
  assert.deepEqual((await api(savedPath)).knowledge,[{...point,name:'archive.md',department:''}]);
  const sendDraft={agent:'main',byRole:false,tag:'hold-fixture',title:saved.title,prompt:'只整理本次记录',knowledge:[point],
    fromDraft:{id:pendingId,revision:saved.revision,missing:0}};
  const acceptedDraft=await api('jobs',sendDraft,'saved-task');
  assert.equal((await api('jobs/'+acceptedDraft.id)).prompt,sendDraft.prompt+chosen.text);
  assert.deepEqual((await api('drafts')).items,[]);
  await api('jobs/'+acceptedDraft.id+'/cancel',{expectedAttempt:0});
  assert.equal((await api('jobs',sendDraft,'saved-task')).duplicate,true);
  console.log('PASS archived personal draft to one dispatch, excerpt, receipt recovery and cleanup');
  const sampled={...fork,knowledge:[point]};
  const follow=await api('jobs',sampled,'archive-passage');
  assert.equal((await api('jobs/'+follow.id)).prompt,sampled.prompt+chosen.text);
  await api('jobs/'+follow.id+'/cancel',{expectedAttempt:0});
  assert.deepEqual((await api('jobs/'+follow.id+'/draft')).knowledge,[{...point,name:'archive.md',department:''}]);
  await api('files/'+historical.id+'/delete',{});
  assert.equal((await api('jobs',sampled,'archive-passage')).duplicate,true);
  const files=readdirSync(join(control,'data/snapshots')).filter(x=>x.endsWith('.cps'));
  assert.ok(files.length);
  const result=run(control,'--env-file=ops/server.env',['ops/recovery.mjs','verify','data/snapshots/'+files[0]]);
  assert.match(result,/检查通过/);
  console.log('Controller, Worker and Apps ZIPs verified: SHA256, personal draft reuse and document accounting, file library search and exact citation preview, keyword occurrences and selected lines, guide links, archive privacy, Worker outbox permissions and status, late inbox, version checks, confirmed multi-agent trials with CLI and console evidence, schedule preview and lifecycle, pricing, department budgets, all four dispatch preview scopes, private job and original request lookups, employee and published grant coverage before and after simulated removal, month ledger, per-application history after grant removal and exports, templates, receipts, history, attempt evidence, incomplete reply held for review, device impact, confirmed maintenance pause and live worker drain, batch scheduling, blueprint apply and undo, workflow history, receipts and two-step handoff, live probe with operation receipt and history, per-Mac and per-agent execution history and load trends, personal task progress and employee queue diagnostics across scope withdrawal and rotation, application approval inbox, durable decisions, in-place grant changes, CLI batch receipts before and after grant removal, exact history and retry, first-run preflight, scoped batch registration and readiness, discovery, simulated direct + role assignments, employee routing and scoped withdrawal, personal credential rotation and offboarding, per-agent skills and acceptance, encrypted snapshot and verification.');
}
try {
  await checkRelease();
} finally {
  for(const child of children.reverse()) if(child.exitCode===null && child.signalCode===null) {
    const done=once(child,'exit');child.kill('SIGTERM');await done;
  }
  if(receiver?.listening)await new Promise(resolve=>receiver.close(resolve));
  rmSync(root,{recursive:true,force:true});
}
