// Real controller, external app HTTP requests and browser profiles. All users,
// machines and notifications are test fixtures. Never connect to a live channel.
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';
import {launchPhone} from './phone-browser.mjs';

const root=join(import.meta.dirname,'../.local/tmp');
mkdirSync(root,{recursive:true,mode:0o700});
const tmp=mkdtempSync(join(root,'approval-notices-'));
process.env.TMPDIR=tmp;
const key=()=>randomBytes(32).toString('base64url');
const channels=new Map(['duty','manager'].map(id=>[id,randomBytes(32).toString('hex')]));
const errors=[],published=[];
let browser,now=Date.parse('2027-04-22T09:23:00+08:00'),outcome='accepted';
const noticeTransport={
  binding:id=>channels.get(id)??null,
  async publish(id,kind,signal){
    if(arguments.length!==3||!(signal instanceof AbortSignal)||signal.aborted||!channels.has(id))
      errors.push('Unexpected delivery arguments');
    published.push([id,kind]);
    return outcome;
  }
};
const node='mini-01',appId='sales',prompt='测试审批正文仅在请求详情中显示';
const options={admin:key(),workers:{[node]:key()},clock:()=>now,file:':memory:',accountingEnv:{},recoveryEnv:{}};
const controller=createPoolServer({...options,noticeTransport});
const demo=createPoolServer({...options,demo:true});
const {pool,fleet,apps,approvalNotices}=controller;
const issue=(id,role='admin')=>pool.access.issue({id,role},master).token;
const owner=issue('duty'),peer=issue('manager'),unbound=issue('unbound'),operator=issue('shift','operator');
const actor=pool.access.identity('duty'),staff=pool.access.identity('shift');
const secret=[...channels.values(),options.admin,...Object.values(options.workers),owner,peer,operator,unbound,prompt];
const endpoint='/api/approval-notifications';
const entry='#content [data-action=approvalNotices]',quick='[data-quick-kind="feature"][data-quick-id="approvalNotices"]';
const dialog='#approvalNoticesDialog';
const phoneSize={width:414,height:896},desktop={width:1366,height:960},small={width:320,height:568};
const origin=({server})=>'http://127.0.0.1:'+server.address().port;
const advance=()=>{now+=61000;heartbeat();};
function heartbeat(){
  const response=fleet.heartbeat({id:node,instance:'mini',agents:['writer'],slots:2,cpu:12,memory:34,mock:false,tags:[],running:[],
    machine:{ready:true,managed:true,gateway:true,checkedAt:now,fingerprint:'1'.repeat(64),agents:[{id:'writer'}],skills:[]}});
  assert.ok(!response.command);
}
function operation(){
  const {ids,status}=fleet.submit({nodes:[node],kind:'backup',args:{}},staff);
  assert.equal(status,'pending');
  return ids[0];
}
function pending(job,command){
  assert.equal(pool.get(job).status,'pending');
  assert.equal(pool.sql('SELECT status FROM operations WHERE id=?').get(command).status,'pending');
  assert.equal(pool.sql('SELECT count(*) n FROM app_decisions WHERE job=?').get(job).n,0);
  assert.equal(pool.sql('SELECT count(*) n FROM operation_decisions WHERE operation=?').get(command).n,0);
}
function reject(job,command){
  pending(job,command);
  apps.decide(appId,job,'reject',master.id,{decisionId:randomUUID()});
  fleet.decide(command,'reject',master);
}
async function expectDelivery(...kinds){
  await approvalNotices.tick();
  await approvalNotices.tick();
  assert.deepEqual(published,kinds.map(kind=>['duty','approval'+kind]));
}

async function client(touch,instance=controller){
  const base=origin(instance);
  const p=await browser.newPage({viewport:touch?phoneSize:desktop,hasTouch:touch,isMobile:touch,
    serviceWorkers:'block',timezoneId:'Asia/Shanghai'});
  p.setDefaultTimeout(12000);
  const writes=[];
  let intercept=null,offline=false,accept=null,reads=0;
  p.on('pageerror',e=>errors.push(e.message));
  p.on('dialog',async d=>{
    if(accept===null||d.type()!=='confirm'||!d.message().includes('测试'))errors.push('Unexpected confirmation');
    const proceed=accept;
    accept=null;
    await (proceed?d.accept():d.dismiss());
  });
  await p.route('**/*',async route=>{
    const req=route.request(),method=req.method(),url=new URL(req.url());
    if(url.origin!==base||secret.some(s=>decodeURIComponent(url.href).includes(s))){
      errors.push('Unexpected destination or URL field');return route.abort();
    }
    // The operations history is a read-only POST. Neither profile should ever
    // send a job, an operation or an approval decision from this dialog.
    if(method!=='GET'&&!(method==='POST'&&[endpoint,'/api/commands/history'].includes(url.pathname))){
      errors.push('Unexpected write '+url.pathname);return route.abort();
    }
    if(url.pathname===endpoint){
      if(url.search)errors.push('Unexpected parameters');
      if(method==='POST')writes.push(req.postDataJSON());else reads++;
      if(intercept?.method===method){
        const {invoke}=intercept;intercept=null;
        return invoke(route);
      }
    }
    return offline?route.abort():route.continue();
  });
  const next=(method,invoke)=>{assert.equal(intercept,null);intercept={method,invoke};};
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
    await click(entry+':enabled');await wait(dialog+'[open]');
  };
  const search=async()=>{
    await click('#quickOpen');await wait('#quickDialog[open]');await p.fill('#quickQ','审批提醒');
  };
  const cleared=async()=>{
    await hidden(dialog);
    await p.waitForFunction(()=>{
      const last=document.querySelector('#anLast');
      return !document.querySelector('#anModes input:checked')&&(!last||!last.textContent&&!last.dataset.status);
    });
  };
  const close=async()=>{await click('#anClose');await cleared();};
  const selected=async(apps,operations)=>{
    await wait('#anModes');
    await p.waitForFunction(([apps,operations])=>{
      const get=id=>document.getElementById(id);
      return get('anApps')?.checked===apps&&get('anOperations')?.checked===operations&&
        !get('anReload').disabled&&get('anSave').disabled;
    },[apps,operations]);
  };
  const choose=async(apps,operations)=>{
    for(const [id,value] of [['anApps',apps],['anOperations',operations]]){
      if(await p.isChecked('#'+id)!==value)await click('#'+id);
    }
    await wait('#anSave:enabled');assert.ok(await p.isDisabled('#anTest'));
  };
  const last=status=>wait('#anLast[data-status="'+status+'"]');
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
    const issues=await p.locator(dialog).evaluate(async d=>{
      await Promise.allSettled(d.getAnimations().map(animation=>animation.finished));
      const box=d.getBoundingClientRect(),issues=[];
      if(box.left< -1||box.right>innerWidth+1||box.top< -1||box.bottom>innerHeight+1)issues.push(['dialog',box.toJSON(),innerWidth,innerHeight]);
      for(const el of [document.documentElement,d,...d.querySelectorAll('*')]){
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
    if(!touch)await click('#anGuide summary');
    await p.evaluate(async()=>{await document.fonts.ready;document.activeElement?.blur();});
    await p.mouse.move(0,0);
    assert.ok(await p.locator(dialog).evaluate(d=>d.scrollHeight<=d.clientHeight+1));
    const visible=await p.innerText('body');
    assert.ok(secret.every(s=>!visible.includes(s)));
    await p.screenshot({path:join(import.meta.dirname,'../docs/images/approval-notices'+(touch?'-mobile':'')+'.png'),animations:'disabled'});
  };
  await p.goto(base+'/#'+(touch?'apps':'commands'));
  if(instance!==demo)await login(owner);
  await wait(entry+':enabled');assert.equal(reads,0);
  return {p,writes,click,wait,hidden,ready,open,search,close,cleared,switchTo,selected,choose,last,write,confirm,next,
    visibility,disconnect,fit,capture,get reads(){return reads;}};
}

// Return a real response only after the user has gone offline or changed
// accounts. Limit both waits so a lost UI action fails the test promptly.
async function delayed(c,method,button,during){
  const started=Promise.withResolvers(),resume=Promise.withResolvers(),sent=Promise.withResolvers();
  c.next(method,async route=>{
    try{
      const response=await route.fetch({maxRedirects:0});
      assert.equal(response.status(),200);
      started.resolve(route.request());await resume.promise;
      await route.fulfill({response});sent.resolve();
    }catch(e){started.resolve(e);sent.resolve(e);}
  });
  let timer;
  try{
    await c.click(button);
    const timeout=new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Delayed response timed out')),11000);});
    const request=await Promise.race([started.promise,timeout]);
    if(request instanceof Error)throw request;
    await during();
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
  await c.open();await c.wait('#anSetup');
  for(const selector of ['#anModes','#anSave','#anTest','#anLast'])await c.hidden(selector);
  assert.match(await c.p.innerText('#anSetup'),/ntfy/);
  await c.fit();await c.close();
  assert.equal(c.writes.length,0);
}

async function exercise(){
  heartbeat();fleet.settings(node,{name:'上海内容中心',department:'市场部'});
  const {token}=apps.issue({id:appId,name:'销售简报助手',capabilities:[
    {id:'brief',description:'生成本周销售简报',nodes:[node],agent:'writer',approval:true}]});
  secret.push(token);
  const submit=async requestId=>{
    const r=await fetch(origin(controller)+'/api/v1/jobs',{method:'POST',redirect:'error',
      headers:{authorization:'Bearer '+token,'content-type':'application/json'},
      body:JSON.stringify({requestId,prompt,capability:'brief'})});
    assert.ok(r.ok);
    const job=await r.json();
    assert.equal(job.status,'pending');
    return job.id;
  };
  const old=await submit('before-opt-in'),prior=operation();
  const sample=await client(true,demo);
  await sample.p.setViewportSize(small);await unavailable(sample);await sample.p.close();
  const phone=await client(true),desk=await client(false);
  const {p,wait,hidden,click,writes}=phone;
  await p.setViewportSize(small);
  await phone.switchTo(unbound);await unavailable(phone);
  await phone.switchTo(owner);
  await phone.open();await phone.selected(false,false);await phone.fit();
  await click('#anGuide summary');await wait('#anGuide[open]');await phone.fit();
  await p.evaluate(()=>document.documentElement.style.setProperty('-webkit-text-size-adjust','150%'));
  await phone.fit();
  await p.evaluate(()=>document.documentElement.style.removeProperty('-webkit-text-size-adjust'));
  assert.match(await p.innerText('#anGuide'),/ntfy/);
  await click('#anGuide summary');
  await phone.choose(true,false);
  await desk.open();await desk.selected(false,false);await desk.choose(false,true);
  assert.deepEqual(published,[]);assert.deepEqual(writes,[]);
  await phone.write('#anSave');await phone.selected(true,false);
  await desk.write('#anSave',409);await desk.selected(true,false);
  assert.equal(desk.writes.length,1);assert.equal(desk.writes[0].revision,writes[0].revision);
  await expectDelivery();
  await phone.close();await desk.close();
  reject(old,prior);
  console.log('PASS demo and unconfigured accounts, apps and operations entries, conflicting opt-ins, no backfill');

  // Only the selected source should cause a delivery. A duplicate submission
  // with the same request ID is also a read of the old receipt.
  const mutedOperation=operation();
  await expectDelivery();
  const job=await submit('sales-001');
  await expectDelivery('Apps');
  assert.equal(await submit('sales-001'),job);
  advance();await expectDelivery('Apps');
  await phone.open();await phone.selected(true,false);await phone.last('accepted');
  assert.match(await p.innerText('#anLast'),/应用/);
  reject(job,mutedOperation);

  // Both failure paths must reconcile with one read, without replaying a POST.
  await p.setViewportSize({width:667,height:320});await phone.fit();
  for(const committed of [false,true]){
    const before=writes.length,reads=phone.reads;
    await phone.choose(false,true);
    phone.next('POST',async route=>{
      if(committed){
        const r=await route.fetch({maxRedirects:0});
        assert.equal(r.status(),200);
        const data=await r.json();assert.equal(data.operations,true);assert.equal(data.apps,false);
      }
      await route.abort();
    });
    await click('#anSave');await phone.selected(!committed,committed);
    assert.equal(writes.length,before+1);assert.equal(phone.reads,reads+1);
  }
  await phone.close();
  const mutedJob=await submit('sales-002');
  await expectDelivery('Apps');
  outcome='rejected';
  const command=operation();
  await expectDelivery('Apps','Operations');
  await p.setViewportSize(small);
  await phone.search();await click(quick);await hidden('#quickDialog');
  await phone.selected(false,true);await phone.last('rejected');await phone.fit();
  assert.match(await p.innerText('#anLast'),/运维/);
  reject(mutedJob,command);
  await phone.choose(true,true);await phone.write('#anSave');await phone.selected(true,true);await phone.close();
  console.log('PASS apps-only and operations-only settings, HTTP duplicate receipt, quick search, lost request and lost response');

  // Both sources are active during the one-minute cooldown. Check the combined
  // notification, then resolve another pair before they would be sent.
  outcome='accepted';
  const mixed=await submit('sales-003'),backup=operation();
  await expectDelivery('Apps','Operations');
  advance();await expectDelivery('Apps','Operations','Both');
  await p.setViewportSize(phoneSize);
  for(const c of [phone,desk]){
    await c.p.evaluate(()=>refresh(false));await c.ready();
    await c.open();await c.selected(true,true);await c.last('accepted');await c.fit();
    assert.match(await c.p.innerText('#anLast'),/应用/);assert.match(await c.p.innerText('#anLast'),/运维/);
    await c.capture();
  }
  await desk.p.keyboard.press('Escape');await desk.cleared();
  for(const size of [small,{width:360,height:640},{width:667,height:320},{width:768,height:1024},phoneSize]){
    await p.setViewportSize(size);await phone.fit();
  }
  reject(mixed,backup);
  const dismissed=await submit('sales-004'),cancelled=operation();
  reject(dismissed,cancelled);
  advance();await expectDelivery('Apps','Operations','Both');
  await phone.choose(false,false);await phone.write('#anSave');await phone.selected(false,false);
  const silent=await submit('sales-005'),unseen=operation();
  await expectDelivery('Apps','Operations','Both');
  console.log('PASS combined notification, pending decisions unchanged, resolved before delivery, off, 320px and landscape');

  const count=writes.length;
  phone.confirm(false);await click('#anTest');assert.equal(writes.length,count);
  phone.confirm(true);await phone.write('#anTest');
  await expectDelivery('Apps','Operations','Both','Test');
  await click('#anReload');await phone.last('accepted');
  assert.match(await p.innerText('#anLast'),/测试/);
  assert.ok(await p.isDisabled('#anTest'));assert.equal(writes.length,count+1);
  await desk.open();await desk.selected(false,false);await desk.last('accepted');
  assert.ok(await desk.p.isDisabled('#anTest'));await desk.close();
  advance();await click('#anReload');await wait('#anTest:enabled');
  outcome='unknown';
  phone.next('POST',async route=>{
    const r=await route.fetch({maxRedirects:0});assert.equal(r.status(),200);
    await approvalNotices.tick();await route.abort();
  });
  phone.confirm(true);await click('#anTest');await phone.last('unknown');
  await expectDelivery('Apps','Operations','Both','Test','Test');
  assert.equal(writes.length,count+2);assert.ok(await p.isDisabled('#anTest'));
  await phone.selected(false,false);
  console.log('PASS explicit test while off, cancelled confirmation, shared cooldown and one delivery despite lost test reply');

  phone.next('GET',async route=>{
    const response=await route.fetch({maxRedirects:0}),json=await response.json();
    await route.fulfill({response,json:{...json,apps:'yes'}});
  });
  await click('#anReload');await hidden('#anModes');
  assert.ok(await p.isDisabled('#anTest'));assert.ok(await p.isDisabled('#anSave'));
  await click('#anReload');await phone.selected(false,false);await phone.last('unknown');
  await phone.choose(true,true);
  await phone.visibility(true);await phone.cleared();await phone.ready();
  await phone.visibility(false);await phone.ready();
  await phone.open();await phone.selected(false,false);
  await delayed(phone,'GET','#anReload',async()=>{
    await phone.disconnect(true);await wait('#warning');await phone.cleared();
  });
  await phone.cleared();await phone.ready();await phone.disconnect(false);
  await hidden('#warning');await phone.open();await phone.selected(false,false);
  await p.evaluate(()=>{location.hash='commands';});await wait('#opPage');await phone.cleared();
  await phone.open();await phone.selected(false,false);
  assert.equal(writes.length,count+2);

  // A late reply belonging to one admin may not overwrite another's preferences.
  await phone.choose(true,false);
  await delayed(phone,'POST','#anSave',async()=>{
    await phone.switchTo(peer);await phone.cleared();await phone.open();await phone.selected(false,false);
  });
  await phone.selected(false,false);assert.equal(await p.getAttribute('#anLast','data-status'),null);
  assert.equal(approvalNotices.read(actor).apps,true);
  assert.equal(approvalNotices.read(pool.access.identity('manager')).apps,false);
  const readCount=phone.reads;
  await phone.switchTo(operator);await wait('#opPage');await phone.cleared();await hidden(entry);
  await phone.search();await hidden(quick);await click('#quickClose');assert.equal(phone.reads,readCount);
  await expectDelivery('Apps','Operations','Both','Test','Test');
  pending(silent,unseen);
  assert.equal(writes.length,count+3);assert.equal(desk.writes.length,1);
  for(const c of [phone,desk]){
    const storage=await c.p.evaluate(()=>JSON.stringify([localStorage,sessionStorage,location.href,history.state]));
    for(const body of c.writes){
      assert.ok(!storage.includes(body.revision));
      assert.match(body.revision,/^[a-f0-9]{64}$/);
      assert.deepEqual(Object.keys(body).sort(),body.action==='test'?['action','revision']:['action','apps','operations','revision']);
    }
    assert.ok([...channels.values()].every(value=>!storage.includes(value)));
  }
  assert.deepEqual(errors,[]);
  console.log('PASS malformed setting, tab hiding, stale GET while offline, navigation, late POST after account change and operator view');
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
