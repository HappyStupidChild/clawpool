/* Use a local controller, real heartbeat transitions and isolated mobile and
 * desktop profiles. Only the ntfy recipient transport is simulated. */
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {master} from '../lib/access.mjs';
import {createPoolServer} from '../lib/http.mjs';
import {launchPhone,controllerOffline} from './phone-browser.mjs';

const root=join(import.meta.dirname,'../.local/tmp');
mkdirSync(root,{recursive:true,mode:0o700});
const tmp=mkdtempSync(join(root,'outage-notices-'));
process.env.TMPDIR=tmp;
const key=()=>randomBytes(32).toString('base64url');
const ids=['mini-01','mini-02','paused','missing'];
const bindings=new Map(['duty','ops'].map(id=>[id,randomBytes(32).toString('hex')]));
const issues=[],delivered=[];
let browser,now=Date.parse('2027-04-19T09:22:00+08:00');
const options={admin:key(),workers:Object.fromEntries(ids.map(id=>[id,key()])),
  file:':memory:',clock:()=>now,accountingEnv:{},recoveryEnv:{}};
const demo=createPoolServer({...options,demo:true});
const controller=createPoolServer({...options,noticeTransport:{
  binding:id=>bindings.get(id)??null,
  async publish(id,kind,signal){
    if(arguments.length!==3||!(signal instanceof AbortSignal)||signal.aborted)issues.push('Unexpected delivery');
    delivered.push([id,kind]);
    return 'accepted';
  }
}});
const {pool,fleet,outageNotices}=controller;
const account=(id,role)=>pool.access.issue({id,role,department:'运营组',agents:['writer']},master).token;
const operator=account('ops','operator'),admin=account('duty','admin'),other=account('other','operator');
const viewer=account('guest','viewer'),employee=account('staff','employee');
const secrets=[operator,admin,other,viewer,employee,options.admin,...bindings.values(),...Object.values(options.workers)];
const endpoint='/api/outage-notifications',entry='#content [data-action=outageNotices]',dialog='#outageNoticesDialog';
const quick='[data-quick-id=outageNotices]',review='#connections/?state=outages';
const phone={width:390,height:844},small={width:320,height:568};
const settings=id=>outageNotices.read(pool.access.identity(id));
function beat(index){
  const id=ids[index];
  pool.transaction(()=>fleet.heartbeat({id,instance:id,agents:['writer'],slots:2,cpu:12,memory:34,mock:false,tags:[],running:[],
    machine:{ready:true,managed:true,gateway:true,checkedAt:now,fingerprint:String(index+1).repeat(64),
      agents:[{id:'writer'}],skills:[]}}));
}
async function tick(){
  await outageNotices.tick();await outageNotices.tick();
}
async function client(touch,instance=controller){
  const base='http://127.0.0.1:'+instance.server.address().port;
  const useTouch=touch||process.argv.includes('--webkit');
  const p=await browser.newPage({viewport:touch?small:{width:1366,height:900},hasTouch:useTouch,
    isMobile:touch,timezoneId:'Asia/Shanghai',serviceWorkers:'block'});
  p.setDefaultTimeout(10000);
  const writes=[];
  let confirm=null,loseReply=false,reads=0;
  p.on('pageerror',err=>issues.push(err.message));
  p.on('dialog',async d=>{
    if(!confirm||d.type()!=='confirm'||!d.message().includes(confirm.text))issues.push('Unexpected confirmation');
    const accept=confirm?.accept;
    confirm=null;
    await (accept?d.accept():d.dismiss());
  });
  await p.route('**/*',async r=>{
    const req=r.request(),url=new URL(req.url()),method=req.method();
    if(url.origin!==base||secrets.some(v=>url.href.includes(v))||
      (method!=='GET'&&!(method==='POST'&&(url.pathname===endpoint||url.pathname==='/api/outage-policy')))){
      issues.push('Unexpected request');return r.abort();
    }
    if(url.pathname===endpoint){
      if(url.search)issues.push('Unexpected query');
      if(method==='GET')reads++;
      else{
        writes.push(req.postDataJSON());
        if(loseReply){
          loseReply=false;
          const result=await r.fetch({maxRedirects:0});
          if(result.status()!==200)issues.push('Write was not accepted');
          return r.abort();
        }
      }
    }
    return r.continue();
  });
  const click=s=>p.locator(s)[useTouch?'tap':'click']();
  const wait=s=>p.locator(s).waitFor({state:'visible'});
  const hide=s=>p.locator(s).waitFor({state:'hidden'});
  const login=async token=>{
    await p.fill('#login [name=token]',token);await click('#login [type=submit]');
    await wait('#shell');await p.waitForFunction(()=>!syncing&&!submitting);
  };
  const switchTo=async token=>{await p.evaluate(()=>signOut());await login(token);};
  const open=async()=>{await click(entry);await wait(dialog+'[open]');};
  const closed=async()=>{
    await hide(dialog);
    await p.waitForFunction(()=>!document.querySelector('#onEnabled').checked&&!document.querySelector('#onLast').textContent);
  };
  const close=async()=>{await click('#onClose');await closed();};
  const ready=async enabled=>{
    await wait('#onEnabled:enabled');await wait('#onReload:enabled');
    assert.equal(await p.isChecked('#onEnabled'),enabled);
    assert.ok(await p.isDisabled('#onSave'));
  };
  const toggle=async()=>{
    await click('#onModes label');await wait('#onSave:enabled');
    assert.ok(await p.isDisabled('#onTest'));
  };
  const save=async(status=200)=>{
    const [response]=await Promise.all([p.waitForResponse(r=>r.url()===base+endpoint&&r.request().method()==='POST'),click('#onSave')]);
    assert.equal(response.status(),status);
  };
  const fit=async()=>{
    const bad=await p.locator(dialog).evaluate(async d=>{
      await Promise.allSettled(d.getAnimations().map(a=>a.finished));
      const rect=d.getBoundingClientRect(),bad=[];
      if(rect.left< -1||rect.right>innerWidth+1||rect.top< -1||rect.bottom>innerHeight+1)bad.push('dialog clipped');
      for(const el of [document.documentElement,d,...d.querySelectorAll('*')]){
        if(!el.clientWidth||!el.clientHeight)continue;
        if(el.scrollWidth>el.clientWidth+2)bad.push([el.id||el.tagName,'overflow']);
        if(el.matches('button,a,label,summary')&&el.getBoundingClientRect().height<43.99)bad.push([el.id,'small target']);
      }
      return bad;
    });
    assert.deepEqual(bad,[],JSON.stringify(p.viewportSize()));
  };
  const unavailable=async()=>{
    await open();await wait('#onSetup');await fit();
    for(const s of ['#onModes','#onSave','#onTest'])await hide(s);
    assert.match(await p.innerText('#onSetup'),/ntfy/);
    await close();assert.equal(writes.length,0);
  };
  await p.goto(base+'/'+review);
  if(instance!==demo)await login(operator);
  await wait(entry);assert.equal(reads,0);
  return {p,click,wait,hide,switchTo,open,close,closed,ready,toggle,save,writes,fit,unavailable,get reads(){return reads;},
    confirm(text,accept){confirm={text,accept};},loseReply(){loseReply=true;}};
}

async function exercise(){
  for(const index of [0,1,2])beat(index);
  pool.sql('UPDATE nodes SET paused=1 WHERE id=?').run(ids[2]);
  now+=120000;outageNotices.sweep(now);
  assert.deepEqual(outageNotices.snapshot().map(r=>r.id).sort(),ids.slice(0,2));
  const sample=await client(true,demo);
  await sample.unavailable();await sample.p.close();
  const mobile=await client(true),desk=await client(false);
  const {p,click,wait,hide,writes}=mobile;
  await mobile.switchTo(other);await mobile.unavailable();await mobile.switchTo(operator);
  await mobile.open();await mobile.ready(false);await mobile.fit();
  await click('#onGuide summary');await wait('#onGuide[open]');await mobile.fit();await click('#onGuide summary');
  await mobile.toggle();mobile.confirm('尚未保存',false);await click('#onReview');
  await wait('#onSave:enabled');assert.equal(writes.length,0);
  await desk.open();await desk.ready(false);await desk.fit();await desk.toggle();
  await tick();assert.deepEqual(delivered,[]);
  await mobile.save();await mobile.ready(true);
  await desk.save(409);await desk.ready(true);
  assert.match(await desk.p.innerText('#onStatus'),/设置已变化/);
  assert.equal(desk.writes[0].revision,writes[0].revision);
  await desk.close();await tick();
  assert.deepEqual(delivered,[['ops','outage']]);
  assert.equal(settings('duty').enabled,false);
  console.log('PASS demo and unbound users, operator opt-in, desktop conflict, two offline Macs in one alert, no paused or missing device');

  await mobile.close();await click('#quickOpen');await p.fill('#quickQ','离线提醒');
  await click(quick);await hide('#quickDialog');await mobile.ready(true);
  await wait('#onLast[data-status=accepted]');assert.match(await p.innerText('#onLast'),/设备离线/);
  for(const viewport of [small,{width:360,height:640},{width:667,height:320},{width:768,height:1024},phone]){
    await p.setViewportSize(viewport);await mobile.fit();
  }
  const visible=await p.innerText('body');
  assert.ok(secrets.every(s=>!visible.includes(s)));
  if(process.argv.includes('--screenshots')&&!process.argv.includes('--webkit')){
    await hide('#toast');
    await p.evaluate(async()=>{await document.fonts.ready;document.activeElement?.blur();});
    assert.ok(await p.locator(dialog).evaluate(d=>d.scrollHeight<=d.clientHeight+1));
    await p.screenshot({path:join(import.meta.dirname,'../docs/images/outage-notices-mobile.png'),animations:'disabled'});
  }
  await click('#onReview');await mobile.closed();await wait('#ouQ');
  assert.equal(new URL(p.url()).hash,review);
  const rows=p.locator('#ouRows .ouRow');
  assert.deepEqual(await rows.evaluateAll(items=>items.map(x=>x.dataset.id).sort()),ids.slice(0,2));
  await p.fill('#ouQ',ids[1]);await click('#ouSummary [data-state=active]');
  assert.equal(await rows.count(),1);
  await mobile.open();await mobile.ready(true);await mobile.toggle();
  mobile.confirm('尚未保存',true);await click('#onReview');await mobile.closed();await wait('#ouQ');
  assert.equal(await p.inputValue('#ouQ'),'');assert.equal(await rows.count(),2);
  await wait('#ouSummary [data-state=all][aria-pressed=true]');
  assert.equal(writes.length,1);
  console.log('PASS 320px, landscape, tablet, operator shortcut, private alert and same-page review clears filters');

  await desk.switchTo(admin);await desk.open();await desk.ready(false);await desk.toggle();
  await desk.save();await desk.ready(true);await tick();await desk.close();
  assert.deepEqual(delivered,[['ops','outage'],['duty','outage']]);
  assert.equal(controller.expiryNotices.read(pool.access.identity('duty')).enabled,false);
  assert.equal(controller.approvalNotices.read(pool.access.identity('duty')).operations,false);
  await mobile.open();await mobile.ready(true);await mobile.toggle();
  const reads=mobile.reads;
  mobile.loseReply();await click('#onSave');await mobile.ready(false);
  assert.equal(writes.length,2);assert.equal(mobile.reads,reads+1);
  assert.match(await p.innerText('#onStatus'),/未能确认/);
  mobile.confirm('测试',false);await click('#onTest');assert.equal(writes.length,2);
  mobile.confirm('测试',true);await click('#onTest');
  await p.waitForFunction(()=>document.querySelector('#onLast').textContent.includes('测试'));
  await tick();await click('#onReload');await wait('#onLast[data-status=accepted]');await mobile.ready(false);
  assert.ok(await p.isDisabled('#onTest'));assert.equal(writes.length,3);
  assert.ok(settings('duty').enabled&&!settings('ops').enabled);
  now+=1000;beat(0);beat(1);await tick();
  now+=120000;await tick();
  assert.deepEqual(delivered,[['ops','outage'],['duty','outage'],['ops','outageTest'],['duty','outage']]);
  assert.equal(pool.sql('SELECT count(*) n FROM operations').get().n,0);
  console.log('PASS independent admin preference, lost reply reconciliation, test cooldown, reconnected Macs alert only the remaining subscriber');

  await controllerOffline(p,true);await mobile.closed();
  await controllerOffline(p,false);await hide('#warning');
  await mobile.open();await mobile.ready(false);await mobile.toggle();
  const previous=mobile.reads;
  for(const token of [viewer,employee]){
    await mobile.switchTo(token);await mobile.closed();await hide(entry);
    await click('#quickOpen');await p.fill('#quickQ','离线提醒');await hide(quick);await click('#quickClose');
  }
  assert.equal(mobile.reads,previous);
  await desk.p.evaluate(()=>location.hash='management/notifications');
  await desk.click('#outagePolicyEdit');
  await desk.p.fill('#editor input[name=minutes]','4');
  await desk.click('#save');await desk.hide('#editor');
  await desk.p.waitForFunction(()=>document.querySelector('.mgHelp h2')?.textContent.includes('4 分钟'));
  assert.equal(outageNotices.policy().minutes,4);
  await desk.p.evaluate(route=>location.hash=route,review);await desk.wait(entry);
  await desk.open();await desk.ready(true);
  assert.match(await desk.p.locator(dialog).textContent(),/连续 4 分钟/);
  await desk.close();
  assert.equal(outageNotices.snapshot().length,2);
  console.log('PASS admin threshold updates the reminder guide without dropping current incidents');
  for(const c of [mobile,desk]){
    const stored=await c.p.evaluate(()=>JSON.stringify([localStorage,sessionStorage,location.href,history.state]));
    for(const body of c.writes){
      assert.deepEqual(Object.keys(body).sort(),body.action==='test'?['action','revision']:['action','enabled','revision']);
      assert.match(body.revision,/^[0-9a-f]{64}$/);assert.ok(!stored.includes(body.revision));
    }
    for(const binding of bindings.values())assert.ok(!stored.includes(binding));
  }
  assert.equal(writes.length,3);assert.deepEqual(issues,[]);
  console.log('PASS queued edit cleared across disconnection and sign-out, employee and viewer isolation, private topic and revision absent from storage');
}

try{
  for(const {server} of [demo,controller]){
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
