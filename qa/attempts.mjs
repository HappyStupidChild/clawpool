import {navTarget} from './nav-target.mjs';
// Use the production HTTP router on loopback. All nodes, credentials and usage are synthetic.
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
const dir=mkdtempSync(join(tmp,'attempts-'));
process.env.TMPDIR=dir;
const key=()=>randomBytes(32).toString('base64url');
const admin=key(),nodes=['mini-01','mini-02','mini-03','mac-'+'x'.repeat(60)];
const agents=['research','editor','writer','test'+'y'.repeat(60)];
const workers=Object.fromEntries(nodes.map(id=>[id,key()]));
let now=Date.now()-360000;
const {server,pool,fleet}=createPoolServer({admin,workers,file:':memory:',clock:()=>now,recoveryEnv:{}});
const beat=i=>fleet.heartbeat({id:nodes[i],instance:'proc-'+i,mock:false,slots:6,agents:[agents[i]],tags:[],memory:36,cpu:20,running:[],
  machine:{fingerprint:(i+1).toString(16).repeat(64),hostname:nodes[i],ready:true,managed:true,gateway:true,checkedAt:now,
    agents:[{id:agents[i],skills:[]}],skills:[]}});
const claim=(i,id)=>{
  now+=5100;
  beat(i);
  const {job}=pool.claim(nodes[i]);
  assert.equal(job?.id,id);
  return job;
};
let browser;
try{
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  const finish=async(i,job,ok,total,elapsed=250)=>{
    now+=elapsed;
    const response=await fetch(base+'/api/worker/finish',{method:'POST',headers:{
      Authorization:'Bearer '+workers[nodes[i]],'Content-Type':'application/json'
    },body:JSON.stringify({id:nodes[i],instance:'proc-'+i,jobId:job.id,lease:job.lease,ok,output:'模拟结果',usage:{total}})});
    assert.equal(response.status,200);
  };
  for(const [i,id] of nodes.entries()){
    beat(i);
    fleet.agentSettings(id,agents[i],{limit:2,roles:['brief'],paused:false},'admin');
  }
  const shift=pool.access.issue({role:'operator',id:'shift'},master);
  const viewer=pool.access.issue({role:'viewer',id:'viewer'},master);
  const member={role:'employee',id:'staff',department:'内容中心',agents:['writer']};
  const employee=pool.access.issue(member,master);
  const routed=pool.create({agent:'brief',byRole:true,prompt:'按角色处理简报',safeToReplay:true,maxAttempts:3}).id;
  claim(0,routed);
  now+=48000;pool.expire();
  assert.equal(pool.get(routed).status,'queued');
  await finish(1,claim(1,routed),false,216,8200);
  await finish(2,claim(2,routed),true,1370,15100);
  const multi=pool.create({agent:agents[3],prompt:'分页记录'}).id;
  for(let i=0;i<23;i++){
    if(i)pool.action(multi,'retry');
    await finish(3,claim(3,multi),false,0);
  }
  const review=pool.create({agent:agents[2],prompt:'核查结果'}).id;
  claim(2,review);
  now+=46000;pool.expire();
  assert.equal(pool.get(review).status,'review');
  // Simulate a job completed before per-attempt recording was introduced.
  const legacy=pool.create({agent:agents[0],prompt:'历史任务'}).id;
  pool.sql("UPDATE jobs SET status='succeeded',attempts=2 WHERE id=?").run(legacy);
  const active=pool.create({agent:agents[2],prompt:'更新进度'}).id;
  const run=claim(2,active);
  now+=3700;
  const own=pool.access.job(member,{agent:'writer',prompt:'员工任务'},null).id;
  browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    env:{PATH:process.env.PATH,HOME:dir,TMPDIR:dir,XDG_CACHE_HOME:dir,XDG_CONFIG_HOME:dir},
    args:['--disk-cache-dir='+dir,'--disable-background-networking','--no-first-run','--disable-sync','--no-default-browser-check']});
  const desktop={width:1360,height:900},phone={width:390,height:844};
  const p=await browser.newPage({viewport:phone,hasTouch:true,isMobile:true});
  p.setDefaultTimeout(5500);
  const errors=[];
  p.on('pageerror',err=>errors.push(err.message));
  await p.route('**/*',r=>r.request().url().startsWith(base+'/')?r.continue():r.abort());
  const wait=selector=>p.waitForSelector(selector,{state:'visible'});
  const click=selector=>p.locator(selector).first().click();
  const detail=id=>'#content [data-action=job][data-id="'+id+'"]';
  const open=async id=>{
    await click(detail(id));
    await wait('#detail[open] [data-action=attempts]');
    await click('#detail [data-action=attempts]');
    await wait('#attemptsDialog[open]');
  };
  const close=async()=>{
    await p.keyboard.press('Escape');
    await p.waitForSelector('#attemptsDialog',{state:'detached'});
    await p.keyboard.press('Escape');
    await p.waitForSelector('#detail[open]',{state:'hidden'});
  };
  const login=async token=>{
    await p.fill('#login input',token);
    await click('#login button');
    await wait('#shell');
  };
  const widths=async()=>{
    for(const [width,height] of [[320,650],[375,812],[390,844],[720,860],[950,700],[1360,900]]){
      await p.setViewportSize({width,height});
      const bad=await p.evaluate(()=>[document.documentElement,...document.querySelectorAll('dialog[open],.runsBody,.runEntry,.runMachine,.runsSummary,.runsFoot,.runIdentity,.runMetrics,.runTimes')]
        .filter(n=>n.clientWidth && n.scrollWidth>n.clientWidth+2).map(n=>n.id||n.className||n.tagName));
      assert.deepEqual(bad,[],'width '+width);
    }
  };
  await p.goto(base+'/#jobs');
  await login(admin);
  await open(routed);await wait('[data-run="3"]');
  const runs=await p.locator('.runEntry').allInnerTexts();
  assert.equal(runs.length,3);
  assert.match(runs[0],/成功[\s\S]*mini-03[\s\S]*writer[\s\S]*15.1 秒[\s\S]*1,370/);
  assert.match(runs[1],/执行失败[\s\S]*已自动重排[\s\S]*mini-02[\s\S]*editor[\s\S]*216/);
  assert.match(runs[2],/结果不确定[\s\S]*已自动重排[\s\S]*research[\s\S]*未上报[\s\S]*失联或超时/);
  assert.doesNotMatch(await p.innerText('#attemptsDialog'),/按角色处理简报|模拟结果/);
  if(process.argv.includes('--screenshots')){
    await p.mouse.move(1,1);
    await p.waitForTimeout(450);
    await p.screenshot({path:join(import.meta.dirname,'../docs/images/attempts-mobile.png')});
  }
  await widths();
  await click('#runsDetail');await wait('#detail[open]');
  assert.match(await p.innerText('#detailBody'),/按角色处理简报/);
  await p.keyboard.press('Escape');
  await open(review);await wait('.runEntry.uncertain');
  assert.match(await p.innerText('#runsStatus'),/待核查/);
  assert.equal(await p.locator('.runAgain').count(),0);
  await close();
  console.log('PASS routed agents, actual nodes, tokens, expiry, automatic replay and review distinctions');

  await open(multi);await wait('[data-run="23"]');
  assert.equal(await p.locator('.runEntry').count(),20);
  assert.match(await p.locator('.runEntry').first().innerText(),/250 毫秒[\s\S]*Token\s*0/);
  await widths();await p.setViewportSize(phone);
  await p.route('**/attempts?before=4',r=>r.abort(),{times:1});
  await click('#runsNext');await wait('#runsProblem');
  assert.match(await p.innerText('#runsProblem'),/保留上次/);
  assert.equal(await p.innerText('#runsPage'),'第 1 页');
  await click('#runsRetry');await wait('[data-run="3"]');
  assert.equal(await p.locator('.runEntry').count(),3);
  assert.equal(await p.innerText('#runsPage'),'第 2 页');
  assert.ok(await p.isDisabled('#runsNext'));
  await click('#runsPrev');await wait('[data-run="23"]');
  await click('#runsNext');await wait('[data-run="3"]');
  await click('#runsRefresh');await wait('[data-run="23"]');
  await close();
  await open(legacy);await wait('#runsMissing');
  assert.match(await p.innerText('#runsMissing'),/2 次执行缺少轨迹/);
  assert.equal(await p.locator('.runEntry').count(),0);
  await close();
  await open(own);await wait('.runsEmpty');
  assert.match(await p.innerText('.runsEmpty'),/尚无执行记录/);
  await close();
  console.log('PASS 23 attempts, older page read failure and retry, zero usage, missing and empty history, narrow layout');

  // Release an older response after the finished snapshot has rendered.
  const held=Promise.withResolvers(),release=Promise.withResolvers();
  await p.route('**/api/jobs/'+active+'/attempts',async r=>{
    const response=await r.fetch();
    held.resolve();
    await release.promise;
    await r.fulfill({response});
  },{times:1});
  await open(active);await held.promise;
  await click('#runsRefresh');await wait('.runEntry.running');
  assert.match(await p.innerText('.runEntry'),/已运行\s*3.7 秒/);
  await finish(2,run,true,0);
  await click('#runsRefresh');await wait('.runEntry.succeeded');
  const older=p.waitForResponse(r=>r.url().endsWith(active+'/attempts'));
  release.resolve();await older;
  await p.evaluate(()=>refresh(false));
  assert.ok(await p.isVisible('.runEntry.succeeded'));
  await close();
  await p.evaluate(id=>openAttempts(id),routed);
  await wait('[data-run="3"]');await click('#runsDetail');await wait('#detail[open]');
  assert.match(await p.innerText('#detailBody'),/按角色处理简报/);
  assert.equal(new URL(p.url()).hash,'#jobs');
  await p.keyboard.press('Escape');
  await p.setViewportSize(desktop);
  await p.evaluate(id=>openAttempts(id),multi);await wait('[data-run="23"]');
  await p.evaluate(()=>signOut());
  assert.equal(await p.locator('#attemptsDialog').count(),0);
  await login(shift.token);
  await open(routed);await wait('[data-run="3"]');await close();
  for(const token of [viewer.token,employee.token]){
    await click('#logout');await login(token);
    await click(await navTarget(p,'nav [href="#jobs"]'));
    await click(detail(own));await wait('#detail[open]');
    assert.equal(await p.locator('#detail [data-action=attempts]').count(),0);
    await p.evaluate(id=>openAttempts(id),own);
    assert.equal(await p.locator('#attemptsDialog').count(),0);
    const response=await fetch(base+'/api/jobs/'+own+'/attempts',{headers:{Authorization:'Bearer '+token}});
    assert.equal(response.status,403);
    await p.keyboard.press('Escape');
  }
  assert.deepEqual(errors,[]);
  console.log('PASS live refresh, late response isolation, return to details, logout cleanup and four role boundaries');
} finally {
  await browser?.close();
  await new Promise(resolve=>server.close(resolve));
  rmSync(dir,{force:true,recursive:true,maxRetries:3});
}
