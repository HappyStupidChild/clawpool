// Browser verification on a synthetic clock, an in-memory server and fake Macs.
// No live scheduler, credentials, cloud models, or browser profiles are used.
import {launchPhone} from './phone-browser.mjs';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';
import {once} from 'node:events';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';

const root=join(import.meta.dirname,'../.local/tmp');
mkdirSync(root,{recursive:true,mode:0o700});
const tmp=mkdtempSync(join(process.env.TMPDIR?.startsWith(root+'/')?process.env.TMPDIR:root,'schedules-'));
process.env.TMPDIR=tmp;
const key=()=>randomBytes(32).toString('base64url');
const admin=key(),workers={'mini-01':key(),'mini-02':key()};
let now=Date.parse('2027-01-04T00:30:00Z'); // Monday, 08:30 Shanghai
const {server,pool,fleet,schedules}=createPoolServer({admin,workers,file:':memory:',clock:()=>now,recoveryEnv:{}});
const beat=()=>{
  for(const [i,id] of Object.keys(workers).entries()){
    const agents=i?['analyst']:['writer','editor'];
    fleet.heartbeat({id,instance:'fixture'+i,mock:false,slots:4,agents,
      tags:[],memory:36,cpu:20,running:[],machine:{fingerprint:String(i+1).repeat(64),hostname:id,
        ready:true,managed:true,gateway:true,checkedAt:now,agents:agents.map(id=>({id,skills:[]})),skills:[]}});
  }
};
let browser;
try{
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  const shift=pool.access.issue({role:'operator',id:'shift'},master).token;
  const viewer=pool.access.issue({role:'viewer',id:'observer'},master).token;
  const staff=pool.access.issue({role:'employee',id:'content',department:'内容部',agents:['writer']},master).token;
  beat();
  fleet.settings('mini-01',{name:'上海办公室',department:'内容部'});
  fleet.settings('mini-02',{name:'运营中心',department:'运营部'});
  fleet.agentSettings('mini-01','writer',{roles:['brief'],limit:2,paused:false},'admin');
  const api=async(path,body,token=admin,id)=>{
    const response=await fetch(base+'/api/'+path,{method:body?'POST':'GET',redirect:'error',
      headers:{authorization:'Bearer '+token,'content-type':'application/json',...(id?{'idempotency-key':id}:{})},
      body:body?JSON.stringify(body):undefined});
    const data=await response.json();
    assert.ok(response.ok,data.error);
    return data;
  };
  const template={name:'工作日晨报',prompt:'整理 {{date}} 的运营摘要，列出三项优先事项。'};
  await api('templates',template);
  const seed=async(token,name,extra={})=>{
    const s={agent:'writer',prompt:'生成简报',name,zone:'Asia/Shanghai',time:'17:00',days:[1,2,3,4,5],limit:12,...extra};
    const {slots}=await api('schedules/preview',s,token);
    return api('schedules',{...s,expectedNextAt:slots[0],confirm:true},token,randomUUID());
  };
  browser=await launchPhone(tmp);
  const phone={width:390,height:844},desktop={width:1360,height:940};
  const p=await browser.newPage({viewport:phone,hasTouch:true,isMobile:true,timezoneId:'Asia/Shanghai'});
  p.setDefaultTimeout(8000);
  const errors=[],posts=[],checks=[];
  p.on('pageerror',e=>errors.push(e.message));
  p.on('request',r=>{
    if(r.method()==='POST' && r.url()===base+'/api/schedules')posts.push({id:r.headers()['idempotency-key'],...r.postDataJSON()});
    if(r.method()==='GET' && r.url()===base+'/api/schedules/receipt')checks.push(r.headers()['idempotency-key']);
  });
  await p.route('**/*',r=>r.request().url().startsWith(base+'/')?r.continue():r.abort());
  const wait=s=>p.waitForSelector(s,{state:'visible'});
  const hidden=s=>p.waitForSelector(s,{state:'hidden'});
  const click=s=>p.locator(s).first().click();
  const count=s=>p.locator(s).count();
  const text=s=>p.locator(s).first().innerText();
  const card=id=>'[data-schedule="'+id+'"]';
  const close=async()=>{await click('#scClose');await hidden('#schedulesDialog');};
  const discardCopy=async()=>{
    await click('#scClose');await wait('#scExit');
    await click('#scDiscard');await hidden('#schedulesDialog');
  };
  const login=async token=>{
    await p.fill('#login input',token);await click('#login button');await wait('#shell');
    await p.evaluate(()=>location.hash='jobs');await wait('nav a[aria-current][href="#jobs"]');
  };
  const switchUser=async token=>{await click('#logout');await login(token);};
  const showList=async()=>{await click('#openSchedules');await wait('#scListBody');};
  const newPlan=async()=>{await click('#scNew');await wait('#scForm');};
  const accept=async()=>{
    await wait('#scConsent');
    assert.ok(await p.isDisabled('#scConfirm'));
    assert.match(await text('.scReview'),/费用/);
    await p.check('#scConsent');await click('#scConfirm');
  };
  const widths=async()=>{
    for(const [width,height] of [[320,658],[375,812],[390,844],[740,385],[960,700],[1360,940]]){
      await p.setViewportSize({width,height});
      const bad=await p.evaluate(()=>[document.documentElement,...document.querySelectorAll(
        'dialog[open],#workspace,header,.actions,.detailState,.scBody,.scFoot,.scRow,.scReview,.scTimes,.scFields,#scForm,.scWarning,.scBox,.scRuns li,.scCard,.scSummary,.scWhen,.scTabs,.scDays')]
        .filter(el=>el.clientWidth && el.scrollWidth>el.clientWidth+2).map(el=>el.id||el.className||el.tagName));
      assert.deepEqual(bad,[],'width '+width);
    }
    await p.setViewportSize(phone);
  };
  const screenshot=async()=>{
    if(!process.argv.includes('--screenshots'))return;
    for(const [viewport,suffix] of [[desktop,''],[phone,'-mobile']]){
      await p.setViewportSize(viewport);
      await p.evaluate(()=>{document.activeElement?.blur();document.querySelector('.scBody').scrollTop=0;});
      await p.mouse.move(1,1);await p.waitForTimeout(400);
      await p.screenshot({path:join(import.meta.dirname,'../docs/images/schedules'+suffix+'.png')});
    }
  };
  const fields=key=>'#scForm [name='+key+']';
  const fill=async(name,prompt)=>{
    await p.fill(fields('name'),name);await p.fill(fields('prompt'),prompt);
    await p.selectOption(fields('agent'),'writer');await p.selectOption(fields('zone'),'Asia/Shanghai');
  };
  await p.goto(base);await login(admin);await wait('#openSchedules');
  await p.route('**/api/schedules?*',r=>r.abort(),{times:1});
  await click('#openSchedules');await wait('#scRetry');await click('#scRetry');await wait('#scListBody');
  assert.match(await text('.scEmpty'),/还没有定时计划/);
  await newPlan();await widths();
  await click('#scTemplate');await wait('#scApply');await click('#scApply');await hidden('#scTemplates');
  assert.equal(await p.inputValue(fields('name')),template.name);
  assert.equal(await p.inputValue(fields('prompt')),template.prompt);
  await p.selectOption(fields('pin'),'mini-01');
  assert.equal(await count(fields('agent')+' option[value=analyst]'),0);
  await p.selectOption(fields('mode'),'role');await p.selectOption(fields('agent'),'brief');
  await p.selectOption(fields('zone'),'Asia/Shanghai');
  await click('#scDaily');assert.equal(await count('.scDays input:checked'),7);
  await click('#scCustom');assert.equal(await count('.scDays input:checked'),0);
  await click('#scPreview');await wait('#scError');assert.match(await text('#scError'),/至少/);
  await click('.scDays input[value="1"]');await click('.scDays input[value="7"]');
  await p.fill(fields('time'),'09:00');await p.fill(fields('limit'),'8');
  await click('#scPreview');await wait('.scReview');await widths();
  assert.equal(await count('.scTimes li'),5);
  assert.match(await text('.scTimes li'),/09:00/);
  assert.match(await text('.scReview .scBox'),/一、日/);
  await click('#scBack');await wait('#scForm');
  assert.equal(await p.inputValue(fields('agent')),'brief');
  await click('#scWork');assert.equal(await count('.scDays input:checked'),5);
  await p.route('**/api/schedules/preview',r=>r.abort(),{times:1});
  await click('#scPreview');await wait('#scError');
  assert.equal(await p.inputValue(fields('prompt')),template.prompt);
  await click('#scPreview');await wait('#scConsent');
  assert.equal(posts.length,0);
  assert.equal((await api('schedules')).total,0);
  await accept();await wait('.scSuccess');
  assert.equal(posts.length,1);
  assert.match(posts[0].id,/^[a-f0-9-]{36}$/);
  assert.equal(posts[0].confirm,true);assert.equal(posts[0].byRole,true);
  assert.equal(posts[0].pin,'mini-01');
  assert.deepEqual(posts[0].days,[1,2,3,4,5]);
  assert.equal(posts[0].expectedNextAt,Date.parse('2027-01-04T01:00:00Z'));
  assert.equal((await api('schedules')).total,1);
  assert.equal(pool.sql('SELECT COUNT(*) n FROM jobs').get().n,0);
  const first=(await api('schedules')).items[0];
  assert.equal(first.status,'active');
  assert.equal(await count('#scCopy'),0);
  await click('#scPause');await wait('#scConfirm');await click('#scConfirm');await wait('#scResume');
  assert.equal(await count('#scCopy'),0);
  await click('#scResume');await wait('#scConsent');await accept();await wait('#scPause');
  await close();
  console.log('PASS template, role and device scope, repeat calendar, safe preview, explicit consent, pause and resume');

  now=first.nextAt;beat();schedules.tick();
  const {job}=pool.claim('mini-01');
  assert.equal(job.agent,'writer');
  assert.match(job.prompt,/2027-01-04/);
  pool.finish({id:'mini-01',jobId:job.id,lease:job.lease,ok:false,output:'合成失败结果'});
  const due=await api('jobs/'+job.id);
  assert.equal(due.scheduleId,first.id);
  assert.equal(due.scheduleDueAt,first.nextAt);
  assert.equal((await api('schedules/'+first.id)).status,'review');
  await p.evaluate(()=>refresh());await wait('#scheduleCount');
  assert.equal(await text('#scheduleCount'),'1');
  await showList();await click('#scReviewOnly');await wait('#scReviewOnly[aria-pressed=true]');
  assert.equal(await count('[data-schedule]'),1);
  assert.equal(await p.getAttribute('#scAll','aria-pressed'),'true');
  await click(card(first.id));await wait('.scRuns');await widths();
  assert.equal(await count('#scCopy'),0);
  assert.match(await text('.scRuns'),/失败/);
  await click('.scRuns [data-action=job]');await wait('#detail[open]');
  assert.match(await text('#detail'),/定时派单/);
  assert.equal(await count('#detail [data-action=retry]'),0);
  await click('#detail [data-action=schedule]');await hidden('#detail');await wait('#scResume');
  await click('#scList');await wait('#scReviewOnly[aria-pressed=true]');
  await click('#scReviewOnly');await wait('#scReviewOnly[aria-pressed=false]');
  await close();
  await p.evaluate(()=>refresh());await wait('.jobNote');
  assert.match(await text('.jobNote'),/定时派单/);
  await click('#content [data-action=job]');await wait('#detail[open]');
  await click('#detail [data-action=schedule]');await wait('#scResume');await close();
  await switchUser(shift);
  assert.ok(await p.isHidden('#scheduleCount'));
  await click('#content [data-action=job]');await wait('#detail[open]');
  assert.match(await text('#detail'),/定时派单/);
  assert.equal(await count('#detail [data-action=schedule]'),0);
  await p.keyboard.press('Escape');await hidden('#detail');
  await showList();
  assert.equal(await count('#scAll'),0);
  assert.equal(await count('[data-schedule]'),0);
  await close();
  console.log('PASS controlled dispatch, date expansion, review filter, linked jobs, owner-only plan back-links and operator isolation');

  await switchUser(staff);
  await showList();await newPlan();
  assert.equal(await count('#scForm [name=mode]:visible,#scForm [name=pin]'),0);
  assert.deepEqual(await p.locator('#scForm [name=agent] option').evaluateAll(xs=>xs.map(x=>x.value)),['','writer']);
  const personal='仅供本人使用的测试指令';
  await fill('内容进度简报',personal);
  await p.fill(fields('time'),'16:30');
  await p.fill(fields('limit'),'3');
  await click('#scDaily');await click('#scPreview');await wait('#scConsent');
  assert.equal(await count('.scTimes li'),3);
  await p.route('**/api/schedules',async route=>{
    const response=await route.fetch();
    assert.equal(response.status(),201);
    await route.abort();
  },{times:1});
  await p.route('**/api/schedules/receipt',route=>route.abort(),{times:1});
  await accept();await wait('#scReceipt');await widths();
  assert.equal(posts.length,2);
  assert.ok(!('pin' in posts[1]) && posts[1].byRole===false);
  assert.equal(posts[1].agent,'writer');
  assert.deepEqual(checks,[posts[1].id]);
  const storage=await p.evaluate(()=>JSON.stringify([sessionStorage,localStorage]));
  assert.equal(storage.includes(personal),false);
  assert.equal(storage.includes(posts[1].id),true);
  await close();
  await p.reload();await wait('#openSchedules.unconfirmed');
  await click('#openSchedules');await wait('.scSuccess');
  assert.match(await text('.scSuccess'),/找回/);
  assert.deepEqual(checks,[posts[1].id,posts[1].id]);
  assert.equal(posts.length,2);
  assert.equal((await api('schedules',undefined,staff)).total,1);
  const employeePlan=(await api('schedules',undefined,staff)).items[0];
  await close();

  await switchUser(admin);
  const weekly=await seed(admin,'研发周报汇总',{days:[5],agent:'analyst',time:'15:00',pin:'mini-02',limit:8});
  const monitor=await seed(admin,'运营数据核对',{time:'10:15',days:[1,3,5],limit:24});
  await api('schedules/'+monitor.id+'/pause',{revision:monitor.revision});
  await seed(admin,'每日销售摘要',{time:'17:45',days:[1,2,3,4,5,6,7],agent:'editor',limit:30});
  await showList();await widths();await screenshot();
  await click('#scAll');await wait(card(employeePlan.id));await click(card(employeePlan.id));await wait('#scPause');
  assert.equal(await count('#scArchive,.scPrompt,#scResume'),0);
  assert.equal(await p.evaluate(t=>document.querySelector('#schedulesDialog').textContent.includes(t),personal),false);
  await click('#scPause');await wait('#scConfirm');await click('#scConfirm');await wait('.scSuccess');
  assert.equal(await count('#scArchive,#scResume'),0);
  assert.equal((await api('schedules/'+employeePlan.id,undefined,staff)).status,'paused');
  await close();
  console.log('PASS staff restrictions, interruption after committed POST, GET-only receipt recovery and administrator pause');

  await switchUser(staff);
  await showList();await click(card(employeePlan.id));await wait('#scResume');
  await click('#scResume');await accept();await wait('#scPause');
  await click('#scArchive');await wait('#scConfirm');await click('#scConfirm');await wait('.scSuccess');
  assert.match(await text('.scTag'),/已归档/);
  await click('#scCopy');await wait('#scDraft');await widths();
  assert.match(await text('#scDraft'),/这是新草稿，次数重新计算，核对后再启用/);
  assert.equal(await count('#scForm [name=mode]:visible,#scForm [name=pin]'),0);
  assert.equal(await p.inputValue(fields('name')),employeePlan.name);
  assert.equal(await p.inputValue(fields('prompt')),personal);
  assert.equal(await p.inputValue(fields('agent')),'writer');
  assert.equal(await p.inputValue(fields('zone')),'Asia/Shanghai');
  assert.equal(await p.inputValue(fields('limit')),'3');
  assert.equal(await p.inputValue(fields('time')),'16:30');
  assert.equal(await count('.scDays input:checked'),7);
  await click('#scPreview');await wait('#scConsent');
  assert.ok(await p.isDisabled('#scConfirm'));
  await click('#scBack');await wait('#scDraft');
  assert.equal(posts.length,2);
  assert.equal((await api('schedules',undefined,staff)).total,1);
  await discardCopy();
  await switchUser(admin);
  await showList();await click('#scAll');await wait(card(employeePlan.id));
  await click(card(employeePlan.id));await wait('.scTag.archived');
  assert.equal(await count('#scCopy'),0);
  await close();
  await p.setViewportSize(desktop);
  await showList();await click(card(weekly.id));await wait('#scPause');
  await click('#scPause');await wait('#scConfirm');
  await api('schedules/'+weekly.id+'/pause',{revision:weekly.revision});
  await click('#scConfirm');await wait('#scCheck');
  assert.match(await text('#scError'),/已变化/);
  await click('#scCheck');await wait('#scResume');
  await click('#scList');await wait('#scNew');
  await newPlan();await fill('过期预览','用于核对过期预览');
  await p.fill(fields('time'),'09:01');await click('#scPreview');await wait('#scConsent');
  now+=65_000;beat();await accept();await wait('#scError');await wait('#scForm');
  assert.match(await text('#scError'),/时间已变化/);
  assert.equal(await p.inputValue(fields('name')),'过期预览');
  assert.equal((await api('schedules')).total,4);
  await click('#scPreview');await wait('#scConsent');
  await p.route('**/api/schedules',r=>r.abort(),{times:1});
  await accept();await wait('#scForget');
  assert.ok(await p.isDisabled('#scForget'));
  const archived=await seed(admin,'已归档的核对计划');
  await api('schedules/'+archived.id+'/archive',{revision:archived.revision});
  await click('#scList');await wait(card(archived.id));
  await click(card(archived.id));await wait('.scTag.archived');
  assert.equal(await count('#scCopy'),0);
  await click('#scList');await wait('#scReceipt');await click('#scReceipt');await wait('#scForget');
  await p.check('#scAcknowledge');await click('#scForget');await wait('#scListBody');await close();
  assert.equal(posts.length,4);

  for(let i=0;i<17;i++){
    const seedPlan=await seed(shift,'测试计划 '+i,{agent:'writer'});
    if(i===0)await api('schedules/'+seedPlan.id+'/archive',{revision:seedPlan.revision},shift);
  }
  const foreign=await seed(shift,'运维异常提醒',{time:'09:04'});
  now=foreign.nextAt;beat();schedules.tick();
  const failed=pool.claim('mini-01').job;
  pool.finish({id:'mini-01',jobId:failed.id,lease:failed.lease,ok:false,output:'合成失败结果'});
  await p.evaluate(()=>refresh());await wait('#scheduleCount');
  assert.equal(await text('#scheduleCount'),'2');
  await showList();
  await click('#scAll');await wait('#scNext');
  assert.equal(await count('[data-schedule]'),20);
  await click('#scNext');await wait('#scPrev');await wait(card(first.id));
  await click('#scPrev');await wait(card(foreign.id));
  await click('#scReviewOnly');await wait('#scReviewOnly[aria-pressed=true]');
  assert.equal(await count('[data-schedule]'),2);
  await wait(card(foreign.id));
  await click(card(first.id));await wait('#scResume');
  await click('#scResume');await accept();await wait('#scPause');
  await click('#scList');await wait('#scReviewOnly[aria-pressed=true]');
  assert.equal(await count('[data-schedule]'),1);
  await close();
  console.log('PASS revision and stale-preview conflicts, guarded missing receipt, archive, filtered pagination and review recovery');

  await p.setViewportSize(phone);
  const onceOnly=await seed(admin,'限次项目周报',{agent:'brief',byRole:true,pin:'mini-01',time:'09:05',days:[1,3],limit:1});
  now=onceOnly.nextAt;beat();schedules.tick();await p.evaluate(()=>refresh());
  await showList();await click(card(onceOnly.id));await wait('.scRuns .queued');
  assert.equal(await text('.scTag.finished'),'次数用完');
  assert.match(await text('.scBody'),/末次任务.*运行记录/);
  assert.equal(await count('#scCopy'),0);
  const running=pool.claim('mini-01').job;
  await click('#scRefresh');await wait('.scRuns .running');
  assert.equal(await count('#scCopy'),0);
  pool.finish({id:'mini-01',jobId:running.id,lease:running.lease,ok:true,output:'模拟完成'});
  await click('#scRefresh');await wait('#scCopy');await widths();
  await click('#scCopy');await wait('#scDraft');await widths();
  assert.equal(await p.inputValue(fields('mode')),'role');
  assert.equal(await p.inputValue(fields('pin')),'mini-01');
  assert.equal(await p.inputValue(fields('agent')),'brief');
  assert.equal(await p.inputValue(fields('limit')),'1');
  assert.deepEqual(await p.locator('.scDays input:checked').evaluateAll(xs=>xs.map(x=>+x.value)),[1,3]);
  await click('#scPreview');await wait('#scConsent');
  assert.equal(posts.length,4);
  await accept();await wait('.scSuccess');
  assert.equal(posts.length,5);
  assert.equal(posts.at(-1).name,onceOnly.name);
  assert.equal(posts.at(-1).limit,1);
  assert.equal((await api('schedules/'+onceOnly.id)).status,'finished');
  assert.equal(await count('#scCopy'),0);
  await close();

  const uncertain=await seed(admin,'核查待定结果',{time:'09:06',limit:1});
  now=uncertain.nextAt;beat();schedules.tick();
  const unresolved=pool.claim('mini-01').job;
  pool.finish({id:'mini-01',jobId:unresolved.id,lease:unresolved.lease,uncertain:true,output:'结果不明'});
  fleet.agentSettings('mini-01','writer',{roles:[],limit:2,paused:false},'admin');
  await p.evaluate(()=>refresh());await showList();
  await click(card(uncertain.id));await wait('.scRuns .review');
  assert.equal(await count('#scCopy'),0);
  await click('#scList');await wait(card(onceOnly.id));await click(card(onceOnly.id));
  await wait('#scCopy');await click('#scCopy');await wait('#scDraft');
  assert.equal(await p.inputValue(fields('agent')),'');
  assert.match(await text('#scTargetNote'),/重新选择/);
  assert.equal(await p.evaluate(()=>document.querySelector('#scForm').checkValidity()),false);
  await discardCopy();
  console.log('PASS copy closed own plans only, no implicit creation, invalid targets require reselection and unresolved work blocks copying');

  // Starting with the earlier operator's one outstanding review, generate
  // another 20 and let the other operator resolve one while page 2 is open.
  const relief=pool.access.issue({role:'operator',id:'relief'},master).token;
  let toResolve;
  for(let i=0;i<20;i++)toResolve=await seed(relief,'轮值核对 '+i,{time:'09:07'});
  now=toResolve.nextAt;beat();
  for(let i=0;i<20;i++){
    schedules.tick();
    const item=pool.claim('mini-01').job;
    assert.ok(item);
    pool.finish({id:'mini-01',jobId:item.id,lease:item.lease,ok:false,output:'合成失败结果'});
  }
  await p.evaluate(()=>refresh());
  assert.equal(await text('#scheduleCount'),'21');
  await showList();await click('#scReviewOnly');await wait('#scNext');
  await click('#scNext');await wait('#scPrev');
  assert.equal(await count('[data-schedule]'),1);
  const held=await api('schedules/'+toResolve.id,undefined,relief);
  await api('schedules/'+held.id+'/archive',{revision:held.revision},relief);
  await click('#scRefresh');await wait('#scReviewOnly[aria-pressed=true]');
  assert.equal(await count('[data-schedule]'),20);
  assert.equal(await count('#scNext,#scPrev'),0);
  assert.equal(await p.getAttribute('#scAll','aria-pressed'),'true');
  await close();

  // Both machines still have inventory. Only mini-02 remains registered,
  // temporarily offline, and offers the same role as the removed device.
  fleet.agentSettings('mini-01','writer',{roles:['brief'],limit:2,paused:false},'admin');
  fleet.agentSettings('mini-02','analyst',{roles:['brief'],limit:2,paused:false},'admin');
  pool.enabled.delete('mini-01');
  now+=90_000;
  await p.evaluate(()=>refresh());
  await showList();await newPlan();
  assert.equal(await count(fields('pin')+' option[value=mini-01]'),0);
  assert.match(await text(fields('pin')+' option[value=mini-02]'),/离线/);
  assert.equal(await count(fields('agent')+' option[value=writer]'),0);
  assert.equal(await count(fields('agent')+' option[value=analyst]'),1);
  await click('#scList');await wait(card(onceOnly.id));await click(card(onceOnly.id));
  await wait('#scCopy');await click('#scCopy');await wait('#scDraft');
  assert.notEqual(await p.inputValue(fields('pin')),'');
  assert.equal(await p.inputValue(fields('agent')),'');
  assert.equal(await p.evaluate(()=>document.querySelector('#scForm').checkValidity()),false);
  await p.selectOption(fields('pin'),'mini-02');await p.selectOption(fields('agent'),'brief');
  await click('#scPreview');await wait('#scConsent');
  assert.match(await text('.scReview'),/指定 mini-02/);
  assert.equal(posts.length,5);
  await discardCopy();
  console.log('PASS filtered last-page recovery and explicit re-selection of removed devices without hiding offline registrations');

  await showList();
  const stalled=Promise.withResolvers(),resume=Promise.withResolvers();
  await p.route('**/api/schedules/'+first.id,async r=>{
    const response=await r.fetch();stalled.resolve();await resume.promise;await r.fulfill({response});
  },{times:1});
  await click(card(first.id));await stalled.promise;
  await p.evaluate(()=>signOut());await login(viewer);
  const stale=p.waitForResponse(r=>r.url().endsWith('/api/schedules/'+first.id));
  resume.resolve();await stale;
  assert.ok(await p.isHidden('#openSchedules'));
  assert.equal(await count('#schedulesDialog'),0);
  await p.evaluate(()=>openSchedules());
  assert.equal(await count('#schedulesDialog'),0);
  assert.equal(await p.evaluate(t=>document.body.textContent.includes(t),template.prompt),false);
  assert.deepEqual(errors,[]);
  console.log('PASS logout cleanup, late response suppression, viewer restrictions and 320–1360 px layouts');

} finally {
  await browser?.close();
  await new Promise(resolve=>server.close(resolve));
  rmSync(tmp,{force:true,recursive:true,maxRetries:3});
}
