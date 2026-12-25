// The only network used here is a temporary controller on loopback. The
// controller clock advances independently of the browser's wall clock.
import {launchPhone,controllerOffline} from './phone-browser.mjs';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';
import {releaseVersion} from '../lib/protocol.mjs';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import assert from 'node:assert/strict';

const root=join(import.meta.dirname,'../.local/tmp');
mkdirSync(root,{recursive:true,mode:0o700});
const tmp=mkdtempSync(join(root,'outages-'));
process.env.TMPDIR=tmp;
const key=()=>randomBytes(32).toString('base64url');
const desktop={width:1440,height:1020},phone={width:402,height:874};
const node=i=>i===29?'north-'.padEnd(64,'n'):'mini-'+String(i).padStart(2,'0');
const workers=Object.fromEntries(Array.from({length:29},(_,i)=>[node(i+1),key()]));
const admin=key(),minute=60000;
let now=Date.parse('2027-04-22T09:00:00+08:00'),browser;
const {server,pool,fleet,outageNotices}=createPoolServer({
  admin,workers,clock:()=>now,file:':memory:',recoveryEnv:{},accountingEnv:{}});
const account=(id,role,options={})=>pool.access.issue({id,role,...options},master).token;
const operator=account('shift','operator'),viewer=account('viewer','viewer');
const employee=account('writer','employee',{department:'内容部',agents:['writer']});
const protectedValues=[admin,operator,viewer,employee,...Object.values(workers),'hidden-host','internal-worker'];
const beat=(i,ready=true)=>pool.transaction(()=>fleet.heartbeat({
  id:node(i),instance:'internal-worker',agents:['writer'],workerVersion:releaseVersion,
  slots:3,memory:40,cpu:21,tags:[],running:[],mock:false,
  machine:{fingerprint:i.toString(16).padStart(64,'b'),hostname:'hidden-host',managed:true,
    gateway:ready,ready,checkedAt:now,agents:[{id:'writer',skills:[]}],skills:[]}
}));
function setup(){
  for(const i of [1,3,5,6])beat(i);
  pool.sql('UPDATE nodes SET paused=1 WHERE id=?').run(node(6));
  now+=4*minute;outageNotices.sweep();
  now+=minute;beat(3);beat(1);
  now+=minute;beat(4);
  now+=minute;beat(2);
  now+=3*minute;outageNotices.sweep();
  now+=minute;beat(5);
  now+=minute;beat(4);beat(7);
  now+=5000;beat(3,false);
  for(const [i,name] of ['上海编辑室','杭州内容中心','深圳数字工坊','苏州研发中心','北京运营部'].entries()){
    fleet.settings(node(i+1),{name,department:i<2?'内容部':'产品部',group:i<2?'华东':'通用池'});
  }
}
const screen='#connections/?state=outages';
const row=i=>'.ouRow[data-id="'+node(i)+'"]';
const filter=state=>'#ouSummary button[data-state="'+state+'"]';

async function exercise(origin){
  const p=await browser.newPage({viewport:phone,hasTouch:true,isMobile:true,
    timezoneId:'Asia/Shanghai',serviceWorkers:'block'});
  p.setDefaultTimeout(8000);
  const errors=[];
  let transform,allowReview=false;
  const reviewWrites=[];
  p.on('pageerror',e=>errors.push(e.message));
  await p.route('**/*',async route=>{
    const req=route.request();
    const write=allowReview&&req.method()==='POST'&&req.url()===origin+'/api/nodes/mini-03/outages/review';
    if(write)reviewWrites.push(req.postDataJSON());
    if(!req.url().startsWith(origin+'/')||(!write&&req.method()!=='GET')||protectedValues.some(v=>req.url().includes(v))){
      errors.push('unexpected request');return route.abort();
    }
    if(transform&&req.url()===origin+'/api/state'){
      const reply=await route.fetch({maxRedirects:0});
      const data=await reply.json();
      transform(data);
      return route.fulfill({response:reply,json:data});
    }
    return route.continue();
  });
  const wait=s=>p.locator(s).first().waitFor({state:'visible'});
  const hidden=s=>p.locator(s).first().waitFor({state:'hidden'});
  const tap=s=>p.locator(s).first().tap();
  const text=s=>p.locator(s).first().innerText();
  const settle=()=>p.waitForFunction(()=>!syncing&&!submitting);
  const login=async token=>{
    await wait('#login');await p.fill('#login [name=token]',token);await tap('#login [type=submit]');
    await wait('#shell');await settle();
  };
  const sync=async()=>{await settle();await p.evaluate(()=>refresh(false));await settle();};
  const fit=async label=>{
    const bad=await p.evaluate(()=>[document.documentElement,...document.querySelectorAll(
      '#workspace,#ouPage,#ouPage :is(label,article,div,p,section,button,a,small,span,b,strong,summary,details,input)')]
      .filter(e=>e.clientWidth&&(e.scrollWidth>e.clientWidth+2||
        (e.matches('#ouPage :is(a,button,summary,input)')&&e.getBoundingClientRect().height<43.99)))
      .map(e=>[e.id||e.className||e.tagName,e.scrollWidth,e.clientWidth,e.offsetHeight]));
    assert.deepEqual(bad,[],label+' layout');
  };
  const totals=async expected=>{
    const counters=await p.locator('#ouSummary strong').allTextContents();
    assert.deepEqual(counters,expected.map(String));
  };
  const ids=()=>p.locator('.ouRow').evaluateAll(rows=>rows.map(r=>r.dataset.id));
  const shot=async file=>{
    if(process.argv.includes('--screenshots')&&!process.argv.includes('--webkit')){
      await p.evaluate(()=>{document.activeElement.blur();window.scrollTo(0,0);});
      await p.screenshot({animations:'disabled',path:join(import.meta.dirname,'../docs/images/'+file+'.png')});
    }
  };
  await p.goto(origin+'/#connections');await login(admin);
  await tap('#cnOutages');await wait(row(1));await settle();
  assert.equal(new URL(p.url()).hash,screen);
  await totals([5,2,3,2]);
  assert.deepEqual(await ids(),[1,2,3,4,5].map(node));
  assert.match(await text(row(1)),/中断 2 次/);
  assert.match(await text(row(1)),/已无心跳 7 分钟/);
  assert.match(await text(row(3)),/心跳已恢复/);
  assert.match(await text(row(3)),/未就绪/);
  assert.match(await text(row(4)),/可接 3 单/);
  const html=await p.innerHTML('#ouPage');
  assert.ok(protectedValues.every(v=>!html.includes(v)));
  await fit('phone');await shot('outages-mobile');
  await p.setViewportSize(desktop);await fit('desktop');await shot('outages');
  await tap('#ouGuide summary');await wait('#ouGuide[open]');
  await p.setViewportSize({width:320,height:658});await fit('guide');
  await tap('#ouGuide summary');
  await tap(filter('repeated'));assert.deepEqual(await ids(),[1,3].map(node));
  await tap(filter('active'));assert.deepEqual(await ids(),[1,2].map(node));
  await p.fill('#ouQ','华东');await totals([2,2,0,1]);
  await p.fill('#ouQ','内容部');await totals([2,2,0,1]);
  await p.fill('#ouQ','杭州');await totals([1,1,0,0]);
  await tap(row(2)+' a[href="#connections/mini-02"]');await wait('.cnRow');
  assert.equal(await p.locator('.cnRow').count(),1);
  await p.goBack();await wait(row(2));
  assert.equal(await p.inputValue('#ouQ'),'杭州');
  assert.equal(await p.getAttribute(filter('active'),'aria-pressed'),'true');
  assert.doesNotMatch(await p.evaluate(()=>decodeURIComponent(location.hash)+JSON.stringify(history.state)),/杭州/);
  await tap('#ouReset');await totals([5,2,3,2]);
  await tap(row(1)+' [data-action=outageHistory]');await wait('#ohHistory li');
  assert.equal(await p.locator('#ohHistory li').count(),2);
  await p.keyboard.press('Escape');await hidden('#editor');
  await tap(row(2)+' [data-action=impact]');await wait('#impactDevice');
  assert.match(await text('#impactDevice'),/mini-02/);
  await p.keyboard.press('Escape');await hidden('#editor');
  await tap(row(3)+' a[href="#nodes/mini-03"]');await wait('.ohEntry');
  await p.goBack();await wait(row(3));await settle();
  console.log('PASS outage list, distinct restored and ready states, history and task links, filtered Back, no writes');
  const review=row(3)+' [data-ou-review]';
  assert.equal(await p.locator(row(1)+' [data-ou-review]').count(),0);
  const go=async hash=>{await p.evaluate(h=>location.hash=h,hash);await settle();};
  await go('#overview');await wait('#outageRepeatOverview');
  assert.match(await text('.duty'),/自动移出/);await tap('#outageRepeatOverview');
  await wait(review);assert.equal(await p.getAttribute(filter('repeated'),'aria-pressed'),'true');
  await tap(review);await wait('#editor[open]');await p.keyboard.press('Escape');await hidden('#editor');
  assert.equal(reviewWrites.length,0);
  allowReview=true;
  await tap(review);await tap('#save');await hidden('#editor');await settle();
  await wait(review+':has-text("撤回确认")');await totals([5,2,3,2]);
  assert.equal(reviewWrites.length,1);
  await go('#overview');await wait('#outageOverview');await hidden('#outageRepeatOverview');
  assert.match(await text('.duty'),/持续离线/);
  await tap('#outageOverview');await wait(review);
  await tap(review);await tap('#save');await hidden('#editor');await settle();
  await wait(review+':has-text("标为已核对")');
  await go('#overview');await wait('#outageRepeatOverview');
  await tap('#outageOverview');await wait(review);
  allowReview=false;
  assert.deepEqual(reviewWrites.map(x=>x.acknowledged),[true,false]);
  console.log('PASS review and undo from overview on touch, active outages remain visible');
  await tap(filter('recovered'));assert.deepEqual(await ids(),[3,4,5].map(node));
  now+=30000;beat(1);outageNotices.sweep();await sync();
  await totals([5,1,4,2]);assert.deepEqual(await ids(),[1,3,4,5].map(node));
  assert.match(await text(row(4)+' .ouCurrent'),/离线/);
  await controllerOffline(p,true);await hidden('#ouLive');await wait('#ouStale');
  assert.deepEqual(await ids(),[]);
  await controllerOffline(p,false);await wait(row(1));
  for(const invalid of [
    d=>delete d.workerOutages,d=>delete d.registeredNodes,d=>d.workerOutages.push(d.workerOutages[0]),
    d=>d.workerOutages[0].occurrences=0,d=>d.workerOutages[0].id='<img>',
    d=>d.workerOutages[0].detectedAt=d.now+1
  ]){
    transform=invalid;await sync();await wait('#ouRows .empty');
    await totals(['—','—','—','—']);assert.deepEqual(await ids(),[]);
  }
  transform=null;await sync();await tap('#ouReset');await totals([5,1,4,2]);
  console.log('PASS outage recovery after poll, stale state hidden, legacy and malformed snapshots do not report zero');
  for(let i=9;i<=29;i++)beat(i);
  fleet.settings(node(29),{name:'组'.repeat(64),department:'a'.repeat(64),group:'b'.repeat(64)});
  now+=2*minute;outageNotices.sweep();await sync();
  assert.equal((await ids()).length,20);
  await tap('#ouNext');await wait(row(29));
  const widths=[320,360,380,381,390,430,540,620,621,667,740,741,768,820,825,826,920,980,1080,1081,1280,1440];
  for(const width of widths){
    await p.setViewportSize({width,height:width===667?375:820});await fit(String(width));
  }
  await p.setViewportSize(phone);
  await tap(row(29)+' a[href^="#nodes/"]');await wait('.ohEntry');await p.goBack();
  await wait(row(29));assert.match(await text('#ouNumber'),/第 2 /);
  await tap('#ouPrev');await hidden(row(29));
  await p.fill('#ouQ','north-');assert.deepEqual(await ids(),[node(29)]);
  await tap('#logout');await hidden('#ouPage');
  await p.goto(origin+'/'+screen);await login(operator);await wait(row(1));
  assert.equal(await p.inputValue('#ouQ'),'');
  await wait('[data-action=outageNotices]');
  for(const token of [viewer,employee]){
    await tap('#logout');await hidden('#ouPage');
    await p.goto(origin+'/'+screen);await login(token);
    assert.equal(await p.locator('#ouPage,#cnOutages,#outageOverview').count(),0);
  }
  assert.deepEqual(errors,[]);
  console.log('PASS 22 outage list widths, long device ID, paging, operator access and logout isolation');
  await p.close();
}

try{
  setup();
  server.listen(0,'127.0.0.1');await once(server,'listening');
  browser=await launchPhone(tmp);
  await exercise('http://127.0.0.1:'+server.address().port);
}finally{
  await browser?.close();
  server.closeAllConnections();
  await new Promise(resolve=>server.close(resolve));
  rmSync(tmp,{recursive:true,force:true});
}
