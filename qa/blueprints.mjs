// Real loopback controller, in-memory policy store and synthetic Worker reports only.
import {chromium} from 'playwright-core';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';
import {once} from 'node:events';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';

const tmp=join(import.meta.dirname,'../.local/tmp');
mkdirSync(tmp,{recursive:true,mode:0o700});
const dir=mkdtempSync(join(tmp,'blueprints-'));
process.env.TMPDIR=dir;
const key=()=>randomBytes(32).toString('base64url');
const admin=key(),nodes=Array.from({length:11},(_,i)=>'mini-'+String(i+1).padStart(2,'0'));
const workers=Object.fromEntries(nodes.map(id=>[id,key()]));
const now=Date.now();
const {server,pool,fleet}=createPoolServer({admin,workers,file:':memory:',clock:()=>now,recoveryEnv:{}});
const beat=(i,ids=['writer','reviewer'],known=true)=>fleet.heartbeat({id:nodes[i],instance:'proc-'+i,mock:false,slots:6,
  agents:i===2?['writer']:ids,tags:['office'],memory:36,cpu:20,running:[],
  machine:{fingerprint:(i+1).toString(16).repeat(64),hostname:nodes[i],ready:true,managed:true,gateway:true,checkedAt:now,
    agents:ids.map(id=>({id,skills:known?[{name:'news.digest',enabled:true,eligible:i!==1 || id!=='reviewer'}]:null})),skills:[]}});
const set=(i,id,roles,limit,paused=false)=>fleet.agentSettings(nodes[i],id,{roles,limit,paused},'admin');
const policy=(i,id)=>pool.nodes().find(n=>n.id===nodes[i]).machine.agents.find(a=>a.id===id).policy;
const planId='市场简报',source={limit:3,roles:['news','digest'],paused:false};
const screens=process.argv.includes('--screenshots');
let browser;
try {
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  for(const [i,id] of nodes.entries()){
    beat(i);
    fleet.settings(id,{name:(['上海','北京','深圳','杭州'][i%4]+'办公室'),group:'内容中心',department:'市场部',
      allowedAgents:i===3?['reviewer']:null});
  }
  set(0,'writer',source.roles,source.limit);
  set(0,'reviewer',['proofread'],1,true);
  set(1,'writer',['draft'],1);
  const user=pool.access.issue({role:'operator',id:'shift'},master);
  const viewer=pool.access.issue({role:'viewer',id:'viewer'},master);
  const employee=pool.access.issue({role:'employee',id:'staff',department:'市场部',agents:['writer']},master);
  browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    env:{PATH:process.env.PATH,HOME:dir,TMPDIR:dir,XDG_CACHE_HOME:dir,XDG_CONFIG_HOME:dir},
    args:['--disk-cache-dir='+dir,'--disable-background-networking','--no-first-run','--disable-sync','--no-default-browser-check']});
  const desktop={width:1380,height:960},phone={width:390,height:844};
  const p=await browser.newPage({viewport:desktop,hasTouch:true,isMobile:true});
  p.setDefaultTimeout(6000);
  const errors=[];
  p.on('pageerror',err=>errors.push(err.message));
  p.on('dialog',d=>d.accept());
  await p.route('**/*',r=>r.request().url().startsWith(base+'/')?r.continue():r.abort());
  const wait=selector=>p.waitForSelector(selector,{state:'visible'});
  const click=selector=>p.locator(selector).first().click();
  const close=async()=>{await p.keyboard.press('Escape');await p.waitForSelector('#blueprintDialog',{state:'detached'});};
  const go=async(hash,selector)=>{await p.evaluate(h=>location.hash=h,hash);await wait(selector);};
  const login=async token=>{
    await p.fill('#login input',token);
    await click('#login button');
    await wait('#shell');
  };
  const fits=async()=>{
    const bad=await p.evaluate(()=>[document.documentElement,...document.querySelectorAll('#blueprintDialog,#blueprintDialog > *,.bpTarget,.bpSearch,.bpCard,.bpRow,.bpChange,.bpSpec,#bpCreate,.bpOriginal')]
      .filter(n=>n.clientWidth && n.scrollWidth>n.clientWidth+2).map(n=>n.id||n.className||n.tagName));
    assert.deepEqual(bad,[]);
  };
  const widths=async()=>{
    for(const [width,height] of [[320,650],[375,812],[390,844],[720,860],[800,660],[1380,960]]){
      await p.setViewportSize({width,height});
      await fits();
    }
  };
  const shot=async(name,viewport)=>{
    if(!screens)return;
    await p.setViewportSize(viewport);
    await p.mouse.move(1,1);
    await p.waitForTimeout(400);
    await p.screenshot({path:join(import.meta.dirname,'../docs/images/'+name+'.png')});
  };
  const row=(i,a='writer')=>'.bpTarget[data-node="'+nodes[i]+'"][data-agent="'+a+'"]';
  const check=(...pair)=>p.locator(row(...pair)+' input');
  const compare='[data-compare]',entry='[data-action=blueprints]';
  const commit=async()=>{
    assert.equal(await p.isDisabled('#bpCommit'),true);
    await p.locator('#bpAgree').check();
    await click('#bpCommit');
  };
  const open=async()=>{
    await click(entry);
    await wait('#bpHistory');
  };
  await p.goto(base);
  await login(admin);
  await go('#nodes',entry);
  await open();
  await wait('#bpNew');
  assert.match(await p.innerText('.bpBody'),/还没有岗位方案/);
  await close();
  const copy='[data-action=copyBlueprint][data-id=writer]';
  beat(0,undefined,false);
  await p.evaluate(()=>refresh(false));
  await go('#nodes/mini-01/agents/writer',copy);
  await click(copy);await wait('#bpCreate');
  assert.match(await p.innerText('.bpSpec .bpWarn'),/来源智能体的技能尚未核实/);
  assert.equal(await p.inputValue('#bpCreate [name=skills]'),'');
  await widths();await close();
  beat(0);
  await p.evaluate(()=>refresh(false));
  console.log('PASS copying a policy with unverified inventory warns and leaves skills empty');
  await click(copy);await wait('#bpCreate');
  assert.equal(await p.inputValue('#bpCreate [name=roles]'),'news, digest');
  assert.equal(await p.inputValue('#bpCreate [name=limit]'),'3');
  assert.equal(await p.inputValue('#bpCreate [name=skills]'),'news.digest');
  await p.fill('#bpCreate [name=name]',planId);
  await p.fill('#bpCreate [name=skills]','bad..skill');
  await click('#bpSave');await wait('#bpError');await widths();
  await p.fill('#bpCreate [name=skills]','news.digest');
  await click('#bpSave');await wait('#bpResults');
  assert.equal(await p.locator('.bpTarget').count(),20);
  assert.ok(await check(1,'reviewer').isDisabled());
  assert.ok(await check(2,'reviewer').isDisabled());
  assert.ok(await check(3).isDisabled());
  assert.match(await p.innerText(row(0,'reviewer')),/保持暂停/);
  await click('#bpNext');assert.equal(await p.locator('.bpTarget').count(),2);await click('#bpPrev');
  await check(0,'reviewer').check();await check(1).check();
  await p.fill('#bpQuery','mini-01');
  assert.match(await p.innerText('#bpCount'),/隐藏 1/);
  await p.fill('#bpQuery','');
  await p.evaluate(()=>refresh(false));
  assert.ok(await check(0,'reviewer').isChecked());
  await click('#bpReview');await widths();
  set(1,'writer',['changed'],2);
  await commit();await wait('#bpCheck');
  assert.equal(policy(0,'reviewer').limit,1);
  assert.equal(policy(1,'writer').limit,2);
  await click('#bpCheck');await wait('#bpResults');
  assert.equal(await p.locator('.bpTarget input:checked').count(),0);
  console.log('PASS source policy copy, skill and scope checks, paging and stale atomic conflict');

  await check(0,'reviewer').check();await check(1).check();
  await click('#bpReview');await click('#bpBack');
  assert.ok(await check(1).isChecked());
  await click('#bpReview');await commit();await wait('#bpDetach');
  assert.deepEqual(policy(0,'reviewer'),{...source,paused:true});
  assert.deepEqual(policy(1,'writer'),source);
  assert.equal(await p.locator('#bpDelete').count(),0);
  await click('#bpHome');await wait('#bpHistory');await click('#bpHistory');await wait('[data-undo]');
  await widths();
  await click('[data-undo]');await commit();await wait('.bpChange');
  assert.match(await p.innerText('.bpChange'),/回退/);
  assert.deepEqual(policy(0,'reviewer'),{limit:1,roles:['proofread'],paused:true});
  assert.deepEqual(policy(1,'writer'),{limit:2,roles:['changed'],paused:false});
  await close();
  console.log('PASS exact rollback of a multi-Mac batch and preservation of paused targets');

  await go('#nodes',entry);
  for(const i of [0,1]) await p.locator('[data-select-node="'+nodes[i]+'"]').check();
  await open();await click(compare);await wait('#bpResults');
  assert.equal(await p.locator('.bpTarget').count(),4);
  await click('#bpAll');assert.equal(await p.locator('.bpTarget input:checked').count(),3);
  await click('#bpReview');await commit();await wait('#bpDetach');
  await close();await click('[data-action=clearBatch]');
  set(0,'writer',['news'],2);
  await open();await widths();
  assert.match(await p.innerText('.bpCounts'),/偏差 1/);
  await click(compare);await wait('#bpResults');
  await p.selectOption('#bpFilter','drift');
  assert.equal(await p.locator('.bpTarget').count(),1);
  await check(0).check();await p.selectOption('#bpFilter','all');
  await widths();
  await shot('blueprints',desktop);
  await shot('blueprints-mobile',phone);
  await p.setViewportSize(phone);
  await click('#bpReview');await commit();await wait('#bpDetach');
  assert.deepEqual(policy(0,'writer'),source);
  await click('#bpHome');await wait('#bpHistory');await click('#bpHistory');await wait('.bpChange');
  assert.match(await p.locator('.bpChange').nth(1).innerText(),/已有新批次|已变化/);
  await click('#bpPlans');await wait('#bpNew');await click('#bpNew');
  await p.fill('#bpCreate [name=name]',planId);
  await click('#bpSave');await wait('#bpError');
  assert.match(await p.innerText('#bpError'),/同名/);
  assert.equal(await p.inputValue('#bpCreate [name=name]'),planId);
  await p.fill('#bpCreate [name=name]','<b>第二方案</b>');
  await click('#bpSave');await wait('#bpDelete');
  assert.equal(await p.locator('.bpSpec b').count(),0);
  assert.ok(await check(0).isDisabled());
  assert.match(await p.innerText(row(0)),/其他岗位方案/);
  await click('#bpDelete');await commit();await wait(compare);
  assert.equal(await p.locator(compare).count(),1);
  beat(0,['reviewer']);
  await click(compare);await wait('#bpResults');
  await p.selectOption('#bpFilter','drift');
  assert.ok(await check(0).isDisabled());
  assert.match(await p.innerText(row(0)),/缺失/);
  await click('#bpDetach');await check(0).check();await click('#bpReview');await commit();await wait('#bpDetach');
  await click('#bpHome');await wait(compare);
  assert.match(await p.innerText('.bpCounts'),/已关联 2/);
  assert.deepEqual(policy(0,'reviewer'),{...source,paused:true});
  await close();
  console.log('PASS device-scoped apply, drift repair, conflicting association, escaped names and missing target detach');

  await p.setViewportSize(desktop);
  await p.route('**/api/blueprints',r=>r.abort(),{times:1});
  await click(entry);await wait('#bpRetry');await click('#bpRetry');await wait(compare);
  // A lost response must not cause the browser to re-submit a committed operation.
  let writes=0;
  await p.route('**/api/blueprints/*/detach',async r=>{
    writes++;
    const response=await r.fetch();
    assert.ok(response.ok());
    await r.abort();
  });
  await click(compare);await wait('#bpDetach');await click('#bpDetach');
  await check(1).check();await click('#bpReview');await commit();
  await wait('#bpCheck');
  assert.match(await p.innerText('#bpError'),/核对最新方案/);
  await click('#bpCheck');await wait('#bpDetach');
  await click('#bpHome');await wait(compare);
  assert.match(await p.innerText('.bpCounts'),/已关联 1/);
  assert.equal(writes,1);
  await p.evaluate(()=>signOut());
  assert.equal(await p.locator('#blueprintDialog').count(),0);
  await login(user.token);await open();await wait(compare);
  assert.equal(await p.locator('#bpNew').count(),0);
  await click(compare);await wait('#bpResults');
  assert.equal(await p.locator('#bpDelete,#bpReview,.bpTarget input,#bpDetach').count(),0);
  await click('#bpHome');await wait('#bpHistory');await click('#bpHistory');await wait('.bpChange');
  assert.equal(await p.locator('[data-undo]').count(),0);
  await close();
  await click('#logout');await login(viewer.token);
  assert.equal(await p.locator(entry).count(),0);
  await go('#nodes/mini-01/agents/reviewer','.agentRoster');
  assert.equal(await p.locator('[data-action=copyBlueprint]').count(),0);
  await click('#logout');await login(employee.token);
  assert.equal(await p.locator(entry).count(),0);
  await p.evaluate(()=>openBlueprints());
  assert.equal(await p.locator('#blueprintDialog').count(),0);
  assert.deepEqual(errors,[]);
  console.log('PASS retry, session cleanup, operator read-only, viewer and employee isolation');
} finally {
  await browser?.close();
  await new Promise(resolve=>server.close(resolve));
  rmSync(dir,{force:true,recursive:true,maxRetries:3});
}
