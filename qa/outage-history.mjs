import {launchPhone,controllerOffline} from './phone-browser.mjs';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import assert from 'node:assert/strict';

const root=join(import.meta.dirname,'../.local/tmp');
mkdirSync(root,{recursive:true,mode:0o700});
const tmp=mkdtempSync(join(root,'outage-history-'));
process.env.TMPDIR=tmp;
const key=()=>randomBytes(32).toString('base64url');
const admin=key(),worker=key(),id='mini-01';
let now=Date.parse('2027-04-22T07:00:00+08:00'),browser;
const {server,pool,fleet,outageNotices}=createPoolServer({
  admin,workers:{[id]:worker},clock:()=>now,file:':memory:',accountingEnv:{},recoveryEnv:{}});
const actor=pool.access.issue({id:'shift',role:'operator'},master).token;
const beat=()=>pool.transaction(()=>fleet.heartbeat({id,instance:'private-instance',agents:['writer'],slots:2,
  memory:24,cpu:12,mock:false,tags:[],running:[],machine:{checkedAt:now,hostname:'private-host',
    fingerprint:'5'.repeat(64),managed:true,ready:true,gateway:true,agents:[{id:'writer'}],skills:[]}}));
try{
  beat();
  for(let i=0;i<11;i++){
    now+=125000;outageNotices.sweep();now+=55000;beat();
  }
  now+=300000;outageNotices.sweep();
  pool.create({agent:'writer',pin:id,prompt:'synthetic'});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port;
  const phone={width:390,height:844};
  browser=await launchPhone(tmp);
  const p=await browser.newPage({viewport:phone,hasTouch:true,isMobile:true,
    timezoneId:'Asia/Shanghai',serviceWorkers:'block'});
  p.setDefaultTimeout(9000);
  const issues=[],reads=[];
  let intercept=null;
  p.on('pageerror',err=>issues.push(err.message));
  p.on('dialog',async d=>{issues.push('unexpected confirmation');await d.dismiss();});
  await p.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==origin||req.method()!=='GET'){
      issues.push('unexpected write or origin');return route.abort();
    }
    if(url.pathname==='/api/nodes/'+id+'/outages'){
      reads.push(url.search);
      if(intercept){const f=intercept;intercept=null;return f(route);}
    }
    return route.continue();
  });
  const wait=s=>p.locator(s).first().waitFor({state:'visible'});
  const hidden=s=>p.locator(s).first().waitFor({state:'hidden'});
  const tap=s=>p.locator(s).first().tap();
  const close=async()=>{await p.keyboard.press('Escape');await hidden('#editor');};
  const sync=()=>p.evaluate(()=>refresh(false));
  const entry='.ouRow[data-id=mini-01] [data-action=outageHistory]';
  const count=()=>p.locator('#ohHistory li').count();
  const fit=async()=>{
    const bad=await p.evaluate(()=>[document.documentElement,...document.querySelectorAll(
      '#editor[open],#fields,#ohHistory,#ohHistory :is(button,a,div,li,dd,strong),.ohEntry,.ohEntry button')]
      .filter(el=>el.clientWidth&&(el.scrollWidth>el.clientWidth+2||
        el.matches('button,a')&&el.getBoundingClientRect().height<43.99))
      .map(el=>[el.id||el.className||el.tagName,el.clientWidth,el.scrollWidth]));
    assert.deepEqual(bad,[]);
    const html=await p.locator('#ohHistory').innerHTML();
    assert.ok([admin,actor,worker,'private-host','private-instance','synthetic'].every(value=>!html.includes(value)));
  };
  await p.goto(origin+'/#overview');
  await p.fill('#login [name=token]',actor);await tap('#login [type=submit]');
  await wait('#outageOverview');
  assert.match(await p.locator('.duty').innerText(),/1 台设备持续离线/);
  await tap('#outageOverview');await wait(entry);
  assert.equal(reads.length,0);
  await tap(entry);await wait('#ohNext');assert.equal(await count(),10);
  assert.match(await p.innerText('.ohActive'),/持续离线/);
  assert.match(await p.innerText('.ohActive'),/心跳间隔 5 分钟/);
  for(const width of [320,360,390,430,667,768,820,1024,1280]){
    await p.setViewportSize({width,height:width===667?348:844});await fit();
  }
  await p.setViewportSize(phone);
  if(process.argv.includes('--screenshots')&&!process.argv.includes('--webkit')){
    await p.evaluate(()=>{document.activeElement.blur();getSelection()?.removeAllRanges();document.querySelector('#editor').scrollTop=0;});
    await p.screenshot({path:join(import.meta.dirname,'../docs/images/outage-history-mobile.png'),animations:'disabled'});
  }
  await tap('#ohNext');await wait('#ohPrevious');assert.equal(await count(),2);
  assert.deepEqual(reads,['','?before=3']);
  assert.equal(await p.locator('.ohActive').count(),0);
  await tap('#ohPrevious');await wait('#ohNext');
  await tap('#ohImpact');await wait('#impactDevice');
  assert.match(await p.innerText('#impactDevice'),/mini-01/);
  await close();
  await tap('.ouRow a[href="#nodes/mini-01"]');await wait('.ohEntry');
  assert.match(await p.innerText('.ohEntry'),/12 次/);
  await tap('.ohEntry button');await wait('#ohNext');await fit();
  now+=60000;beat();await sync();await tap('#ohRefresh');await wait('#ohNext');
  assert.equal(await p.locator('.ohActive').count(),0);
  assert.match(await p.innerText('#ohHistory li:first-child'),/心跳间隔 6 分钟/);
  console.log('PASS operator dashboard to 12 outage records, 9 widths, paging, task impact, device refresh and recovery');
  intercept=route=>route.fulfill({status:409,json:{error:'stale'}});
  await tap('#ohNext');await wait('#ohRetry');assert.equal(await count(),0);
  intercept=async route=>{
    const reply=await route.fetch(),data=await reply.json();
    data.id='other-device';return route.fulfill({response:reply,json:data});
  };
  await tap('#ohRetry');await wait('#ohRetry');assert.equal(await count(),0);
  await tap('#ohRetry');await wait('#ohNext');
  await controllerOffline(p,true);await hidden('#editor');await hidden('.ohEntry');
  await controllerOffline(p,false);await wait('.ohEntry');
  let signal,release,finished;
  const arrived=new Promise(r=>signal=r),resume=new Promise(r=>release=r),done=new Promise(r=>finished=r);
  intercept=async route=>{
    const reply=await route.fetch();signal();await resume;await route.fulfill({response:reply});finished();
  };
  await tap('.ohEntry button');await arrived;await close();
  await tap('[data-action=impact]');await wait('#impactDevice');
  release();await done;await sync();
  await wait('#impactDevice');await hidden('#ohHistory');
  assert.deepEqual(issues,[]);
  assert.equal(pool.sql("SELECT count(*) n FROM jobs WHERE status='queued'").get().n,1);
  console.log('PASS stale cursor, mismatched device, offline close, late reply cannot replace an open task and no writes');
}finally{
  await browser?.close();server.closeAllConnections();
  await new Promise(resolve=>server.close(resolve));
  rmSync(tmp,{recursive:true,force:true});
}
