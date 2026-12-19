// Real HTTP and Chromium, synthetic local Workers only. No models or host actions.
import {chromium} from 'playwright-core';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';
import {releaseVersion,trialPrompt} from '../lib/protocol.mjs';
import {once} from 'node:events';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {mkdirSync,mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';

const root=join(import.meta.dirname,'../.local/tmp');
mkdirSync(root,{recursive:true,mode:0o700});
const dir=mkdtempSync(join(root,'readiness-'));
process.env.TMPDIR=dir;
const key=()=>randomBytes(32).toString('base64url');
const admin=key(),workers={'mini-01':key(),'mini-02':key(),'mini-03':key()};
let now=Date.now()-120000;
const {server,pool,fleet}=createPoolServer({admin,workers,file:':memory:',clock:()=>now,recoveryEnv:{}});
const ids=Object.keys(workers),names=['上海办公室','深圳研发中心','北京运营部'];
const groups=[['research','editor','writer'],['engineer','tester'],['analysis']];
const empty={pending:0,expired:0,fault:false,oldestAt:null,blocked:false};
const beat=(i,model='fixture/model',agents=groups[i])=>fleet.heartbeat({
  id:ids[i],instance:'operator'+i,workerVersion:releaseVersion,delivery:empty,mock:false,slots:8,agents,
  tags:[],memory:36,cpu:20,running:[],machine:{model,fingerprint:String(i+1).repeat(64),hostname:'internal-only',
  version:'2026.12.14',ready:true,managed:true,gateway:true,checkedAt:now,backups:['cfg-123'],
  power:{fileVault:'on',autoRestart:true},agents:agents.map(id=>({id,skills:[]})),skills:[]}});
const finish=(i,output,checkPrompt=false)=>{
  const {job}=pool.claim(ids[i]);
  assert.ok(job);
  if(checkPrompt)assert.equal(job.prompt,trialPrompt);
  now+=100;
  pool.finish({id:ids[i],jobId:job.id,lease:job.lease,ok:true,output});
  return job;
};
let browser;
try{
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  const shift=pool.access.issue({role:'operator',id:'shift'},master);
  const viewer=pool.access.issue({role:'viewer',id:'viewer'},master);
  const employee=pool.access.issue({role:'employee',id:'staff',department:'市场部',agents:['writer']},master);
  for(const [i,id] of ids.entries()){
    beat(i);fleet.settings(id,{name:names[i]});
    for(const agent of groups[i]){
      if(agent==='writer')continue;
      pool.create({agent,pin:id,prompt:'内部指令'});
      finish(i,'测试原始输出');
    }
  }
  pool.event('备份完成','internal backup');
  browser=await chromium.launch({headless:true,downloadsPath:dir,
    executablePath:process.env.CHROME_PATH||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    env:{PATH:process.env.PATH,HOME:dir,TMPDIR:dir,XDG_CACHE_HOME:dir,XDG_CONFIG_HOME:dir},
    args:['--disk-cache-dir='+dir,'--disable-background-networking','--no-first-run','--disable-sync','--no-default-browser-check']});
  const phone={width:390,height:844},desktop={width:1360,height:960};
  const p=await browser.newPage({viewport:phone,hasTouch:true,isMobile:true});
  p.setDefaultTimeout(6500);
  const errors=[],posts=[];
  p.on('pageerror',e=>errors.push(e.message));
  p.on('request',r=>{
    if(r.method()==='POST' && r.url()===base+'/api/trials')
      posts.push({id:r.headers()['idempotency-key'],...r.postDataJSON()});
  });
  await p.route('**/*',r=>r.request().url().startsWith(base+'/')?r.continue():r.abort());
  const wait=s=>p.waitForSelector(s,{state:'visible'});
  const click=s=>p.locator(s).first().click();
  const close=async()=>{await click('#rdClose');await p.waitForSelector('#readinessDialog',{state:'detached'});};
  const go=async hash=>{await p.evaluate(h=>location.hash=h,hash);await wait('nav a[aria-current][href="'+hash.split('/')[0]+'"]');};
  const login=async token=>{await p.fill('#login input',token);await click('#login button');await wait('#shell');};
  const widths=async()=>{
    for(const [width,height] of [[320,650],[375,812],[390,844],[734,384],[960,700],[1360,950]]){
      await p.setViewportSize({width,height});
      const bad=await p.evaluate(()=>[document.documentElement,...document.querySelectorAll(
        'dialog[open],.rdBody,.rdFoot,.rdRow,.rdHero,.rdNode,.rdAgent,.rdInfo,.rdHistory,#rdSettings,.rdTrial,.rdWarn,.rdDeviceLink,.toolbar')]
        .filter(el=>el.clientWidth && el.scrollWidth>el.clientWidth+2).map(el=>el.id||el.className||el.tagName));
      assert.deepEqual(bad,[],'width '+width);
    }
    await p.setViewportSize(phone);
  };
  const open='[data-action=readiness]',writer='input[data-agent=writer]';
  const report=async()=>{await click(open);await wait('#rdNodes');};
  const history=async()=>{await click('#rdTrials');await wait('.rdHistory');};
  const review=async()=>{
    await p.check(writer);await click('#rdReview');await wait('#rdConsent');
    assert.equal(await p.isDisabled('#rdSend'),true);
    assert.match(await p.innerText('.rdWarn'),/费用/);
  };
  const submit=async()=>{await p.check('#rdConsent');await click('#rdSend');};
  await p.goto(base);
  await login(admin);await go('#nodes');await wait(open);
  await p.route('**/api/readiness?*',r=>r.abort(),{times:1});
  await click(open);await wait('#rdRetry');await click('#rdRetry');await wait('#rdNodes');
  assert.equal(await p.locator('.rdNode').count(),3);
  assert.match(await p.innerText('.rdHero'),/自动检查未通过/);
  assert.match(await p.innerText('.rdInfo'),/Worker .*OpenClaw/);
  assert.equal(await p.isDisabled('#rdReview'),true);
  assert.equal(await p.locator('.rdAgent input:checked').count(),0);
  assert.deepEqual(await p.locator('.rdNode').first().locator('.rdAgent b').allTextContents(),['writer','research','editor']);
  await widths();
  if(process.argv.includes('--screenshots')){
    for(const [viewport,suffix] of [[desktop,''],[phone,'-mobile']]){
      await p.setViewportSize(viewport);
      await p.evaluate(()=>{document.activeElement?.blur();document.querySelector('.rdBody').scrollTop=0;});
      await p.mouse.move(1,1);await p.waitForTimeout(400);
      await p.screenshot({path:join(import.meta.dirname,'../docs/images/readiness'+suffix+'.png')});
    }
  }
  const download=p.waitForEvent('download');
  await click('#rdExport');
  const content=readFileSync(await (await download).path(),'utf8');
  const exported=JSON.parse(content);
  assert.equal(exported.controllerVersion,releaseVersion);
  assert.equal(exported.nodes[0].workerVersion,releaseVersion);
  assert.equal(exported.nodes[0].agents[0].id,'agent-1');
  for(const secret of [...ids,...groups.flat(),...names,...Object.values(workers),admin,'测试原始输出','内部指令','internal-only','fixture/model'])
    assert.ok(!content.includes(secret));
  assert.doesNotMatch(content,/[a-f0-9]{64}/i);
  await p.check('#rdIssues');assert.equal(await p.locator('.rdNode').count(),1);
  await p.fill('#rdSearch','深圳');assert.equal(await p.locator('.rdNode').count(),0);
  await p.uncheck('#rdIssues');assert.equal(await p.locator('.rdNode').count(),1);
  await click('#rdSettings');await widths();
  await p.fill('#rdSettings [name=hours]','48');
  await p.selectOption('#rdSettings [name=mode]','one');
  await p.fill('#rdSettings [name=agent]','writer');
  await p.check('#rdSettings [name=requireTrials]');
  assert.ok(await p.isDisabled('#rdSettings [name=requireAttempts]'));
  await p.check('#rdSettings [name=requirePowerStatus]');
  await click('#rdCheck');await wait('#rdNodes');
  assert.match(await p.innerText('.rdHero'),/48 小时.*writer/);
  assert.equal(await p.locator('.rdAgent').count(),1);
  await history();assert.match(await p.innerText('.rdHistory'),/暂无试单/);
  await close();
  await p.check('[data-select-node=mini-01]');
  await p.check('[data-select-node=mini-02]');
  await report();
  assert.equal(await p.locator('.rdNode').count(),2);
  assert.match(await p.innerText('.rdHero'),/已选 2 台/);
  await close();
  await go('#nodes/mini-01');await wait('.machineTitle');
  assert.match(await p.innerText('.overviewGrid'),/OpenClaw 版本[\s\S]+Worker 版本/);
  await report();assert.equal(await p.locator('.rdNode').count(),1);
  assert.equal(posts.length,0);
  console.log('PASS read-only scope, readiness criteria, report retry, anonymous export, desktop and mobile widths');
  await review();await widths();
  await click('#rdBack');await wait('#rdNodes');
  assert.equal(posts.length,0);
  await click('#rdReview');await wait('#rdConsent');
  assert.equal(await p.isChecked('#rdConsent'),false);
  beat(0,'changed/model');
  await submit();await wait('#rdReport');
  assert.match(await p.innerText('#rdError'),/已变化/);
  assert.equal(posts.length,1);
  assert.match(posts[0].targets[0].version,/^[0-9a-f]{64}$/);
  assert.equal(pool.sql('SELECT COUNT(*) n FROM trial_items').get().n,0);
  await click('#rdReport');await wait('#rdNodes');
  await p.check('input[data-agent=research]');await review();
  const lost=Promise.withResolvers(),respond=Promise.withResolvers();
  await p.route('**/api/trials',async route=>{
    const response=await route.fetch();
    lost.resolve(await response.json());await respond.promise;await route.abort();
  },{times:1});
  await submit();
  const created=await lost.promise;
  const locked=await p.isDisabled('#rdSend');
  respond.resolve();
  assert.ok(created.items?.length===2,created.error);
  assert.ok(locked);
  await wait('#rdReceipt');
  assert.equal(posts.length,2);
  assert.equal(posts[1].id,created.id);
  assert.equal(posts[1].confirm,true);
  assert.equal(posts[1].targets.length,2);
  for(const t of posts[1].targets)assert.match(t.version,/^[a-f0-9]{64}$/);
  assert.notEqual(posts[1].targets[1].version,posts[0].targets[0].version);
  await close();
  await p.reload();await wait(open);
  await report();await wait('#rdReceipt');
  assert.equal(await p.isDisabled(writer),true);
  await click('#rdReceipt');await wait('#rdProgress');await widths();
  assert.equal(posts.length,2);
  assert.equal(await p.locator('#readinessDialog .pill.queued').count(),2);
  const first=finish(0,'CLAWPOOL_OK ',true);
  finish(0,'回复异常',true);
  await p.route('**/api/trials/*',r=>r.abort(),{times:1});
  await click('#rdRefresh');await wait('#rdError');
  assert.match(await p.innerText('#rdError'),/刷新失败/);
  await click('#rdRefresh');await wait('#rdState0 .rdGreen');
  assert.match(await p.innerText('#rdProgress'),/1 匹配.*1 未通过/);
  assert.match(await p.innerText('#rdState1'),/回复不匹配/);
  await click('.rdTrial button[data-id="'+first.id+'"]');await wait('#detail[open]');
  await p.keyboard.press('Escape');await wait('#rdVerify');
  await click('#rdVerify');await wait('#rdNodes');
  assert.equal(await p.isChecked('#rdQuick'),true);
  assert.match(await p.innerText('.rdHero'),/1\/3/);
  await p.uncheck('#rdQuick');await wait('#rdNodes');
  assert.match(await p.innerText('.rdHero'),/自动检查通过/);
  assert.equal(posts.length,2);
  await history();await widths();
  assert.equal(await p.locator('[data-batch]').count(),1);
  await click('[data-batch]');await wait('#rdProgress');
  await close();
  console.log('PASS explicit confirmation, stale model rejection, lost POST acknowledgement, GET-only recovery and exact trial evidence');
  // No proof case. A dropped request may be absent server-side, even though
  // the previous one committed. Never resend or forget without confirmation.
  await report();await review();
  await p.route('**/api/trials',r=>r.abort(),{times:1});
  await submit();await wait('#rdReceipt');await click('#rdReceipt');await wait('#rdForget');
  assert.equal(await p.isDisabled('#rdForget'),true);
  await p.check('#rdAcknowledge');await click('#rdForget');await wait('#rdNodes');
  assert.equal(await p.isDisabled(writer),false);
  assert.equal(posts.length,3);
  await close();

  const stalled=Promise.withResolvers(),resume=Promise.withResolvers();
  await p.route('**/api/readiness?*',async r=>{
    const response=await r.fetch();stalled.resolve();await resume.promise;await r.fulfill({response});
  },{times:1});
  await click(open);await stalled.promise;
  await p.evaluate(()=>signOut());await login(shift.token);await go('#nodes');
  const stale=p.waitForResponse(r=>r.url().includes('/api/readiness?'));
  resume.resolve();await stale;
  assert.equal(await p.locator('#readinessDialog').count(),0);
  await report();await click('#rdSettings');
  assert.equal(await p.locator('#rdSettings [name=requirePowerStatus]').count(),0);
  await click('#rdBack');await history();
  assert.match(await p.innerText('.rdHistory'),/暂无试单/);
  await close();
  await p.setViewportSize(desktop);
  await report();await review();await submit();await wait('#rdProgress');
  assert.equal(posts.length,4);
  finish(0,'CLAWPOOL_OK',true);
  await wait('#rdState0 .rdGreen');
  await history();await wait('[data-batch]');
  assert.equal(await p.locator('[data-batch]').count(),1);
  await close();
  // Seed enough completed batches via the same local API to verify both cursors.
  const headers={authorization:'Bearer '+shift.token,'content-type':'application/json'};
  const state=await (await fetch(base+'/api/readiness?nodes=mini-01&agent=writer',{headers})).json();
  const target={node:'mini-01',agent:'writer',version:state.nodes[0].agents[0].version};
  for(let i=0;i<20;i++){
    const response=await fetch(base+'/api/trials',{method:'POST',headers:{...headers,'idempotency-key':'fixture-'+i},
      body:JSON.stringify({confirm:true,targets:[target]})});
    assert.equal(response.status,201);
    await response.json();
    finish(0,'CLAWPOOL_OK',true);
  }
  await p.setViewportSize(phone);
  await report();await history();await wait('#rdNext');
  assert.equal(await p.locator('[data-batch]').count(),20);
  await click('#rdNext');await wait('#rdPrev');
  assert.equal(await p.locator('[data-batch]').count(),1);
  await click('[data-batch]');await wait('#rdProgress');
  await history();assert.equal(await p.locator('[data-batch]').count(),1);
  await click('#rdPrev');await wait('[data-batch=fixture-19]');
  await close();

  // Trigger the 10-pair cap without a POST, including long IDs and disabled targets.
  beat(0,'fixture/model',Array.from({length:11},(_,i)=>'a'.repeat(61)+'-'+i));
  await report();await widths();
  const inputs=p.locator('.rdNode').first().locator('.rdAgent input');
  for(let i=0;i<11;i++)await inputs.nth(i).click();
  assert.equal(await p.locator('.rdAgent input:checked').count(),10);
  assert.match(await p.innerText('#rdError'),/最多 10/);
  await click('#rdReview');await wait('#rdConsent');await widths();
  await click('#rdBack');await wait('#rdClear');await click('#rdClear');
  assert.equal(await p.isDisabled('#rdReview'),true);
  pool.action(ids[0],'pause');await click('#rdRefresh');await wait('#rdNodes');
  assert.equal(await inputs.first().isDisabled(),true);
  assert.equal(posts.length,4);
  await close();
  console.log('PASS trial batch pagination, ten-target cap, long IDs and paused target blocking');
  for(const token of [viewer.token,employee.token]){
    await click('#logout');await login(token);
    if(token===viewer.token){
      await go('#nodes');await wait('.rack');
      assert.equal(await p.locator(open).count(),0);
      await go('#nodes/mini-01');await wait('.machineTitle');
    }
    assert.equal(await p.locator(open).count(),0);
    await p.evaluate(()=>openReadiness());
    assert.equal(await p.locator('#readinessDialog').count(),0);
  }
  assert.deepEqual(errors,[]);
  console.log('PASS interrupted requests, operator trial polling, stale session isolation and viewer/employee restrictions');
} finally {
  await browser?.close();
  await new Promise(resolve=>server.close(resolve));
  rmSync(dir,{force:true,recursive:true,maxRetries:3});
}
