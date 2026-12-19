// Browser exercises a real loopback controller. Enrollment, heartbeats, credentials,
// clocks and the screenshots are isolated synthetic fixtures.
import {launchPhone} from './phone-browser.mjs';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';

const root=join(import.meta.dirname,'../.local/tmp');
mkdirSync(root,{recursive:true,mode:0o700});
const tmp=mkdtempSync(join(root,'history-enroll-'));
process.env.TMPDIR=tmp;
const key=()=>randomBytes(32).toString('base64url');
const admin=key(),workers={};
let now=Date.parse('2027-04-12T01:20:00Z');
const {server,pool}=createPoolServer({admin,workers,file:':memory:',clock:()=>now,recoveryEnv:{},accountingEnv:{}});
const desktop={width:1360,height:960},phone={width:390,height:844},narrow={width:320,height:650};
const gate=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};};
let browser,delayed;
try{
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  const call=async(path,body,auth=admin)=>{
    const r=await fetch(base+'/api/'+path,{redirect:'error',method:body?'POST':'GET',
      headers:{authorization:'Bearer '+auth,'content-type':'application/json'},body:JSON.stringify(body)});
    assert.ok(r.ok,'Unexpected HTTP '+r.status+' for '+path);
    return r.json();
  };
  const credentials=['operator','viewer','employee'].map(role=>pool.access.issue({role,id:role+'-sample',
    ...(role==='employee'?{department:'产品',agents:['writer']}: {})},master).token);
  const staff=pool.access.issue({role:'admin',id:'ops-shanghai'},master).token;
  const forbidden=[admin,staff,...credentials];
  const expected={agents:['main','writer','research'],tags:['web','report'],slots:4};
  const issue=async(ids,settings=false)=>{
    const params={ids};
    if(settings){
      params.expected=expected;
      const {revision,items}=await call('invitations/preview',params);
      Object.assign(params,{confirm:true,revision,replace:items.some(x=>x.state==='active')});
    }
    const result=await call('invitations',params,staff);
    for(const item of result.invitations)forbidden.push(item.code,item.inviteId);
    return result;
  };
  let drop=false,hold=false,reads=0;
  const errors=[];
  browser=await launchPhone(tmp);
  const p=await browser.newPage({viewport:phone,isMobile:true,hasTouch:true,timezoneId:'Asia/Shanghai'});
  p.setDefaultTimeout(8500);
  p.on('pageerror',e=>errors.push(e.name));
  await p.route('**/*',async route=>{
    const url=route.request().url();
    if(!url.startsWith(base+'/'))return route.abort();
    if(!url.startsWith(base+'/api/invitations/batches'))return route.continue();
    ++reads;
    if(drop){drop=false;return route.abort();}
    if(hold){
      hold=false;
      const request=delayed;
      const response=await route.fetch();
      request.enter.resolve();
      await request.release.promise;
      await route.fulfill({response});
      request.done.resolve();
      return;
    }
    return route.continue();
  });
  const click=s=>p.locator(s).first().click(),count=s=>p.locator(s).count();
  const wait=s=>p.waitForSelector(s,{state:'visible'}),absent=s=>p.waitForSelector(s,{state:'detached'});
  const text=s=>p.locator(s).first().innerText();
  const login=async token=>{
    await p.fill('#login [name=token]',token);
    await click('#login [type=submit]');
    await wait('#shell');
  };
  const history=async()=>{
    await click('.welcome [data-action=firstConnect],#addDevice:visible');
    await click('#obHistory');
    await wait('#ehSearch');
    assert.equal(await p.isVisible('#enroll'),false);
  };
  const back=async()=>{await click('#ehList');await wait('#ehSearch');};
  const detail=async()=>{await click('[data-batch="0"]');await wait('#ehFilters');};
  const query=async term=>{
    await p.fill('#ehSearch input',term);
    await click('#ehSearch button[type=submit],#ehSearch button:not([type])');
    await wait('#ehSearch');
  };
  const fits=async context=>{
    const bad=await p.evaluate(()=>[document.documentElement,...document.querySelectorAll(
      '#enrollmentHistory,#enrollmentHistory :is(div,form,article,small,button,details,summary,p,strong)')]
      .filter(e=>e.clientWidth&&e.scrollWidth>e.clientWidth+2).map(e=>e.id||e.className||e.tagName));
    assert.deepEqual([...new Set(bad)],[],context+' horizontal layout');
  };
  const clean=async()=>{
    const html=await p.locator('#enrollmentHistory').innerHTML();
    assert.ok(forbidden.every(s=>!html.includes(s)),'Credential or internal reference in batch dialog');
  };
  await p.goto(base);
  await login(admin);
  await history();
  assert.match(await text('.ehEmpty'),/还没有接入批次/);
  await click('#ehEnroll');await wait('#enrollForm');
  await click('#enroll [data-action=close]');
  await absent('#enrollmentHistory');

  // Keep older generations of the same ID for filtered paging and an exact-ID search.
  for(let i=0;i<21;i++)await issue(['lab-01']);
  await issue(['lab-010','z'.repeat(64)]);
  const ids=Array.from({length:8},(_,i)=>'mini-0'+(i+1));
  const {invitations}=await issue(ids,true);
  const tokens=new Map();
  async function enroll(i){
    const {id,code}=invitations[i];
    const {token}=await call('enroll',{id,code});
    tokens.set(i,token);forbidden.push(token);
  }
  async function beat(i,change={}){
    const id=ids[i],config={...expected,...change};
    await call('worker/heartbeat',{id,instance:'fixture-'+i,mock:false,...config,cpu:15,memory:45,running:[],
      machine:{fingerprint:(i+1).toString(16).repeat(64),hostname:id,chip:'Apple M4',ready:true,gateway:true,
        checkedAt:now,agents:config.agents.map(id=>({id,skills:[]})),skills:[]}},tokens.get(i));
  }
  for(const i of [0,1,2,3,4,5])await enroll(i);
  await beat(4);
  now+=75_000;
  for(const i of [0,2,3])await beat(i);
  await beat(1,{agents:['main','writer'],tags:['web'],slots:2});
  await call('nodes/mini-08/revoke',{invitationOnly:true,inviteId:invitations[7].inviteId,expiresAt:invitations[7].expiresAt});
  await p.reload();
  await wait('#shell');
  await history();
  assert.equal(await count('.ehRows .ehLink'),20);
  assert.match(await text('.ehHint'),/23 批/);
  assert.ok(await p.isDisabled('#ehPrev'));
  await fits('batch list');
  await click('#ehNext');await wait('#ehSearch');
  assert.equal(await count('.ehLink'),3);
  assert.ok(await p.isDisabled('#ehNext'));
  await detail();
  assert.match(await text('#ehBody'),/未附设备配置/);
  await wait('[data-state=inactive]');
  await back();
  assert.equal(await count('.ehLink'),3);
  await click('#ehPrev');await wait('#ehSearch');
  await query('LAB-01');
  assert.match(await text('.ehHint'),/21 批/);
  await click('#ehNext');await wait('#ehSearch');
  assert.equal(await count('.ehLink'),1);
  assert.equal(await p.inputValue('#ehSearch input'),'LAB-01');
  await query('not-registered');
  assert.match(await text('.ehEmpty'),/没有包含此设备/);
  await click('#ehClear');await wait('#ehSearch');
  assert.equal(await count('.ehLink'),20);
  await p.setViewportSize(narrow);
  await query('z'.repeat(64));await detail();
  await fits('long ID');
  await back();await fits('compact list');
  await click('#ehClear');await wait('#ehSearch');
  await p.setViewportSize(phone);
  await detail();await clean();
  assert.equal(await count('.ehCard'),8);
  for(const [state,n] of Object.entries({ready:3,review:1,offline:1,claimed:1,waiting:1,inactive:1})){
    assert.equal(await count('.ehCard[data-state='+state+']'),n,state);
  }
  assert.match(await text('[data-state=review]'),/未上报智能体 · research/);
  assert.match(await text('[data-state=review]'),/缺少标签 · report/);
  assert.match(await text('[data-state=review]'),/本机并发 2，预期 4/);
  await fits('phone mixed progress');
  if(process.argv.includes('--screenshots')){
    await p.evaluate(()=>{document.activeElement.blur();document.querySelector('#ehBody').scrollTop=0;});
    await p.mouse.move(1,1);await p.waitForTimeout(450);
    await p.screenshot({path:join(import.meta.dirname,'../docs/images/enroll-history-mobile.png')});
  }
  console.log('PASS enrollment history across reloads, 23 batches, exact-ID search and filtered pagination, mobile progress');
  await click('#ehExpected summary');
  assert.match(await text('#ehExpected'),/main、writer、research/);
  await p.setViewportSize(narrow);await fits('narrow expanded settings');
  await p.fill('#ehFilters input','NI-02');
  await p.selectOption('#ehFilters select','review');
  assert.equal(await count('.ehCard'),1);
  await beat(1);
  await click('#ehRefresh');await wait('#ehFilters');
  assert.equal(await p.inputValue('#ehFilters input'),'NI-02');
  assert.equal(await p.inputValue('#ehFilters select'),'review');
  assert.equal(await count('.ehCard'),0);
  assert.match(await text('.ehHero'),/4 \/ 8 台/);
  await p.selectOption('#ehFilters select','ready');
  assert.equal(await count('.ehCard'),1);
  await p.setViewportSize(desktop);await fits('desktop');
  now+=31*60_000;
  drop=true;
  await click('#ehRefresh');await wait('#ehRetry');
  assert.match(await text('#ehBody'),/网络中断/);
  await click('#ehRetry');await wait('#ehFilters');
  await p.fill('#ehFilters input','');
  await p.selectOption('#ehFilters select','expired');
  assert.match(await text('.ehCard'),/mini-07/);
  await beat(1);
  await click('#ehRefresh');await wait('#ehFilters');
  await p.selectOption('#ehFilters select','ready');await clean();
  await click('.ehCard a');
  await absent('#enrollmentHistory');
  await p.waitForFunction(()=>location.hash==='#nodes/mini-02');
  await p.evaluate(()=>{location.hash='#nodes';});await wait('#addDevice');
  await history();await fits('desktop history');
  console.log('PASS expected settings and drift, status filters, refresh preserves search, expiry, network retry, device navigation');

  async function holdDetail(){
    delayed={enter:gate(),release:gate(),done:gate()};
    hold=true;
    await click('[data-batch="0"]');
    await delayed.enter.promise;
  }
  async function releaseDetail(){
    delayed.release.resolve();
    await delayed.done.promise;
    await p.waitForTimeout(120);
  }
  await holdDetail();
  await click('#ehClose');await absent('#enrollmentHistory');
  await history();
  await releaseDetail();
  assert.ok(await p.isVisible('#ehSearch'));
  assert.equal(await count('#ehFilters'),0);
  await holdDetail();
  await p.evaluate(()=>signOut());
  await absent('#enrollmentHistory');
  await login(credentials[0]);
  await releaseDetail();
  const checkpoint=reads;
  for(const [i,token] of credentials.entries()){
    if(i){await click('#logout');await login(token);}
    assert.equal(await p.isVisible('#addDevice'),false);
    await p.evaluate(()=>{openEnrollmentHistory();document.querySelector('#addDevice').click();});
    assert.equal(await count('#enrollmentHistory'),0);
    assert.equal(await p.isVisible('#enroll'),false);
  }
  assert.equal(reads,checkpoint);
  assert.deepEqual(errors,[]);
  console.log('PASS delayed history after reopening and signing out, operator, viewer and employee isolation');
}finally{
  delayed?.release.resolve();
  await browser?.close();
  server.closeAllConnections();
  await new Promise(resolve=>server.close(resolve));
  rmSync(tmp,{recursive:true,force:true});
}
