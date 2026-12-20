// Synthetic, local-only employee dispatch. Role IDs may match granted Agent IDs.
// No simulator calls an actual OpenClaw process or external service.
import {launchPhone} from './phone-browser.mjs';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';

const root=join(import.meta.dirname,'../.local/tmp');
mkdirSync(root,{recursive:true,mode:0o700});
const tmp=mkdtempSync(join(root,'employee-'));
process.env.TMPDIR=tmp;
const key=()=>randomBytes(32).toString('base64url');
const admin=key(),node='private-host',other='foreign-host',hiddenAgent='private-writer';
const department='市场部',name='editor',common='brief';
let now=Date.parse('2027-04-12T00:35:00Z');
const workers={[node]:key(),[other]:key()};
const {server,pool,fleet,schedules}=createPoolServer({admin,workers,file:':memory:',clock:()=>now,recoveryEnv:{},accountingEnv:{}});
const phone={width:390,height:844},small={width:320,height:653},desktop={width:1360,height:947};
const roles=['brief','research','archive'],agents=['brief','main'];
const user=(id,agents,roles)=>pool.access.issue({id,role:'employee',department,agents,roles},master).token;
const staff=user(name,agents,roles),only=user('author',[],[common]);
const prompt='根据本周市场调研资料，汇总三条用户反馈，并为每条反馈提出一项产品改进建议。';
function beat(){
  for(const [i,id] of [node,other].entries()){
    const list=i?['unrelated']:['main',common,hiddenAgent];
    fleet.heartbeat({id,instance:id,mock:false,slots:2,agents:list,tags:[],cpu:12,memory:35,running:[],
      machine:{fingerprint:String(i+1).repeat(64),managed:true,gateway:true,ready:true,checkedAt:now,skills:[],
        agents:list.map(id=>({id,skills:[]}))}});
  }
}
let browser;
try{
  beat();
  fleet.settings(node,{department});
  fleet.settings(other,{department:'研发部'});
  fleet.agentSettings(node,hiddenAgent,{roles:[common,'research'],limit:1,paused:false},master.id);
  fleet.agentSettings(other,'unrelated',{roles:[common,'archive'],limit:1,paused:false},master.id);
  const doc=pool.access.upload(master,{kind:'knowledge',name:'市场调研摘要.txt',department,data:Buffer.from('合成资料').toString('base64')});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  const api=async(path,body,actor=admin)=>{
    const r=await fetch(base+'/api/'+path,{method:body?'POST':'GET',redirect:'error',
      headers:{authorization:'Bearer '+actor,'content-type':'application/json'},body:JSON.stringify(body)});
    assert.ok(r.ok,'Unexpected HTTP '+r.status+' for '+path);
    return r.json();
  };
  const scope=async(list,roleList)=>{
    const path='users/'+name+'/scope';
    const body={agents:list,roles:roleList,revision:pool.access.identity(name).revision};
    const {confirmation}=await api(path+'/preview',body);
    return api(path,{...body,confirmation});
  };
  browser=await launchPhone(tmp);
  const p=await browser.newPage({viewport:phone,isMobile:true,hasTouch:true,timezoneId:'Asia/Shanghai'});
  p.setDefaultTimeout(8500);
  const errors=[],posts=[],planned=[];
  let lose=false;
  p.on('pageerror',e=>errors.push(e.message));
  p.on('dialog',d=>d.accept());
  await p.route('**/*',async route=>{
    const request=route.request(),url=request.url();
    if(!url.startsWith(base+'/'))return route.abort();
    if(request.method()==='POST'){
      if(url===base+'/api/jobs'){
        posts.push(request.postDataJSON());
        if(lose){lose=false;return route.abort();}
      }
      if(url===base+'/api/schedules')planned.push(request.postDataJSON());
    }
    return route.continue();
  });
  const wait=s=>p.waitForSelector(s,{state:'visible'}),hidden=s=>p.waitForSelector(s,{state:'hidden'});
  const click=s=>p.locator(s).first().click(),text=s=>p.locator(s).first().innerText();
  const form='#jobForm ',sc='#scForm ';
  const target=form+'[name=agent]',mode=form+'[name=byRole]',submit=form+'[type=submit]';
  const taskText=form+'[name=prompt]',planner=sc+'[name=agent]',scheduleMode=sc+'[name=mode]';
  const ready=()=>p.waitForFunction(()=>!syncing&&!submitting);
  const login=async t=>{
    await p.fill('#login [name=token]',t);await click('#login [type=submit]');await wait('#create');await ready();
  };
  const refresh=()=>p.evaluate(()=>refresh(false));
  const open=async()=>{await ready();await click('#create');await wait('#composer[open]');};
  const send=async()=>{await click(submit);await hidden('#composer');await ready();};
  const role=async(id=common)=>{
    await p.selectOption(mode,'role');await p.selectOption(target,id);
  };
  const choices=s=>p.locator(s+' option').evaluateAll(xs=>xs.map(x=>x.value));
  const finish=job=>pool.finish({id:node,jobId:job.id,lease:job.lease,ok:true,output:'已完成合成任务'});
  const fits=async context=>{
    const bad=await p.evaluate(()=>[document.documentElement,...document.querySelectorAll(
      '#content,.epJobs,.epControls,.epHint,.epStatus,dialog[open],dialog[open] :is(form,.scBody,.scFoot,.scFields,.scReview,.pair,label,p)')]
      .filter(e=>e.clientWidth&&e.scrollWidth>e.clientWidth+2).map(e=>e.id||e.className||e.tagName));
    assert.deepEqual([...new Set(bad)],[],context+' horizontal layout');
  };
  const privateView=async()=>{
    const view=await p.content();
    for(const value of [node,other,hiddenAgent,'unrelated'])assert.ok(!view.includes(value),'Unexpected private device or actual Agent');
  };
  await p.goto(base+'/#jobs');await login(staff);
  await open();
  assert.deepEqual(await choices(target),['',...agents]);
  assert.equal(await p.inputValue(target),'main');
  await p.selectOption(mode,'role');
  assert.deepEqual(await choices(target),['',...roles]);
  assert.equal(await p.inputValue(target),'');
  assert.ok(!await p.isVisible(form+'[name=pin]'));
  assert.match(await text(target+' option[value=archive]'),/暂无匹配/);
  assert.match(await text(target+' option[value=brief]'),/可接单/);
  await p.selectOption(target,'archive');
  assert.match(await text('#availability'),/暂无匹配.*|提交会排队/);
  await p.selectOption(target,common);
  await p.fill(taskText,prompt);
  await wait('#availability .ready');
  await fits('phone role');await privateView();
  if(process.argv.includes('--screenshots')){
    await p.evaluate(()=>{document.activeElement.blur();document.querySelector('#composer').scrollTop=0;});
    await p.mouse.move(1,1);await p.waitForTimeout(450);
    await p.screenshot({path:join(import.meta.dirname,'../docs/images/employee-mobile.png')});
  }
  await click('#newTemplate');await p.fill('#templates [name=name]','市场简报');await click('#templateApply');await hidden('#templates');
  await click('#pickTemplate');await click('[data-pick]');await wait('#templates pre');await click('#templateApply');
  await hidden('#templates');
  assert.equal(await p.inputValue(mode),'role');
  assert.equal(await p.inputValue(target),'');
  assert.match(await text('#templateStatus'),/岗位/);
  await click(submit);assert.equal(posts.length,0);
  await p.selectOption(target,common);
  await click('#knowledgePicker summary');await p.check('#knowledgePicker [name=knowledge]');
  await send();
  assert.deepEqual(posts[0],{agent:common,byRole:true,prompt,knowledge:[doc.id]});
  assert.equal(pool.claim(other).job,null);
  const assigned=pool.claim(node).job;
  assert.equal(assigned.agent,hiddenAgent);
  assert.ok(assigned.prompt.includes('合成资料'));
  await refresh();await open();
  await role();
  await wait('#availability .busy');
  finish(assigned);await refresh();await wait('#availability .ready');
  pool.action(node,'pause');await refresh();await wait('#availability .offline');
  assert.match(await text('#availability'),/排队/);
  pool.action(node,'resume');await refresh();await wait('#availability .ready');
  await p.selectOption(mode,'agent');
  assert.equal(await p.inputValue(target),'');
  await p.selectOption(target,common);
  await p.fill(taskText,'按智能体直接派单');
  await send();
  assert.deepEqual(posts[1],{agent:common,byRole:false,prompt:'按智能体直接派单'});
  const direct=pool.claim(node).job;
  assert.equal(direct.agent,common);finish(direct);await refresh();
  await p.fill('#search',common);await click('#searchHistory');await wait('.jobPaging');
  await p.waitForFunction(()=>!!jobHistory);
  assert.match(await text('#content'),/岗位 · brief/);
  assert.match(await text('#content'),/智能体 · brief/);
  await fits('phone history');
  await click('[data-action=job][data-id="'+assigned.id+'"]');await wait('#detail[open]');
  assert.match(await text('#detailBody'),/按岗位分配/);
  assert.doesNotMatch(await text('#detailBody'),/执行节点|执行轨迹/);
  await privateView();
  for(const path of ['state','jobs?q=brief','jobs/'+assigned.id]){
    const record=await api(path,undefined,staff);
    const j=record.jobs?record.jobs.find(j=>j.id===assigned.id):record;
    assert.equal(j.byRole,true);
    assert.ok(!Object.hasOwn(j,'assignedAgent'));
    assert.equal(j.agent,common);
  }
  await click('#detail .dialogHead button');await click('#clearHistory');
  console.log('PASS dual-target grants, status changes, template, knowledge, department isolation and private role history');

  await p.setViewportSize(small);
  await open();await role();await p.fill(taskText,'仅供离线恢复');
  lose=true;await send();await wait('#restoreDraft:enabled');await click('#restoreDraft');
  await wait('#composer[open]');
  assert.equal(await p.inputValue(taskText),'仅供离线恢复');
  assert.equal(await p.inputValue(target),'');
  await role();await fits('320 restored role');
  await scope(agents,[]);await refresh();
  assert.equal(await p.inputValue(target),'');
  assert.equal(await p.inputValue(taskText),'仅供离线恢复');
  assert.ok(!await p.isVisible(mode));
  assert.match(await text('#availability'),/授权已变化/);
  await click(submit);
  assert.equal(posts.length,3);
  await p.selectOption(target,common);await wait('#availability .ready');
  await scope(agents,roles);await refresh();
  assert.ok(await p.isVisible(mode));
  assert.equal(await p.inputValue(mode),'agent');
  await click('#composer .dialogHead button');
  await click('#draftDiscard');
  console.log('PASS explicit reselection after recovered draft and live grant revocation, no implicit dispatch');

  await p.setViewportSize(desktop);
  const newPlan=async()=>{await click('#openSchedules');await click('#scNew');await wait('#scForm');};
  const accept=async()=>{await p.check('#scConsent');await click('#scConfirm');await wait('.scSuccess');};
  await newPlan();
  assert.equal(await p.locator(sc+'[name=pin]').count(),0);
  await p.selectOption(scheduleMode,'role');await p.selectOption(planner,common);
  await click('#scTemplate');await click('#scApply');await hidden('#scTemplates');
  assert.equal(await p.inputValue(planner),common);
  assert.equal(await p.inputValue(sc+'[name=prompt]'),prompt);
  await click('#scPreview');await wait('#scConsent');
  await fits('desktop confirmation');
  await scope(agents,[]);await refresh();
  assert.ok(await p.isDisabled('#scConsent'));
  assert.ok(await p.isDisabled('#scConfirm'));
  assert.match(await text('#scAccess'),/授权已变化/);
  await click('#scBack');await wait('#scForm');
  assert.equal(await p.inputValue(planner),'');
  assert.equal(await p.inputValue(sc+'[name=prompt]'),prompt);
  await scope(agents,roles);await refresh();
  await p.selectOption(scheduleMode,'role');await p.selectOption(planner,common);
  await click('#scPreview');await wait('#scConsent');await accept();
  await wait('#scPause');
  assert.equal(planned.length,1);
  assert.equal(planned[0].byRole,true);
  assert.equal(planned[0].agent,common);
  assert.ok(!Object.hasOwn(planned[0],'pin'));
  const plan=(await api('schedules',undefined,staff)).items[0];
  now=plan.nextAt;beat();schedules.tick();
  const auto=pool.claim(node).job;
  assert.equal(auto.agent,hiddenAgent);finish(auto);
  await click('#scRefresh');await wait('.scRuns');
  assert.match(await text('.scRuns'),/已完成/);
  const {impact}=await scope(agents,[]);
  assert.equal(impact.schedules,1);
  await refresh();
  await wait('#scAccess');
  await click('#scRefresh');await wait('#scResume');
  assert.ok(await p.isDisabled('#scResume'));
  await click('#scArchive');await click('#scConfirm');await wait('#scCopy');
  await click('#scCopy');await wait('#scDraft');
  assert.equal(await p.inputValue(planner),'');
  assert.match(await text('#scTargetNote'),/授权已变化/);
  await p.selectOption(planner,common);
  await click('#scPreview');await wait('#scConsent');
  await accept();
  assert.equal(planned[1].byRole,false);
  assert.equal(planned[1].agent,common);
  await privateView();
  await click('#scClose');
  console.log('PASS scheduled role execution, revocation during preview, disabled recovery, explicit direct target for copied plan');

  await click('#logout');await login(only);
  await p.setViewportSize(phone);
  await open();
  assert.ok(!await p.isVisible(mode));
  assert.equal(await p.inputValue(mode),'role');
  assert.equal(await p.inputValue(target),common);
  await p.fill(taskText,'仅有岗位的账号');
  await fits('role only');await send();
  assert.deepEqual(posts.at(-1),{agent:common,byRole:true,prompt:'仅有岗位的账号'});
  const roleOnly=pool.claim(node).job;
  assert.equal(roleOnly.agent,hiddenAgent);
  finish(roleOnly);
  await newPlan();
  assert.ok(!await p.isVisible(scheduleMode));
  assert.equal(await p.inputValue(scheduleMode),'role');
  assert.deepEqual(await choices(planner),['',common]);
  await p.selectOption(planner,common);
  await p.fill(sc+'[name=name]','岗位计划');
  await p.fill(sc+'[name=prompt]','岗位测试 {{date}}');
  await p.setViewportSize(small);
  await fits('320 scheduled role');
  await click('#scPreview');await wait('#scConsent');await accept();
  assert.equal(planned.at(-1).byRole,true);
  await click('#scClose');await privateView();
  await click('#logout');
  assert.equal(await p.locator('.epControls').count(),0);
  await login(admin);await open();
  await wait('#composer input[name=agent]');
  await p.selectOption(mode,'role');
  assert.ok(await p.isVisible('#scheduling'));
  assert.deepEqual(errors,[]);
  console.log('PASS roles-only employee, scheduled and manual dispatch, session isolation and restored administrator composer');
}finally{
  await browser?.close();
  server.closeAllConnections();
  await new Promise(resolve=>server.close(resolve));
  rmSync(tmp,{recursive:true,force:true});
}
