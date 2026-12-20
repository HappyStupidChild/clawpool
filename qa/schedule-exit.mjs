// Local-only browser tests for navigation with an unfinished schedule.
// The clock, Worker, identities and activity log belong only to this process.
import {launchPhone} from './phone-browser.mjs';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';
import {employeeScope} from '../lib/employee-scopes.mjs';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import assert from 'node:assert/strict';

const root=join(import.meta.dirname,'../.local/tmp');
mkdirSync(root,{recursive:true,mode:0o700});
const tmp=mkdtempSync(join(process.env.TMPDIR?.startsWith(root+'/')?process.env.TMPDIR:root,'schedule-exit-'));
process.env.TMPDIR=tmp;
const key=()=>randomBytes(32).toString('base64url');
const admin=key(),node='sample',department='内容组',user='author';
let now=Date.parse('2027-01-04T00:30:00Z');
const {server,pool,fleet,schedules}=createPoolServer({admin,workers:{[node]:key()},file:':memory:',
  clock:()=>now,recoveryEnv:{},accountingEnv:{}});
const auth=pool.access.issue({id:user,role:'employee',department,agents:['writer'],roles:['writer']},master).token;
const actor=()=>pool.access.identity(user);
const scope=roles=>{
  const input={revision:actor().revision,agents:['writer'],roles};
  const {confirmation}=employeeScope(pool.access,master,user,input,true);
  employeeScope(pool.access,master,user,{...input,confirmation},false);
};
const beat=()=>fleet.heartbeat({id:node,instance:node,mock:false,cpu:10,memory:40,slots:2,agents:['writer'],tags:[],running:[],
  machine:{fingerprint:'1'.repeat(64),gateway:true,ready:true,managed:true,agents:[{id:'writer'}],skills:[],checkedAt:now}});
const name='  门店销售周报  ',prompt='\n整理 {{date}} 的模拟销售记录。\n核对缺货风险。\n';
const narrow={width:320,height:635};
let browser;
try{
  beat();
  fleet.settings(node,{department});
  fleet.agentSettings(node,'writer',{roles:['writer'],limit:1,paused:false},master.id);
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  browser=await launchPhone(tmp);
  const p=await browser.newPage({viewport:narrow,isMobile:true,hasTouch:true,timezoneId:'Asia/Shanghai'});
  p.setDefaultTimeout(8000);
  const errors=[],writes=[];
  p.on('pageerror',e=>errors.push(e.message));
  await p.route('**/*',route=>{
    const r=route.request();
    if(!r.url().startsWith(base+'/'))return route.abort();
    const path=r.url().slice(base.length);
    if(r.method()==='POST'&&path.startsWith('/api/schedules')&&path!=='/api/schedules/preview')writes.push(path);
    return route.continue();
  });
  const wait=s=>p.waitForSelector(s),gone=s=>p.waitForSelector(s,{state:'hidden'});
  const click=s=>p.locator(s).first().click(),press=key=>p.keyboard.press(key);
  const field=k=>'#scForm [name='+k+']';
  const fill=(k,v)=>p.fill(field(k),v),get=k=>p.inputValue(field(k));
  const refresh=()=>p.evaluate(()=>refresh(false));
  const guarded=()=>p.evaluate(()=>!window.dispatchEvent(new Event('beforeunload',{cancelable:true})));
  const login=async token=>{
    await p.fill('#login input',token);await click('#login [type=submit]');await wait('#openSchedules');
  };
  const start=async()=>{await click('#openSchedules');await click('#scNew');await wait('#scForm');};
  const keep=async()=>{await click('#scKeep');await gone('#scExit');};
  const discard=async()=>{await click('#scDiscard');await gone('#scExit');};
  const values=()=>p.locator('#scForm').evaluate(form=>[...new FormData(form)]);
  const storage=()=>p.evaluate(()=>JSON.stringify([sessionStorage,localStorage,location.href,history.state]));
  const fit=async()=>{
    const problems=await p.locator('#scExit,#scExit button').evaluateAll(nodes=>nodes.filter(e=>
      e.scrollWidth>e.clientWidth+2||e.matches('button')&&e.getBoundingClientRect().height<44).map(e=>e.id));
    assert.deepEqual(problems,[]);
  };
  await p.goto(base+'/#jobs');await login(auth);
  await start();assert.equal(await guarded(),false);
  await click('#scList');await wait('#scNew');await click('#scNew');
  await click('#scDaily');await click('#scClose');await wait('#scExit');
  assert.equal(await p.evaluate(()=>document.activeElement.id),'scKeep');
  await press('Escape');await gone('#scExit');
  assert.equal(await p.locator('.scDays input:checked').count(),7);
  await click('#scWork');assert.equal(await guarded(),false);
  await click('#scDate');await click('#scList');await wait('#scExit');await fit();
  await p.setViewportSize({width:667,height:320});
  await p.locator('#scExit h2,#scExit p,#scExit button').evaluateAll(items=>items.forEach(e=>e.style.fontSize='24px'));
  await fit();await keep();assert.equal(await get('prompt'),'{{date}}');
  await p.setViewportSize(narrow);
  await click('#scList');await discard();await wait('#scListBody');await click('#scClose');
  assert.equal(await guarded(),false);
  console.log('PASS unchanged schedule, calendar presets, inserted date, exit focus, narrow screen and enlarged landscape');

  await p.evaluate(()=>location.hash='sent');await wait('#stForm');
  await p.evaluate(()=>location.hash='jobs');await gone('#stForm');
  await start();await fill('name',name);await fill('prompt',prompt);
  await p.selectOption(field('mode'),'role');await p.selectOption(field('agent'),'writer');
  await p.selectOption(field('zone'),'Asia/Tokyo');await fill('time','10:15');await fill('limit','6');
  await click('#scCustom');await click('.scDays [value="1"]');await click('.scDays [value="6"]');
  const initial=await values();
  assert.equal(await guarded(),true);
  await p.goBack();await wait('#scExit');
  assert.equal(new URL(p.url()).hash,'#jobs');
  assert.equal(await p.locator('#draftShelf[open]').count(),0);
  await keep();assert.deepEqual(await values(),initial);
  await press('Escape');await wait('#scExit');
  await p.evaluate(()=>window.dispatchEvent(new Event('offline')));
  await keep();assert.deepEqual(await values(),initial);
  await refresh();await click('#scPreview');await wait('#scConsent');
  await p.check('#scConsent');await click('#scClose');await wait('#scExit');
  await keep();assert.ok(await p.isChecked('#scConsent'));
  await click('#scBack');await wait('#scForm');assert.deepEqual(await values(),initial);
  assert.doesNotMatch(await storage(),/门店销售周报|模拟销售记录/);
  await click('#scPreview');await wait('#scConsent');
  await p.check('#scConsent');await click('#scClose');await wait('#scExit');
  scope([]);await refresh();await keep();
  assert.ok(await p.isDisabled('#scConsent'));assert.ok(await p.isDisabled('#scConfirm'));
  assert.ok(!await p.isChecked('#scConsent'));
  await click('#scBack');assert.equal(await get('agent'),'');assert.equal(await get('prompt'),prompt);
  scope(['writer']);await refresh();assert.equal(await get('agent'),'');
  await p.evaluate(()=>location.hash='sent');await wait('#scExit');await discard();await wait('#stForm');
  await gone('#schedulesDialog');assert.equal(await guarded(),false);
  assert.deepEqual(writes,[]);
  console.log('PASS Back, Esc, interrupted network, unchanged preview fields, revoke during confirmation, explicit navigation');

  await p.evaluate(()=>location.hash='jobs');await gone('#stForm');await start();
  await fill('name',name);await fill('prompt',prompt);await p.selectOption(field('agent'),'writer');
  const started=Promise.withResolvers(),release=Promise.withResolvers();
  await p.route('**/api/schedules/preview',async r=>{
    const response=await r.fetch();started.resolve();await release.promise;await r.fulfill({response});
  },{times:1});
  await click('#scPreview');await started.promise;
  await click('#scClose');await wait('#scDiscard');await discard();await gone('#schedulesDialog');
  await start();
  const response=p.waitForResponse(r=>r.url().endsWith('/api/schedules/preview'));
  release.resolve();await response;
  await fill('prompt',prompt);await click('#scClose');await wait('#scExit');
  await p.evaluate(()=>signOut());await gone('#scExit');await gone('#schedulesDialog');
  await login(admin);assert.equal(await guarded(),false);
  assert.doesNotMatch(await p.content(),/门店销售周报|模拟销售记录/);
  await start();await p.selectOption(field('pin'),node);await click('#scClose');await keep();
  assert.equal(await get('pin'),node);
  await click('#scClose');await discard();await gone('#schedulesDialog');
  await click('#logout');await login(auth);await start();
  assert.equal(await get('prompt'),'');assert.equal(await get('name'),'');
  assert.deepEqual(writes,[]);
  console.log('PASS discarded in-flight preview, identity reset and pinned Mac retained without persistence or accidental writes');

  await fill('name',name);await fill('prompt',prompt);await p.selectOption(field('agent'),'writer');
  await click('#scPreview');await wait('#scConsent');await p.check('#scConsent');
  await click('#scConfirm');await wait('.scSuccess');
  assert.deepEqual(writes,['/api/schedules']);assert.equal(await guarded(),false);
  const first=schedules.list(actor()).items[0];
  now=first.nextAt;beat();schedules.tick();
  const {job}=pool.claim(node);
  pool.finish({jobId:job.id,id:node,lease:job.lease,uncertain:true,output:'模拟结果不明'});
  await click('#scRefresh');await click('#scResume');await wait('#scUnresolved');
  const warning=await p.innerText('#scUnresolved');
  assert.ok(warning.includes(job.id));assert.match(warning,/1 项.*尚未结案/);
  assert.match(warning,/未来.*另行核查/);assert.ok(await p.isDisabled('#scConfirm'));
  assert.equal(await guarded(),false);await click('#scClose');await gone('#schedulesDialog');
  assert.equal(schedules.detail(actor(),first.id).status,'review');
  pool.resolve(job.id,{note:'测试核查完成',expectedAttempt:1},master.id);
  await click('#openSchedules');await click('[data-schedule]');await click('#scResume');
  await wait('#scConsent');assert.equal(await p.locator('#scUnresolved').count(),0);
  await p.check('#scConsent');await click('#scConfirm');await wait('.scSuccess');
  assert.equal(schedules.detail(actor(),first.id).status,'active');
  assert.deepEqual(writes,['/api/schedules','/api/schedules/'+first.id+'/resume']);
  assert.deepEqual(errors,[]);
  console.log('PASS confirmed creation, unresolved run warning, resolved run and explicit future-only resume');
}finally{
  await browser?.close();
  server.closeAllConnections();
  await new Promise(resolve=>server.close(resolve));
  rmSync(tmp,{recursive:true,force:true,maxRetries:3});
}
