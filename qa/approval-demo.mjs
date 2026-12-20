// Start a fresh in-memory controller and its three simulated Workers. The
// page may only use the ephemeral loopback origin printed by this child.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {createInterface} from 'node:readline';
import {setTimeout as delay} from 'node:timers/promises';
import {launchPhone} from './phone-browser.mjs';

const root=join(import.meta.dirname,'..'),parent=join(root,'.local/tmp');
mkdirSync(parent,{recursive:true,mode:0o700});
const tmp=mkdtempSync(join(parent,'approval-demo-'));
const env={PATH:process.env.PATH,HOME:tmp,TMPDIR:tmp,TMP:tmp,TEMP:tmp,XDG_CONFIG_HOME:tmp,XDG_CACHE_HOME:tmp};
Object.assign(process.env,env);
const demo=spawn(process.execPath,['demo.mjs'],{cwd:root,env:{...env,PORT:'0'},stdio:['ignore','pipe','pipe']});
const closed=once(demo,'close');
let browser;
demo.stderr.on('data',data=>process.stderr.write(data));

function origin(){
  return new Promise((resolve,reject)=>{
    const lines=createInterface({input:demo.stdout});
    const timer=setTimeout(()=>reject(Error('Demo startup timed out')),12000);
    lines.on('line',line=>{
      const match=/http:\/\/127\.0\.0\.1:(\d+)\s*$/.exec(line);
      if(!match)return;
      clearTimeout(timer);
      resolve(match[0].trim());
    });
    lines.once('close',()=>{clearTimeout(timer);reject(Error('Demo stopped before reporting its URL'));});
  });
}

async function exercise(base){
  assert.notEqual(new URL(base).port,'4311');
  const api=async path=>{
    const response=await fetch(base+'/api/'+path,{redirect:'error',signal:AbortSignal.timeout(5000)});
    assert.equal(response.status,200,path);
    const body=await response.json();
    assert.doesNotMatch(JSON.stringify(body),/cp_[a-zA-Z0-9_-]{43}/);
    return body;
  };
  const app='approval-lab',demoPath='/api/apps/approvals/demo';
  const start=await api('state');
  assert.ok(start.demo && start.approvalDemo);
  assert.equal(start.nodes.length,3);
  assert.ok(start.nodes.every(n=>n.mock));
  assert.equal(start.apps.length,0);
  const p=await browser.newPage({viewport:{width:320,height:659},isMobile:true,hasTouch:true,timezoneId:'Asia/Shanghai'});
  p.setDefaultTimeout(10000);
  const writes=[],errors=[],questions=[],receipts=[];
  p.on('pageerror',err=>errors.push(err.message));
  p.on('dialog',async d=>{questions.push(d.message());await d.accept();});
  await p.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==base){errors.push('Off-origin request');return route.abort();}
    if(req.method()!=='GET'){
      if(req.method()==='POST'&&['/api/dispatch/coverage','/api/jobs/sent','/api/apps/orders'].includes(url.pathname)&&!url.search)return route.continue();
      if(req.method()==='POST'&&url.pathname==='/api/apps/'+app+'/receipts'&&!url.search){
        receipts.push(req.postDataJSON());
        return route.continue();
      }
      if(req.method()!=='POST'||url.search||
        (url.pathname!==demoPath&&!/^\/api\/apps\/approval-lab\/jobs\/[\w-]+\/(approve|reject)$/.test(url.pathname))){
        errors.push('Unexpected write');return route.abort();
      }
      writes.push({path:url.pathname,body:req.postDataJSON()});
    }
    return route.continue();
  });
  const wait=selector=>p.locator(selector).waitFor({state:'visible'});
  const tap=selector=>p.locator(selector).tap();
  const text=selector=>p.locator(selector).innerText();
  const ready=()=>p.waitForFunction(()=>!syncing&&!submitting);
  const fit=async label=>{
    const bad=await p.evaluate(()=>[document.documentElement,...document.querySelectorAll(
      '#workspace,#editor[open],#detail[open],#practiceApproval,#apList,#apReview,#apResult,.apRow,.apBox,.approvalText,#receiptsDialog,#arRows,.arRow')]
      .filter(e=>e.clientWidth && e.scrollWidth>e.clientWidth+2).map(e=>[e.id||e.className||e.tagName,e.scrollWidth,e.clientWidth]));
    assert.deepEqual(bad,[],label+' overflows at 320px');
  };
  const close=async()=>{
    await tap('#editor .dialogHead button');
    await p.locator('#editor').waitFor({state:'hidden'});
    await ready();
  };
  const send=async(path,selector)=>{
    const [response]=await Promise.all([p.waitForResponse(r=>r.url()===base+path&&r.request().method()==='POST'),tap(selector)]);
    assert.equal(response.status(),200,path);
    return response.json();
  };
  const list=async count=>{
    await wait('#apList');
    await p.waitForFunction(n=>document.querySelectorAll('#apList .apRow').length===n,count);
    await ready();
    assert.equal(await p.inputValue('#apApp'),app);
    await fit('list');
  };
  const launch='[data-action=approvalDemo]';
  await p.goto(base+'/#sent');
  await wait('#stRows');await ready();
  assert.equal(await p.locator('.stRow').count(),4);
  await p.fill('#stQ','产品周会');
  const history=await send('/api/jobs/sent','#stSearch');
  assert.deepEqual(history.items.map(item=>item.title),['产品周会 · 行动清单']);
  await wait('.stRow[data-id="'+history.items[0].id+'"]');
  await fit('personal history');
  await tap('.stOpen');
  await p.waitForSelector('#detailBody pre');
  assert.ok((await text('#detailBody')).includes('整理产品周会纪要'));
  await tap('#detail .dialogHead button');
  await p.locator('#detail').waitFor({state:'hidden'});
  assert.deepEqual(writes,[]);
  console.log('PASS 320px demo personal titles, exact task detail and read-only search');
  await p.goto(base+'/#coverage');
  await wait('#cvDemo');await ready();
  await tap('#cvDemo');await wait('#practiceApproval');
  await close();
  assert.deepEqual(writes,[]);
  assert.equal((await api('state')).apps.length,0);
  await p.goto(base+'/#apps');
  await wait(launch);await ready();
  assert.equal(await p.evaluate(()=>innerWidth),320);
  await tap(launch);await wait('#practiceApproval');
  const instructions=await text('#practiceApproval');
  for(const term of ['模拟','3 条','批准','拒绝','不调用模型','真实桌面'])assert.ok(instructions.includes(term),term);
  assert.deepEqual(writes,[]);
  await fit('instructions');
  assert.deepEqual(await send(demoPath,'#save'),{id:app,count:3});
  assert.deepEqual(writes,[{path:demoPath,body:{}}]);
  await list(3);
  const requests=await api('apps/approvals');
  assert.equal(requests.total,3);
  assert.equal(requests.desktop,1);
  const byName=new Map(requests.items.map(j=>[j.requestId,j]));
  assert.deepEqual([...byName.keys()].sort(),['demo-layout','demo-report','demo-translate']);
  const report=byName.get('demo-report'),translate=byName.get('demo-translate'),layout=byName.get('demo-layout');
  const endpoint=(j,verb)=>'/api/apps/'+app+'/jobs/'+j.id+'/'+verb;
  const row=j=>'#apList .apRow[data-job="'+j.id+'"]';
  for(const j of requests.items){
    assert.equal(j.appId,app);
    assert.ok((await text(row(j))).includes(j.requestId));
  }
  assert.ok(layout.desktop && (await text(row(layout))).includes('独占桌面'));
  const decide=async(j,action,mini,agent,remaining)=>{
    await tap(row(j)+' [data-action=appReview]');
    await wait('#apReview');
    const review=await text('#apReview');
    for(const term of [j.requestId,mini,agent,'仅供演练'])assert.ok(review.includes(term),term);
    assert.ok(await p.isDisabled('#save'));
    await fit('review');
    if(action==='approve')await tap('#apReview [name=checked]');
    const path=endpoint(j,action);
    const result=await send(path,action==='approve'?'#save':'#apReview [data-action=appReject]');
    assert.equal(result.id,j.id);
    assert.equal(result.decision.action,action);
    assert.equal(result.decision.actor,'admin');
    assert.ok(result.decision.decisionId);
    assert.deepEqual(writes.at(-1),{path,body:{decisionId:result.decision.decisionId}});
    await list(remaining);
    return result.decision;
  };
  const approved=await decide(report,'approve','mini-03','brief',2);
  const rejected=await decide(translate,'reject','mini-02','writer',1);
  assert.equal(questions.length,1);
  assert.match(questions[0],/拒绝/);
  await wait(row(layout));
  await close();

  const deadline=Date.now()+20000;
  let work;
  do{
    work=await api('jobs/'+report.id);
    if(!['queued','running'].includes(work.status))break;
    await delay(250);
  }while(Date.now()<deadline);
  assert.equal(work.status,'succeeded');
  assert.equal(work.node,'mini-03');
  assert.ok(['research','writer'].includes(work.assignedAgent));
  assert.equal(work.attempts,1);
  assert.match(work.output,/模拟执行/);
  await p.reload();await wait('.approvalQueue');await ready();
  assert.equal(await p.locator(launch).count(),0);
  assert.ok((await text('.approvalQueue')).includes(layout.requestId));
  const state=await api('state');
  assert.deepEqual(state.apps.map(a=>a.id),[app]);
  assert.equal(state.apps[0].stats.today,3);
  assert.deepEqual(state.appApprovals.map(j=>j.id),[layout.id]);
  assert.equal(state.jobs.filter(j=>j.appId===app).length,3);
  const untouched=await api('apps/'+app+'/jobs/'+layout.id+'/review');
  assert.equal(untouched.status,'pending');
  assert.equal(untouched.decision,null);
  assert.deepEqual(untouched.rule.nodes,['mini-01']);
  await fit('reloaded app');
  await tap('[data-action=appLedger]:not([data-capability])');
  await wait('#lgEntries');
  assert.equal(await p.locator('.lgItem').count(),1);
  assert.ok((await text('.lgItem')).includes('approval-lab/report'));
  await tap('#lgEntries');
  await wait('.lgEntry[data-job="'+report.id+'"]');
  assert.equal(await p.locator('.lgEntry').count(),1);
  await tap('.lgEntry summary');
  assert.ok((await text('.lgEntry')).includes(work.assignedAgent));
  assert.ok((await text('.lgEntry')).includes('mini-03'));
  assert.ok(!(await text('.lgEntry')).includes(work.output));
  await tap('#lgBack');await wait('#lgReport');await tap('#lgClose');
  assert.equal(writes.length,3);
  console.log('PASS 320px app month and actual assignment, only approved demo task billed');
  await tap('[data-action=appReceipts]');
  await tap('#arDemo');
  assert.equal(receipts.length,0);
  const batch=await send('/api/apps/'+app+'/receipts','#arCheck');
  await wait('#arRows .arRow:nth-child(3)');
  assert.deepEqual(await p.locator('#arRows .arRow').evaluateAll(rows=>rows.map(row=>row.dataset.state)),
    ['succeeded','cancelled','pending']);
  assert.deepEqual(receipts,[{requestIds:['demo-report','demo-translate','demo-layout'],includeOutputWarnings:true}]);
  assert.deepEqual(batch.items.map(r=>[r.id,r.status,r.needsReview]),
    [[report.id,'succeeded',false],[translate.id,'cancelled',false],[layout.id,'pending',false]]);
  assert.deepEqual(batch.items.map(row=>row.outputWarning),['',undefined,undefined]);
  assert.doesNotMatch(JSON.stringify(batch),/prompt|"output"|模拟执行|仅供演练|mini-0/);
  await fit('three scoped receipts');
  await tap('#arClose');
  assert.equal((await api('state')).apps[0].stats.today,3);
  console.log('PASS 320px three app receipts by original request ID, explicit read and unchanged quota');
  const rows=async count=>{await p.waitForFunction(n=>document.querySelectorAll('#aoList .aoRow').length===n,count);await ready();};
  const orders='/api/apps/orders';
  await wait('#aoApp');const current=await send(orders,'#aoApp');await rows(3);
  assert.equal(current.total,3);
  assert.deepEqual(current.counts,{all:3,pending:1,done:1,active:0,attention:0,cancelled:1});
  for(const j of batch.items){
    const one=current.items.find(x=>x.id===j.id);
    assert.equal(one.status,j.status);
    assert.equal(one.appId,app);
    assert.equal(one.requestId,j.requestId);
    assert.deepEqual(one.decision,j.status==='pending'?null:j.status==='succeeded'?approved:rejected);
  }
  await send(orders,'#aoMine');await rows(2);
  await p.fill('#aoRequest','demo-translate');
  const mine=await send(orders,'#aoSearch');await rows(1);
  assert.deepEqual(mine.items.map(x=>x.id),[translate.id]);
  assert.match(await text('.aoRow'),/已拒绝/);
  await tap('.aoIds');assert.ok((await text('.aoRefs')).includes(rejected.decisionId));
  await tap('#aoBack');await wait('#aoApp');await ready();
  const again=await send(orders,'#aoApp');await rows(3);
  assert.deepEqual(again.items,current.items);
  await p.reload();await rows(3);
  await tap('#aoBack');await wait('#aoApp');await ready();
  assert.equal(writes.length,3);
  assert.equal((await api('state')).apps[0].stats.today,3);
  assert.deepEqual(errors,[]);
  console.log('PASS',process.argv.includes('--webkit')?'WebKit':'Chrome','320px first use, three demo requests, one approved and completed, one rejected, one pending, my decisions, exact request, reload, no repeats');
  await tap('#cvApps');
  await wait('#cvRows [data-capability="report"][data-eligible="1"]');
  assert.match(await text('#cvPractice'),/mini-03/);
  await tap('#cvChoose');
  await tap('[data-cv-node="mini-03"]');
  const inspectCoverage=async(selector,removed,filter='')=>{
    const path='/api/dispatch/coverage';
    const [response]=await Promise.all([
      p.waitForResponse(r=>r.url()===base+path&&r.request().method()==='POST',{timeout:14000}),tap(selector)
    ]);
    assert.equal(response.status(),200,selector);
    const query=response.request().postDataJSON(),data=await response.json();
    assert.deepEqual(query.exclude,removed?['mini-03']:[]);
    assert.equal(query.filter,filter);
    assert.deepEqual(data.exclude,query.exclude);
    const item=data.items.find(row=>row.capability==='report');
    assert.equal(item.current.only,'mini-03');assert.equal(item.current.eligible,1);
    assert.equal(item.after.eligible,removed?0:1);
    assert.equal(item.lost,removed);
    assert.equal(item.quota,true);
    await wait('#cvRows [data-capability="report"][data-lost="'+removed+'"][data-quota="true"]');
  };
  assert.equal(await p.isChecked('[data-cv-node="mini-03"]'),true);
  await inspectCoverage('#cvApply',true);
  await inspectCoverage('#cvSummary [data-state="lost"]',true,'lost');
  assert.equal(await p.locator('#cvRows .cvRow').count(),1);
  await fit('approval lab coverage');
  await inspectCoverage('#cvClear',false);
  await wait('#cvRows [data-capability="report"][data-eligible="1"]');
  assert.equal((await api('state')).apps[0].stats.today,3);
  assert.equal(writes.length,3);
  console.log('PASS coverage dry run with mini-03 and report, demo cancellation and unchanged quota');
  await p.goto(base+'/#jobs');
  for(const [job,decision,status] of [[report,approved,'succeeded'],[translate,rejected,'cancelled']]){
    const detail=await api('jobs/'+job.id);
    assert.equal(detail.appRequestId,job.requestId);
    assert.equal(detail.status,status);
    assert.equal(detail.attempts,status==='succeeded'?1:0);
    const record=await api('apps/'+app+'/jobs/'+job.id+'/review');
    assert.deepEqual(record.decision,decision);
    assert.equal(record.requestId,job.requestId);
    await p.locator('[data-action=job][data-id="'+job.id+'"]').filter({hasText:'详情'}).tap();
    await wait('#detail [data-action=appDecision]');
    assert.ok((await text('#detail')).includes(job.requestId));
    await tap('#detail [data-action=appDecision]');
    await wait('#apResult');await fit('decision');
    const shown=await text('#apResult');
    for(const part of [job.requestId,decision.decisionId,decision.action==='approve'?'批准':'拒绝'])assert.ok(shown.includes(part),part);
    await close();
  }
  assert.equal(writes.length,3);
  assert.deepEqual(errors,[]);
  await p.close();
}

// Exercise the first-run example with the actual simulated workers. Only
// explicit confirmation can start the flow. Both previews must be prompt-free.
async function exerciseFlow(base){
  const p=await browser.newPage({viewport:{width:320,height:659},isMobile:true,hasTouch:true,timezoneId:'Asia/Shanghai'});
  p.setDefaultTimeout(12000);
  const errors=[],starts=[],checks=[];
  p.on('pageerror',e=>errors.push(e.message));
  await p.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==base){errors.push('Off-origin request');return route.abort();}
    if(req.method()!=='GET'){
      const body=req.postDataJSON();
      if(req.method()!=='POST'||url.search){errors.push('Unexpected request');return route.abort();}
      if(url.pathname==='/api/dispatch/preview')checks.push(body);
      else if(url.pathname==='/api/workflows')starts.push(body);
      else if(url.pathname!=='/api/workflows/history'){errors.push('Unexpected write');return route.abort();}
    }
    return route.continue();
  });
  const api=async path=>{
    const r=await fetch(base+'/api/'+path,{redirect:'error',signal:AbortSignal.timeout(5000)});
    assert.equal(r.status,200,path);
    return r.json();
  };
  const tap=s=>p.locator(s).tap();
  const fit=async()=>assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth),320);
  await p.goto(base+'/#workflows');
  await tap('#wfDemo');await p.waitForSelector('#wfEditor');
  const rows=p.locator('#steps .flowStep');
  assert.equal(await rows.count(),2);
  const prompts=[];
  for(const [i,agent,pin] of [[0,'brief','mini-03'],[1,'writer','mini-02']]){
    const row=rows.nth(i);
    const prompt=await row.locator('[name=prompt]').inputValue();
    assert.ok(prompt.trim());
    prompts.push(prompt);
    await row.locator('[data-action=stepPreflight]').tap();
    await p.waitForSelector('#pfResult[data-status=ready]');
    await fit();
    assert.equal(checks.length,i+1);
    assert.equal(checks[i].agent,agent);
    assert.equal(checks[i].pin,pin);
    assert.equal(!!checks[i].byRole,i===0);
    assert.ok(!Object.hasOwn(checks[i],'prompt'));
    await tap('#pfBack');
    await p.waitForSelector('#preflightDialog',{state:'hidden'});
    assert.equal(await row.locator('[name=prompt]').inputValue(),prompt);
  }
  assert.deepEqual(starts,[]);
  assert.deepEqual((await api('state')).workflows,[]);
  await tap('#save');
  await p.waitForSelector('#editor',{state:'hidden'});
  await p.waitForSelector('.wfRow');
  assert.equal(starts.length,1);
  const id=await p.locator('.wfRow').getAttribute('data-id');
  const path='workflows/'+id;
  let flow;
  for(let i=0;i<150;i++){
    flow=await api(path);
    if(flow.status==='succeeded')break;
    assert.equal(flow.status,'running');
    await delay(200);
  }
  assert.equal(flow.status,'succeeded');
  const [draft,report]=flow.steps;
  assert.ok(['research','writer'].includes(draft.assignedAgent));
  assert.equal(draft.node,'mini-03');
  assert.deepEqual([report.node,report.assignedAgent],['mini-02','writer']);
  for(const s of flow.steps)assert.equal(s.attempts,1);
  const initial=await api('jobs/'+draft.jobId);
  const final=await api('jobs/'+report.jobId);
  assert.equal(initial.prompt,prompts[0]);
  assert.ok(final.prompt.startsWith(prompts[1])&&final.prompt.endsWith(initial.output));
  await tap('.wfRow [data-wf=detail]');
  await p.waitForSelector('#wfDetail[data-status=succeeded]');
  await fit();
  const text=await p.innerText('#wfDetail');
  assert.ok(!prompts.some(s=>text.includes(s)));
  assert.ok(text.includes('mini-03')&&text.includes('mini-02'));
  assert.equal(await p.locator('.wfStep[data-status=succeeded]').count(),2);
  const detailButton='#detail [data-action=workflow][data-id="'+id+'"]';
  await tap('.wfStep[data-step="1"] [data-action=job]');
  await p.waitForSelector(detailButton);
  assert.match(await p.innerText('#detailBody'),/工作流步骤\s*1 \/ 2/);
  await fit();
  await tap(detailButton);
  await p.waitForSelector('#detail',{state:'hidden'});
  assert.equal(await p.locator('#flowDialog[open]').count(),1);
  await tap('#wfClose');
  await p.goto(base+'/#jobs');
  await p.locator('[data-action=job][data-id="'+report.jobId+'"]').filter({hasText:'详情'}).tap();
  await tap(detailButton);
  await p.waitForSelector('#wfDetail[data-id="'+id+'"]');
  assert.equal(new URL(p.url()).hash,'#workflows/'+id);
  await p.reload();
  await p.waitForSelector('#wfDetail[data-id="'+id+'"]');
  assert.equal(await p.locator('.wfStep[data-status=succeeded]').count(),2);
  await fit();
  assert.equal(starts.length,1);
  assert.deepEqual(errors,[]);
  await p.close();
}

// Drive the same mobile batch form served in the packaged demo. A dismissed
// confirmation must leave no write, and only the three simulated Macs may receive probes.
async function exerciseOperations(base){
  const p=await browser.newPage({viewport:{width:320,height:680},isMobile:true,hasTouch:true});
  p.setDefaultTimeout(14000);
  const errors=[],sent=[],dialogs=[];
  const ids=['mini-01','mini-02','mini-03'];
  p.on('pageerror',e=>errors.push(e.message));
  p.on('dialog',async dialog=>{
    dialogs.push(dialog.message());
    if(dialogs.length===2&&dialog.type()==='confirm'&&dialog.message().includes('刷新设备信息'))await dialog.accept();
    else await dialog.dismiss();
  });
  await p.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==base||url.search){errors.push('Unexpected URL');return route.abort();}
    if(req.method()==='GET')return route.continue();
    if(req.method()==='POST'){
      if(url.pathname==='/api/commands/history')return route.continue();
      if(url.pathname==='/api/commands'){
        const body=req.postDataJSON();
        sent.push(body);
        if(body.kind==='probe'&&JSON.stringify(body.nodes.slice().sort())===JSON.stringify(ids)&&sent.length===1)
          return route.continue();
      }
    }
    errors.push('Unexpected request');
    return route.abort();
  });
  await p.goto(base+'/#commands');
  await p.waitForSelector('#opPage');
  await p.tap('#contextAction');
  for(const id of ids)await p.tap('#editor input[name=nodes][value="'+id+'"]');
  const kind='#editor select[name=kind]';
  assert.equal(await p.inputValue(kind),'probe');
  await p.tap('#save');
  await p.waitForSelector('#editor[open] #save:enabled');
  assert.equal(dialogs.length,1);
  assert.equal(sent.length,0);
  const submitted=p.waitForResponse(r=>r.url()===base+'/api/commands'&&r.status()===201);
  await p.tap('#save');
  const {ids:operationIds,batchId}=await (await submitted).json();
  assert.equal(operationIds.length,3);
  assert.ok(batchId);
  await p.waitForSelector('#editor',{state:'hidden'});
  await p.tap('#opInspect');
  await p.waitForFunction(()=>document.querySelector('#opSummary [data-state=done] strong')?.textContent.trim()==='3'
    &&document.querySelectorAll('.opRow').length===3);
  assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth),320);
  const state=await (await fetch(base+'/api/state',{redirect:'error',signal:AbortSignal.timeout(5000)})).json();
  assert.equal(state.commandCounts.done,3);
  assert.deepEqual(state.commands.map(c=>c.node).sort(),ids);
  assert.ok(state.commands.every(c=>c.batchId===batchId&&c.kind==='probe'&&operationIds.includes(c.id)));
  assert.equal(sent.length,1);
  assert.equal(dialogs.length,2);
  assert.deepEqual(errors,[]);
  await p.close();
}

// A first-time operator can try a real queue lookup without a model call.
// Only the explicit draft submission and subsequent cancellation may write.
async function exerciseQueue(base){
  const p=await browser.newPage({viewport:{width:320,height:640},isMobile:true,hasTouch:true});
  p.setDefaultTimeout(12000);
  const errors=[],writes=[],queries=[];
  p.on('pageerror',e=>errors.push(e.message));
  p.on('dialog',d=>d.type()==='confirm'&&d.message().includes('取消这条排队')?d.accept():d.dismiss());
  await p.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==base){errors.push('Off-origin request');return route.abort();}
    if(req.method()==='GET')return route.continue();
    if(req.method()==='POST'&&!url.search){
      if(url.pathname==='/api/queue/analysis'){
        queries.push(req.postDataJSON());return route.continue();
      }
      if(url.pathname==='/api/jobs'||/^\/api\/jobs\/[\w-]+\/cancel$/.test(url.pathname)){
        writes.push([url.pathname,req.postDataJSON()]);
        return route.continue();
      }
    }
    errors.push('Unexpected write');return route.abort();
  });
  const tap=s=>p.locator(s).tap();
  await p.goto(base+'/#queue');
  await tap('#qaDemo');
  assert.equal(await p.inputValue('#jobForm [name=agent]'),'main');
  assert.equal(await p.inputValue('#jobForm [name=tag]'),'demo-unmatched');
  const prompt=await p.inputValue('#jobForm [name=prompt]');
  assert.ok(prompt.trim());
  assert.deepEqual(writes,[]);
  const sent=p.waitForResponse(r=>r.url()===base+'/api/jobs'&&r.status()===201);
  await tap('#jobForm [type=submit]');
  const {id}=await (await sent).json();
  const row='.qaRow[data-id="'+id+'"]';
  await p.waitForSelector(row);
  assert.equal(new URL(p.url()).hash,'#queue');
  assert.equal(await p.innerText('#qaCauses [data-cause=tag] strong'),'1');
  const lookup=p.waitForResponse(r=>r.url()===base+'/api/queue/'+id+'/inspection');
  await tap(row+' [data-qa=inspect]');
  const diagnostic=await (await lookup).json();
  assert.equal(diagnostic.cause,'tag');
  assert.equal(diagnostic.source,'manual');
  assert.equal(diagnostic.summary.unavailable,3);
  assert.ok(!JSON.stringify(diagnostic).includes(prompt));
  await p.waitForSelector('#qaDetail');
  assert.equal(await p.locator('#qaOptions .qaOption').count(),3);
  assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth),320);
  assert.equal(writes.length,1);
  await tap('#qaDetail [data-action=job]');
  await tap('#detail [data-action=cancel]');
  await p.waitForSelector('#qaDemo');
  const r=await fetch(base+'/api/jobs/'+id,{redirect:'error',signal:AbortSignal.timeout(5000)});
  const result=await r.json();
  assert.deepEqual([result.status,result.attempts],['cancelled',0]);
  assert.deepEqual(writes.map(([path])=>path),['/api/jobs','/api/jobs/'+id+'/cancel']);
  assert.deepEqual(writes[1][1],{expectedAttempt:0});
  assert.ok(queries.length>=3&&queries.every(q=>!Object.hasOwn(q,'prompt')));
  assert.deepEqual(errors,[]);
  await p.close();
}

// Trigger a single fixed retry exercise through the demo UI. On WebKit
// discard the response after commit and recover by reading state only.
async function exerciseExecutions(base){
  const p=await browser.newPage({viewport:{width:320,height:675},isMobile:true,hasTouch:true});
  const drop=process.argv.includes('--webkit');
  p.setDefaultTimeout(12000);
  const errors=[],writes=[],dialogs=[];
  let id;
  p.on('pageerror',e=>errors.push(e.message));
  p.on('dialog',async dialog=>{
    dialogs.push(dialog.message());
    if(dialogs.length===2&&dialog.type()==='confirm'&&dialog.message().includes('自动重排'))await dialog.accept();
    else await dialog.dismiss();
  });
  await p.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==base||url.search){errors.push('Unexpected URL');return route.abort();}
    if(req.method()==='GET')return route.continue();
    if(req.method()==='POST'&&url.pathname==='/api/executions/history')return route.continue();
    if(req.method()==='POST'&&url.pathname==='/api/executions/demo'&&!writes.length){
      writes.push(req.postDataJSON());
      const response=await route.fetch({maxRedirects:0});
      const created=await response.json();
      assert.equal(response.status(),200);
      assert.equal(created.duplicate,false);
      id=created.id;
      if(drop)return route.abort();
      return route.fulfill({response});
    }
    errors.push('Unexpected request');
    return route.abort();
  });
  await p.goto(base+'/#executions');
  await p.waitForSelector('#exSummary');
  await p.tap('#exDemo');
  assert.equal(dialogs.length,1);
  assert.equal(writes.length,0);
  await p.tap('#exDemo');
  if(drop){
    await p.waitForFunction(()=>document.querySelector('#exDemoNote')?.textContent.includes('未确认'));
    await p.tap('#exDemo');
  }
  await p.waitForFunction(()=>document.querySelector('#exQ')?.value.length>0);
  assert.ok(id);
  assert.equal(await p.inputValue('#exQ'),id);
  const get=async path=>{
    const r=await fetch(base+'/api/'+path,{redirect:'error',signal:AbortSignal.timeout(4000)});
    assert.equal(r.status,200);
    return r.json();
  };
  const limit=Date.now()+30000;
  let job;
  do{
    await delay(350);
    job=await get('jobs/'+id);
  }while(['queued','running'].includes(job.status)&&Date.now()<limit);
  assert.deepEqual([job.status,job.byRole,job.agent,job.attempts],['succeeded',true,'brief',2]);
  const {runs}=await get('jobs/'+id+'/attempts');
  assert.deepEqual(runs.map(x=>[x.attempt,x.outcome,x.requeued]),[[2,'succeeded',false],[1,'failed',true]]);
  assert.notEqual(runs[0].node,runs[1].node);
  await p.tap('#exRefresh');
  const row='.exRow[data-id="'+id+'"]';
  await p.waitForSelector(row+'[data-outcome=succeeded][data-status=succeeded]');
  await p.waitForSelector(row+'[data-outcome=failed][data-status=succeeded] .exLater');
  assert.equal(await p.locator('.exRow').count(),2);
  assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth),320);
  await p.reload();
  await p.waitForSelector('#exSummary');
  assert.match(await p.innerText('#exDemo'),/查看重试演练/);
  await p.tap('#exDemo');
  await p.waitForFunction(id=>document.querySelector('#exQ')?.value===id,id);
  assert.deepEqual((await get('state')).executionDemo,{id});
  assert.deepEqual(writes,[{confirm:true}]);
  assert.equal(dialogs.length,2);
  assert.deepEqual(errors,[]);
  await p.close();
  console.log('PASS 320px retry demo, confirmed once, one failed then one successful claim on different Macs, read-only revisit'+(drop?', recovered after response loss':''));
}

// Rehearse the same example a first-time user sees in the README. The
// search and draft are read-only, even when the chooser replaces references.
async function exerciseLibrary(base){
  const p=await browser.newPage({viewport:{width:320,height:610},isMobile:true,hasTouch:true});
  p.setDefaultTimeout(9000);
  const errors=[],posts=[],term='缺货天数';
  p.on('pageerror',e=>errors.push(e.message));
  await p.route('**/*',async route=>{
    const r=route.request(),u=new URL(r.url());
    if(u.origin!==base||decodeURIComponent(u.href).includes(term)){
      errors.push('unexpected origin or search term in URL');
      return route.abort();
    }
    if(r.method()!=='GET'){
      const focused=/^\/api\/files\/[\w-]+\/passage$/.test(u.pathname);
      if(r.method()!=='POST'||u.search||(!focused&&!['/api/files/search','/api/jobs/knowledge'].includes(u.pathname))){
        errors.push('unexpected write');
        return route.abort();
      }
      posts.push({path:u.pathname,body:r.postDataJSON()});
    }
    return route.continue();
  });
  await p.goto(base+'/#files');
  await p.waitForSelector('#libRows .libRow');
  assert.equal(await p.locator('#libRows .libRow').count(),4);
  await p.selectOption('#libMode','content');
  await p.fill('#libQ',term);
  await p.tap('#libSubmit');
  const csv='#libRows [data-match="excerpt"]',log='#libRows [data-match="outside"]';
  await p.waitForSelector(csv);
  assert.equal(await p.locator('#libRows .libRow').count(),2);
  const csvId=await p.getAttribute(csv,'data-id');
  for(const [row,found] of [[log,false],[csv,true]]){
    await p.tap(row+' .libPreview');
    await p.waitForSelector('#libText');
    const quote=await p.textContent('#libText');
    assert.equal(quote.includes(term),found);
    assert.equal(quote.includes('[仅引用开头内容]'),!found);
    await p.tap('#libRefClose');
  }
  await p.tap(log+' .libPassage');
  await p.waitForSelector('#psText mark');
  await p.fill('#psIndex','3');
  await p.tap('#psJump');
  await p.waitForFunction(()=>document.querySelector('#psText')?.textContent.includes('南园店本周缺货天数')&&
    document.querySelector('#psIndex')?.value==='3'&&document.querySelector('#psApply:enabled'));
  await p.selectOption('#psSpan','line');
  const record='南园店本周缺货天数为 1 天，建议周五前补充 15 件。';
  await p.waitForFunction(s=>document.querySelector('#psText')?.textContent.endsWith(s)&&
    !document.querySelector('#psText').textContent.includes('星桥店'),record);
  assert.equal(await p.textContent('#psText mark'),term);
  const meter=p.waitForResponse(r=>r.url()===base+'/api/jobs/knowledge');
  await p.tap('#psApply');
  const preview=await (await meter).json();
  assert.equal(preview.items.length,1);
  const [item]=preview.items;
  assert.equal(item.end-item.start,record.length);
  const data=posts.at(-1).body;
  assert.deepEqual(data,{knowledge:[{id:await p.getAttribute(log,'data-id'),start:item.start,end:item.end}]});
  await p.tap('#composer .dialogHead button');
  await p.waitForSelector('#composer',{state:'hidden'});
  console.log('PASS 320px demo third occurrence in a long inspection log, only the chosen line sent to the composer');
  await p.tap(csv+' [data-action=cite]');
  await p.fill('#jobForm [name=prompt]','核对周报');
  await p.tap('#libPick');
  await p.fill('#pickQ','本周简报要求.md');
  await p.tap('#pickSubmit');
  const brief='#pickRows .libRow';
  await p.waitForSelector(brief);
  assert.equal(await p.locator(brief).count(),1);
  const briefId=await p.getAttribute(brief,'data-id');
  await p.tap(brief+' .libToggle');
  const counted=p.waitForResponse(r=>r.url()===base+'/api/jobs/knowledge'&&r.request().postDataJSON().knowledge.length===2);
  await p.tap('#pickApply');
  const {units,items}=await (await counted).json();
  assert.deepEqual(items.map(f=>f.id),[csvId,briefId]);
  await p.waitForSelector('#knowledgeBudget [data-count="'+(units+4)+'"]');
  assert.equal(await p.inputValue('#jobForm [name=prompt]'),'核对周报');
  assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth),320);
  assert.equal(posts.filter(r=>r.path==='/api/files/search'&&r.body.q===term).length,1);
  assert.ok(posts.filter(r=>r.path.endsWith('/passage')).some(r=>r.body.index===3&&r.body.span==='line'));
  assert.deepEqual(errors,[]);
  await p.close();
  console.log('PASS 320px demo keyword inside and outside quotes, exact preview, scoped CSV and two ordered references without dispatch');
}

try{
  const base=await origin();
  browser=await launchPhone(tmp);
  await exercise(base);
  await exerciseFlow(base);
  await exerciseOperations(base);
  await exerciseQueue(base);
  await exerciseExecutions(base);
  await exerciseLibrary(base);
  console.log('PASS 320px queue demo, draft only, explicit send, three simulated Macs missing a tag and guarded cancellation before dispatch');
  console.log('PASS 320px simulated operations, dismissed confirmation, one batch and three Worker receipts');
  console.log('PASS 320px two-step demo, two route-only previews, one explicit start and cross-Mac output handoff');
  console.log('PASS 320px '+(process.argv.includes('--webkit')?'WebKit':'Chrome')+' approval demo, simulated completion, rejection and both receipts');
}finally{
  try{await browser?.close();}
  finally{
    if(demo.exitCode===null&&demo.signalCode===null)demo.kill('SIGTERM');
    const timer=setTimeout(()=>demo.kill('SIGKILL'),10000);
    try{await closed;}finally{clearTimeout(timer);rmSync(tmp,{recursive:true,force:true});}
  }
}
