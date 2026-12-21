// Local fixtures use the controller's clock throughout. No browser write is
// required to preview a fresh enrollment, a large rollout or a pending Mac.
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
const tmp=mkdtempSync(join(root,'enrollment-overview-'));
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
  p.setDefaultTimeout(9000);
  const errors=[],writes=[];
  let malformed=false;
  p.on('pageerror',e=>errors.push(e.name+' '+e.message));
  p.on('dialog',async d=>{errors.push('unexpected confirmation');await d.dismiss();});
  await p.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==origin){errors.push('foreign request');return route.abort();}
    if(req.method()!=='GET')writes.push(url.pathname);
    if(malformed&&url.pathname==='/api/state'){
      const response=await route.fetch(),data=await response.json();
      data.enrollments.push(data.enrollments[0]);
      return route.fulfill({response,json:data});
    }
    return route.continue();
  });
  const wait=selector=>p.waitForSelector(selector);
  const sync=()=>p.evaluate(()=>refresh(false));
  const login=async token=>{
    await p.fill('#login [name=token]',token);
    await p.tap('#login [type=submit]');
    await wait('#shell');
  };
  const count=selector=>p.locator(selector).count();
  const fit=async()=>{
    const bad=await p.evaluate(()=>[document.documentElement,...document.querySelectorAll('.ticketList,.ticketList *')]
      .filter(el=>el.clientWidth&&(el.scrollWidth>el.clientWidth+2||
        (el.matches('button')&&el.getBoundingClientRect().height<44)))
      .map(el=>[el.className||el.tagName,el.clientWidth,el.scrollWidth]));
    assert.deepEqual(bad,[],'layout at '+p.viewportSize().width);
  };
  const inspect=async(all,claimed,active,expired,soon)=>{
    await wait('.ticketCounts');
    const counts=await p.locator('.ticketCounts [data-action=pendingEnrollments]').evaluateAll(buttons=>
      Object.fromEntries(buttons.map(b=>[b.dataset.id,Number(b.querySelector('strong').textContent)])));
    assert.deepEqual(counts,{all,claimed,active,expired});
    const link='.ticketList [data-action=pendingEnrollments][data-id=soon]';
    assert.equal(await count(link),soon?1:0);
    if(soon)assert.ok((await p.innerText(link)).startsWith(soon+' 个接入码'));
    assert.equal(await count('.ticketList :is(.entry,.ticketSample)'),Math.min(3,all));
    assert.equal(await count('.ticketList [data-action=clearTicket]'),all<=3?all:0);
    const html=await p.content();
    assert.ok(secrets.every(secret=>!html.includes(secret)),'credential in HTML');
    await fit();
  };

  await p.goto(origin+'/#overview');
  await login(admin);await wait('.welcome');
  assert.equal(await count('.ticketList'),0);
  const tickets=await issue(['mini-001','mini-003','mini-002']);
  const worker=(await api('enroll',tickets[0])).token;
  secrets.push(worker);
  now=tickets[1].expiresAt-300001;
  await sync();await inspect(3,1,2,0,0);
  assert.equal(await count('.ticketList [data-registration]'),1);
  assert.equal(await count('.ticketList [data-invite]'),2);
  now++;await sync();await inspect(3,1,2,0,2);
  await p.setViewportSize({width:320,height:640});await fit();
  await p.setViewportSize(phone);
  now+=300000;await sync();await inspect(3,1,0,2,0);
  console.log('PASS overview empty and three device states, exact five-minute threshold and expiry, small-list actions');

  // One reissue while the previous code has expired, followed by 125 more
  // invitations in two batches. No registered Mac has reported yet.
  await issue(['mini-003','mini-004','mini-005','mini-006','mini-007']);
  now+=26*60000;
  const names=Array.from({length:121},(_,i)=>'mini-'+String(i+8).padStart(3,'0'));
  await issue(names.slice(0,100));
  await issue(names.slice(100));
  await sync();await inspect(128,1,126,1,5);
  assert.deepEqual(await p.locator('.ticketSample strong').allTextContents(),['mini-001','mini-002','mini-003']);
  if(process.argv.includes('--screenshots')&&!process.argv.includes('--webkit')){
    await p.evaluate(()=>{window.scrollTo(0,0);document.activeElement.blur();getSelection()?.removeAllRanges();});
    await p.screenshot({path:join(import.meta.dirname,'../docs/images/enrollment-overview-mobile.png'),animations:'disabled'});
  }
  await issue(['a'.repeat(64),'a'.repeat(63)+'b']);
  await sync();await inspect(130,1,128,1,5);
  const widths=[320,360,375,376,390,430,560,561,667,740,741,768,820,970,971,1024,1280,1440];
  for(const width of widths){
    await p.setViewportSize({width,height:width===667?375:830});
    await fit();
  }
  await p.setViewportSize(phone);
  console.log('PASS 130 pending devices, bounded three-row overview, 18 widths, 64-character IDs and touch controls');

  await api('worker/heartbeat',{id:'mini-001',instance:'qa',agents:['writer'],slots:2,cpu:12,memory:30,
    mock:false,running:[],tags:[],machine:{ready:true,managed:true,gateway:true,checkedAt:now,
      fingerprint:'a'.repeat(64),agents:[{id:'writer'}],skills:[]}},worker);
  await sync();await inspect(129,0,128,1,5);
  assert.equal(await count('.welcome'),0);
  await controllerOffline(p,true);
  assert.equal(await p.isVisible('.ticketList'),false);
  await controllerOffline(p,false);await p.waitForSelector('#warning',{state:'hidden'});
  await inspect(129,0,128,1,5);
  malformed=true;await sync();await wait('.ticketList [role=status]');
  assert.equal(await count('.ticketList button'),0);
  assert.match(await p.innerText('.ticketList'),/刷新/);
  malformed=false;await sync();await inspect(129,0,128,1,5);
  for(const token of roles){
    await p.tap('#logout');await login(token);
    assert.equal(await count('.ticketList,[data-action=pendingEnrollments],[data-action=clearTicket]'),0);
    assert.ok(!(await p.content()).includes('mini-003'));
  }
  assert.deepEqual(writes,[]);
  assert.deepEqual(errors,[]);
  console.log('PASS first heartbeat, offline recovery, invalid overview response, operator, viewer and employee isolation, no writes');
}finally{
  await browser?.close();
  await new Promise(done=>server.close(done));
  rmSync(tmp,{recursive:true,force:true});
}
