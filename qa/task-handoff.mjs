// Isolated same-origin browser, controller and two synthetic Workers. No worker
// commands or credentials leave this process and its disposable browser profile.
import {launchPhone} from './phone-browser.mjs';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';
import {once} from 'node:events';
import {randomBytes,randomUUID} from 'node:crypto';
import {mkdirSync,mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import assert from 'node:assert/strict';

const root=join(import.meta.dirname,'../.local/tmp');
mkdirSync(root,{recursive:true,mode:0o700});
const tmp=mkdtempSync(join(root,'task-handoff-'));
process.env.TMPDIR=tmp;
const key=()=>randomBytes(32).toString('base64url');
const admin=key(),workers={'private-a':key(),'private-b':key()};
let now=Date.UTC(2027,3,18,6,30),browser;
const {server,pool,fleet}=createPoolServer({file:':memory:',admin,workers,clock:()=>now,accountingEnv:{},recoveryEnv:{}});
const department='内容中心',scope={role:'employee',department,agents:['write','review']};
const issue=(id,props=scope)=>pool.access.issue({id,...props},master).token;
const employee=issue('editor'),other=issue('peer');
const elsewhere=issue('elsewhere',{...scope,department:'其他部门'});
const privateText='仅本人可选的原始结果',context='已核对前两项，请单独复核第三项。',prompt='提交复核意见';
const binary=Buffer.from([23,1,0,8,255,19]).toString('base64');
const publish='复核交付.md',content=Buffer.from('# 合成交接文件\n第一项通过。');
const artifact={name:publish,data:content.toString('base64')};
const errors=[];
try{
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  async function api(route,body,token=employee,status=200){
    const r=await fetch(base+'/api/'+route,{method:body?'POST':'GET',redirect:'error',
      headers:{authorization:'Bearer '+token,'content-type':'application/json','idempotency-key':randomUUID()},
      body:JSON.stringify(body),signal:AbortSignal.timeout(5000)});
    const data=await r.json();
    assert.equal(r.status,status,route+' '+(data.error||''));
    return data;
  }
  const worker=(id,action,body)=>api('worker/'+action,{id,instance:id,...body},workers[id]);
  for(const [i,id] of Object.keys(workers).entries()){
    const agent=i?'review':'write';
    await worker(id,'heartbeat',{mock:false,agents:[agent],slots:2,tags:[],cpu:5,memory:25,running:[],acceptsAttachments:true,
      machine:{fingerprint:(i?'b':'a').repeat(64),hostname:id,ready:true,gateway:true,managed:true,
        checkedAt:now,agents:[{id:agent}],skills:[]}});
    fleet.settings(id,{department});
  }
  const claim=async id=>(await worker(id,'claim',{acceptsAttachments:true})).job;
  const finish=(id,job,output,file)=>worker(id,'finish',{jobId:job.id,lease:job.lease,output,ok:true,artifact:file});
  async function seed(title,output,token=employee){
    now+=20;
    const {id}=await api('jobs',{agent:'write',prompt:'上游周报',title},token,201);
    const task=await claim('private-a');
    assert.equal(task?.id,id);
    await finish('private-a',task,output);
    return id;
  }
  const file=async(name,content,kind='file',token=employee)=>
    (await api('files',{name,data:Buffer.from(content).toString('base64'),kind},token,201)).id;
  const older=await seed('早期条目','最早的成功结果');
  const large=[await seed('长文上游甲','甲'.repeat(63000)),await seed('长文上游乙','乙'.repeat(63000))];
  for(let i=2;i<20;i++)await seed('报告 '+i,'上游交付 '+i);
  const peer=await seed('同事的任务','同事未共享结果',other);
  const clipped=await seed('不完整结果','节选正文\n[结果过长，已截断]');
  const source=await seed('跨设备校对',privateText);
  const text=await file('原始清单.txt','完整交接的正文','knowledge');
  const attachment=await file('证据.bin',Buffer.from(binary,'base64'));
  const hiddenFile=await file('他部文件.md','限其他部门','file',elsewhere);
  const docs=await api('handoff/catalog',{kind:'documents',q:'',page:1});
  assert.ok(!docs.items.some(r=>r.id===hiddenFile));
  assert.deepEqual(docs.items.map(r=>r.mode).sort(),['attachment','text']);
  for(const actor of [other,admin]){
    const data=await api('jobs/'+source+'/result',undefined,actor,actor===other?404:200);
    assert.ok(!data.canHandoff);
  }
  browser=await launchPhone(tmp);
  const viewport={width:390,height:844};
  const p=await browser.newPage({viewport,isMobile:true,hasTouch:true,reducedMotion:'reduce',timezoneId:'Asia/Shanghai'});
  p.setDefaultTimeout(9000);
  p.on('pageerror',e=>errors.push(e.name+' '+e.message));
  const writes=[],reads=[],downloads=[],deletions=[];
  let failure='';
  await p.route('**/*',async route=>{
    const req=route.request();
    if(!req.url().startsWith(base+'/'))return route.abort();
    const path=new URL(req.url()).pathname;
    if(path.endsWith('/artifact'))downloads.push(path);
    if(path.endsWith('/artifact/delete'))deletions.push(req.postDataJSON());
    if(path==='/api/handoff/catalog')reads.push(req.postDataJSON());
    if(path==='/api/jobs'&&req.method()==='POST'){
      writes.push({body:req.postDataJSON(),key:req.headers()['idempotency-key']});
      if(failure){
        const kind=failure;failure='';
        if(kind==='after')assert.equal((await route.fetch()).status(),201);
        return route.abort();
      }
    }
    return route.continue();
  });
  const el=s=>p.locator(s).first(),tap=s=>el(s).tap(),wait=s=>el(s).waitFor({state:'visible'});
  const hidden=s=>el(s).waitFor({state:'hidden'});
  const ready=()=>p.waitForFunction(()=>!syncing&&!submitting);
  const pick=id=>'[data-handoff-id="'+id+'"]',remove=id=>'[data-handoff-remove="'+id+'"]';
  const row=id=>'.rsRow[data-id="'+id+'"] .rsOpen';
  const target='#jobForm select[name=agent]',submit='#jobForm [type=submit]',instruction='#jobForm [name=prompt]';
  const fit=async()=>{
    for(const width of [320,390,820,1260]){
      await p.setViewportSize({width,height:810});
      const bad=await p.evaluate(()=>[document.documentElement,...document.querySelectorAll(
        '#composer[open],#jobHandoff,#jobHandoff :is(div,button,label,p),#detail[open] .handoffDetail,#rsPreview[open] .rsActions,.artifactPanel')]
        .filter(el=>el.clientWidth&&el.scrollWidth>el.clientWidth+2).map(el=>el.id||el.className||el.tagName));
      assert.deepEqual(bad,[],'layout at '+width);
    }
    await p.setViewportSize(viewport);
  };
  await p.goto(base+'/#results');
  await p.fill('#login [name=token]',employee);
  await tap('#login [type=submit]');await wait(row(source));await ready();
  await tap(row(clipped));await wait('#rsDetail');await hidden('#rsHandoff');await tap('#rsClose');
  await tap(row(source));await wait('#rsHandoff');await fit();
  await tap('#rsHandoff');await wait(remove(source));
  assert.equal(reads.length,0);
  assert.equal(await p.inputValue(instruction),'');
  assert.ok(await p.isDisabled('#draftSave'));
  assert.ok(!(await p.innerText('#jobForm')).includes(privateText));
  await tap('.handoffToggle');await wait(pick(source));
  assert.equal(await p.getAttribute(pick(source),'aria-pressed'),'true');
  assert.equal(await p.locator(pick(peer)+','+pick(clipped)).count(),0);
  assert.ok(!(await p.innerText('#jobHandoff')).includes('private-'));
  await tap('.handoffNext');await wait(pick(older));await tap(pick(older));await wait(remove(older));
  await p.fill('.handoffQuery','跨设备');await wait(pick(source));
  assert.equal(await p.locator('[data-handoff-id]').count(),1);
  await tap(remove(older));
  await p.fill('.handoffQuery','');await wait('.handoffNext:enabled');
  for(let i=1;i<=6;i++)await p.locator('[data-handoff-id]').nth(i).tap();
  await wait('.handoffError');
  assert.match(await p.innerText('.handoffError'),/最多/);
  assert.equal(await p.locator('[data-handoff-remove]').count(),6);
  for(const id of await p.locator('[data-handoff-remove]').evaluateAll(els=>els.map(e=>e.dataset.handoffRemove))){
    if(id!==source)await tap(remove(id));
  }
  // Adding context to sources that previously fit must prevent dispatch.
  await p.fill('.handoffQuery','长文上游');
  for(const id of large){await wait(pick(id));await tap(pick(id));await wait(remove(id));}
  await p.fill('.handoffContext','补'.repeat(3000));
  await p.fill(instruction,prompt);
  await p.selectOption(target,'review');
  await tap(submit);
  assert.match(await p.innerText('#formError'),/128,000/);
  assert.equal(writes.length,0);
  for(const id of large)await tap(remove(id));
  await p.fill('.handoffQuery','');
  await tap('[data-handoff-kind=documents]');await wait(pick(text));
  await tap(pick(text));await tap(pick(attachment));await fit();
  await p.fill('.handoffContext',context);
  await p.fill(instruction,prompt);
  await p.selectOption(target,'review');
  await tap('#knowledgePicker summary');
  const citation='#knowledgePicker input[value="'+text+'"]';
  await tap(citation);await tap(submit);
  await wait('#formError');assert.match(await p.innerText('#formError'),/同一份资料/);
  assert.equal(writes.length,0);
  await tap(remove(text));await tap(pick(text));await wait('.handoffError');
  assert.match(await p.innerText('.handoffError'),/知识片段/);
  await tap(citation);await tap(pick(text));
  for(const name of ['../目录.md','脚本.sh','开头:冒号.txt',' 报表.pdf']){
    await p.fill('.handoffPublish',name);await tap(submit);
    assert.match(await p.innerText('#formError'),/产出文件名/);
  }
  assert.equal(writes.length,0);
  await p.fill('.handoffPublish',publish);
  await tap('#composer .dialogHead [data-action=close]');await wait('#draftKeep');
  assert.equal(await p.locator('#draftCommit').count(),0);
  assert.match(await p.innerText('#draftContent'),/交接/);
  await tap('#draftKeep');
  console.log('PASS source visibility, search, paging, six-source limit, duplicate references, draft loss guard and mobile layout');

  failure='after';
  await tap(submit);await wait('#inspectReceipt');await hidden('#composer');await ready();
  assert.equal(writes.length,1);
  assert.deepEqual(writes[0].body.handoff,{jobs:[source],files:[attachment,text],context,publish});
  assert.ok(!JSON.stringify(writes).includes(privateText));
  const id=await p.textContent('#receiptId');
  const job=await claim('private-b');
  assert.equal(job?.id,id);assert.equal(job.agent,'review');
  for(const fragment of [prompt,context,privateText,'完整交接的正文'])assert.ok(job.prompt.includes(fragment));
  assert.equal(job.attachments.length,1);assert.ok(job.attachments[0].data===binary);
  assert.equal(job.publish,publish);
  await finish('private-b',job,'复核已完成',artifact);
  await tap('#inspectReceipt');await wait('#pgDetail .handoffDetail');
  const details=await p.innerText('#pgDetail .handoffDetail');
  for(const fragment of [source,'原始清单.txt','证据.bin'])assert.ok(details.includes(fragment));
  assert.ok(!details.includes('private-'));
  assert.ok(details.includes(publish));
  assert.equal(downloads.length,0);
  const [download]=await Promise.all([p.waitForEvent('download'),tap('#pgDetail [data-artifact-download]')]);
  assert.equal(download.suggestedFilename(),publish);
  assert.ok(readFileSync(await download.path()).equals(content));
  assert.deepEqual(downloads,['/api/jobs/'+id+'/artifact']);
  await api('jobs/'+id+'/artifact',undefined,other,404);
  await api('jobs/'+id+'/artifact',undefined,admin,404);
  await fit();
  await tap('#detail [data-reuse]');await wait('#reuseNote');
  assert.match(await p.innerText('#reuseNote'),/不会自动带入/);
  assert.equal(await p.locator('[data-handoff-remove]').count(),0);
  assert.equal(await p.inputValue('.handoffPublish'),'');
  assert.equal(await p.inputValue(instruction),prompt);
  await tap('#composer .dialogHead [data-action=close]');await hidden('#composer');await ready();
  console.log('PASS lost reply resolves through the original receipt, two Workers pass real text and binary data, restricted detail and clean copy');

  await p.reload();await wait(row(id));
  await tap('#rsFiles');await wait('#afList [data-send-file]');
  assert.match(await p.innerText('#afUsage'),/共 1 份/);
  assert.match(await p.innerText('#afList'),/复核交付/);
  assert.ok(!(await p.innerText('#afList')).includes('复核已完成'));
  await fit();
  await p.fill('#artifactPage [name=q]','未命中');
  await tap('#artifactPage [type=submit]');await wait('#afStatus:text("没有符合条件")');
  await p.fill('#artifactPage [name=q]','复核');
  await p.selectOption('#artifactPage select','size');
  await tap('#artifactPage [type=submit]');await wait('#afList [data-send-file]');
  await tap('#afList [data-send-file]');await wait(remove(id));
  await tap('#composer .dialogHead [data-action=close]');await tap('#draftDiscard');await hidden('#composer');await ready();
  await tap('#artifactPage a[href="#results"]');await wait(row(id));await tap(row(id));await wait('#rsHandoff');
  assert.match(await p.innerText('#rsBody .artifactPanel'),/复核交付/);
  await tap('#rsHandoff');await wait(remove(id));
  assert.ok((await p.innerText(remove(id))).includes(publish));
  await tap('.handoffToggle');await wait(pick(id));assert.ok((await p.innerText(pick(id))).includes(publish));
  await p.fill(instruction,'请汇总交付材料');await p.selectOption(target,'write');
  await tap(submit);await hidden('#composer');await ready();
  const forwarded=await claim('private-a');
  assert.ok(forwarded.prompt.includes('复核已完成'));
  assert.deepEqual(forwarded.attachments.map(f=>[f.name,f.data]),[[artifact.name,artifact.data]]);
  await finish('private-a',forwarded,'汇总完成');
  await p.evaluate(()=>{location.hash='results';});await wait(row(id));await tap(row(id));
  await wait('#rsHandoff');
  p.once('dialog',d=>d.dismiss());
  await tap('#rsBody [data-artifact-delete]');assert.equal(deletions.length,0);
  let warning='';
  p.once('dialog',d=>{warning=d.message();return d.accept();});
  await tap('#rsBody [data-artifact-delete]');await wait('#rsBody .artifactRemoved');
  assert.match(warning,/待执行任务将停止/);assert.ok(warning.includes(id));
  assert.deepEqual(deletions,[{confirmId:id}]);
  await hidden('#rsHandoff');await hidden('[data-artifact-download]');
  await tap('#rsClose');await tap(row(id));await wait('#rsBody .artifactRemoved');await hidden('#rsHandoff');
  assert.ok((await p.innerText('#rsBody .resultText')).includes('复核已完成'));
  await tap('#rsClose');
  console.log('PASS explicit artifact download, file propagation, owner-only access, removal confirmation, preserved text and no future forwarding');

  await p.evaluate(()=>{location.hash='jobs';});await wait('#create');
  await tap('#create');await tap('.handoffToggle');await wait(pick(source));
  assert.equal(await p.locator(pick(id)).count(),0);
  await tap(pick(source));await p.fill('.handoffContext',context);await p.fill(instruction,prompt);
  await p.fill('.handoffPublish',publish);
  await p.selectOption(target,'review');
  failure='before';
  await tap(submit);await wait('#restoreDraft:enabled');
  assert.equal(writes.length,3);
  const stored=await p.evaluate(()=>JSON.stringify([localStorage,sessionStorage]));
  for(const value of [context,privateText,source,prompt,publish,artifact.data])assert.ok(!stored.includes(value));
  p.once('dialog',d=>d.accept());
  await tap('#restoreDraft');await wait(remove(source));await tap('.handoffToggle');
  assert.equal(await p.inputValue('.handoffContext'),context);
  assert.equal(await p.inputValue('.handoffPublish'),publish);
  assert.equal(await p.inputValue(instruction),prompt);
  assert.equal(await p.locator('[data-handoff-remove]').count(),1);
  await tap('#composer .dialogHead [data-action=close]');await tap('#draftDiscard');await hidden('#composer');
  await tap('#create');await hidden('.handoffPanel');
  assert.equal(await p.locator('[data-handoff-remove]').count(),0);
  assert.equal(await p.inputValue('.handoffContext'),'');
  assert.equal(await p.inputValue('.handoffPublish'),'');
  assert.ok(await p.isEnabled('#draftSave'));
  assert.equal(writes.length,3);
  assert.deepEqual(errors,[]);
  console.log('PASS missing request recovery keeps the handoff only in memory, no automatic resend, reset clears all selections');

  const stale=await file('临时依据.txt','确认前删除');
  await tap('.handoffToggle');await tap('[data-handoff-kind=documents]');await tap(pick(stale));
  await p.fill(instruction,prompt);await p.selectOption(target,'review');
  const count=()=>pool.sql('SELECT count(*) n FROM jobs').get().n;
  const before=count();
  await api('files/'+stale+'/delete',{});
  await tap(submit);await wait('#formError');await ready();
  assert.match(await p.innerText('#formError'),/资料|来源|交接/);
  assert.equal(count(),before);
  await wait(remove(stale));await tap(remove(stale));
  await p.fill('.handoffPublish',publish);await tap('[data-clear-publish]');
  await p.fill('.handoffContext','   ');await p.fill('.handoffQuery','不转交的搜索词');
  await tap(submit);await hidden('#composer');await ready();
  assert.deepEqual(writes.at(-1).body,{agent:'review',byRole:false,prompt});
  assert.notEqual(writes.at(-1).key,writes.at(-2).key);
  const clean=await claim('private-b');
  assert.equal(clean.prompt,prompt);assert.equal(clean.attachments,undefined);assert.equal(clean.publish,undefined);
  assert.deepEqual(errors,[]);
  console.log('PASS expired document blocks dispatch without losing the form, removed inputs and search do not reach the Worker');
}finally{
  await browser?.close();
  await new Promise(resolve=>server.close(resolve));
  rmSync(tmp,{recursive:true,force:true,maxRetries:3});
}
