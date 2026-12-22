// Local synthetic records only. Do not send any operations to a Mac.
import {controllerOffline,launchPhone} from './phone-browser.mjs';
import {createPoolServer} from '../lib/http.mjs';
import {saveBatch} from '../lib/operation-history.mjs';
import {master} from '../lib/access.mjs';
import {once} from 'node:events';
import {randomBytes,randomUUID} from 'node:crypto';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import assert from 'node:assert/strict';

const root=join(import.meta.dirname,'../.local/tmp');
mkdirSync(root,{recursive:true,mode:0o700});
const tmp=mkdtempSync(join(root,'operation-batches-'));
process.env.TMPDIR=tmp;
const key=()=>randomBytes(32).toString('base64url');
const desktop={width:1440,height:1050},phone={width:402,height:874},small={width:320,height:658};
const row=id=>'.obRow[data-batch="'+id+'"]';
const filter=k=>'[data-ob-filter="'+k+'"]';
const list='commands/batches';
const servers=[];
let browser;

async function fixture(){
  const now=Date.parse('2027-04-16T01:50:00Z');
  const admin=key(),node='mini-01',workers={[node]:key()};
  const {server,pool,fleet}=createPoolServer({admin,workers,file:':memory:',clock:()=>now,recoveryEnv:{},accountingEnv:{}});
  servers.push(server);
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  const issue=(id,role,extra={})=>pool.access.issue({id,role,...extra},master).token;
  const operator=issue('operations','operator'),viewer=issue('observer','viewer');
  const employee=issue('desk-a','employee',{agents:['writer'],department:'市场部'});
  fleet.heartbeat({id:node,instance:node,mock:false,agents:['writer'],tags:[],slots:4,running:[],cpu:15,memory:33,
    machine:{fingerprint:'a'.repeat(64),hostname:'private-host',ready:true,gateway:true,managed:true,checkedAt:now,
      skills:[],agents:[{id:'writer'}]}});
  const insert=pool.sql('INSERT INTO operations(id,node,kind,args,status,actor,createdAt,updatedAt,message) VALUES(?,?,?,?,?,?,?,?,?)');
  let seq=0;
  function seed(kind,states,actor='operations',prefix='mini-'){
    const createdAt=now-5*60000-++seq*120000,batchId=randomUUID();
    const members=states.map((status,i)=>{
      const id=randomUUID(),device=prefix+String(i+1).padStart(2,'0');
      insert.run(id,device,kind,'{}',status,actor,createdAt,now-seq*6000-i,'private-message');
      return {id,node:device,status};
    });
    saveBatch(pool,{key:'private-request-'+seq,fingerprint:null},actor,batchId,'pending',members.map(m=>m.id));
    return {batchId,members};
  }
  const mixed=seed('upgrade',['done','done','done','running','failed','review']);
  const pending=seed('backup',['pending','pending','queued','done'],'admin','studio-');
  seed('probe',['done','done','done','done','done','done','done','done'],'admin','cloud-');
  seed('gateway.restart',['running','running','cancelled','rejected'],'operations','field-');
  const long=seed('agent.skills',['done'],'x'.repeat(64),'z'.repeat(62));
  const large=seed('backup',Array.from({length:50},(_,i)=>i===49?'failed':'done'),'operations','office-');
  for(let i=0;i<16;i++)seed('probe',['done'],'operations','west-'+String(i).padStart(2,'0')+'-');
  const stats=()=>pool.sql('SELECT id,node,status,updatedAt FROM operations ORDER BY rowid').all();
  const settle=()=>pool.sql("UPDATE operations SET status='done',updatedAt=? WHERE id=?").run(now-1,mixed.members[3].id);
  const safe=value=>![admin,operator,employee,viewer,...Object.values(workers),'private-','cp_'+'x'.repeat(43)].some(s=>value.includes(s));
  return {base,node,mixed,pending,long,large,admin,operator,viewer,employee,stats,safe,settle};
}

async function exercise(mobile){
  const {base,node,mixed,pending,long,large,admin,operator,viewer,employee,stats,safe,settle}=await fixture();
  const p=await browser.newPage({isMobile:mobile,hasTouch:mobile,viewport:mobile?phone:desktop,
    timezoneId:'Asia/Shanghai',serviceWorkers:'block'});
  p.setDefaultTimeout(10000);
  const issues=[],reads=[],history=[];
  let malformed=null,slow=null;
  p.on('pageerror',e=>issues.push(e.message));
  await p.route('**/*',async route=>{
    const req=route.request(),url=req.url();
    if(!url.startsWith(base+'/')){issues.push('Off-origin request');return route.abort();}
    if(!safe(url+(req.postData()||'')))issues.push('Sensitive request');
    if(req.method()==='GET')return route.continue();
    if(req.method()==='POST'&&url===base+'/api/commands/history'){
      history.push(req.postDataJSON());return route.continue();
    }
    if(req.method()!=='POST'||url!==base+'/api/'+list){issues.push('Unexpected operation '+url);return route.abort();}
    const body=req.postDataJSON();
    reads.push(body);
    if(slow){
      const hold=slow;slow=null;
      const response=await route.fetch();
      hold.sent.resolve();await hold.release.promise;
      await route.fulfill({response});hold.done.resolve();
      return;
    }
    if(malformed){
      const modify=malformed;malformed=null;
      const resp=await route.fetch(),data=await resp.json();
      modify(data);
      return route.fulfill({response:resp,json:data});
    }
    return route.continue();
  });
  const click=s=>p.locator(s).first()[mobile?'tap':'click']();
  const wait=s=>p.locator(s).first().waitFor({state:'visible'});
  const hidden=s=>p.locator(s).first().waitFor({state:'hidden'});
  const text=s=>p.locator(s).first().innerText();
  const size=async(width,height)=>{await p.setViewportSize({width,height});await fit(width+'px');};
  const fit=async label=>{
    const overflow=await p.evaluate(()=>[document.documentElement,...document.querySelectorAll(
      '#obPage,#obPage :is(div,article,h2,h3,button,small,label,b,span,strong)')]
      .filter(e=>e.clientWidth&&e.scrollWidth>e.clientWidth+2).map(e=>[e.id||e.className||e.tagName,e.scrollWidth,e.clientWidth]));
    assert.deepEqual(overflow,[],label+' overflow');
    if(mobile&&p.viewportSize().width<=820){
      const tiny=await p.locator('#obPage button').evaluateAll(buttons=>buttons.filter(b=>b.offsetWidth&&b.getBoundingClientRect().height<43.9).map(b=>b.id||b.className));
      assert.deepEqual(tiny,[],label+' tap targets');
    }
    assert.ok(safe(await text('#obPage')));
  };
  const nav=hash=>p.evaluate(hash=>{location.hash=hash;},hash);
  const ready=()=>p.waitForFunction(()=>!syncing&&!submitting);
  const login=async token=>{
    await p.fill('#login [name=token]',token);
    await click('#login [type=submit]');await wait('#shell');await ready();
  };
  const switchTo=async token=>{await p.evaluate(()=>signOut());await login(token);};
  const read=async(trigger,filters={})=>{
    const expected={page:1,q:'',node:'',mine:false,filter:'',...filters};
    const [response]=await Promise.all([
      p.waitForResponse(r=>r.url()===base+'/api/'+list&&Object.entries(expected).every(([key,value])=>r.request().postDataJSON()[key]===value)),
      typeof trigger==='string'?click(trigger):trigger()
    ]);
    assert.deepEqual(response.request().postDataJSON(),expected);
    assert.equal(response.status(),200);
    const data=await response.json();
    assert.ok(safe(JSON.stringify(data)));
    await wait('#obList');
    await p.waitForFunction(ids=>{
      const shown=Array.from(document.querySelectorAll('.obRow'),r=>r.dataset.batch);
      return shown.length===ids.length&&shown.every((id,i)=>id===ids[i]);
    },data.items.map(r=>r.batchId));
    await ready();
    for(const [key,n] of Object.entries(data.counts))assert.equal(await text(filter(key)+' strong'),String(n));
    const pressed=filters.filter||'all';
    assert.equal(await p.getAttribute(filter(pressed),'aria-pressed'),'true');
    await fit('query');
    return data;
  };
  const members=()=>p.locator('.obMember').evaluateAll(rows=>rows.map(r=>[r.dataset.node,r.dataset.state]));
  const screenshot=async()=>{
    if(!process.argv.includes('--screenshots'))return;
    await p.evaluate(()=>{document.activeElement?.blur();window.scrollTo(0,0);});
    await p.mouse.move(1,1);await p.waitForTimeout(450);
    await p.screenshot({path:join(import.meta.dirname,'../docs/images/operation-batches'+(mobile?'-mobile':'')+'.png')});
  };

  let original=stats();
  await p.goto(base+'/#commands');await login(admin);
  const data=await read('#opBatches');
  assert.deepEqual(data.counts,{all:22,active:3,attention:3,pending:1,done:18});
  assert.equal(data.items[0].batchId,mixed.batchId);
  assert.equal(await p.locator('.obRow').count(),10);
  await click(row(mixed.batchId)+' button[data-state=failed]');
  assert.deepEqual(await members(),[['mini-05','failed']]);
  await fit('expanded');await screenshot();
  if(mobile){
    for(const {width,height} of [small,{width:375,height:812},{width:390,height:844},{width:716,height:380},{width:820,height:940},small])await size(width,height);
  }
  await click('.obShowAll');
  assert.deepEqual(await members(),mixed.members.map(m=>[m.node,m.status]));
  await click('.obCollapse');
  await hidden('.obMembers');
  await click(row(long.batchId)+' .obExpand');await fit('long IDs');await click('.obCollapse');
  await click(row(large.batchId)+' .obExpand');
  assert.equal(await p.locator('.obMember').count(),50);
  await click(row(large.batchId)+' button[data-state=failed]');
  assert.deepEqual(await members(),[['office-50','failed']]);
  // A member near the end of a large batch is outside the first history page.
  const failed=large.members.at(-1);
  await click('.obInspectOne');await wait('#opDetail');
  assert.equal(await p.inputValue('#opNode'),failed.node);
  assert.equal(await p.inputValue('#opBatch'),large.batchId);
  assert.deepEqual(await p.locator('.opRow').evaluateAll(rows=>rows.map(r=>r.dataset.id)),[failed.id]);
  assert.equal(await p.getAttribute('#opDetail','data-id'),failed.id);
  assert.equal(p.url(),base+'/#commands');
  await click('#opClose');await hidden('#opDialog');
  await read(()=>p.evaluate(()=>window.history.back()));
  assert.deepEqual(await members(),[['office-50','failed']]);
  assert.equal(await p.evaluate(()=>document.activeElement.dataset.member),failed.id);
  await click('.obCollapse');
  const second=await read('#obNext',{page:2}),last=await read('#obNext',{page:3});
  assert.equal(new Set([...data.items,...second.items,...last.items].map(r=>r.batchId)).size,22);
  await read('#obPrev',{page:2});
  await read('#obFirst');
  await read(filter('active'),{filter:'active'});
  await read(filter('pending'),{filter:'pending'});
  await read(filter('attention'),{filter:'attention'});
  await read(filter('done'),{filter:'done'});
  await read('#obReset');
  const own=await read('#obMine',{mine:true});
  assert.deepEqual(own.items.map(r=>r.batchId),[pending.batchId,data.items[2].batchId]);
  await read('#obMine');
  console.log('PASS',mobile?'touch':'desktop','batch filters, 22 batches, 50 devices, exact failed member, long IDs and responsive layout');
  const q=mixed.members[4].id;
  await p.fill('#obQ',' '+q+' ');await hidden('.obRow');
  assert.equal((await read('#obSearch',{q})).items[0].members.length,6);
  await read(filter('attention'),{q,filter:'attention'});
  await click(row(mixed.batchId)+' button[data-state=failed]');
  await click('.obInspect');
  await wait('#opPage .opRow');
  assert.equal(await p.inputValue('#opBatch'),mixed.batchId);
  assert.equal(history.at(-1).batchId,mixed.batchId);
  assert.equal(await p.locator('.opRow').count(),6);
  assert.equal(p.url(),base+'/#commands');
  // Walk the full browser history. Each entry must preserve its own scope,
  // even when a single Mac has several different operations.
  await click('.opSubject a');await wait('#opSlot #opPage .opRow');
  assert.equal(new URL(p.url()).hash,'#nodes/mini-01/commands');
  assert.equal(history.at(-1).node,node);
  const exactBatch=async(direction)=>{
    await p.evaluate(direction=>window.history.go(direction),direction);
    await p.waitForFunction(()=>location.hash==='#commands'&&document.querySelector('#opBatch')?.value&&
      document.querySelectorAll('.opRow').length===6);
    assert.equal(await p.inputValue('#opBatch'),mixed.batchId);
    assert.equal(history.at(-1).batchId,mixed.batchId);
    assert.equal(history.at(-1).node,'');
    assert.ok(!await p.evaluate(id=>JSON.stringify([localStorage,sessionStorage,window.history.state]).includes(id),mixed.batchId));
  };
  await exactBatch(-1);
  await read(()=>p.evaluate(()=>window.history.back()),{q,filter:'attention'});
  await exactBatch(1);
  await read(()=>p.evaluate(()=>window.history.back()),{q,filter:'attention'});
  console.log('PASS',mobile?'touch':'desktop','browser Back and Forward retain batch scope through a device visit');
  assert.equal(await p.inputValue('#obQ'),q);
  assert.deepEqual(await members(),[['mini-05','failed']]);
  assert.equal(await p.evaluate(()=>document.activeElement.classList.contains('obInspect')),true);
  assert.equal(p.url(),base+'/#operationBatches');
  assert.ok(!await p.evaluate(q=>JSON.stringify([localStorage,sessionStorage,history.state]).includes(q),q));

  const prior=reads.length;
  for(const forbidden of ['cp_'+'x'.repeat(43),'tk_'+'x'.repeat(29),'y'.repeat(121),'abc\u200Dxyz']){
    await p.fill('#obQ',forbidden);await click('#obSearch');
    assert.equal(await p.inputValue('#obQ'),'');
    assert.match(await text('#obResults'),/令牌/);
  }
  assert.equal(reads.length,prior);
  await p.fill('#obQ','x'.repeat(43));await click('#obSearch');
  await p.waitForFunction(()=>document.querySelector('#obResults')?.textContent.includes('已清除'));
  assert.equal(await p.inputValue('#obQ'),'');
  await p.evaluate(()=>refresh(true));
  assert.equal(reads.length,prior+1);
  await read('#obReset');
  await p.fill('#obQ','absent');assert.equal((await read('#obSearch',{q:'absent'})).total,0);
  await wait('#obList .empty');

  await nav('nodes/'+node+'/commands');await wait('#opBatches');
  assert.equal((await read('#opBatches',{node})).total,1);
  await click(row(mixed.batchId)+' .obExpand');
  assert.equal((await members()).length,6);
  assert.equal(await text('.obMember[data-node="'+node+'"] em'),'当前设备');
  await p.fill('#obQ','MINI-05');
  await read('#obSearch',{node,q:'MINI-05'});
  await click('.obExpand');await fit('node');
  assert.equal((await members()).length,6);
  const countBeforeInvalid=reads.length;
  for(const invalid of ['/', '/mini-01/extra','/%2Fmini-01','/tk_'+'x'.repeat(29)]){
    await nav('operationBatches'+invalid);
    await p.waitForFunction(()=>location.hash==='#operationBatches/invalid/');
    await wait('#obPage .empty');await hidden('#obList');
  }
  assert.equal(reads.length,countBeforeInvalid);
  await read(()=>nav('operationBatches'));
  console.log('PASS',mobile?'touch':'desktop','exact history and back, search privacy, scoped batches, malformed links');

  await click(row(mixed.batchId)+' .obExpand');
  assert.equal((await members())[3][1],'running');
  assert.deepEqual(stats(),original);
  settle();original=stats();
  await p.evaluate(()=>refresh(false));
  await wait('.obMember[data-node=mini-04][data-state=done]');
  assert.equal((await members())[3][1],'done');

  for(const mutate of [
    data=>data.items[0].members.push({...data.items[0].members[0]}),
    data=>data.items[0].members[0].message='private-message',
    data=>data.items[0].members[0].status='invalid',
    data=>data.items[0].batchId='invalid',
    data=>data.counts.done=data.counts.all
  ]){
    malformed=mutate;
    await click('#obRefresh');await wait('#obRetry');await hidden('.obRow');
    await read('#obRetry');
  }
  // The state endpoint remains available while just the batch query fails.
  // The first network fault gets one automatic retry. Further failures must
  // leave a working manual button, without looping on every heartbeat.
  const batches=base+'/api/'+list;
  await p.route(batches,r=>r.abort(),{times:1});
  const recovered=p.waitForResponse(r=>r.url()===batches&&r.status()===200);
  await Promise.all([p.waitForEvent('requestfailed',req=>req.url()===batches),click('#obRefresh')]);
  await p.evaluate(()=>refresh(false));await recovered;await wait('#obList');
  assert.equal(await p.locator('.obRow').count(),10);
  let failures=0;
  const unavailable=route=>{failures++;return route.fulfill({status:503,json:{error:'try later'}});};
  await p.route(batches,unavailable);
  await click('#obRefresh');await wait('#obRetry');
  for(let i=0;i<3;i++){await p.evaluate(()=>refresh(false));await ready();}
  assert.equal(failures,2);
  await p.unroute(batches,unavailable);
  await read('#obRetry');
  console.log('PASS',mobile?'touch':'desktop','network-only failure recovers on poll, repeated outage stops after one automatic retry');
  const delay=async fn=>{
    const hold=slow={sent:Promise.withResolvers(),release:Promise.withResolvers(),done:Promise.withResolvers()};
    let timer;
    try{
      const fail=new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Delayed read timeout')),10000);});
      await click('#obRefresh');
      await Promise.race([hold.sent.promise,fail]);
      await fn();hold.release.resolve();await Promise.race([hold.done.promise,fail]);
      await p.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    }finally{hold.release.resolve();clearTimeout(timer);}
  };
  await delay(()=>read(filter('attention'),{filter:'attention'}));
  assert.equal(await p.locator('.obRow').count(),3);
  await delay(async()=>{
    await controllerOffline(p,true);
    await hidden('.obRow');await wait('#warning');
  });
  await hidden('.obRow');
  await read(()=>controllerOffline(p,false),{filter:'attention'});
  const hiddenPage=value=>p.evaluate(hidden=>{
    Object.defineProperty(document,'hidden',{configurable:true,value:hidden});
    document.dispatchEvent(new Event('visibilitychange'));
  },value);
  await delay(()=>hiddenPage(true));
  await hidden('.obRow');
  await read(()=>hiddenPage(false),{filter:'attention'});
  console.log('PASS',mobile?'touch':'desktop','polling, invalid data, old responses, disconnection and foreground recovery');

  await delay(()=>read(()=>switchTo(operator)));
  assert.equal(await p.inputValue('#obQ'),'');
  assert.equal(await p.locator('.obRow').count(),10);
  assert.equal((await read('#obMine',{mine:true})).total,19);
  const authorized=reads.length;
  await switchTo(employee);await hidden('#obPage');
  await switchTo(viewer);await hidden('#obPage');
  assert.equal(reads.length,authorized);
  assert.deepEqual(stats(),original);
  assert.deepEqual(issues,[]);
  console.log('PASS',mobile?'touch':'desktop','logout during read, operator ownership, employee/viewer denied, no writes');
  await p.close();
}

try{
  browser=await launchPhone(tmp);
  await exercise(false);await exercise(true);
}finally{
  await browser?.close();
  for(const server of servers){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
  rmSync(tmp,{recursive:true,force:true});
}
