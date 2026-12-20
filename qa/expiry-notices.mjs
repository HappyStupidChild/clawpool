// Exercise the real admin API on loopback. Only the private topic transport
// is simulated. No browser request may leave this isolated controller.
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';
import {launchPhone,controllerOffline} from './phone-browser.mjs';

const root=join(import.meta.dirname,'../.local/tmp');
mkdirSync(root,{recursive:true,mode:0o700});
const tmp=mkdtempSync(join(root,'expiry-notices-'));
process.env.TMPDIR=tmp;
const key=()=>randomBytes(32).toString('base64url');
const binding=randomBytes(32).toString('hex'),issues=[],published=[];
const node='mini-01',day=86400000;
let browser,now=Date.parse('2027-04-19T09:24:00+08:00');
const options={admin:key(),workers:{[node]:key()},clock:()=>now,file:':memory:',accountingEnv:{},recoveryEnv:{}};
const demo=createPoolServer({...options,demo:true});
const controller=createPoolServer({...options,noticeTransport:{
  binding:id=>id==='duty'?binding:null,
  async publish(id,kind,signal){
    if(arguments.length!==3||signal.aborted||!(signal instanceof AbortSignal))issues.push('Invalid delivery');
    published.push([id,kind]);return 'accepted';
  }
}});
const {pool,fleet,apps,expiryNotices,approvalNotices}=controller;
const issue=(id,role='admin')=>pool.access.issue({id,role},master).token;
const duty=issue('duty'),operator=issue('shift','operator'),other=issue('other');
const secrets=[binding,duty,operator,other,options.admin,options.workers[node]];
const endpoint='/api/expiry-notifications',entry='#content [data-action=expiryNotices]';
const quick='[data-quick-id=expiryNotices]',dialog='#expiryNoticesDialog',review='#apps/?state=expiry';
const phone={width:390,height:844},small={width:320,height:568},desktop={width:1366,height:900};
function beat(){
  fleet.heartbeat({id:node,instance:'mini',agents:['writer'],slots:2,cpu:12,memory:34,mock:false,tags:[],running:[],
    machine:{ready:true,managed:true,gateway:true,checkedAt:now,fingerprint:'1'.repeat(64),agents:[{id:'writer'}],skills:[]}});
}
function add(id,name,days){
  secrets.push(apps.issue({id,name,days,capabilities:[{id:'report',description:'整理业务周报',nodes:[node],agent:'writer'}]}).token);
}
async function expectDelivery(...kinds){
  await expiryNotices.tick();await expiryNotices.tick();
  assert.deepEqual(published,kinds.map(kind=>['duty',kind]));
}
async function client(touch,instance=controller){
  const base='http://127.0.0.1:'+instance.server.address().port;
  const p=await browser.newPage({viewport:touch?small:desktop,hasTouch:touch,isMobile:touch,
    serviceWorkers:'block',timezoneId:'Asia/Shanghai'});
  p.setDefaultTimeout(10000);
  const writes=[];
  let confirm=null,loseReply=false,reads=0;
  p.on('pageerror',e=>issues.push(e.message));
  p.on('dialog',async d=>{
    if(!confirm||d.type()!=='confirm'||!d.message().includes(confirm.text))issues.push('Unexpected confirmation');
    const accept=confirm?.accept;
    confirm=null;
    await (accept?d.accept():d.dismiss());
  });
  await p.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url()),method=req.method();
    if(url.origin!==base||secrets.some(v=>url.href.includes(v))||
      (method!=='GET'&&!(method==='POST'&&url.pathname===endpoint))){
      issues.push('Unexpected request');return route.abort();
    }
    if(url.pathname===endpoint){
      if(url.search)issues.push('Unexpected query');
      if(method==='POST'){
        const body=req.postDataJSON();
        writes.push(body);
        if(loseReply){
          loseReply=false;
          const result=await route.fetch({maxRedirects:0});
          if(result.status()!==200)issues.push('Expected successful write');
          return route.abort();
        }
      }else reads++;
    }
    return route.continue();
  });
  const click=s=>p.locator(s)[touch?'tap':'click']();
  const wait=s=>p.locator(s).waitFor({state:'visible'});
  const hidden=s=>p.locator(s).waitFor({state:'hidden'});
  const login=async token=>{
    await p.fill('#login [name=token]',token);await click('#login [type=submit]');
    await wait('#shell');await p.waitForFunction(()=>!syncing&&!submitting);
  };
  const switchTo=async token=>{await p.evaluate(()=>signOut());await login(token);};
  const open=async()=>{await click(entry);await wait(dialog+'[open]');};
  const closed=async()=>{
    await hidden(dialog);
    await p.waitForFunction(()=>!document.querySelector('#enEnabled').checked&&!document.querySelector('#enLast').textContent);
  };
  const close=async()=>{await click('#enClose');await closed();};
  const ready=async enabled=>{
    await wait('#enEnabled:enabled');await wait('#enReload:enabled');
    assert.equal(await p.isChecked('#enEnabled'),enabled);
    assert.ok(await p.isDisabled('#enSave'));
  };
  const toggle=async()=>{
    await click('#enModes label');await wait('#enSave:enabled');
    assert.ok(await p.isDisabled('#enTest'));
  };
  const save=async(status=200)=>{
    const [response]=await Promise.all([p.waitForResponse(r=>r.url()===base+endpoint&&r.request().method()==='POST'),click('#enSave')]);
    assert.equal(response.status(),status);
  };
  const fit=async()=>{
    const failures=await p.locator(dialog).evaluate(async d=>{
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
    assert.deepEqual(failures,[],JSON.stringify(p.viewportSize()));
  };
  const unavailable=async()=>{
    await open();await wait('#enSetup');await fit();
    for(const s of ['#enModes','#enSave','#enTest'])await hidden(s);
    assert.match(await p.innerText('#enSetup'),/ntfy/);
    await close();assert.equal(writes.length,0);
  };
  await p.goto(base+'/#apps');
  if(instance!==demo)await login(duty);
  await wait(entry);assert.equal(reads,0);
  return {p,click,wait,hidden,switchTo,open,close,closed,ready,toggle,save,writes,fit,unavailable,get reads(){return reads;},
    confirm(text,accept){confirm={text,accept};},loseReply(){loseReply=true;}};
}

async function exercise(){
  beat();add('winter','冬季报表',1);add('weekly','周报助手',2);
  now+=day*2;beat();
  add('daily','每日摘要',1);add('support','客户回访',7);add('research','市场调研',8);
  add('retired','归档工具',1);apps.revoke('retired');
  const versions=()=>pool.sql('SELECT id,expiresAt,tokenVersion,revokedAt FROM apps ORDER BY id').all();
  const initial=versions();
  const sample=await client(true,demo);
  await sample.unavailable();await sample.p.close();
  const mobile=await client(true),desk=await client(false);
  const {p,click,wait,hidden,writes}=mobile;
  await mobile.switchTo(other);await mobile.unavailable();await mobile.switchTo(duty);
  await mobile.open();await mobile.ready(false);await mobile.fit();
  await click('#enGuide summary');await wait('#enGuide[open]');await mobile.fit();await click('#enGuide summary');
  await mobile.toggle();mobile.confirm('尚未保存',false);await click('#enReview');
  await wait('#enSave:enabled');assert.equal(writes.length,0);
  await desk.open();await desk.ready(false);await desk.fit();await desk.toggle();
  await expectDelivery();
  await mobile.save();await mobile.ready(true);
  await desk.save(409);await desk.ready(true);
  assert.match(await desk.p.innerText('#enStatus'),/设置已变化/);
  assert.equal(desk.writes.length,1);assert.equal(desk.writes[0].revision,writes[0].revision);
  await desk.close();
  await expectDelivery('expiry');
  const approvals=approvalNotices.read(pool.access.identity('duty'));
  assert.equal(approvals.apps,false);assert.equal(approvals.operations,false);
  console.log('PASS demo, unbound admin, default off, conflict across two screens, opt-in digest, independent approvals');

  await mobile.close();await click('#quickOpen');await p.fill('#quickQ','到期提醒');
  await click(quick);await hidden('#quickDialog');await mobile.ready(true);
  await wait('#enLast[data-status=accepted]');assert.match(await p.innerText('#enLast'),/应用到期/);
  for(const viewport of [small,{width:360,height:640},{width:667,height:320},{width:768,height:1024},phone]){
    await p.setViewportSize(viewport);await mobile.fit();
  }
  const visible=await p.innerText('body');
  assert.ok(secrets.every(s=>!visible.includes(s)));
  if(process.argv.includes('--screenshots')&&!process.argv.includes('--webkit')){
    await hidden('#toast');
    await p.evaluate(async()=>{await document.fonts.ready;document.activeElement?.blur();});
    assert.ok(await p.locator(dialog).evaluate(d=>d.scrollHeight<=d.clientHeight+1));
    await p.screenshot({path:join(import.meta.dirname,'../docs/images/expiry-notices-mobile.png'),animations:'disabled'});
  }
  await click('#enReview');await mobile.closed();
  await p.waitForFunction(hash=>location.hash===hash&&document.querySelectorAll('.appList a').length===3,review);
  const names=await p.locator('.appList a > span').allTextContents();
  assert.deepEqual(names.sort(),['周报助手','每日摘要','客户回访'].sort());
  await p.fill('#search','客户');
  await click('[data-band=upcoming]');await wait('[data-band=upcoming][aria-current=true]');
  await click('[data-band=upcoming]');await wait('[data-band=upcoming]:not([aria-current])');
  assert.equal(new URL(p.url()).hash,review);assert.equal(await p.locator('.appList a').count(),1);
  await mobile.open();await mobile.ready(true);await mobile.toggle();
  mobile.confirm('尚未保存',true);await click('#enReview');await mobile.closed();
  assert.equal(new URL(p.url()).hash,review);assert.equal(writes.length,1);
  assert.equal(await p.inputValue('#search'),'');assert.equal(await p.locator('.appList a').count(),3);
  console.log('PASS 320px, landscape, tablet, quick search, expiry review boundary and same hash return');

  await mobile.open();await mobile.ready(true);await mobile.toggle();
  const reads=mobile.reads;
  mobile.loseReply();await click('#enSave');await mobile.ready(false);
  assert.equal(writes.length,2);assert.equal(mobile.reads,reads+1);
  assert.match(await p.innerText('#enStatus'),/未能确认/);
  mobile.confirm('测试',false);await click('#enTest');assert.equal(writes.length,2);
  mobile.confirm('测试',true);await click('#enTest');await wait('#enLast[data-status]');
  await p.waitForFunction(()=>document.querySelector('#enLast').textContent.includes('测试'));
  await expectDelivery('expiry','expiryTest');
  await click('#enReload');await wait('#enLast[data-status=accepted]');await mobile.ready(false);
  assert.ok(await p.isDisabled('#enTest'));assert.equal(writes.length,3);
  await desk.open();await desk.ready(false);assert.ok(await desk.p.isDisabled('#enTest'));await desk.close();
  now+=day;beat();await expectDelivery('expiry','expiryTest');
  assert.deepEqual(versions(),initial);
  console.log('PASS lost reply reconciliation, explicit test, cooldown shared across devices, no automatic rotation');

  await controllerOffline(p,true);await mobile.closed();
  await controllerOffline(p,false);await hidden('#warning');
  await mobile.open();await mobile.ready(false);await mobile.toggle();
  await mobile.switchTo(operator);await mobile.closed();await hidden(entry);
  await click('#quickOpen');await p.fill('#quickQ','到期提醒');await hidden(quick);
  for(const c of [mobile,desk]){
    const stored=await c.p.evaluate(()=>JSON.stringify([localStorage,sessionStorage,location.href,history.state]));
    for(const body of c.writes){
      assert.deepEqual(Object.keys(body).sort(),body.action==='test'?['action','revision']:['action','enabled','revision']);
      assert.match(body.revision,/^[0-9a-f]{64}$/);
      assert.ok(!stored.includes(body.revision));
    }
    assert.ok(!stored.includes(binding));
  }
  assert.equal(writes.length,3);assert.deepEqual(issues,[]);
  console.log('PASS disconnect, sign-out while editing, operator separation, no persisted revision or channel');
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
