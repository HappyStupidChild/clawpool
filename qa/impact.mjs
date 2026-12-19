// Browser, controller and SQLite are local to this run. No OS agents, models or real devices.
import {chromium} from 'playwright-core';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';
import {once} from 'node:events';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';

const root=join(import.meta.dirname,'../.local/tmp');
mkdirSync(root,{recursive:true,mode:0o700});
const dir=mkdtempSync(join(root,'impact-'));
process.env.TMPDIR=dir;
const key=()=>randomBytes(32).toString('base64url');
const names={east:'上海办公室',west:'成都办公室',south:'广州办公室'};
const agents={east:'research',west:'editor',south:'writer'};
const admin=key(),workers=Object.fromEntries(Object.keys(names).map(k=>[k,key()]));
let now=Date.now()-23000;
const {server,pool,fleet}=createPoolServer({admin,workers,file:':memory:',clock:()=>now,recoveryEnv:{}});
const beat=(id,active=[])=>fleet.heartbeat({id,instance:'proc-'+id,mock:false,slots:6,agents:[agents[id]],
  tags:[],memory:36,cpu:20,running:active.map(({id,lease})=>({id,lease})),
  machine:{fingerprint:({east:'a',west:'b',south:'c'})[id].repeat(64),hostname:id,ready:true,managed:true,gateway:true,checkedAt:now,
    agents:[{id:agents[id],skills:[]}],skills:[]}});
const job=(extra={})=>pool.create({agent:'brief',byRole:true,pin:'east',prompt:'测试任务内容，仅应在详情显示',...extra}).id;
const claim=(expected,node='east')=>{
  const {job}=pool.claim(node);
  assert.equal(job?.id,expected);
  return job;
};
const finish=(run,result,id='east')=>pool.finish({id,jobId:run.id,lease:run.lease,output:'测试结果，仅应在详情显示',...result});
let browser;
try {
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  for(const [id,name] of Object.entries(names)){
    beat(id);
    fleet.settings(id,{name,department:'市场部',group:'内容中心'});
    fleet.agentSettings(id,agents[id],{limit:4,roles:['brief'],paused:false},'admin');
  }
  const shift=pool.access.issue({role:'operator',id:'shift'},master);
  const viewer=pool.access.issue({role:'viewer',id:'viewer'},master);
  const employee=pool.access.issue({role:'employee',id:'staff',department:'市场部',agents:['writer']},master);
  const replayed=job({pin:'',safeToReplay:true,maxAttempts:2});
  finish(claim(replayed),{uncertain:true});
  finish(claim(replayed,'west'),{ok:true},'west');
  const succeeded=job(),failed=job(),review=job(),running=job();
  finish(claim(succeeded),{ok:true});
  finish(claim(failed),{ok:false});
  finish(claim(review),{uncertain:true});
  const active=claim(running);
  const pending=Array.from({length:25},()=>job()).sort();
  job({pin:'west'});
  pool.action('west','pause');
  // These unrelated jobs push the incident out of the recent queue window.
  for(let i=0;i<203;i++)job({pin:'south'});
  now+=22500;
  beat('west');beat('south');
  const scope=pool.state();
  assert.ok(scope.jobs.every(j=>!pending.includes(j.id)));
  browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    env:{PATH:process.env.PATH,HOME:dir,TMPDIR:dir,XDG_CACHE_HOME:dir,XDG_CONFIG_HOME:dir},
    args:['--disk-cache-dir='+dir,'--disable-background-networking','--no-first-run','--disable-sync','--no-default-browser-check']});
  const desktop={width:1360,height:950},phone={width:390,height:844};
  const p=await browser.newPage({viewport:phone,hasTouch:true,isMobile:true});
  p.setDefaultTimeout(6500);
  const errors=[];
  p.on('pageerror',e=>errors.push(e.message));
  await p.route('**/*',r=>r.request().url().startsWith(base+'/')?r.continue():r.abort());
  const wait=s=>p.waitForSelector(s,{state:'visible'});
  const click=s=>p.locator(s).first().click();
  const close=async()=>{
    for(const id of ['attemptsDialog','detail','editor']){
      const selector='#'+id+'[open]';
      if(!await p.isVisible(selector))continue;
      await p.keyboard.press('Escape');
      await p.waitForSelector(selector,{state:'hidden'});
    }
    assert.equal(await p.locator('dialog[open]').count(),0);
  };
  const go=async hash=>{await p.evaluate(h=>location.hash=h,hash);await wait('nav a[aria-current][href="'+hash.split('/')[0]+'"]');};
  const login=async token=>{await p.fill('#login input',token);await click('#login button');await wait('#shell');};
  const widths=async()=>{
    for(const [width,height] of [[320,650],[375,812],[390,844],[720,860],[960,700],[1360,950]]){
      await p.setViewportSize({width,height});
      const bad=await p.evaluate(()=>[document.documentElement,...document.querySelectorAll('dialog[open],#fields,#impactList,#impactList li,#impactDevice,#impactJobs,#impactJobs li,#impactDevice [data-group]')]
        .filter(el=>el.clientWidth && el.scrollWidth>el.clientWidth+2).map(el=>el.id||el.className||el.tagName));
      assert.deepEqual(bad,[],'width '+width);
    }
    await p.setViewportSize(phone);
  };
  const list='[data-action=impactList]',east='#impactList [data-device=east]',direct='[data-action=impact][data-id=east]';
  const inspect=id=>'#impactJobs [data-inspect="'+id+'"]';
  const group=name=>click('#impactDevice [data-group="'+name+'"]');
  const all=async()=>p.locator('#impactJobs [data-inspect]').evaluateAll(el=>el.map(b=>b.dataset.inspect));
  const open=async()=>{await click(list);await wait(east);await click(east);await wait(inspect(review));};
  const clean=async()=>assert.doesNotMatch(await p.innerText('#fields'),/仅应在详情显示|proc-east|lease/);

  await p.goto(base);
  await login(admin);
  await click(list);await wait(east);await widths();await clean();
  assert.match(await p.innerText('#impactList'),/上海办公室/);
  assert.match(await p.innerText('#impactList'),/成都办公室/);
  assert.equal(await p.locator('#impactList [data-device=south]').count(),0);
  await click(east);await wait(inspect(review));await widths();await clean();
  assert.match(await p.innerText('#impactDevice'),/内容中心/);
  assert.match(await p.innerText('#impactDevice'),/离线/);
  assert.equal(await p.locator('#impactDevice [data-group]').count(),6);
  assert.deepEqual(await p.locator('#impactDevice [data-group]').evaluateAll(rows=>
    Object.fromEntries(rows.map(el=>[el.dataset.group,Number(el.querySelector('b').textContent)]))),
    {review:1,running:1,queued:25,replayed:1,failed:1,succeeded:1});
  if(process.argv.includes('--screenshots')){
    await p.mouse.move(1,1);
    await p.waitForTimeout(420);
    await p.screenshot({path:join(import.meta.dirname,'../docs/images/impact-mobile.png')});
  }
  await group('running');await wait(inspect(running));
  assert.match(await p.innerText('#impactJobs'),/research/);
  await group('succeeded');await wait(inspect(succeeded));assert.deepEqual(await all(),[succeeded]);
  await group('failed');await wait(inspect(failed));assert.deepEqual(await all(),[failed]);
  await group('replayed');await wait(inspect(replayed));await clean();
  assert.match(await p.innerText('#impactJobs'),/research/);
  assert.match(await p.innerText('#impactJobs'),/已完成/);
  await click('#impactJobs [data-track="'+replayed+'"]');await wait('.runEntry.uncertain');
  assert.match(await p.innerText('.runEntry.succeeded'),/west[\s\S]*editor/);
  assert.match(await p.innerText('.runEntry.uncertain'),/east[\s\S]*research/);
  await close();
  console.log('PASS separated offline, paused and healthy nodes, six task groups and uncertain replay on another Mac');

  await open();await group('queued');await wait(inspect(pending[0]));await widths();await clean();
  assert.deepEqual(await all(),pending.slice(0,20));
  assert.match(await p.innerText('#impactJobs'),/角色 brief/);
  assert.doesNotMatch(await p.innerText('#impactJobs'),/research/);
  await click('#impactNext');await wait(inspect(pending[20]));
  assert.deepEqual(await all(),pending.slice(20));
  await click('#impactPrev');await wait(inspect(pending[0]));
  assert.deepEqual(await all(),pending.slice(0,20));
  await click('#impactBack');await wait(east);
  await click(east);await wait(inspect(review));
  await group('queued');await wait(inspect(pending[0]));
  await click('#impactJobs [data-check="'+pending[0]+'"]');await wait('#candidateList');
  assert.match(await p.innerText('#candidateList'),/离线/);
  await close();
  await open();
  await click(inspect(review));await wait('#detail[open]');
  assert.match(await p.innerText('#detailBody'),/测试任务内容，仅应在详情显示/);
  assert.ok(await p.isVisible('#detail [data-action=resolveJob]'));
  await close();
  console.log('PASS pinned queue outside the recent 200, stable paging, back, route diagnostic and review detail');

  await go('#nodes/east');
  await p.route('**/api/nodes/east/impact*',r=>r.abort(),{times:1});
  await click(direct);await wait('#impactRetry');await click('#impactRetry');await wait(inspect(review));
  assert.equal(await p.locator('#impactBack:visible').count(),0);
  beat('east',[active]);
  await click('#impactRefresh');
  await p.waitForFunction(()=>document.querySelector('#impactDevice') && !document.querySelector('#impactDevice').innerText.includes('离线'));
  await wait(inspect(review));
  assert.match(await p.innerText('#impactDevice'),/已就绪/);
  await group('running');await wait(inspect(running));
  now+=46000;
  pool.expire();
  beat('east');beat('west');beat('south');
  assert.equal(pool.get(running).status,'review');
  await group('review');await wait(inspect(running));
  assert.deepEqual(new Set(await all()),new Set([running,review]));
  await close();
  await p.setViewportSize(desktop);
  await go('#overview');
  await open();
  const delayed=Promise.withResolvers(),resume=Promise.withResolvers();
  await p.route('**/api/nodes/east/impact*',async r=>{
    const response=await r.fetch();
    delayed.resolve();
    await resume.promise;
    await r.fulfill({response});
  },{times:1});
  await click('#impactRefresh');
  await delayed.promise;
  await p.evaluate(()=>signOut());
  assert.equal(await p.locator('#impactDevice').count(),0);
  await login(shift.token);
  const old=p.waitForResponse(r=>r.url().startsWith(base+'/api/nodes/east/impact'));
  resume.resolve();await old;
  await p.evaluate(()=>refresh(false));
  assert.equal(await p.locator('#impactDevice').count(),0);
  await open();await click(inspect(review));await wait('#detail[open]');
  assert.equal(await p.locator('#detail [data-action=resolveJob]').count(),0);
  await close();
  for(const token of [viewer.token,employee.token]){
    await click('#logout');await login(token);
    assert.equal(await p.locator(list).count(),0);
    await go(token===viewer.token?'#nodes/east':'#jobs');
    if(token===viewer.token)await wait('.machineTitle');
    assert.equal(await p.locator(direct).count(),0);
  }
  assert.deepEqual(errors,[]);
  console.log('PASS retry, heartbeat recovery and expiry, operator review limits, session cleanup and hidden non-staff actions');
} finally {
  await browser?.close();
  await new Promise(resolve=>server.close(resolve));
  rmSync(dir,{force:true,recursive:true,maxRetries:3});
}
