// Synthetic workers talk only to this process's in-memory controller on loopback.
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
const dir=mkdtempSync(join(root,'late-'));
process.env.TMPDIR=dir;
const key=()=>randomBytes(32).toString('base64url');
const admin=key(),workers={'mini-01':key(),'mini-02':key(),'mini-03':key()};
let now=Date.now()-120000;
const {server,pool,fleet}=createPoolServer({admin,workers,file:':memory:',clock:()=>now,recoveryEnv:{}});
const ids=Object.keys(workers),names=['上海办公室','北京办公室','深圳办公室'],agents=['research','editor','writer'];
const empty={pending:0,expired:0,fault:false,oldestAt:null,blocked:false};
const beat=(i,instance,delivery)=>fleet.heartbeat({id:ids[i],instance,delivery,mock:false,slots:32,agents:[agents[i]],
  tags:[],memory:36,cpu:20,running:[],machine:{fingerprint:String(i+1).repeat(64),hostname:ids[i],ready:true,managed:true,gateway:true,
    checkedAt:now,agents:[{id:agents[i],skills:[]}],skills:[]}});
let browser;
try {
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  const worker=async(i,instance,verb,extra={})=>{
    const id=ids[i];
    const response=await fetch(base+'/api/worker/'+verb,{method:'POST',redirect:'error',
      headers:{Authorization:'Bearer '+workers[id],'Content-Type':'application/json'},
      body:JSON.stringify({id,instance,...extra})});
    assert.equal(response.status,200,verb);
    return response.json();
  };
  const shift=pool.access.issue({role:'operator',id:'shift'},master);
  const viewer=pool.access.issue({role:'viewer',id:'viewer'},master);
  const employee=pool.access.issue({role:'employee',id:'staff',department:'市场部',agents:['writer']},master);
  const outputs='补传测试原文 <b>须以纯文本显示</b>\n'+'x'.repeat(500);
  const audit=()=>pool.sql("SELECT actor,target FROM audits WHERE action='查看补传原文'").all();
  const dropped=[];
  beat(0,'worker1',empty);
  fleet.settings(ids[0],{name:names[0]});
  fleet.agentSettings(ids[0],agents[0],{roles:['brief'],limit:32,paused:false},'admin');
  for(let i=0;i<23;i++){
    const job=pool.create({agent:'brief',byRole:true,prompt:'测试原始任务',pin:i?ids[0]:'',
      ...(i?{}:{maxAttempts:2,safeToReplay:true})});
    const {job:run}=await worker(0,'worker1','claim');
    assert.equal(run.id,job.id);
    dropped.push(run);
  }
  const [first,old]=dropped;
  now+=46000;
  pool.expire();
  for(const i of [0,1,2]){
    beat(i,'worker2',i===2?undefined:empty);
    fleet.settings(ids[i],{name:names[i],department:'市场部'});
    fleet.agentSettings(ids[i],agents[i],{roles:['brief'],limit:32,paused:false},'admin');
  }
  const {job:second}=await worker(1,'worker2','claim');
  assert.equal(second.id,first.id);
  now+=9300;
  await worker(1,'worker2','finish',{jobId:second.id,lease:second.lease,ok:true,output:'第二次执行的当前结果',usage:{total:685}});
  for(let i=0;i<21;i++){
    pool.action(old.id,'retry');
    const {job:run}=await worker(0,'worker2','claim');
    assert.equal(run.id,old.id);
    await worker(0,'worker2','finish',{jobId:run.id,lease:run.lease,ok:false,output:'其他执行结果'});
  }
  // Several same-time responses exercise deterministic before cursors.
  for(let i=dropped.length-1;i>=0;i--){
    if(i<=1)now+=1250;
    const run=dropped[i];
    const receipt=await worker(0,'worker2','finish',{jobId:run.id,lease:run.lease,durable:true,
      output:outputs,...(i===2?{uncertain:true}:{ok:i!==1}),usage:{total:i===0?834:0}});
    assert.equal(receipt.late,true);
  }
  assert.equal(pool.get(first.id).output,'第二次执行的当前结果');
  assert.equal(pool.get(dropped[2].id).status,'review');
  beat(0,'worker2',{pending:1,expired:2,fault:false,oldestAt:now-30000,blocked:true});
  beat(1,'worker2',{pending:3,expired:0,fault:true,oldestAt:now-40000,blocked:false});

  browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    env:{PATH:process.env.PATH,HOME:dir,TMPDIR:dir,XDG_CACHE_HOME:dir,XDG_CONFIG_HOME:dir},
    args:['--disk-cache-dir='+dir,'--disable-background-networking','--no-first-run','--disable-sync','--no-default-browser-check']});
  const phone={width:390,height:844};
  const p=await browser.newPage({viewport:phone,hasTouch:true,isMobile:true});
  p.setDefaultTimeout(6500);
  const errors=[];
  p.on('pageerror',e=>errors.push(e.message));
  await p.route('**/*',r=>r.request().url().startsWith(base+'/')?r.continue():r.abort());
  const wait=s=>p.waitForSelector(s,{state:'visible'});
  const click=s=>p.locator(s).first().click();
  const closed=s=>p.waitForSelector(s,{state:'hidden'});
  const close=async()=>{
    for(const id of ['lateOutputDialog','attemptsDialog','detail','editor']){
      const selector='#'+id+'[open]';
      if(!await p.isVisible(selector))continue;
      await p.keyboard.press('Escape');await closed(selector);
    }
    assert.equal(await p.locator('dialog[open]').count(),0);
  };
  const go=async hash=>{await p.evaluate(h=>location.hash=h,hash);await wait('nav a[aria-current][href="'+hash.split('/')[0]+'"]');};
  const login=async token=>{await p.fill('#login input',token);await click('#login button');await wait('#shell');};
  const widths=async()=>{
    for(const [width,height] of [[320,650],[375,812],[390,844],[720,860],[960,700],[1360,950]]){
      await p.setViewportSize({width,height});
      const bad=await p.evaluate(()=>[document.documentElement,...document.querySelectorAll('dialog[open],#fields,#lateList,#lateList li,#deliveryList,#lateText,.lateContent,.lateEvidence,.runEntry,.deliveryPanel,.lateLine,.duty')]
        .filter(el=>el.clientWidth && el.scrollWidth>el.clientWidth+2).map(el=>el.id||el.className||el.tagName));
      assert.deepEqual(bad,[],'width '+width);
    }
    await p.setViewportSize(phone);
  };
  const list='[data-action=lateList]',queue='[data-action=deliveryQueue]';
  const track=run=>'[data-late-job="'+run.id+'"]';
  const recorded=()=>p.locator('#lateList [data-late-job]').evaluateAll(rows=>rows.map(el=>el.dataset.lateJob));
  const openFirst=async()=>{await click(list);await wait(track(first));await click(track(first));await wait('.lateEvidence');};
  const noText=async()=>assert.equal(await p.evaluate(()=>document.body.textContent.includes('补传测试原文')),false);
  const read='[data-late-output="1"]';
  await p.goto(base);
  await login(admin);await wait(list);
  assert.match(await p.innerText('.duty'),/23 次结果补传/);
  assert.match(await p.innerText('.duty'),/4 条待回传/);
  await click(queue);await wait('#deliveryList');await widths();
  assert.match(await p.innerText('#deliveryList'),/回传故障/);
  assert.match(await p.innerText('#deliveryList'),/回传未知/);
  await click('#deliveryList a[href="#nodes/mini-01"]');await wait('.deliveryPanel');await widths();
  assert.match(await p.innerText('.deliveryPanel'),/累计过期清理[\s\S]*2 条/);
  await go('#nodes/mini-03');await wait('.deliveryPanel');
  assert.match(await p.innerText('.deliveryPanel'),/未知/);
  await go('#overview');
  await p.route('**/api/jobs/late',r=>r.abort(),{times:1});
  await click(list);await wait('#lateRetry');await click('#lateRetry');await wait('#lateNext');
  const page1=await recorded();assert.equal(page1.length,20);
  await widths();await noText();
  await click('#lateNext');await wait('#latePrev:not([disabled])');
  const page2=await recorded();assert.equal(page2.length,3);
  assert.deepEqual(new Set([...page1,...page2]),new Set(dropped.map(r=>r.id)));
  await click('#latePrev');await wait(track(first));assert.deepEqual(await recorded(),page1);
  await click('#lateRefresh');await wait(track(old));
  await click(track(old));await wait('.lateTarget');
  assert.match(await p.innerText('.lateTarget'),/第 1 次[\s\S]*结果不确定[\s\S]*补传 · 执行失败[\s\S]*Token 0/);
  await widths();
  await click('#runsPrev');await wait('[data-run="22"]');
  await click('#runsClose');await wait('#lateList');
  await click(track(first));await wait(read);
  assert.match(await p.innerText('.lateTarget'),/结果不确定[\s\S]*已自动重排[\s\S]*补传 · 成功[\s\S]*Token 834/);
  await noText();
  assert.equal(audit().length,0);
  await widths();
  if(process.argv.includes('--screenshots')){
    await p.mouse.move(1,1);
    await p.waitForTimeout(420);
    await p.screenshot({path:join(import.meta.dirname,'../docs/images/late-mobile.png')});
  }
  console.log('PASS delivery faults, unknown workers, late report paging, older attempt targeting and metadata-only navigation');

  await click(read);await wait('#lateText');await widths();
  assert.equal(await p.textContent('#lateText'),outputs);
  assert.equal(await p.locator('#lateText b').count(),0);
  await p.evaluate(()=>refresh(false));
  assert.equal(audit().length,1);
  assert.equal(audit()[0].target,first.id+' / 1');
  await click('#lateDone');await closed('#lateOutputDialog');await noText();
  await click(read);await wait('#lateText');
  assert.equal(audit().length,2);
  await p.keyboard.press('Escape');await closed('#lateOutputDialog');await noText();
  await click(read);await wait('#lateText');
  await p.evaluate(()=>window.dispatchEvent(new Event('pagehide')));
  await closed('#lateOutputDialog');await noText();
  assert.equal(audit().length,3);
  await click('#runsDetail');await wait('#detail[open]');
  assert.match(await p.innerText('#detailBody'),/第二次执行的当前结果/);
  await noText();await close();
  assert.equal(pool.get(first.id).status,'succeeded');
  console.log('PASS explicit audited text reads, escaping, cleanup and unchanged current output');

  await openFirst();
  const delayed=Promise.withResolvers(),resume=Promise.withResolvers();
  await p.route('**/api/jobs/*/attempts/*/late',async r=>{
    const response=await r.fetch();delayed.resolve();await resume.promise;await r.fulfill({response});
  },{times:1});
  await click(read);await delayed.promise;
  await p.evaluate(()=>signOut());await login(shift.token);
  const stale=p.waitForResponse(r=>r.url().endsWith('/attempts/1/late'));
  resume.resolve();await stale;
  await openFirst();await noText();
  assert.equal(await p.locator(read).count(),0);
  assert.equal(audit().length,4);
  await close();
  now+=86400001;
  await p.evaluate(()=>refresh(false));
  assert.equal(await p.locator('.duty '+list).count(),0);
  await go('#nodes');await openFirst();await noText();await close();
  for(const token of [viewer.token,employee.token]){
    await click('#logout');await login(token);
    assert.equal(await p.locator(list+','+queue+',.deliveryHint,.deliveryPanel').count(),0);
    if(token===viewer.token){
      await go('#nodes/mini-01');await wait('.machineTitle');
      assert.equal(await p.locator('.deliveryPanel').count(),0);
    }
  }
  assert.deepEqual(errors,[]);
  console.log('PASS stale response isolation, operator access, older records beyond 24h and role restrictions');
} finally {
  await browser?.close();
  await new Promise(resolve=>server.close(resolve));
  rmSync(dir,{force:true,recursive:true,maxRetries:3});
}
