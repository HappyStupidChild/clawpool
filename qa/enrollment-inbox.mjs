import {launchPhone,controllerOffline} from './phone-browser.mjs';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {join} from 'node:path';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import assert from 'node:assert/strict';

const root=join(import.meta.dirname,'../.local/tmp');
mkdirSync(root,{recursive:true,mode:0o700});
const tmp=mkdtempSync(join(root,'enrollment-inbox-'));
process.env.TMPDIR=tmp;
const admin=randomBytes(32).toString('base64url');
let now=Date.parse('2027-04-21T09:20:00+08:00');
const {server,pool}=createPoolServer({admin,workers:{},file:':memory:',clock:()=>now,recoveryEnv:{},accountingEnv:{}});
let browser;
try{
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port;
  const api=async(path,body,token=admin)=>{
    const result=await fetch(origin+'/api/'+path,{method:'POST',redirect:'error',
      headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify(body)});
    assert.ok(result.ok,path+' HTTP '+result.status);
    return result.json();
  };
  const roles=['operator','viewer','employee'].map(role=>pool.access.issue({
    role,id:role+'-fixture',...(role==='employee'?{department:'行政部',agents:['writer']}:{})},master).token);
  const secrets=[admin,...roles];
  const issue=async ids=>{
    const {invitations}=await api('invitations',{ids});
    secrets.push(...invitations.map(row=>row.code));
    return invitations;
  };
  browser=await launchPhone(tmp);
  const phone={width:390,height:844};
  const p=await browser.newPage({viewport:phone,hasTouch:true,isMobile:true,timezoneId:'Asia/Shanghai',serviceWorkers:'block'});
  p.setDefaultTimeout(8500);
  const errors=[],writes=[];
  let beforeWrite,lose=false,malformed=false,expectWithdraw=false;
  const cleanup='/api/invitations/clear-expired';
  p.on('pageerror',e=>errors.push(e.message));
  p.on('dialog',async d=>{
    if(expectWithdraw&&d.type()==='confirm'&&d.message().includes('office-12')){
      expectWithdraw=false;await d.dismiss();return;
    }
    errors.push(d.type());await d.dismiss();
  });
  await p.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==origin){errors.push('foreign request');return route.abort();}
    if(req.method()!=='GET'){
      writes.push(url.pathname);
      if(url.pathname!==cleanup){errors.push('unexpected write');return route.abort();}
      if(beforeWrite){const act=beforeWrite;beforeWrite=null;await act();}
      if(lose){
        lose=false;
        const result=await route.fetch();assert.equal(result.status(),200);
        return route.abort();
      }
    }
    if(malformed&&url.pathname==='/api/state'){
      const res=await route.fetch(),data=await res.json();
      data.enrollments[0].registrationId=null;
      return route.fulfill({response:res,json:data});
    }
    return route.continue();
  });
  const tap=s=>p.locator(s).first().tap(),wait=s=>p.waitForSelector(s);
  const absent=s=>p.waitForSelector(s,{state:'hidden'});
  const sync=()=>p.evaluate(()=>refresh(false));
  const login=async token=>{
    await p.fill('#login [name=token]',token);await tap('#login [type=submit]');await wait('#shell');
  };
  const count=selector=>p.locator(selector).count();
  const first='#eiRows input[data-index]';
  const review=async()=>{await tap(first);await tap('#eiReview');await wait('#eiConfirm');};
  const fit=async()=>{
    const bad=await p.evaluate(()=>[document.documentElement,...document.querySelectorAll('#enrollmentInbox,#enrollmentInbox *')]
      .filter(el=>el.clientWidth&&((!el.matches('input,select')&&el.scrollWidth>el.clientWidth+2)||
        (el.matches('button,a,select,.eiLine label')&&el.getBoundingClientRect().height<44)))
      .map(el=>[el.id||el.className||el.tagName,el.clientWidth,el.scrollWidth,el.clientHeight,el.getBoundingClientRect().height]));
    assert.deepEqual(bad,[],JSON.stringify(p.viewportSize()));
  };
  const shot=async name=>{
    if(!process.argv.includes('--screenshots')||process.argv.includes('--webkit'))return;
    await p.evaluate(()=>{getSelection()?.removeAllRanges();document.activeElement.blur();document.querySelector('#eiContent').scrollTop=0;});
    await p.waitForTimeout(450);
    await p.screenshot({path:join(import.meta.dirname,'../docs/images/'+name+'-mobile.png'),animations:'disabled'});
  };
  const names=Array.from({length:100},(_,i)=>'mini-'+String(i+1).padStart(3,'0'));
  const old=await issue(names);
  const long='z'.repeat(64);
  await issue(['archive-01','archive-02',long]);
  now+=5*60000;
  const [held]=await issue(['office-11','office-12','office-13']);
  const registered=await api('enroll',held);secrets.push(registered.token);
  now+=25*60000;
  await issue(['studio-01','studio-02']);
  await p.goto(origin+'/#overview');await login(admin);
  await tap('.ticketList [data-id=all]');await wait('#eiRows article');
  assert.equal(await p.innerText('#eiTotal'),'108 台设备');
  assert.equal(await count('#eiRows article'),12);
  assert.match(await p.innerText('#eiRows article:first-child'),/office-11[\s\S]*等首次心跳/);
  assert.equal(await count('#eiRows [data-withdraw]'),5);
  assert.equal(await count('#eiRows .soon'),2);
  await fit();await shot('enrollment-inbox');
  const body=await p.innerHTML('#enrollmentInbox');
  for(const secret of [...secrets,...old.map(t=>t.inviteId)])assert.ok(!body.includes(secret));
  await tap('#eiRows [data-batch]');await wait('#ehSearch');
  assert.equal(await p.inputValue('#ehSearch input'),'office-11');
  await tap('#ehClose');await absent('#enrollmentHistory');
  await tap('.ticketList [data-id=soon]');await wait('#eiQ');
  assert.equal(await p.innerText('#eiTotal'),'2 台设备');
  expectWithdraw=true;await tap('#eiRows [data-withdraw]');await absent('#enrollmentInbox');
  assert.equal(expectWithdraw,false);
  await tap('.ticketList [data-id=claimed]');await wait('#eiRows [data-withdraw]');
  await tap('#eiRows [data-withdraw]');await wait('input[name=checkedNode]');
  await p.fill('input[name=checkedNode]','other-office');await tap('#save');
  await wait('#editError:not(:empty)');await p.keyboard.press('Escape');await absent('#editor');
  await tap('.ticketList [data-id=claimed]');await tap('#eiRows a');await wait('#cnRows');
  assert.equal(await p.evaluate(()=>location.hash),'#connections/office-11');
  await p.evaluate(()=>{location.hash='#overview';});
  await tap('.ticketList [data-id=soon]');
  await tap('#eiRows [data-prepare]');await wait('#obIds');
  assert.equal(await p.inputValue('#obIds'),'office-12');
  assert.match(await p.innerText('#enrollHint'),/重新核对/);
  await p.keyboard.press('Escape');await absent('#enroll');
  await tap('#quickOpen');await p.fill('#quickQ','接入待办');await tap('[data-quick-id=pendingEnrollments]');
  await wait('#eiState');assert.equal(await p.evaluate(()=>location.hash),'#nodes');
  await p.selectOption('#eiState','expired');assert.equal(await count(first),12);
  await p.fill('#eiQ','ZZZZ');assert.equal(await count(first),1);
  const widths=[320,360,375,376,390,430,540,541,667,741,844,916,1024,1440];
  for(const width of widths){
    await p.setViewportSize({width,height:width>=667&&width<=916?352:755});
    for(const state of ['all','expired']){await p.selectOption('#eiState',state);await fit();}
    await review();await fit();await tap('#eiBack');await tap('#eiClear');
  }
  await p.setViewportSize(phone);
  await p.fill('#eiQ','mini');await tap('#eiPage');await tap('#eiNext');
  await tap(first);assert.match(await p.innerText('#eiReview'),/13 项/);
  await tap('#eiReview');await wait('#eiConfirm');
  assert.equal(await count('#eiRows li'),13);await shot('enrollment-cleanup');
  await tap('#eiReissue');await wait('#obIds');
  assert.equal(await p.inputValue('#obIds'),names.slice(0,13).join(', '));
  await p.keyboard.press('Escape');await absent('#enroll');
  assert.deepEqual(writes,[]);
  console.log('PASS 108 pending, 14 widths, exact batch lookup, 13 cross-page IDs into reissue preview, no writes');
  const open=async()=>{await tap('.fleetTools [data-action=pendingEnrollments]');await wait('#eiState');await p.selectOption('#eiState','expired');};
  await open();
  for(let i=0;i<8;i++){await tap('#eiPage');await tap('#eiNext');}
  await tap('#eiPage');assert.match(await p.innerText('#eiStatus'),/100/);
  assert.match(await p.innerText('#eiReview'),/96 项/);
  await p.fill('#eiQ','mini-0');assert.equal(await count('#eiReview'),0);
  await p.fill('#eiQ','mini-001');await review();
  await issue(['mini-001']);await sync();await wait('#eiState');
  assert.match(await p.innerText('#eiStatus'),/有变化/);assert.equal(await count('#eiReview'),0);
  await p.fill('#eiQ','mini-00');await tap('#eiPage');await tap('#eiReview');
  beforeWrite=()=>issue(['mini-003']);
  await tap('#eiConfirm');await wait('#eiStatus:text("整批未清理")');
  assert.equal(await count(first),7);assert.deepEqual(writes,[cleanup]);
  await tap('#eiPage');await tap('#eiReview');await tap('#eiConfirm');
  await wait('#eiStatus:text("已清理 7 个")');
  assert.equal(await count(first),0);
  await p.fill('#eiQ','archive');await review();lose=true;
  await tap('#eiConfirm');await wait('#eiStatus:text("未能确认清理结果")');
  assert.equal(await count(first),1);await sync();
  assert.equal(pool.sql("SELECT count(*) n FROM devices WHERE invite IS NOT NULL").get().n,99);
  assert.equal(pool.sql("SELECT count(*) n FROM devices WHERE secret IS NOT NULL").get().n,1);
  assert.deepEqual(writes,[cleanup,cleanup,cleanup]);
  console.log('PASS selection bound, reissue during review, atomic conflict, confirmed cleanup, lost response with no resubmission');
  await tap('#eiAudit');await wait('#auditResults .auditRecord');
  assert.equal(await p.inputValue('#auditSearch [name=actor]'),'admin');
  assert.equal(await p.inputValue('#auditSearch [name=action]'),'invitations/clear-expired');
  assert.equal(await count('#auditResults .auditRecord'),8);
  assert.match(await p.innerText('#auditResults'),/archive-01/);
  assert.doesNotMatch(await p.innerText('#auditResults'),/mini-003|office-11/);
  await tap('#auditClose');await p.evaluate(()=>{location.hash='#nodes';});
  await open();await review();await controllerOffline(p,true);await sync();await absent('#enrollmentInbox');
  await controllerOffline(p,false);await sync();await absent('#warning');
  await open();await review();malformed=true;await sync();await absent('#enrollmentInbox');malformed=false;await sync();
  await open();await review();await p.evaluate(()=>{location.hash='#overview';});await absent('#enrollmentInbox');
  for(const token of roles){
    await tap('#logout');await login(token);
    await tap('#quickOpen');await p.fill('#quickQ','接入待办');
    assert.equal(await count('[data-quick-id=pendingEnrollments]'),0);
    await p.keyboard.press('Escape');
    await p.evaluate(()=>openEnrollmentInbox());
    assert.equal(await count('#enrollmentInbox'),0);
  }
  assert.deepEqual(errors,[]);assert.equal(writes.length,3);
  console.log('PASS no review after disconnection, stale data or navigation, operator, viewer and employee isolation');
}finally{
  await browser?.close();
  await new Promise(done=>server.close(done));
  rmSync(tmp,{recursive:true,force:true});
}
