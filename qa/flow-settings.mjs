// Isolated workflow editor and in-memory scheduler. No external apps or Workers.
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {createPoolServer} from '../lib/http.mjs';
import {launchPhone} from './phone-browser.mjs';

const root=join(import.meta.dirname,'../.local/tmp');
mkdirSync(root,{recursive:true,mode:0o700});
const baseDir=process.env.TMPDIR?.startsWith(root+'/')?process.env.TMPDIR:root;
const tmp=mkdtempSync(join(baseDir,'wf-settings-'));
process.env.TMPDIR=tmp;
const key=()=>randomBytes(32).toString('base64url'),admin=key(),now=Date.now();
const {server,fleet}=createPoolServer({admin,workers:{mini:key()},file:':memory:',
  clock:()=>now,accountingEnv:{},recoveryEnv:{}});
let browser;
try{
  fleet.heartbeat({id:'mini',instance:'fixture',mock:false,cpu:10,memory:15,slots:3,tags:[],agents:['main'],running:[],
    machine:{fingerprint:'a'.repeat(64),hostname:'fixture',checkedAt:now,ready:true,gateway:true,managed:true,
      skills:[],agents:[{id:'main',name:'审核员'}]}});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port,errors=[],writes=[];
  browser=await launchPhone(tmp);
  const p=await browser.newPage({viewport:{width:1366,height:900},hasTouch:true,serviceWorkers:'block'});
  p.setDefaultTimeout(7500);
  p.on('pageerror',err=>errors.push(err.message));
  await p.route('**/*',route=>{
    const req=route.request();
    if(!req.url().startsWith(base+'/'))return route.abort();
    if(req.method()==='POST'&&['/api/workflows','/api/workflow-templates'].includes(new URL(req.url()).pathname))
      writes.push(req.postDataJSON());
    return route.continue();
  });
  const tap=s=>p.tap(s),row=i=>'#steps .flowStep:nth-child('+i+') ';
  const field=(i,name)=>row(i)+'[name="'+name+'"]';
  const rules=i=>row(i)+'.wfRules';
  const open=async i=>{if(!await p.locator(rules(i)).evaluate(el=>el.open))await tap(rules(i)+' summary');};
  await p.goto(base+'/#workflows');
  await p.fill('#login [name=token]',admin);
  await tap('#login [type=submit]');
  await tap('#contextAction');
  await p.fill('#wfEditor [name=name]','并行复核');
  for(const fieldName of ['approval','parallel','delaySeconds','ifContains','elsePrompt'])
    assert.ok(await p.isDisabled(field(1,fieldName)),fieldName);
  assert.ok(await p.isDisabled(field(2,'parallel')));
  await tap('#fcAgent');
  for(const i of [1,2,3]){
    await p.fill(field(i,'agent'),'main');
    await p.fill(field(i,'prompt'),'执行步骤 '+i);
  }
  await open(2);
  await tap(field(2,'parallel'));
  assert.ok(await p.isDisabled(field(2,'approval')));
  assert.ok(await p.isDisabled(field(2,'delaySeconds')));
  assert.ok(await p.isDisabled(field(2,'ifContains')));
  // Moving a parallel step to the end keeps its setting editable.
  await tap(row(2)+'[data-fc-move="1"]');
  assert.ok(await p.isChecked(field(3,'parallel')));
  assert.ok(await p.isEnabled(field(3,'parallel')));
  await tap(rules(3)+' summary');
  await tap('#wfSaveTemplate');
  await p.waitForSelector(rules(3)+'[open] .wfRuleError');
  assert.match(await p.innerText('#editError'),/步骤 3 .*并行/);
  assert.ok(!await p.isVisible(row(3)+'.wfSourceError'));
  assert.equal(writes.length,0);
  await tap(row(3)+'[data-fc-move="-1"]');
  await open(3);
  await p.fill(field(3,'delaySeconds'),'1.5');
  await tap('#wfSaveTemplate');
  assert.match(await p.innerText(rules(3)),/整数秒/);
  await p.fill(field(3,'delaySeconds'),'60');
  await tap(field(3,'approval'));
  await p.fill(field(3,'ifContains'),'复核');
  await tap('#save');
  await p.waitForSelector('#editError:has-text("步骤 3")');
  await p.waitForSelector(rules(3)+'[open] summary:focus');
  assert.match(await p.innerText(rules(3)),/未匹配/);
  await p.fill(field(3,'elsePrompt'),'归档');
  assert.match(await p.innerText(rules(3)),/只勾选一项/);
  assert.equal(writes.length,0);
  // Tap directly from a focused textarea to exercise WebKit's blur/change
  // before click path. No second tap or programmatic click.
  assert.ok(await p.isVisible(field(3,'elsePrompt')+':focus'));
  await tap(rules(3)+' .wfRuleSources');
  const firstSource=row(3)+'.wfStepInputs[open] [data-wf-source="1"]';
  await p.waitForSelector(firstSource+':focus');
  await tap(firstSource);
  assert.match(await p.innerText(rules(3)),/第 2 步结果/);
  assert.equal(await p.innerText('#editError'),'');
  for(const width of [390,320]){
    await p.setViewportSize({width,height:850});
    assert.deepEqual(await p.evaluate(()=>[...document.querySelectorAll('#fcInspector,.wfRules,.wfRuleSources,.flowStep')]
      .filter(el=>el.clientWidth&&el.scrollWidth>el.clientWidth+1).map(el=>el.className)),[]);
  }
  await tap('#wfSaveTemplate');
  await p.waitForSelector('.wfTemplateSave small:has-text("已保存第 1 版")');
  assert.equal(writes.length,1);
  await p.keyboard.press('Escape');
  await p.waitForSelector('#editor',{state:'hidden'});
  await tap('#wfTemplatesToggle');
  await tap('[data-wft-open]');
  await open(3);
  assert.ok(await p.isChecked(field(2,'parallel')));
  assert.ok(await p.isChecked(field(3,'approval')));
  assert.equal(await p.inputValue(field(3,'delaySeconds')),'60');
  assert.equal(await p.inputValue(field(3,'ifContains')),'复核');
  assert.equal(await p.inputValue(field(3,'elsePrompt')),'归档');
  assert.match(await p.innerText(rules(3)),/第 2 步结果/);
  const [reply]=await Promise.all([p.waitForResponse(base+'/api/workflows'),tap('#save')]);
  assert.ok(reply.ok());
  assert.equal(writes.length,2);
  assert.deepEqual(writes[1].steps[2].handoff.steps,[2]);
  assert.equal(writes[1].steps[2].delaySeconds,60);
  assert.equal(writes[1].steps[2].approval,true);
  assert.deepEqual(errors,[]);
  console.log('PASS workflow settings, positional constraints, reorder, condition source, template reload and submission');
}finally{
  await browser?.close();
  server.closeAllConnections();
  server.close();
  rmSync(tmp,{recursive:true,force:true});
}
