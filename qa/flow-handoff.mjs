// Exercise the actual workflow editor, picker, SQLite scheduler, leases and
// results on a loopback controller. Synthetic devices never touch OpenClaw.
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {master} from '../lib/access.mjs';
import {createPoolServer} from '../lib/http.mjs';
import {releaseVersion} from '../lib/protocol.mjs';
import {launchPhone} from './phone-browser.mjs';

const root=join(import.meta.dirname,'../.local/tmp');
mkdirSync(root,{recursive:true,mode:0o700});
const tmp=mkdtempSync(join(root,'flow-handoff-'));
process.env.TMPDIR=tmp;
const key=()=>randomBytes(32).toString('base64url');
const admin=key(),workers={'mac-a':key(),'mac-b':key()};
let now=Date.UTC(2027,1,1),browser;
const {server,pool,fleet,workflows}=createPoolServer({admin,workers,file:':memory:',clock:()=>now,
  accountingEnv:{},recoveryEnv:{}});
const context='门店项目的内部背景',one='初次分析的完整结果',two='文案步骤的完整结果';
const previous=['前期任务一的内部结果','另一个历史任务的内容'];
const knowledgeText='门店知识正文',fileText='测试调查表正文';
const result=(job,id,output)=>{
  now+=100;
  pool.finish({id,jobId:job.id,lease:job.lease,ok:true,output});
  workflows.tick();
};
function next(node,agent,contains=[],excludes=[]){
  const {job}=pool.claim(node);
  assert.equal(job?.agent,agent);
  for(const text of contains)assert.ok(job.prompt.includes(text),'expected a selected source for '+agent);
  for(const text of excludes)assert.ok(!job.prompt.includes(text),'unexpected source for '+agent);
  return job;
}
const upload=(name,text,kind='file')=>pool.access.upload(master,{name,kind,data:Buffer.from(text).toString('base64')}).id;
try{
  for(const [i,id] of Object.keys(workers).entries()){
    const agents=i?['write']:['study','proof'];
    fleet.heartbeat({id,instance:id,mock:false,acceptsAttachments:true,agents,tags:[],slots:3,cpu:8,memory:22,running:[],workerVersion:releaseVersion,
      machine:{hostname:'Mac',fingerprint:String(i+1).repeat(64),ready:true,gateway:true,checkedAt:now,
        skills:[],agents:agents.map(id=>({id}))}});
  }
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  async function api(path,body,token=admin){
    const r=await fetch(base+'/api/'+path,{method:body?'POST':'GET',headers:{authorization:'Bearer '+token,
      'content-type':'application/json'},redirect:'error',body:body?JSON.stringify(body):undefined});
    const data=await r.json();
    assert.ok(r.ok,path+' HTTP '+r.status+' '+(data.error||''));
    return data;
  }
  const history=[];
  for(const [index,out] of previous.entries()){
    const {id}=await api('jobs',{agent:'study',prompt:'测试目录 '+index});
    const task=next('mac-a','study');
    assert.equal(task.id,id);
    result(task,'mac-a',out);
    history.push(id);
  }
  const knowledge=upload('门店知识.md',knowledgeText,'knowledge');
  const doc=upload('调研表.txt',fileText);
  const extras=Array.from({length:5},(_,i)=>upload('测试样本'+i+'.txt','test '+i));
  const stale=upload('待归档资料.txt','不应再接收此文档');
  const errors=[],writes=[],previews=[];
  browser=await launchPhone(tmp);
  const p=await browser.newPage({viewport:{width:390,height:844},hasTouch:true,isMobile:true,serviceWorkers:'block'});
  p.setDefaultTimeout(7300);
  p.on('pageerror',e=>errors.push(e.message));
  await p.route('**/*',route=>{
    const r=route.request();
    if(!r.url().startsWith(base+'/')){errors.push('external request');return route.abort();}
    if(r.method()==='POST'){
      if(r.url()===base+'/api/workflows')writes.push(r.postDataJSON());
      if(r.url()===base+'/api/dispatch/preview')previews.push(r.postDataJSON());
    }
    return route.continue();
  });
  const wait=s=>p.waitForSelector(s,{state:'visible'});
  const hidden=s=>p.waitForSelector(s,{state:'hidden'});
  const tap=s=>p.tap(s);
  const row=i=>'#steps .flowStep:nth-child('+i+')';
  const inputs=i=>row(i)+' .wfStepInputs';
  const field=(i,name)=>row(i)+' [name="'+name+'"]';
  const source=(i,j)=>inputs(i)+' [data-wf-source="'+j+'"]';
  const shared='#wfSharedPicker',own=i=>inputs(i)+' .wfStepPicker';
  const pick=async (s,id)=>{
    const item=s+' [data-handoff-id="'+id+'"]';
    await tap(item);
    assert.equal(await p.getAttribute(item,'aria-pressed'),'true');
  };
  const open=async s=>{if(!await p.locator(s).evaluate(el=>el.open))await tap(s+' summary');};
  const fit=async name=>{
    for(const width of [1360,320,390]){
      await p.setViewportSize({width,height:842});
      const issues=await p.evaluate(()=>[document.documentElement,...document.querySelectorAll(
        '#editor[open],#wfEditor,#steps,.flowStep,.wfInputs,.wfSourceList,.handoffPicker,.handoffPanel,.handoffRows,#flowDialog,#wfDetail,.wfTrace')]
        .filter(e=>e.clientWidth&&e.scrollWidth>e.clientWidth+2).map(e=>[e.id||e.className,e.scrollWidth,e.clientWidth]));
      assert.deepEqual(issues,[],name+' at '+width+'px');
      if(process.argv.includes('--screenshots'))await p.screenshot({path:join(root,'flow-handoff-'+name+'-'+width+'.png')});
    }
  };
  const create=async (name,count=3)=>{
    await tap('#contextAction');
    await wait('#wfEditor');
    await p.fill('#wfEditor [name=name]',name);
    if(count>2)await tap('[data-action=addStep]');
    for(let i=1;i<=count;i++){
      await p.fill(field(i,'agent'),['study','write','proof'][i-1]);
      await p.fill(field(i,'prompt'),'步骤 '+i+' 的指令');
      await p.selectOption(field(i,'pin'),i===2?'mac-b':'mac-a');
    }
  };
  const send=async()=>{
    const [r]=await Promise.all([p.waitForResponse(base+'/api/workflows'),tap('#save')]);
    const data=await r.json();
    assert.equal(r.status(),201,data.error);
    await hidden('#editor');
    return data.id;
  };
  const detail=async id=>{
    await tap('.wfRow[data-id="'+id+'"] [data-wf=detail]');
    await wait('#wfDetail[data-id="'+id+'"]');
  };
  await p.goto(base+'/#workflows');
  await p.fill('#login [name=token]',admin);
  await tap('#login [type=submit]');
  await wait('#wfList');

  await create('个人流程模板');
  await open(inputs(3));
  await tap(source(3,1));
  await open('#wfShared');
  await p.fill('#wfContext','仅用于运行的背景');
  await tap('#wfSaveTemplate');
  await wait('#editError');
  assert.deepEqual(await api('workflow-templates'),[]);
  await p.fill('#wfContext','');
  await tap('#wfSaveTemplate');
  await wait('.wfTemplateSave small:has-text("已保存第 1 版")');
  await p.keyboard.press('Escape');
  await hidden('#editor');
  await tap('#wfTemplatesToggle');
  await tap('[data-wft-open]');
  await wait('#wfEditor');
  assert.ok(await p.isChecked(source(3,1)));
  assert.ok(await p.isChecked(source(3,2)));
  assert.equal(await p.inputValue(field(2,'pin')),'mac-b');
  await p.fill('#wfEditor [name=name]','编辑后的模板');
  await tap('#wfSaveTemplate');
  await wait('.wfTemplateSave small:has-text("已保存第 2 版")');
  await tap('#wfCopyTemplate');
  await wait('#editError:has-text("新的流程名称")');
  assert.equal((await api('workflow-templates')).length,1);
  await p.fill('#wfEditor [name=name]','另存副本');
  await tap('#wfCopyTemplate');
  await wait('.wfTemplateSave small:has-text("当前编辑的是副本")');
  assert.deepEqual((await api('workflow-templates')).map(({name,revision})=>[name,revision]).sort(),
    [['编辑后的模板',2],['另存副本',1]].sort());
  await p.keyboard.press('Escape');
  await hidden('#editor');
  await wait('.wfTemplateItem:has-text("另存副本")');
  p.once('dialog',d=>d.accept());
  await tap('.wfTemplateItem:has-text("另存副本") [data-wft-delete]');
  await hidden('.wfTemplateItem:has-text("另存副本")');
  await wait('.wfTemplateItem:has-text("编辑后的模板")');
  p.once('dialog',d=>d.accept());
  await tap('[data-wft-delete]');
  await hidden('.wfTemplateItem');
  await tap('#wfTemplatesToggle');
  assert.deepEqual(await api('workflow-templates'),[]);
  assert.equal(writes.length,0);
  console.log('PASS personal template save, edit, explicit source exclusion, step references, delete and no dispatch');

  // Do not send unused shared inputs to the controller.
  await create('共享内容无接收步骤',2);
  await open('#wfShared');
  await p.fill('#wfContext',context);
  await tap('#wfShared summary');
  for(const i of [1,2]){
    await open(inputs(i));
    await tap(inputs(i)+' [data-wf-shared]');
  }
  await tap('#save');
  await wait('#editError:has-text("没有接收步骤")');
  await wait('#wfContext');
  assert.equal(writes.length,0);
  await tap(inputs(1)+' [data-wf-shared]');
  assert.equal(await p.innerText('#editError'),'');
  await p.keyboard.press('Escape');
  await hidden('#editor');

  // A manual choice follows the same step even when steps swap places.
  await create('排序与移除');
  await open(inputs(3));
  assert.ok(await p.isChecked(source(3,2)));
  await tap(source(3,1));
  await tap(source(3,2));
  await tap(row(1)+' [data-fc-move="1"]');
  assert.ok(await p.isChecked(source(3,2)));
  assert.ok(!await p.isChecked(source(3,1)));
  await tap(row(2)+' [data-fc-move="1"]');
  await wait(inputs(2)+' .wfSourceError');
  assert.match(await p.innerText(inputs(2)),/已移到同组或后续步骤/);
  await wait('#fcCards .fcIssue');
  await tap('#save');
  await wait('#editError');
  assert.equal(writes.length,0);
  await tap(row(3)+' [data-action=removeStep]');
  assert.match(await p.innerText(inputs(2)),/已移除/);
  await tap('#save');
  assert.equal(writes.length,0);
  await tap(inputs(2)+' [data-wf-auto]');
  assert.ok(await p.isChecked(source(2,1)));
  await hidden('#fcCards .fcIssue');
  await p.keyboard.press('Escape');
  await hidden('#editor');

  await create('调研、撰写与校对');
  await open('#wfShared');
  assert.equal(await p.getAttribute('#wfContext','maxlength'),'4000');
  await p.fill('#wfContext',context);
  await tap(shared+' .handoffToggle');
  await pick(shared,history[0]);
  await tap(shared+' [data-handoff-kind=documents]');
  await pick(shared,knowledge);
  await fit('shared');
  await tap('#wfShared summary');
  await open(inputs(2));
  await tap(inputs(2)+' [data-wf-shared]');
  await tap(inputs(2)+' [data-wf-clear]');
  assert.equal(await p.locator(inputs(2)+' [data-wf-source]:checked').count(),0);
  await tap(own(2)+' .handoffToggle');
  await pick(own(2),history[1]);
  await tap(own(2)+' [data-handoff-kind=documents]');
  await pick(own(2),doc);
  await tap(inputs(2)+' summary');
  await open(inputs(3));
  await tap(source(3,1));
  await tap(own(3)+' .handoffToggle');
  await pick(own(3),history[1]);
  await tap(own(3)+' [data-handoff-kind=documents]');
  await pick(own(3),doc);
  for(const extra of extras)await pick(own(3),extra);
  await wait(inputs(3)+' .wfSourceError');
  await tap('#save');
  assert.equal(writes.length,0);
  await wait('#editError');
  for(const extra of extras)await tap(own(3)+' [data-handoff-remove="'+extra+'"]');
  await pick(own(3),knowledge);
  await hidden(inputs(3)+' .wfSourceError');
  assert.equal(await p.innerText('#editError'),'');
  await tap(own(3)+' .handoffToggle');
  await tap('#fcMode');
  await fit('sources');
  await tap('#fcMode');
  await tap(row(3)+' [data-action=stepPreflight]');
  await wait('#pfResult');
  assert.deepEqual(previews,[{agent:'proof',byRole:false,pin:'mac-a',tag:'',skill:'',desktop:false}]);
  await tap('#pfBack');
  await hidden('#preflightDialog');
  const id=await send();
  assert.deepEqual(writes[0].shared,{context,jobs:[history[0]],files:[knowledge]});
  assert.deepEqual(writes[0].steps.map(s=>s.handoff),[
    {steps:[],includeShared:true,jobs:[],files:[]},
    {steps:[],includeShared:false,jobs:[history[1]],files:[doc]},
    {steps:[1,2],includeShared:true,jobs:[history[1]],files:[doc,knowledge]}
  ]);
  assert.ok(!JSON.stringify(writes).includes(knowledgeText));
  assert.ok(!await p.evaluate(c=>JSON.stringify(sessionStorage).includes(c),context));
  await detail(id);
  assert.match(await p.innerText('.wfStep[data-step="3"] .wfTrace'),/待交接.*步骤 1、2 的结果/s);
  assert.match(await p.innerText('.wfStep[data-step="1"] .wfTrace'),/已准备/);
  await tap('#wfClose');
  const first=next('mac-a','study',[context,knowledgeText,previous[0]],[fileText,previous[1]]);
  result(first,'mac-a',one);
  const second=next('mac-b','write',[fileText,previous[1]],[one,context,knowledgeText,previous[0]]);
  result(second,'mac-b',two);
  const third=next('mac-a','proof',[one,two,fileText,knowledgeText,context,...previous]);
  assert.equal(third.prompt.split(knowledgeText).length,2);
  result(third,'mac-a','任务完成');
  await detail(id);
  await wait('#wfDetail[data-status=succeeded]');
  const trace='.wfStep[data-step="3"] .wfTrace';
  await open(trace+' details');
  const text=await p.innerText(trace);
  assert.match(text,/已交接.*步骤 1、2 的结果.*门店知识.md.*调研表.txt/s);
  assert.ok(text.includes(history[0])&&text.includes(history[1]));
  assert.ok(![one,two,context,fileText,knowledgeText,...previous].some(t=>text.includes(t)));
  await fit('trace');
  await tap('#wfClose');

  // A later step must stop rather than receiving silently reduced material.
  await create('资料已变更',2);
  await open(inputs(2));
  await tap(own(2)+' .handoffToggle');
  await tap(own(2)+' [data-handoff-kind=documents]');
  await pick(own(2),stale);
  const changed=await send();
  const start=next('mac-a','study');
  pool.access.remove(master,stale);
  result(start,'mac-a','已完成');
  await detail(changed);
  await wait('#wfDetail[data-status=failed]');
  await wait('#wfHandoffError');
  assert.match(await p.innerText('#wfHandoffError'),/来源|资料/);
  assert.equal(pool.claim('mac-b').job,null);
  await tap('#wfClose');

  // A pinned file-producing task needs an attachment-capable Worker. A
  // following step consumes the original file and the textual result together.
  await create('两台设备交接文件',2);
  await open(inputs(1));
  const publish=inputs(1)+' [data-wf-publish]';
  assert.equal(await p.getAttribute(publish,'maxlength'),'100');
  for(const value of ['reports/q1.pdf','D:\\report.csv',' report.xlsx','report.exe','bad\u200b.pdf']){
    await p.fill(publish,value);
    await tap('#save');
    await wait(inputs(1)+' .wfSourceError');
    assert.equal(writes.length,2);
  }
  const name='门店报告.csv',bytes=Buffer.from('项目,数量\n调研,31\n').toString('base64');
  await p.fill(publish,name);
  await hidden(inputs(1)+' .wfSourceError');
  await open(inputs(2));
  assert.match(await p.innerText(inputs(2)),/门店报告\.csv/);
  // A full-size attachment leaves no room for even the smallest pending output.
  now+=100;
  const full=upload('达到上限.pdf',Buffer.alloc(5*1024*1024,65));
  await tap(own(2)+' .handoffToggle');
  await tap(own(2)+' [data-handoff-kind=documents]');
  await pick(own(2),full);
  await wait(inputs(2)+' .wfSourceError:has-text("5 MiB")');
  await tap('#save');
  assert.equal(writes.length,2);
  await tap(inputs(2)+' [data-wf-clear]');
  await hidden(inputs(2)+' .wfSourceError');
  await tap(inputs(2)+' [data-wf-auto]');
  await wait(inputs(2)+' .wfSourceError:has-text("5 MiB")');
  await tap(own(2)+' [data-handoff-remove="'+full+'"]');
  await hidden(inputs(2)+' .wfSourceError');
  await tap(own(2)+' .handoffToggle');
  pool.access.remove(master,full);
  const previewFiles=async(i,files)=>{
    await tap(row(i)+' [data-action=stepPreflight]');
    await wait('#pfResult');
    assert.deepEqual(previews.at(-1),{agent:i===1?'study':'write',byRole:false,pin:i===1?'mac-a':'mac-b',
      tag:'',skill:'',desktop:false,...(files?{needsFiles:true}:{})});
    await tap('#pfBack');
    await hidden('#preflightDialog');
  };
  await previewFiles(1,true);
  await previewFiles(2,true);
  await tap(inputs(2)+' [data-wf-clear]');
  await previewFiles(2,false);
  await tap(inputs(2)+' [data-wf-auto]');
  await previewFiles(2,true);
  const filesFlow=await send();
  assert.ok(!Object.hasOwn(writes[2],'shared'));
  assert.equal(writes[2].steps[0].handoff.publish,name);
  assert.ok(!Object.hasOwn(writes[2].steps[1].handoff,'publish'));
  const worker=(id,path,data={})=>api('worker/'+path,{id,instance:id,...data},workers[id]);
  const claim=async id=>(await worker(id,'claim',{acceptsAttachments:true})).job;
  assert.equal((await worker('mac-a','claim')).job,null);
  const produced=await claim('mac-a');
  assert.equal(produced.publish,name);
  await worker('mac-a','finish',{jobId:produced.id,lease:produced.lease,ok:true,output:one,artifact:{name,data:bytes}});
  workflows.tick();
  const recipient=await claim('mac-b');
  assert.ok(recipient.prompt.includes(one));
  assert.deepEqual(recipient.attachments.map(a=>[a.name,a.data]),[[name,bytes]]);
  await worker('mac-b','finish',{jobId:recipient.id,lease:recipient.lease,ok:true,output:two});
  workflows.tick();
  await detail(filesFlow);
  assert.match(await p.innerText('#wfDetail .wfTraceOutput'),/门店报告\.csv/);
  await open('.wfStep[data-step="2"] .wfTrace details');
  assert.match(await p.innerText('#wfDetail .wfTrace'),/任务产出 · 门店报告\.csv/);
  assert.ok(!(await p.innerText('#wfDetail')).includes(bytes));
  await tap('#wfClose');

  // A definitive rejection preserves the draft, unlike a lost receipt.
  const deleted=upload('短期材料.md','短期材料','knowledge');
  await create('提交前失效',2);
  await open('#wfShared');
  await p.fill('#wfContext',context);
  await tap(shared+' .handoffToggle');
  await tap(shared+' [data-handoff-kind=documents]');
  await pick(shared,deleted);
  pool.access.remove(master,deleted);
  const [rejected]=await Promise.all([p.waitForResponse(base+'/api/workflows'),tap('#save')]);
  assert.equal(rejected.status(),422);
  await wait('#editError');
  assert.equal(await p.inputValue('#wfContext'),context);
  assert.equal(await p.inputValue(field(1,'prompt')),'步骤 1 的指令');
  assert.equal(await p.evaluate(()=>sessionStorage.getItem('clawpoolWorkflow.admin')),null);
  assert.equal(pool.claim('mac-a').job,null);
  assert.deepEqual(errors,[]);
  console.log('PASS workflow editor, stable references, shared and per-step inputs, device routing, trace and missing source');
}finally{
  await browser?.close();
  server.closeAllConnections();
  await new Promise(resolve=>server.close(resolve));
  rmSync(tmp,{recursive:true,force:true,maxRetries:3});
}
