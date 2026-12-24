// Two isolated browser contexts share one synthetic employee on a loopback
// controller. Only the test driver advances the simulated Worker and clock.
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';
import {launchPhone} from './phone-browser.mjs';

const qaRoot=join(import.meta.dirname,'../.local/tmp');
const root=process.env.TMPDIR?.startsWith(qaRoot+'/')?process.env.TMPDIR:qaRoot;
mkdirSync(root,{recursive:true,mode:0o700});
const tmp=mkdtempSync(join(root,'follows-'));
process.env.TMPDIR=tmp;
const key=()=>randomBytes(32).toString('base64url');
const admin=key(),node='fixture-worker',department='零售运营部';
let now=Date.parse('2027-04-21T10:25:00+08:00'),base,browser;
const {server,pool,fleet,jobInputs}=createPoolServer({admin,workers:{[node]:key()},file:':memory:',
  clock:()=>now,accountingEnv:{},recoveryEnv:{}});
const issue=id=>pool.access.issue({id,role:'employee',department,agents:['writer'],roles:['brief']},master).token;
const owner=issue('retail'),peer=issue('other'),viewer=pool.access.issue({id:'board',role:'viewer'},master).token;
const actor=pool.access.identity('retail');
const title='华东门店 · 销售周报',prompt='汇总各区域的销售额，按变化幅度排序。',output='北区比上周增长了百分之八。';
const peerTitle='另一位同事的派单标题';
const errors=[],writes=[];
const phoneSize={width:414,height:856},desktopSize={width:1360,height:1200},small={width:320,height:610};
const row=id=>'.fwRow[data-id="'+id+'"]';
const unread=(id,value=true)=>row(id)+'[data-unread="'+value+'"]';
const toggle=id=>'#detail [data-follow-id="'+id+'"]';
const tab=id=>'#fwTabs [data-fw-filter="'+id+'"]';

function heartbeat(){
  fleet.heartbeat({id:node,instance:'mock',agents:['writer'],slots:3,cpu:13,memory:33,mock:false,tags:[],running:[],
    machine:{ready:true,managed:true,gateway:true,checkedAt:now,fingerprint:'2'.repeat(64),agents:[{id:'writer'}],skills:[]}});
}
function claim(id){
  now+=1200;
  heartbeat();
  const {job}=pool.claim(node);
  assert.equal(job?.id,id);
  return job;
}
function finish(job,result){
  now+=2000;
  pool.finish({id:node,jobId:job.id,lease:job.lease,output,...result});
}
const snapshot=()=>pool.sql('SELECT id,status,attempts,updatedAt FROM jobs ORDER BY rowid').all();
async function api(token,body){
  const response=await fetch(base+'/api/follows',{method:body?'POST':'GET',redirect:'error',
    headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:body?JSON.stringify(body):undefined});
  assert.equal(response.status,200);
  return response.json();
}
async function seed(name,role=false,user=actor,token=owner,delay=60000){
  now+=delay;
  const id=jobInputs.submit(user,{title:name,prompt,byRole:role,agent:role?'brief':'writer'},randomUUID()).id;
  const reply=await api(token,{action:'follow',id});
  assert.equal(reply.changed,1);
  return id;
}

async function client(touch){
  const p=await browser.newPage({viewport:touch?phoneSize:desktopSize,hasTouch:touch,isMobile:touch,
    serviceWorkers:'block',timezoneId:'Asia/Shanghai'});
  p.setDefaultTimeout(8500);
  let offline=false,intercept=null,invalidList=null;
  p.on('pageerror',e=>errors.push(e.message));
  p.on('dialog',async d=>{
    if(d.type()!=='confirm'||!/关注|已读/.test(d.message()))errors.push('Unexpected dialog');
    await d.accept();
  });
  await p.route('**/*',async route=>{
    const r=route.request(),url=new URL(r.url()),method=r.method();
    if(url.origin!==base){errors.push('Unexpected origin');return route.abort();}
    if([owner,admin,peer,viewer,title,prompt,output,peerTitle].some(s=>decodeURIComponent(r.url()).includes(s)))
      errors.push('Unexpected URL field');
    const path=url.pathname;
    if(offline)return route.abort();
    if(method==='POST'&&['/api/follows','/api/jobs'].includes(path))
      writes.push({path,body:r.postDataJSON()});
    else if(method!=='GET'&&!(method==='POST'&&['/api/jobs/knowledge','/api/jobs/lookup','/api/jobs/sent'].includes(path))){
      errors.push('Unexpected request '+method+' '+path);return route.abort();
    }
    if(path==='/api/follows'&&method==='GET'&&invalidList)return invalidList(route);
    if(path==='/api/follows'&&intercept?.method===method){
      const {action}=intercept;intercept=null;
      return action(route);
    }
    return route.continue();
  });
  const click=s=>p.locator(s).first()[touch?'tap':'click']();
  const wait=s=>p.locator(s).first().waitFor({state:'visible'});
  const hidden=s=>p.locator(s).first().waitFor({state:'hidden'});
  const ready=()=>p.waitForFunction(()=>!syncing&&!submitting);
  const login=async token=>{
    await p.fill('#login [name=token]',token);
    await click('#login [type=submit]');await wait('#shell');await ready();
  };
  const switchTo=async token=>{await p.evaluate(()=>signOut());await login(token);};
  const sync=async()=>{await p.evaluate(()=>refresh(false));await ready();};
  const navigate=async name=>{
    await p.evaluate(name=>{location.hash=name;},name);
    await p.waitForFunction(name=>page===name,name);
  };
  const visibility=async hide=>{
    await p.evaluate(hide=>{
      if(hide)Object.defineProperty(document,'hidden',{value:true,configurable:true});
      else delete document.hidden;
      document.dispatchEvent(new Event('visibilitychange'));
    },hide);
  };
  const disconnect=async value=>{
    offline=value;
    await p.evaluate(value=>window.dispatchEvent(new Event(value?'offline':'online')),value);
  };
  const save=async (selector,action,status=200)=>{
    const [res]=await Promise.all([p.waitForResponse(r=>r.url()===base+'/api/follows'&&r.request().method()==='POST'),click(selector)]);
    assert.equal(res.status(),status);
    const sent=res.request().postDataJSON();
    assert.equal(sent.action,action);
    if(status===200){
      const result=await res.json();
      assert.deepEqual(result,{ok:true,action,changed:sent.items?.length||1});
    }
    return sent;
  };
  const expectRows=async ids=>{
    await p.waitForFunction(ids=>{
      const shown=[...document.querySelectorAll('#fwRows .fwRow')].filter(el=>el.offsetHeight).map(el=>el.dataset.id);
      return shown.length===ids.length&&ids.every(id=>shown.includes(id));
    },ids);
  };
  const fit=async label=>{
    const issues=await p.evaluate(()=>[document.documentElement,...document.querySelectorAll(
      '#followingPage,#followingPage :is(div,article,section,h2,p,span,strong,button,label,a,small),dialog[open],#receiptBar')]
      .filter(e=>e.clientWidth&&e.scrollWidth>e.clientWidth+2).map(e=>[e.id||e.className||e.tagName,e.scrollWidth,e.clientWidth]));
    assert.deepEqual(issues,[],label+' horizontal overflow');
    if(touch)assert.deepEqual(await p.evaluate(()=>[...document.querySelectorAll(
      '#followingPage :is(button,a,input),#receiptFollow,#followingLink,#stFollowing,#detail[open] [data-follow-id]')]
      .filter(e=>e.offsetHeight&&e.getBoundingClientRect().height<43.99)
      .map(e=>[e.id||e.className,e.getBoundingClientRect().height])),[],label+' touch target');
  };
  const capture=async()=>{
    if(!process.argv.includes('--screenshots')||process.argv.includes('--webkit'))return;
    await hidden('#toast');
    await p.evaluate(async()=>{await document.fonts.ready;document.activeElement?.blur();scrollTo(0,0);});
    await p.mouse.move(0,0);await p.waitForTimeout(350);
    const visible=await p.innerText('body');
    assert.ok([node,peerTitle,prompt,output,owner,peer,admin,viewer].every(s=>!visible.includes(s)));
    const bottom=await p.locator('.fwRow').nth(touch?1:-1).evaluate(el=>el.getBoundingClientRect().bottom);
    assert.ok(bottom<=p.viewportSize().height-(touch?64:12),'Complete phone cards or desktop list');
    await p.screenshot({path:join(import.meta.dirname,'../docs/images/following'+(touch?'-mobile':'')+'.png'),animations:'disabled'});
  };
  const privacy=async()=>{
    const metadata=await p.evaluate(()=>JSON.stringify([sessionStorage,localStorage,location.href,history.state]));
    assert.ok([peerTitle,title,prompt,output].every(s=>!metadata.includes(s)));
    assert.deepEqual(errors,[]);
  };
  const close=async()=>{await click('#detail [data-action=close]');await hidden('#detail');};
  await p.goto(base+'/#jobs');await login(owner);
  return {p,click,wait,hidden,ready,login,switchTo,sync,navigate,visibility,disconnect,save,expectRows,fit,capture,privacy,close,
    next(method,action){assert.equal(intercept,null);intercept={method,action};},
    async duringListFailure(action,inspect){
      assert.equal(invalidList,null);
      invalidList=action;
      try{await inspect();}finally{invalidList=null;}
    }};
}

async function delayed(client,method,selector,whileHeld){
  const started=Promise.withResolvers(),resume=Promise.withResolvers(),sent=Promise.withResolvers();
  const bounded=async promise=>{
    let timer;
    try{return await Promise.race([promise,new Promise((_,reject)=>{
      timer=setTimeout(()=>reject(Error('Timeout waiting for held follow '+method)),8500);
    })]);}finally{clearTimeout(timer);}
  };
  client.next(method,async route=>{
    const response=await route.fetch({maxRedirects:0});
    assert.equal(response.status(),200);
    started.resolve();await resume.promise;
    await route.fulfill({response});sent.resolve();
  });
  try{
    await client.click(selector);await bounded(started.promise);
    await whileHeld();
  }finally{resume.resolve();}
  await bounded(sent.promise);await client.p.waitForTimeout(150);
}

async function exercise(){
  heartbeat();fleet.settings(node,{department});
  fleet.agentSettings(node,'writer',{roles:['brief'],limit:2,paused:false},master.id);
  const phone=await client(true),desk=await client(false);
  const {p,wait,hidden,click,save,expectRows,fit,sync,close}=phone;

  // Follow the exact receipt, then find it from a different browser profile.
  assert.equal(await p.textContent('#navJobsLabel'),'我的任务');
  await click('#create');await wait('#composer[open]');
  await p.fill('#jobForm textarea',prompt);await p.fill('#jobTitle',title);
  await click('#jobForm [type=submit]');await hidden('#composer');
  await wait('#receiptBar.confirmed #receiptFollow');await phone.ready();
  const first=await p.textContent('#receiptId');
  assert.equal(pool.get(first).status,'queued');
  await fit('mobile receipt');
  assert.deepEqual(await save('#receiptFollow','follow'),{action:'follow',id:first});
  await wait('#receiptFollow[aria-pressed=true]');
  await click('#clearReceipt');await hidden('#receiptBar');
  await desk.click('#sentLink');await desk.wait('#stFollowing');await desk.click('#stFollowing');
  await desk.wait(unread(first,false));
  await click('#followingLink');await wait(unread(first,false));
  assert.equal((await api(owner)).unread,0);
  const initial=claim(first);
  // Leave the computer untouched. Its next normal dashboard poll must pick up
  // the transition, even though the list is on a separate endpoint.
  await desk.wait(unread(first));
  finish(initial,{ok:true});await sync();await wait(unread(first));
  await click(row(first)+' .fwOpen');await wait(toggle(first)+'[aria-pressed=true]');
  assert.ok((await p.textContent('#detailBody')).includes(output));
  await fit('employee task detail');await close();
  assert.equal((await api(owner)).unread,1);
  assert.equal(writes.length,2);
  console.log('PASS mobile dispatch receipt, second profile on desktop, automatic updates and explicit-only read state');

  // Keep both active and settled tasks on screen. No task bodies or results
  // should be rendered in a follow card or written to browser storage.
  const review=await seed('供应商到货清单');
  finish(claim(review),{uncertain:true});
  const cancelled=await seed('季度复盘会议提纲');
  pool.action(cancelled,'cancel');
  const done=await seed('门店巡检 · 本周摘要',true);
  finish(claim(done),{ok:true,output:output+'\n[仅返回文本，附件未传输]'});
  const running=await seed('客服反馈 · 重点问题',true);
  const active=claim(running);
  const queued=await seed('下周陈列调整计划',false,actor,owner,1000);
  const initialIds=[running,done,cancelled,review,first,queued];
  for(const client of [phone,desk]){
    await client.sync();await client.expectRows(initialIds);
    await client.wait(unread(running));await client.wait(unread(queued,false));
    await client.p.waitForFunction(()=>!document.querySelector('#followBadge').hidden);assert.equal(await client.p.textContent('#followBadge'),'5');
    assert.ok((await client.p.textContent(row(first))).includes(title));
    assert.match(await client.p.textContent(row(done)+' .fwWarning'),/结果需核对 · 附件未传输/);
    assert.equal(await client.p.locator(row(first)+' .fwWarning').count(),0);
    const cards=await client.p.textContent('#fwRows');
    assert.ok(![prompt,output,node].some(value=>cards.includes(value)));
    await client.fit('full list');await client.capture();
  }
  const beforeRead=snapshot();
  await p.setViewportSize(small);await fit('320px full list');
  await click(tab('unread'));await expectRows([running,cancelled,done,review,first]);
  await click(tab('active'));await expectRows([queued,running]);
  await click(tab('attention'));await expectRows([review,done]);await fit('320px attention');
  assert.equal(await p.textContent(tab('attention')+' b'),'2');
  await click(row(done)+' .fwOpen');await wait(toggle(done));
  assert.match(await p.textContent('#detailBody .resultWarning'),/附件未传输/);
  await close();await wait(unread(done));
  await click(tab('all'));await expectRows(initialIds);
  await p.fill('#fwQ',first);await expectRows([first]);
  await p.fill('#fwQ','BRIEF');await expectRows([running,done]);
  await p.fill('#fwQ','门店');await expectRows([first,done]);await fit('search');
  const batch=await save('#fwReadAll','seen');
  assert.deepEqual(batch.items.map(j=>j.id).sort(),[first,done].sort());
  await wait(unread(first,false));await wait(unread(done,false));
  await desk.sync();await desk.wait(unread(done,false));await desk.wait(unread(first,false));
  assert.equal((await api(owner)).unread,3);
  await click(tab('attention'));await expectRows([done]);await wait(unread(done,false));
  await click(tab('all'));await expectRows([first,done]);
  console.log('PASS 320px successful task with omitted attachment stays in attention after reading, no output in cards');
  await p.fill('#fwQ','');await expectRows(initialIds);
  const single=await desk.save(row(cancelled)+' .fwSeen','seen');
  assert.deepEqual(single.items.map(j=>j.id),[cancelled]);
  await sync();await wait(unread(cancelled,false));await wait(unread(running));
  assert.equal((await api(owner)).unread,2);
  assert.equal(await p.textContent('#followBadge'),'2');
  assert.deepEqual(snapshot(),beforeRead);
  console.log('PASS filters, exact ID, agent role, visible-only bulk acknowledgment, single acknowledgment across devices');

  // A completion between the tap and server processing must remain unread.
  phone.next('POST',route=>{finish(active,{ok:true});return route.continue();});
  const start=writes.length;
  await save(row(running)+' .fwSeen','seen',409);
  await wait('#fwNotice.fwError');
  assert.match(await p.textContent('#fwNotice'),/已变化/);
  await sync();await wait(unread(running));
  assert.equal((await api(owner)).items.find(i=>i.id===running).status,'succeeded');
  assert.equal(writes.length,start+1);
  const longTitle='门店月度复盘 · '+'A'.repeat(31);
  const extra=await seed(longTitle);
  await sync();await wait(row(extra));
  for(const size of [small,{width:670,height:320},{width:768,height:1024},phoneSize]){
    await p.setViewportSize(size);await fit('long title at '+size.width);
  }
  const stable=snapshot();
  const removed=await save(row(extra)+' .fwRemove','unfollow');
  assert.deepEqual(removed.items.map(item=>item.id),[extra]);
  await hidden(row(extra));
  assert.equal(pool.get(extra).status,'queued');
  await desk.sync();await desk.expectRows(initialIds);
  console.log('PASS newer version remains unread after conflict, long titles, touch rotation and unfollow without cancelling');

  await phone.navigate('jobs');
  await click('#quickOpen');await p.fill('#quickQ','我的关注');await click('[data-quick-id=following]');
  await expectRows(initialIds);
  await click(row(first)+' .fwOpen');await wait(toggle(first));
  await phone.visibility(true);await hidden('#detail');await hidden('.fwRow');
  assert.ok(!(await p.textContent('#detailBody')).includes(prompt));
  await phone.ready();await phone.visibility(false);await wait(row(first));
  await click(row(first)+' .fwOpen');await wait(toggle(first));
  await phone.disconnect(true);await wait('#warning');await hidden('#detail');await hidden('.fwRow');
  assert.ok(!(await p.textContent('#detailBody')).includes(output));
  await phone.ready();await phone.disconnect(false);await hidden('#warning');await expectRows(initialIds);
  await phone.privacy();await desk.privacy();

  // A failed list fetch does not invalidate /state. Clear the open detail and
  // verify recovery on an ordinary poll despite an unchanged compact version.
  await click(row(first)+' .fwOpen');await wait(toggle(first));
  // Keep the fault present until we observe the error. A background poll
  // may otherwise recover the rows before the test observes their removal.
  await phone.duringListFailure(route=>route.abort(),async()=>{
    await p.evaluate(()=>refresh(true));
    await wait('#fwNotice.fwError');await hidden('#detail');await hidden('.fwRow');
    assert.ok(!(await p.textContent('#detailBody')).includes(prompt));
  });
  await sync();await expectRows(initialIds);
  async function malformed(change){
    await phone.duringListFailure(async route=>{
      const response=await route.fetch({maxRedirects:0}),json=await response.json();
      change(json);
      return route.fulfill({response,json});
    },async()=>{
      await click('#fwRefresh');await wait('#fwNotice.fwError');await hidden('.fwRow');
      assert.ok(!(await p.textContent('#followingPage')).includes(prompt));
      await sync();await wait('#fwNotice.fwError');await hidden('.fwRow');
    });
    await sync();await expectRows(initialIds);
  }
  await malformed(json=>{json.items[0].prompt=prompt;});
  for(const [id,warning] of [[done,'unknown'],[done,['empty']],[review,'truncated']]){
    await malformed(json=>{json.items.find(j=>j.id===id).outputWarning=warning;});
  }

  // The write is committed, but the network drops its response. Recover the
  // visible state by reading without replaying the acknowledgment.
  const oldCount=writes.length;
  phone.next('POST',async route=>{
    const response=await route.fetch({maxRedirects:0});
    assert.equal(response.status(),200);
    assert.equal((await response.json()).changed,1);
    return route.abort();
  });
  await click(row(running)+' .fwSeen');
  await wait(unread(running,false));await desk.sync();await desk.wait(unread(running,false));
  assert.equal(writes.length,oldCount+1);assert.equal(writes.at(-1).body.action,'seen');
  assert.equal((await api(owner)).unread,1);
  await delayed(phone,'GET','#fwRefresh',async()=>{
    await phone.disconnect(true);await wait('#warning');await hidden('.fwRow');
  });
  await hidden('.fwRow');await phone.ready();await phone.disconnect(false);
  await hidden('#warning');await expectRows(initialIds);
  assert.deepEqual(snapshot(),stable);
  console.log('PASS transient list failure, malformed payload, in-flight disconnect, dropped write response and automatic reconciliation');

  // A delayed authenticated response must not repaint a new user's screen.
  const other=await seed(peerTitle,false,pool.access.identity('other'),peer);
  await delayed(phone,'GET','#fwRefresh',async()=>{
    await phone.switchTo(peer);await expectRows([other]);
  });
  await expectRows([other]);assert.ok(!(await p.textContent('#followingPage')).includes(title));
  assert.equal(await p.inputValue('#fwQ'),'');
  await delayed(phone,'POST',row(other)+' .fwRemove',async()=>{
    await phone.switchTo(owner);await expectRows(initialIds);
  });
  await expectRows(initialIds);
  assert.equal((await api(peer)).total,0);
  assert.ok(!(await p.textContent('#followingPage')).includes(peerTitle));
  assert.equal(await p.isVisible('#fwNotice'),false);
  await phone.switchTo(viewer);await hidden('#followingPage');
  await phone.navigate('jobs');await hidden('#followingLink');await hidden('#followBadge');
  await click('#quickOpen');await p.fill('#quickQ','我的关注');
  assert.equal(await p.locator('[data-quick-id=following]').count(),0);
  await p.keyboard.press('Escape');await hidden('#quickQ');
  assert.deepEqual(snapshot().filter(j=>j.id!==other),stable);
  console.log('PASS quick navigation, background and offline clearing, reconnect, delayed list after account switch and viewer isolation');

  const own=jobInputs.submit(master,{title:'管理组简报',prompt,agent:'writer'},randomUUID()).id;
  const last=snapshot();
  await phone.switchTo(admin);await phone.navigate('jobs');
  assert.equal(await p.textContent('#navJobsLabel'),'任务队列');
  const inspect=async id=>{
    await click('.table [data-action=job][data-id="'+id+'"]');
    await wait('#detail[open]');
    await p.waitForFunction(id=>document.querySelector('#detailBody').textContent.includes(id),id);
  };
  await inspect(first);
  assert.equal(await p.locator('#detail [data-follow-id]').count(),0);
  await close();await inspect(own);await fit('administrator detail');
  await wait(toggle(own)+'[aria-pressed=false]');
  assert.equal((await save(toggle(own),'follow')).id,own);
  await wait(toggle(own)+'[aria-pressed=true]');
  assert.equal((await save(toggle(own),'unfollow')).items[0].id,own);
  await wait(toggle(own)+'[aria-pressed=false]');await close();
  assert.equal((await api(admin)).total,0);
  assert.equal((await api(owner)).total,initialIds.length);
  assert.equal(writes.filter(w=>w.path==='/api/jobs').length,1);
  assert.deepEqual(snapshot(),last);
  await phone.privacy();await desk.privacy();
  console.log('PASS administrator follows own jobs only, no duplicate dispatch and no changes to underlying tasks');
}

try{
  server.listen(0,'127.0.0.1');await once(server,'listening');
  base='http://127.0.0.1:'+server.address().port;
  browser=await launchPhone(tmp);
  await exercise();
}finally{
  await browser?.close();
  server.closeAllConnections();
  await new Promise(resolve=>server.close(resolve));
  rmSync(tmp,{recursive:true,force:true});
}
