import {navTarget} from './nav-target.mjs';
// Real in-memory controller and browser, with only local fixture users, Macs and work.
import {launchPhone} from './phone-browser.mjs';
import {createPoolServer} from '../lib/http.mjs';
import {randomBytes,randomUUID} from 'node:crypto';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {once} from 'node:events';
import {join} from 'node:path';
import assert from 'node:assert/strict';

const root=join(import.meta.dirname,'../.local/tmp');
mkdirSync(root,{recursive:true,mode:0o700});
const tmp=mkdtempSync(join(root,'members-'));
process.env.TMPDIR=tmp;
const key=()=>randomBytes(32).toString('base64url');
const admin=key(),workers={'mini-01':key(),'mini-02':key(),'mini-03':key()};
const now=Date.parse('2026-06-18T01:45:00Z'),servers=[],errors=[];
const desktop={width:1340,height:930},phone={width:390,height:844};
const long='x'.repeat(64);
let browser;
async function fixture(demo=false){
  const {server}=createPoolServer({workers,admin,demo,clock:()=>now,accountingEnv:{},recoveryEnv:{}});
  servers.push(server);
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port;
  async function api(path,body,token=admin,idempotent=false){
    const r=await fetch(origin+'/api/'+path,{method:body?'POST':'GET',redirect:'error',
      headers:{authorization:'Bearer '+token,'content-type':'application/json',
        ...(idempotent?{'Idempotency-Key':randomUUID()}:{})},body:JSON.stringify(body)});
    assert.ok(r.ok,path+' HTTP '+r.status);
    return r.json();
  }
  for(const [index,id] of Object.keys(workers).entries()){
    const agents=[['main','writer','editor'],['writer','translate',long],['financial']][index];
    await api('worker/heartbeat',{id,instance:'fixture',slots:3,agents,tags:[],cpu:15,memory:40,mock:demo,running:[],
      machine:{fingerprint:String(index+1).repeat(64),ready:true,gateway:true,checkedAt:now,
        agents:[...agents,'unassigned'].map(id=>id==='financial'?{id,name:'财务助手'}:{id}),skills:[]}},workers[id]);
    if(!demo)await api('nodes/'+id+'/settings',{department:index===2?'财务部':'内容运营部'});
    for(const [name,roles] of [['writer',['weekly','content']],['editor',['content','review']],
      ['main',['support']],['financial',['payroll']]]){
      if(agents.includes(name))await api('nodes/'+id+'/agents/'+name,{roles,limit:null,paused:false});
    }
  }
  return {origin,api};
}

async function session(origin,mobile=false){
  const p=await browser.newPage({viewport:mobile?phone:desktop,isMobile:mobile,hasTouch:mobile,
    timezoneId:'Asia/Shanghai',reducedMotion:'reduce'});
  p.setDefaultTimeout(6500);
  const writes=[];
  let loseResponse=false;
  p.on('pageerror',e=>errors.push(e.message));
  await p.route('**/*',async r=>{
    const url=r.request().url();
    if(!url.startsWith(origin+'/'))return r.abort();
    if(r.request().method()==='POST'){
      writes.push(new URL(url).pathname);
      if(loseResponse && (url.endsWith('/scope')||url.endsWith('/transfer'))){
        loseResponse=false;
        const reply=await r.fetch();
        assert.equal(reply.status(),200);
        return r.abort();
      }
    }
    return r.continue();
  });
  const wait=s=>p.waitForSelector(s),hidden=s=>p.waitForSelector(s,{state:'hidden'});
  const click=s=>mobile?p.tap(s):p.click(s);
  const close=async()=>{await click('#editor .dialogHead button');await hidden('#editor');};
  async function login(token){
    await p.goto(origin);
    if(token){
      await p.fill('#login [name=token]',token);
      await click('#login [type=submit]');
    }
    await wait('#shell');
    if(mobile){await click('#more');await click('#moreLinks a[href="#users"]');}
    else await click(await navTarget(p,'nav a[href="#users"]'));
    await wait('#contextAction');
  }
  async function fit(){
    for(const [width,height] of [[320,650],[375,812],[844,390],[1024,768],[1360,940]]){
      await p.setViewportSize({width,height});
      const issues=await p.evaluate(()=>[document.documentElement,...document.querySelectorAll(
        '#workspace,.users,.users .record,.memberGrants,#editor,#editor :is(div,form,p,label,button,small,strong)')]
        .filter(el=>el.clientWidth&&el.scrollWidth>el.clientWidth+2).map(el=>el.id||el.className||el.tagName));
      assert.deepEqual([...new Set(issues)],[],'horizontal layout '+width);
    }
    await p.setViewportSize(mobile?phone:desktop);
  }
  return {p,click,close,wait,hidden,login,fit,writes,drop:()=>{loseResponse=true;}};
}

try{
  const {origin,api}=await fixture();
  browser=await launchPhone(tmp);
  const edit='[data-action=memberScope][data-id=lin-01]';
  const field=k=>'#editor [name='+k+']',pick=id=>'#memberChoices [data-target="'+id+'"]';
  const tab=kind=>'#memberPicker [data-kind='+kind+']';
  const d=await session(origin);
  await d.login(admin);
  await d.click('#contextAction');
  await d.p.fill(field('id'),'lin-01');
  await d.p.fill(field('displayName'),'小林同学');
  await d.p.fill(field('department'),'内容运营部');
  await d.click('#save');
  assert.match(await d.p.innerText('#editError'),/至少一个/);
  await d.fit();
  assert.equal(await d.p.locator(pick('writer')).count(),1);
  assert.equal(await d.p.locator(pick('unassigned')+','+pick('financial')).count(),0);
  await d.p.fill('#memberQuery','mini-02');
  assert.equal(await d.p.locator(pick('main')).count(),0);
  await d.p.fill('#memberQuery','');
  await d.click(pick('main'));
  await d.click(tab('roles'));
  assert.equal(await d.p.locator(pick('payroll')).count(),0);
  await d.p.fill('#memberQuery','WEEK');
  await d.click(pick('weekly'));
  await d.p.fill(field('agents'),'main, main');
  assert.equal(await d.p.inputValue(field('roles')),'weekly');
  assert.match(await d.p.innerText('#memberSummary'),/1 个智能体 · 1 个岗位/);
  const created=d.p.waitForResponse(r=>r.url()===origin+'/api/users'&&r.request().method()==='POST');
  await d.click('#save');
  const {token}=await (await created).json();
  await d.wait('#editor .secret');
  assert.ok(await d.p.textContent('#editor .secret')===token);
  await d.close();
  await d.wait(edit);
  const member=async()=>(await api('state',undefined,token)).user;
  assert.deepEqual(await member(),{id:'lin-01',role:'employee',agents:['main'],roles:['weekly'],revision:1,department:'内容运营部'});
  await d.p.fill('#search','小林同学');
  await d.wait(edit);
  await d.p.fill('#search','weekly');
  await d.wait(edit);
  await d.p.fill('#search','payroll');
  await d.hidden(edit);
  await d.p.fill('#search','');
  await d.click('#contextAction');
  await d.p.fill(field('id'),'role-only');
  await d.p.fill(field('department'),'内容运营部');
  await d.p.fill(field('roles'),Array.from({length:257},(_,i)=>'role'+i).join(','));
  await d.click('#save');
  assert.match(await d.p.innerText('#editError'),/256/);
  await d.p.fill(field('roles'),'newTeam，newTeam,NewTeam');
  assert.equal(await d.p.innerText('#editError'),'');
  assert.match(await d.p.innerText('#memberTip'),/暂无匹配/);
  await d.click('#save');await d.wait('#editor .secret');await d.close();
  const sample=(await api('state')).users.find(u=>u.id==='role-only');
  assert.deepEqual(sample.agents,[]);
  assert.deepEqual(sample.roles,['newTeam','NewTeam']);
  console.log('PASS department recommendations, deduplication, direct and role-only grants, user filtering');

  const losingJob=()=>api('jobs',{agent:'main',prompt:'模拟摘要'},token);
  const active=await losingJob();
  assert.equal((await api('worker/claim',{id:'mini-01',instance:'fixture'},workers['mini-01'])).job.id,active.id);
  const pending=await losingJob();
  const plan={name:'工作周报',agent:'weekly',byRole:true,prompt:'模拟简报',zone:'Asia/Shanghai',time:'17:00',days:[5],limit:4};
  const {slots}=await api('schedules/preview',plan,token);
  const scheduled=await api('schedules',{...plan,expectedNextAt:slots[0],confirm:true},token,true);
  const m=await session(origin,true);
  await m.login(admin);
  await m.fit();
  await m.click(edit);
  await m.click('#save');
  assert.match(await m.p.innerText('#editError'),/没有变化/);
  await m.fit();
  await m.click(pick('main'));
  await m.click(pick('editor'));
  await m.click(tab('roles'));
  await m.click(pick('weekly'));
  await m.click(pick('review'));
  const preview=async()=>{await m.click('#save');await m.wait('#memberConfirm');await m.wait('#reload:enabled');};
  const approve=async()=>{await m.click('#memberConfirm');await m.click('#save');};
  await preview();
  await m.fit();
  const impact=()=>m.p.locator('[data-impact] strong').allTextContents();
  assert.deepEqual(await impact(),['1','1','1']);
  assert.match(await m.p.innerText('.memberAdded'),/editor/);
  assert.match(await m.p.innerText('.memberRemoved'),/weekly/);
  assert.ok(!(await m.p.innerHTML('#editor')).includes(token));
  await m.click('#memberBack');
  assert.equal(await m.p.inputValue(field('roles')),'review');
  await preview();
  const second=await losingJob();
  await approve();
  await m.wait('#memberConflict');
  assert.equal((await member()).revision,1);
  await m.click('#memberReload');await m.wait('#memberForm');
  assert.equal(await m.p.inputValue(field('agents')),'editor');
  await preview();
  assert.deepEqual(await impact(),['2','1','1']);
  assert.ok(await m.p.isDisabled('#save'));
  assert.equal(m.writes.filter(path=>path.endsWith('/scope')).length,1);
  await m.click('#memberConfirm');
  if(process.argv.includes('--screenshots')){
    await m.p.evaluate(async()=>{await document.fonts.ready;document.querySelector('#editor').scrollTop=0;});
    await m.p.screenshot({path:join(import.meta.dirname,'../docs/images/members-mobile.png')});
  }
  await m.click('#save');await m.hidden('#editor');
  assert.deepEqual(await member(),{id:'lin-01',role:'employee',agents:['editor'],roles:['review'],revision:2,department:'内容运营部'});
  for(const id of [pending.id,second.id])assert.equal((await api('jobs/'+id)).status,'cancelled');
  assert.equal((await api('jobs/'+active.id)).status,'running');
  assert.equal((await api('schedules/'+scheduled.id,undefined,token)).status,'paused');
  console.log('PASS touch preview, consent, queue race, cancellation, running work and paused plan with unchanged token');

  await d.p.reload();await d.wait(edit);
  await d.click(edit);await d.p.fill(field('roles'),'review,newsroom');
  await d.click('#save');await d.wait('#memberConfirm');await d.wait('#reload:enabled');
  const scopePath='users/lin-01/scope',change={revision:2,agents:['editor'],roles:['review','annual']};
  const {confirmation}=await api(scopePath+'/preview',change);
  await api(scopePath,{...change,confirmation});
  await d.click('#memberConfirm');await d.click('#save');await d.wait('#memberConflict');
  await d.click('#memberReload');await d.wait('#memberForm');
  assert.equal(await d.p.inputValue(field('roles')),'review, annual');
  await d.p.fill(field('roles'),'review');
  await d.click('#save');await d.wait('#memberConfirm');await d.wait('#reload:enabled');
  d.drop();
  await d.click('#memberConfirm');await d.click('#save');await d.wait('#memberConflict');
  assert.match(await d.p.innerText('#editorTitle'),/待核对/);
  assert.equal(d.writes.filter(path=>path.endsWith('/scope')).length,2);
  await d.click('#memberReload');await d.wait('#memberForm');
  assert.equal(await d.p.inputValue(field('roles')),'review');
  assert.equal((await member()).revision,4);
  console.log('PASS stale revision and lost save response require a fresh check, no automatic retry');

  const catalog={id:'财务部',name:'财务结算',description:'',archived:false,revision:0};
  await api('organization/departments',catalog);
  await api('organization/positions',{...catalog,department:'财务部',id:'payroll',name:'薪资复核'});
  const retired={...catalog,department:'财务部',id:'former',name:'旧岗位'};
  await api('organization/positions',retired);
  await api('organization/positions',{...retired,archived:true,revision:1});
  const transfer=id=>'[data-action=transferUser][data-id="'+id+'"]';
  await m.p.reload();await m.wait(transfer('lin-01'));
  const profile='[data-action=editProfile][data-id=lin-01]';
  await m.click(profile);await m.wait('#memberProfile');
  assert.equal(await m.p.inputValue(field('displayName')),'小林同学');
  assert.ok(await m.p.isDisabled('#save'));
  await m.fit();
  await api('users/lin-01/profile',{displayName:'运营小林',revision:1});
  await m.p.fill(field('displayName'),'林女士');await m.click('#save');await m.wait('#memberConflict');
  await m.wait('#reload:enabled');await m.click('#memberReload');await m.wait('#memberProfile');
  assert.equal(await m.p.inputValue(field('displayName')),'运营小林');
  await m.click('#memberClearName');await m.click('#save');await m.hidden('#editor');
  await m.wait('#reload:enabled');
  assert.match(await m.p.innerText(profile),/添加显示名/);
  await m.click(profile);await m.p.fill(field('displayName'),'林女士');await m.click('#save');await m.hidden('#editor');
  await m.wait('#reload:enabled');
  assert.match(await m.p.innerText(profile),/修改显示名/);
  assert.equal((await member()).revision,4);
  console.log('PASS profile editing, clearing, conflict reload and stable dispatch authorization');
  await m.click(transfer('lin-01'));
  assert.equal(await m.p.inputValue(field('displayName')),'林女士');
  await m.p.fill(field('id'),'li-finance');
  await m.click(pick('writer'));
  await m.p.fill(field('roles'),'annual');
  await m.p.fill('#memberQuery','writer');
  assert.match(await m.p.innerText('#memberTeamsPicker'),/财务结算（财务部）/);
  await m.p.selectOption('#memberTeamsPicker','财务部');
  for(const key of ['agents','roles'])assert.equal(await m.p.inputValue(field(key)),'');
  assert.equal(await m.p.inputValue('#memberQuery'),'');
  assert.equal(await m.p.inputValue(field('department')),'财务部');
  assert.match(await m.p.innerText(pick('financial')),/财务助手/);
  await m.click(pick('financial'));
  await m.click(tab('roles'));
  assert.ok(await m.p.isDisabled(pick('former')));
  await m.p.fill(field('roles'),'former');await m.click('#save');
  assert.match(await m.p.innerText('#editError'),/归档/);
  await m.p.fill(field('roles'),'');
  await m.p.fill('#memberQuery','薪资');
  assert.match(await m.p.innerText(pick('payroll')),/mini-03/);
  await m.click(pick('payroll'));await m.fit();await preview();
  await m.fit();
  assert.match(await m.p.innerText('#accountReview'),/薪资复核（payroll）/);
  assert.match(await m.p.innerText('#accountReview'),/财务助手（financial）/);
  assert.ok(await m.p.isDisabled('#save'));
  await m.click('#memberBack');
  assert.equal(await m.p.inputValue(field('id')),'li-finance');
  assert.equal(await m.p.inputValue(field('roles')),'payroll');
  await preview();
  await m.p.fill(field('confirmId'),'LIN-01');await m.click('#memberConfirm');
  assert.ok(await m.p.isDisabled('#save'));
  await api('jobs',{agent:'editor',prompt:'待交接的合成任务'},token);
  await m.p.fill(field('confirmId'),'lin-01');await m.click('#save');await m.wait('#memberConflict');
  assert.equal((await member()).id,'lin-01');
  await m.wait('#reload:enabled');await m.click('#memberReload');await m.wait('#memberForm');
  await preview();
  assert.equal(await m.p.innerText('[data-impact=queued] strong'),'1');
  await m.p.fill(field('confirmId'),'lin-01');await approve();await m.wait('#accountSecret');
  const issued=await m.p.textContent('#accountSecret .secret');
  assert.match(await m.p.innerText('#editorTitle'),/已完成转岗/);
  assert.deepEqual((await api('state',undefined,issued)).user,
    {id:'li-finance',role:'employee',department:'财务部',agents:['financial'],roles:['payroll'],revision:1});
  await m.close();await m.wait(transfer('li-finance'));await m.hidden(transfer('lin-01'));
  await m.p.fill('#search','林女士');
  await m.wait(transfer('li-finance'));
  await m.p.fill('#search','薪资复核');
  await m.wait(transfer('li-finance'));
  await m.p.fill('#search','财务助手');
  await m.wait(transfer('li-finance'));
  await m.p.fill('#search','财务结算');
  await m.wait(transfer('li-finance'));
  assert.ok(!(await m.p.content()).includes(issued));
  console.log('PASS transfer preview, department selection reset, directory names, archived roles, stale work, exact ID and new grant');

  await d.p.reload();await d.wait(transfer('li-finance'));
  await d.click(transfer('li-finance'));await d.p.fill(field('id'),'li-reader');
  await d.p.selectOption(field('role'),'viewer');
  await d.hidden('#memberPicker');
  await d.click('#save');await d.wait('#memberConfirm');await d.wait('#reload:enabled');
  await d.p.fill(field('confirmId'),'li-finance');await d.click('#memberConfirm');
  d.drop();await d.click('#save');await d.wait('#memberConflict');
  assert.match(await d.p.innerText('#editorTitle'),/待核对/);
  await d.wait('#reload:enabled');await d.click('#memberReload');await d.hidden('#editor');
  await d.wait(transfer('li-reader'));await d.hidden(transfer('li-finance'));
  assert.equal(d.writes.filter(path=>path.endsWith('/transfer')).length,1);
  assert.equal((await api('state')).users.find(row=>row.id==='li-reader').role,'viewer');
  console.log('PASS role change with lost response requires manual check and never resubmits');

  const demo=await fixture(true),read=await session(demo.origin,true);
  await read.login();
  assert.match(await read.p.innerText('#contextAction'),/查看派单目标/);
  await read.click('#contextAction');
  await read.click(tab('roles'));
  assert.match(await read.p.innerText('#memberChoices'),/weekly/);
  assert.equal(await read.p.locator('#memberChoices [data-target]').count(),0);
  assert.equal(await read.p.isVisible('#save'),false);
  await read.fit();
  assert.deepEqual(read.writes,[]);
  assert.deepEqual(errors,[]);
  console.log('PASS read-only demo, desktop and touch layouts, no browser errors');
}finally{
  await browser?.close();
  for(const server of servers)await new Promise(resolve=>server.close(resolve));
  rmSync(tmp,{recursive:true,force:true,maxRetries:3});
}
