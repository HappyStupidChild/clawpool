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
  const writes=[],errors=[],questions=[];
  p.on('pageerror',err=>errors.push(err.message));
  p.on('dialog',async d=>{questions.push(d.message());await d.accept();});
  await p.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==base){errors.push('Off-origin request');return route.abort();}
    if(req.method()!=='GET'){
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
      '#workspace,#editor[open],#detail[open],#practiceApproval,#apList,#apReview,#apResult,.apRow,.apBox,.approvalText')]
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
}

try{
  const base=await origin();
  browser=await launchPhone(tmp);
  await exercise(base);
  console.log('PASS 320px '+(process.argv.includes('--webkit')?'WebKit':'Chrome')+' approval demo, simulated completion, rejection and both receipts');
}finally{
  try{await browser?.close();}
  finally{
    if(demo.exitCode===null&&demo.signalCode===null)demo.kill('SIGTERM');
    const timer=setTimeout(()=>demo.kill('SIGKILL'),10000);
    try{await closed;}finally{clearTimeout(timer);rmSync(tmp,{recursive:true,force:true});}
  }
}
