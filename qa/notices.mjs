// Real controller and two browser profiles. The only publisher is an in-memory
// recorder. Never load a deployment channel or contact a notification service.
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';
import {changeFollows,followList} from '../lib/follows.mjs';
import {launchPhone} from './phone-browser.mjs';

const qaRoot=join(import.meta.dirname,'../.local/tmp');
const root=process.env.TMPDIR?.startsWith(qaRoot+'/')?process.env.TMPDIR:qaRoot;
mkdirSync(root,{recursive:true,mode:0o700});
const tmp=mkdtempSync(join(root,'notices-'));
process.env.TMPDIR=tmp;
const key=()=>randomBytes(32).toString('base64url');
const node='test-worker',department='零售运营部',admin=key();
const endpoint='/api/follows/notifications';
const channels=new Map(['retail','other'].map(id=>[id,randomBytes(32).toString('hex')]));
const errors=[],published=[];
let browser,holdDelivery,now=Date.parse('2027-04-21T10:25:00+08:00'),outcome='accepted';
const noticeTransport={
  binding:id=>channels.get(id)??null,
  async publish(id,kind,signal){
    if(arguments.length!==3||!(signal instanceof AbortSignal)||signal.aborted||!channels.has(id))
      errors.push('Unexpected delivery arguments');
    published.push([id,kind]);
    if(holdDelivery)await holdDelivery.promise;
    return outcome;
  }
};
const options={admin,workers:{[node]:key()},clock:()=>now,file:':memory:',accountingEnv:{},recoveryEnv:{}};
const controller=createPoolServer({...options,noticeTransport});
const demo=createPoolServer({...options,demo:true});
const {pool,fleet,notices,jobInputs}=controller;
const issue=id=>pool.access.issue({id,department,role:'employee',agents:['writer']},master).token;
const owner=issue('retail'),peer=issue('other'),unbound=issue('unbound');
const operator=pool.access.issue({id:'ops',role:'operator'},master).token;
const viewer=pool.access.issue({id:'viewer',role:'viewer'},master).token;
const actor=pool.access.identity('retail');
const secret=['测试任务的完整指令','不应显示在提醒中的结果',...channels.values(),admin,owner,peer,unbound,operator,viewer];
const phoneSize={width:414,height:896},desktop={width:1366,height:960},small={width:320,height:568};

function heartbeat(){
  fleet.heartbeat({id:node,instance:'test',agents:['writer'],slots:2,cpu:12,memory:34,mock:false,tags:[],running:[],
    machine:{ready:true,managed:true,gateway:true,checkedAt:now,fingerprint:'1'.repeat(64),agents:[{id:'writer'}],skills:[]}});
}
function finish(title,result){
  heartbeat();
  const {id}=jobInputs.submit(actor,{title,prompt:secret[0],agent:'writer'},randomUUID());
  changeFollows(pool,actor,{action:'follow',id});
  const {job}=pool.claim(node);
  assert.equal(job?.id,id);
  now+=1000;
  pool.finish({id:node,jobId:id,lease:job.lease,output:secret[1],...result});
}
async function client(touch,instance=controller){
  const base='http://127.0.0.1:'+instance.server.address().port;
  const p=await browser.newPage({viewport:touch?phoneSize:desktop,hasTouch:touch,isMobile:touch,
    serviceWorkers:'block',timezoneId:'Asia/Shanghai'});
  p.setDefaultTimeout(12000);
  const writes=[];
  let intercept=null,offline=false,accept=null,reads=0;
  p.on('pageerror',e=>errors.push(e.message));
  p.on('dialog',async dialog=>{
    if(accept===null||dialog.type()!=='confirm'||!dialog.message().includes('测试'))errors.push('Unexpected confirmation');
    const proceed=accept;
    accept=null;
    await (proceed?dialog.accept():dialog.dismiss());
  });
  await p.route('**/*',async route=>{
    const req=route.request(),method=req.method(),url=new URL(req.url());
    if(url.origin!==base||secret.some(s=>decodeURIComponent(url.href).includes(s))){
      errors.push('Unexpected destination or URL field');return route.abort();
    }
    if(method!=='GET'&&!(method==='POST'&&url.pathname===endpoint)){
      errors.push('Unexpected write');return route.abort();
    }
    if(url.pathname===endpoint){
      if(url.search)errors.push('Unexpected parameters');
      if(method==='POST')writes.push(req.postDataJSON());else reads++;
    }
    if(url.pathname==='/api/approval-notifications')errors.push('Unexpected approval preferences read');
    if(intercept?.method===method&&intercept.path===url.pathname){
      const {invoke}=intercept;intercept=null;
      return invoke(route);
    }
    return offline?route.abort():route.continue();
  });
  const next=(method,invoke,path=endpoint)=>{assert.equal(intercept,null);intercept={method,invoke,path};};
  const click=s=>p.locator(s)[touch?'tap':'click']();
  const wait=s=>p.locator(s).waitFor({state:'visible'});
  const hidden=s=>p.locator(s).waitFor({state:'hidden'});
  const ready=()=>p.waitForFunction(()=>!syncing&&!submitting);
  const login=async token=>{
    await p.fill('#login [name=token]',token);
    await click('#login [type=submit]');await wait('#shell');await ready();
  };
  const switchTo=async token=>{await p.evaluate(()=>signOut());await login(token);};
  const open=async()=>{
    await wait('#fwNotices:enabled');await click('#fwNotices');await wait('#noticesDialog[open]');
  };
  const cleared=async()=>{
    await hidden('#noticesDialog');
    await p.waitForFunction(()=>{
      const last=document.querySelector('#noticeLast');
      return !last||last.hidden&&!last.textContent&&!last.dataset.status;
    });
  };
  const close=async()=>{await click('#noticeClose');await cleared();};
  const selected=async mode=>{
    await wait('#noticeModes');
    await p.waitForFunction(mode=>document.querySelector('#noticeModes input:checked')?.value===mode,mode);
    await wait('#noticeReload:enabled');
    assert.ok(await p.isDisabled('#noticeSave'));
  };
  const choose=async mode=>{
    await click('#noticeModes label:has(input[value="'+mode+'"])');
    await wait('#noticeSave:enabled');
    assert.ok(await p.isDisabled('#noticeTest'));
    assert.ok(await p.isDisabled('#noticeReload'));
  };
  const last=status=>wait('#noticeLast[data-status="'+status+'"]');
  const write=async(selector,status=200)=>{
    const [response]=await Promise.all([p.waitForResponse(r=>r.url()===base+endpoint&&r.request().method()==='POST'),click(selector)]);
    assert.equal(response.status(),status);
  };
  const confirm=value=>{assert.equal(accept,null);accept=value;};
  const visibility=hide=>p.evaluate(hide=>{
    if(hide)Object.defineProperty(document,'hidden',{value:true,configurable:true});
    else delete document.hidden;
    document.dispatchEvent(new Event('visibilitychange'));
  },hide);
  const disconnect=async value=>{
    offline=value;
    await p.evaluate(value=>window.dispatchEvent(new Event(value?'offline':'online')),value);
  };
  const fit=async()=>{
    const issues=await p.evaluate(async()=>{
      const dialog=document.getElementById('noticesDialog');
      await Promise.allSettled(dialog.getAnimations().map(animation=>animation.finished));
      const box=dialog.getBoundingClientRect(),issues=[];
      if(box.left< -1||box.right>innerWidth+1||box.top< -1||box.bottom>innerHeight+1)issues.push(['dialog outside viewport',box.toJSON(),innerWidth,innerHeight]);
      for(const el of [document.documentElement,dialog,...dialog.querySelectorAll('*')]){
        if(!el.clientWidth||!el.clientHeight)continue;
        if(el.scrollWidth>el.clientWidth+2)issues.push([el.id||el.tagName,'overflow',el.scrollWidth,el.clientWidth]);
        if(el.matches('button,label,summary')&&el.getBoundingClientRect().height<43.99)issues.push([el.id||el.tagName,'small target']);
      }
      return issues;
    });
    assert.deepEqual(issues,[],JSON.stringify(p.viewportSize()));
  };
  const capture=async()=>{
    if(!process.argv.includes('--screenshots')||process.argv.includes('--webkit'))return;
    await hidden('#toast');
    if(!touch)await click('#noticeGuide summary');
    await p.evaluate(async()=>{await document.fonts.ready;document.activeElement?.blur();});
    await p.mouse.move(0,0);
    assert.ok(await p.locator('#noticesDialog').evaluate(dialog=>dialog.scrollHeight<=dialog.clientHeight+1));
    const visible=await p.innerText('body');
    assert.ok(secret.every(s=>!visible.includes(s)));
    await p.screenshot({path:join(import.meta.dirname,'../docs/images/notices'+(touch?'-mobile':'')+'.png'),animations:'disabled'});
  };
  await p.goto(base+'/#following');
  if(instance!==demo)await login(owner);
  await wait('#fwNotices:enabled');assert.equal(reads,0);
  return {p,writes,click,wait,hidden,ready,open,close,cleared,switchTo,selected,choose,last,write,confirm,next,
    visibility,disconnect,fit,capture,get reads(){return reads;}};
}

// Hold an authenticated response after the server has finished. This exercises
// late results without assuming how long either browser takes to log in.
async function hold(c,method,selector,whileHeld,path=endpoint){
  const started=Promise.withResolvers(),resume=Promise.withResolvers(),sent=Promise.withResolvers();
  c.next(method,async route=>{
    try{
      const response=await route.fetch({maxRedirects:0});
      assert.equal(response.status(),200);
      started.resolve(route.request());await resume.promise;
      await route.fulfill({response});sent.resolve();
    }catch(e){started.resolve(e);sent.resolve(e);}
  },path);
  let timer;
  try{
    await c.click(selector);
    const timeout=new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Held response timed out')),11000);});
    const request=await Promise.race([started.promise,timeout]);
    if(request instanceof Error)throw request;
    await whileHeld();
    resume.resolve();
    const error=await Promise.race([sent.promise,timeout]);
    if(error)throw error;
    const response=await Promise.race([request.response(),timeout]);
    assert.equal(response?.status(),200);
    await Promise.race([response.finished(),timeout]);
    await c.p.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  }finally{resume.resolve();clearTimeout(timer);}
}

async function unavailable(c){
  const count=c.writes.length;
  await c.open();await c.wait('#noticeSetup');
  assert.equal(await c.p.innerText('#noticeSetup code:first-of-type'),'node --env-file-if-exists=ops/server.env ops/ntfy.mjs --check');
  for(const selector of ['#noticeModes','#noticeSave','#noticeTest','#noticeLast'])await c.hidden(selector);
  await c.fit();await c.close();
  assert.equal(c.writes.length,count);
}

async function quickNotices(c){
  const {p,click,wait,hidden}=c;
  const personal='[data-quick-kind="feature"][data-quick-id="followNotices"]';
  const approval='[data-quick-kind="feature"][data-quick-id="approvalNotices"]';
  const start=c.reads;
  async function find(token){
    const before=c.reads;
    await click('#quickOpen');await wait('#quickDialog[open]');
    await p.fill('#quickQ','手机提醒');
    assert.equal(await p.locator(approval).count(),token===admin?1:0);
    if(token===viewer){
      assert.equal(await p.locator(personal).count(),0);
      await click('#quickClose');
    }else{
      await wait(personal);
      assert.equal(await p.getAttribute('#quickRows > button:first-child','data-quick-id'),'followNotices');
      assert.match(await p.innerText(personal),/关注任务/);
    }
    assert.equal(c.reads,before);
  }
  await p.evaluate(()=>{location.hash='jobs';});await hidden('#fwNotices');
  // The shortcut can open before the personal list finishes loading. A
  // later reply must not reopen a dialog that the employee already closed.
  await find(owner);
  await hold(c,'GET',personal,async()=>{
    await c.selected('off');await c.fit();
    await hidden('#quickDialog');assert.equal(new URL(p.url()).hash,'#following');
    await c.close();
  },'/api/follows');
  await c.cleared();assert.equal(c.reads,start+1);
  await find(owner);
  await hold(c,'GET',personal,async()=>{
    await wait('#noticesDialog[open]');await hidden('#noticeModes');
    await c.disconnect(true);await wait('#warning');await c.cleared();
  });
  await c.cleared();await c.ready();await c.disconnect(false);
  await hidden('#warning');await wait('#fwNotices:enabled');await c.cleared();
  assert.equal(c.reads,start+2);

  for(const token of [operator,admin,viewer]){
    await c.switchTo(token);await find(token);
    if(token===viewer)continue;
    await click(personal);await wait('#noticeSetup');await hidden('#approvalNoticesDialog');
    await c.fit();await c.close();
  }
  assert.equal(c.reads,start+4);
  assert.deepEqual(c.writes,[]);assert.deepEqual(published,[]);
  await c.switchTo(owner);await p.evaluate(()=>{location.hash='following';});await wait('#fwNotices:enabled');
  console.log('PASS 320px personal reminder shortcut, four role scopes, slow list after close and delayed preferences during disconnect');
}

async function exercise(){
  heartbeat();fleet.settings(node,{department});
  finish('运营周报 · 华东门店',{ok:true});
  finish('新开门店 · 到货清单',{uncertain:true});
  const sample=await client(true,demo);
  await sample.p.setViewportSize(small);await unavailable(sample);await sample.p.close();
  const phone=await client(true),desk=await client(false);
  const {p,click,wait,hidden,writes}=phone;
  await p.setViewportSize(small);
  await quickNotices(phone);
  await phone.switchTo(unbound);await unavailable(phone);
  await phone.switchTo(owner);
  await phone.open();await phone.selected('off');await phone.fit();
  await click('#noticeGuide summary');await wait('#noticeGuide[open]');await phone.fit();
  assert.match(await p.innerText('#noticeGuide'),/ntfy/);
  assert.match(await p.innerText('#noticeGuide'),/重新点「手机提醒」/);
  await click('#noticeGuide summary');
  await phone.choose('finished');
  await desk.open();await desk.selected('off');await desk.choose('attention');
  assert.deepEqual(published,[]);assert.deepEqual(writes,[]);
  await phone.write('#noticeSave');await phone.selected('finished');
  await desk.write('#noticeSave',409);await desk.selected('finished');
  assert.equal(desk.writes.length,1);
  assert.equal(desk.writes[0].revision,writes[0].revision);
  assert.equal(notices.read(actor).mode,'finished');
  await notices.tick();assert.deepEqual(published,[]);
  await phone.close();await desk.close();
  console.log('PASS unconfigured and demo guidance, explicit opt-in, cross-profile conflict, no backfill');

  // Leave both dialogs closed. A real state transition should create a generic
  // notification without dispatching, opening a task or marking it read.
  now+=61000;
  finish('客服反馈 · 高频问题',{ok:true});
  const snapshot=followList(pool,actor);
  await notices.tick();await notices.tick();
  assert.deepEqual(published,[['retail','finished']]);
  await p.setViewportSize(phoneSize);
  for(const c of [phone,desk]){
    await c.p.evaluate(()=>refresh(false));await c.ready();
    await c.wait('.fwRow:nth-child(3)');
    await c.open();await c.selected('finished');await c.last('accepted');
    await c.fit();await c.capture();
  }
  assert.equal(snapshot.unread,3);
  assert.deepEqual(followList(pool,actor),snapshot);
  await desk.p.keyboard.press('Escape');await desk.cleared();
  for(const size of [small,{width:360,height:640},{width:667,height:320},{width:768,height:1024},phoneSize]){
    await p.setViewportSize(size);await phone.fit();
  }
  await p.setViewportSize({width:667,height:320});await phone.choose('attention');
  // A request that never arrives has the opposite outcome from a lost reply.
  // In both cases only the server's re-read state should become selected.
  const previous=notices.read(actor),attempts=writes.length;
  phone.next('POST',route=>route.abort());
  await click('#noticeSave');await phone.selected('finished');
  assert.equal(writes.length,attempts+1);assert.deepEqual(notices.read(actor),previous);
  await phone.choose('attention');
  const before=writes.length,readCount=phone.reads;
  phone.next('POST',async route=>{
    const r=await route.fetch({maxRedirects:0});
    assert.equal(r.status(),200);assert.equal((await r.json()).mode,'attention');
    await route.abort();
  });
  await click('#noticeSave');await phone.selected('attention');
  assert.equal(writes.length,before+1);assert.equal(phone.reads,readCount+1);
  await phone.close();
  now+=61000;
  finish('门店巡检 · 正常项',{ok:true});
  await notices.tick();assert.equal(published.length,1);
  outcome='rejected';
  finish('库存盘点 · 缺附件',{ok:true,output:secret[1]+'\n[仅返回文本，附件未传输]'});
  await notices.tick();await notices.tick();
  assert.deepEqual(published.at(-1),['retail','attention']);assert.equal(published.length,2);
  await p.setViewportSize(small);await phone.open();await phone.selected('attention');await phone.last('rejected');
  assert.match(await p.innerText('#noticeModes'),/结果需核对/);
  assert.match(await p.innerText('#noticeLast'),/异常提醒/);
  assert.doesNotMatch(await p.innerText('#noticesDialog'),/附件未传输|库存盘点|不应显示/);
  await phone.fit();
  console.log('PASS finished and attention rules including omitted attachments, only a generic delivery, unread preserved, lost settings response, short landscape');

  // An explicit test, even in off mode, is separate from the user's rule.
  await phone.choose('off');await phone.write('#noticeSave');await phone.selected('off');
  const testsBefore=writes.length;
  phone.confirm(false);await click('#noticeTest');assert.equal(writes.length,testsBefore);
  outcome='accepted';
  holdDelivery=Promise.withResolvers();
  phone.confirm(true);await phone.write('#noticeTest');
  const sending=notices.tick();
  try{
    await phone.last('queued');await click('#noticeReload');await phone.last('sending');
    assert.ok(await p.isDisabled('#noticeTest'));
    assert.equal(published.length,3);
  }finally{
    holdDelivery.resolve();holdDelivery=null;
    await sending;
  }
  await phone.last('accepted');
  assert.ok(await p.isDisabled('#noticeTest'));
  assert.equal(writes.length,testsBefore+1);assert.equal(notices.read(actor).mode,'off');
  assert.deepEqual(published.at(-1),['retail','test']);
  await desk.open();await desk.selected('off');await desk.last('accepted');
  assert.ok(await desk.p.isDisabled('#noticeTest'));
  await desk.close();
  now+=61000;await click('#noticeReload');await wait('#noticeTest:enabled');
  const testsSent=published.length;
  outcome='unknown';
  phone.next('POST',async route=>{
    const r=await route.fetch({maxRedirects:0});
    assert.equal(r.status(),200);
    await notices.tick();
    await route.abort();
  });
  phone.confirm(true);await click('#noticeTest');await phone.last('unknown');
  await notices.tick();await notices.tick();
  assert.equal(writes.length,testsBefore+2);assert.equal(published.length,testsSent+1);
  assert.deepEqual(published.at(-1),['retail','test']);
  assert.ok(await p.isDisabled('#noticeTest'));
  assert.equal(notices.read(actor).mode,'off');
  console.log('PASS cancelled confirmation, explicit test while off, two-device cooldown, unknown outcome after dropped reply without replay');

  const count=writes.length;
  phone.next('GET',async route=>{
    const response=await route.fetch({maxRedirects:0}),json=await response.json();
    await route.fulfill({response,json:{...json,revision:'bad',extra:secret[1]}});
  });
  await click('#noticeReload');await hidden('#noticeModes');
  assert.ok(await p.isDisabled('#noticeTest'));assert.ok(await p.isDisabled('#noticeSave'));
  assert.ok(!(await p.textContent('#noticesDialog')).includes(secret[1]));
  await click('#noticeReload');await phone.selected('off');await phone.last('unknown');
  await phone.visibility(true);await phone.cleared();await hidden('.fwRow');
  await phone.ready();await phone.visibility(false);await wait('.fwRow:first-child');
  await phone.open();await phone.selected('off');
  await hold(phone,'GET','#noticeReload',async()=>{
    await phone.disconnect(true);await wait('#warning');await phone.cleared();
  });
  await phone.cleared();await phone.ready();await phone.disconnect(false);
  await hidden('#warning');await wait('.fwRow:first-child');
  await phone.open();await phone.selected('off');
  await p.evaluate(()=>{location.hash='jobs';});await hidden('#fwNotices');await phone.cleared();
  await click('#followingLink');await phone.open();await phone.selected('off');
  assert.equal(writes.length,count);
  console.log('PASS malformed settings suppressed, background and navigation clearing, delayed reload during disconnect');

  // A late response from one account cannot replace another account's open
  // dialog, even when the two pages show the very same mode.
  await hold(phone,'GET','#noticeReload',async()=>{
    await phone.switchTo(peer);await phone.cleared();await phone.open();await phone.selected('off');
  });
  await phone.selected('off');assert.equal(await p.getAttribute('#noticeLast','data-status'),null);
  await phone.choose('attention');
  await hold(phone,'POST','#noticeSave',async()=>{
    await phone.switchTo(owner);await phone.cleared();await phone.open();await phone.selected('off');
  });
  await phone.selected('off');await phone.last('unknown');
  assert.equal(notices.read(pool.access.identity('other')).mode,'attention');
  assert.equal(notices.read(actor).mode,'off');
  assert.equal(writes.length,count+1);assert.equal(published.length,4);
  assert.deepEqual(writes.map(item=>item.mode??item.action),
    ['finished','attention','attention','off','test','test','attention']);
  assert.deepEqual(desk.writes.map(item=>item.mode),['attention']);
  const readTotal=phone.reads;
  await phone.switchTo(viewer);await phone.cleared();await hidden('#fwNotices');
  assert.equal(phone.reads,readTotal);
  for(const c of [phone,desk]){
    const storage=await c.p.evaluate(()=>JSON.stringify([localStorage,sessionStorage,location.href,history.state]));
    for(const body of c.writes){
      assert.ok(!storage.includes(body.revision));
      assert.match(body.revision,/^[a-f0-9]{64}$/);
      assert.deepEqual(Object.keys(body).sort(),body.action==='test'?['action','revision']:['action','mode','revision']);
    }
    assert.ok([...channels.values()].every(value=>!storage.includes(value)));
  }
  assert.deepEqual(errors,[]);
  console.log('PASS late GET and POST after account change, independent preferences, viewer isolation, no channel in storage');
}

try{
  for(const {server} of [controller,demo]){
    server.listen(0,'127.0.0.1');await once(server,'listening');
  }
  browser=await launchPhone(tmp);
  await exercise();
}finally{
  await browser?.close();
  for(const {server} of [controller,demo]){
    server.closeAllConnections();
    await new Promise(resolve=>server.close(resolve));
  }
  rmSync(tmp,{recursive:true,force:true});
}
