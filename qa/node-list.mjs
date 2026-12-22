// Disposable controller, synthetic heartbeats and jobs. The only allowed browser
// write is one explicitly confirmed intake change on two fixture nodes per run.
import {launchPhone} from './phone-browser.mjs';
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
const tmp=mkdtempSync(join(root,'node-list-'));
process.env.TMPDIR=tmp;
const key=()=>randomBytes(32).toString('base64url');
const ids=Array.from({length:61},(_,i)=>'mini-'+String(i+1).padStart(2,'0')+(i===60?'-'+'x'.repeat(56):''));
const pick=indices=>indices.map(i=>ids[i]);
const older='0.9.8',claw='2026.12.14',otherClaw='2026.11.23';
const departments=['零售运营部','品牌市场部','客户服务部'];
const groups=['通用办公','数据处理'];
const secret='只供模拟执行机读取的任务内容';
const servers=[];
let browser;

async function fixture(){
  let now=Date.parse('2027-04-16T02:36:00Z');
  const admin=key(),workers=Object.fromEntries(ids.map(id=>[id,key()]));
  const {server,pool,fleet}=createPoolServer({admin,workers,file:':memory:',clock:()=>now,
    accountingEnv:{},recoveryEnv:{}});
  servers.push(server);
  const issue=(id,role,extra={})=>pool.access.issue({id,role,...extra},master).token;
  const operator=issue('shift','operator'),viewer=issue('observer','viewer');
  const employee=issue('editor','employee',{department:departments[0],agents:['writer']});
  const department=i=>i===54?'':i===56?'=华东':i===59?'未分配':departments[i%3];
  const group=i=>i===53?'':groups[i%2];
  const name=i=>[2,42].includes(i)?'门店周报':i===60?'华东'.repeat(32):
    ['杭州','上海','深圳','北京','成都'][i%5]+['门店运营','市场分析','客户支持'][i%3]+' · '+ids[i].slice(-2);
  const reported=i=>i===10?['writer']:['writer',i%2?'analyst':'research',i===42?'report':'editor'];
  function beat(i,patch={}){
    const id=ids[i],offline=i===60,pending=[7,38].includes(i)?1:0;
    fleet.heartbeat({id,instance:'worker'+i,mock:false,slots:i===3?2:i===37?12:4,running:[],
      cpu:offline?100:i===15?92:i===28?91:12+i%13,
      memory:offline?100:i===25?88:i===28?87:30+i%25,
      tags:i===58?[]:[i<50?'office':'archive',i%2?'east':'south'],agents:reported(i),
      workerVersion:i===17?undefined:[9,31].includes(i)?older:releaseVersion,
      delivery:i===19?undefined:{pending,expired:i===30?1:0,fault:false,
        blocked:i===7,oldestAt:pending?now-5000:null},
      machine:{fingerprint:(i+1).toString(16).padStart(64,'0'),checkedAt:now,
        ready:true,gateway:i!==24,managed:true,chip:i%2?'Apple M4':'Apple M4 Pro',
        hostname:'studio-'+ids[i],diskFreeGB:offline?0:i===44?9.5:i===45?10:i===46?null:100,
        version:i===55?'':i===16?otherClaw:claw,skills:[],
        agents:reported(i).map(id=>({id,skills:[]}))},...patch});
  }
  // The oldest heartbeat also has the highest readings, which must not be
  // ranked as fresh CPU, memory or disk pressure.
  beat(60);now+=21_000;
  // Populate the sparklines with sample history for the documentation images.
  if(process.argv.includes('--screenshots')){
    for(let sample=0;sample<24;sample++){
      for(let i=0;i<60;i++)beat(i,{cpu:12+(i*3+sample*5+(sample%4)*2)%26,
        memory:28+((i*4)+Math.floor(sample/2)+sample%3)%18});
      now+=1000;
    }
  }
  for(const [i,id] of ids.entries()){
    if(i!==60)beat(i);
    fleet.settings(id,{name:name(i),department:department(i),group:group(i)});
  }
  pool.action(ids[8],'pause');
  fleet.agentSettings(ids[10],'writer',{roles:[],paused:false,limit:1},master.id);
  const privateData=[secret,admin,operator,employee,viewer,...Object.values(workers)];
  for(const i of [3,3,10]){
    const {id}=pool.access.job(master,{pin:ids[i],agent:'writer',prompt:secret});
    const {job}=pool.claim(ids[i]);
    assert.equal(job?.id,id);
    privateData.push(job.lease);
  }
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  return {admin,operator,employee,viewer,privateData,base,pool,beat,department};
}

async function exercise(mobile){
  const {admin,operator,employee,viewer,privateData,base,pool,beat,department}=await fixture();
  const paused=()=>pool.nodes().filter(n=>n.paused).map(n=>n.id);
  const viewport=mobile?{width:390,height:844}:{width:1440,height:1030};
  const p=await browser.newPage({viewport,isMobile:mobile,hasTouch:mobile,serviceWorkers:'block',timezoneId:'Asia/Shanghai'});
  p.setDefaultTimeout(7500);
  const errors=[],writes=[],dialogs=[];
  let allow=false,offline=false,omitted='';
  p.on('pageerror',e=>errors.push(e.message));
  p.on('dialog',d=>{
    dialogs.push(d.message());
    return allow?d.accept():d.dismiss();
  });
  await p.route('**/*',route=>{
    const r=route.request();
    if(!r.url().startsWith(base+'/'))return route.abort();
    if(offline){if(r.method()!=='GET')errors.push('Offline write attempted');return route.abort();}
    if(omitted&&r.method()==='GET'&&r.url()===base+'/api/state'){
      const id=omitted;
      return route.fetch({maxRedirects:0}).then(async response=>{
        const state=await response.json();
        state.nodes=state.nodes.filter(n=>n.id!==id);
        return route.fulfill({response,json:state});
      });
    }
    if(r.method()==='GET')return route.continue();
    if(!allow||writes.length||r.method()!=='POST'||r.url()!==base+'/api/nodes/intake'){
      errors.push('Unexpected browser write');return route.abort();
    }
    writes.push(r.postDataJSON());
    return route.continue();
  });
  const wait=s=>p.locator(s).first().waitFor({state:'visible'});
  const hidden=s=>p.locator(s).first().waitFor({state:'hidden'});
  const click=s=>p.locator(s).first()[mobile?'tap':'click']();
  const count=s=>p.locator(s).count();
  const text=s=>p.locator(s).first().innerText();
  const value=s=>p.inputValue(s);
  const ready=()=>p.waitForFunction(()=>!syncing&&!submitting);
  const refresh=async()=>{await ready();await p.evaluate(()=>refresh(false));await ready();};
  const login=async token=>{
    await p.fill('#login [name=token]',token);
    await click('#login [type=submit]');await wait('#shell');await ready();
  };
  const fit=async label=>{
    const overflow=await p.evaluate(()=>[document.documentElement,...document.querySelectorAll(
      '#workspace,#nfList,#nfSummary,#nfFields,#nfRows,#nfRows .rackrow,.toolbar,#nfDialog[open],#nfDialog[open] :is(h2,article,section,div,button,li)')]
      .filter(e=>e.clientWidth&&e.scrollWidth>e.clientWidth+2).map(e=>[e.id||e.className||e.tagName,e.scrollWidth,e.clientWidth]));
    assert.deepEqual(overflow,[],label+' overflow '+p.viewportSize().width);
    assert.deepEqual(errors,[]);
  };
  const safe=async()=>{
    const rendered=await text('body');
    assert.ok(privateData.every(s=>!rendered.includes(s)),'Unexpected fixture data');
  };
  const rows='#nfRows .rackrow:not(.rackhead)';
  const selected='#nfDialog [data-nf-remove]';
  const box=i=>'[data-select-node="'+ids[i]+'"]';
  const remove=i=>'[data-nf-remove="'+ids[i]+'"]';
  const pause='[data-action=batchPause]';
  const byAttr=(s,attr)=>p.locator(s).evaluateAll((els,k)=>els.map(e=>e.getAttribute(k)),attr);
  const visible=()=>byAttr(rows,'data-node-id');
  const checkRows=async(expected,page=1)=>{
    assert.deepEqual(await visible(),expected.slice((page-1)*12,page*12));
    if(expected.length>12){
      assert.ok((await text('#nfPage')).replace(/\s/g,'').includes(page+'/'+Math.ceil(expected.length/12)));
    }
  };
  const more=async()=>{
    if(!await p.isVisible('#nfFields'))await click('#nfExpand');
    await wait('#nfFields');
  };
  const filter=async(name,option)=>{
    await more();const selector='#nf'+name;
    await p.selectOption(selector,option);
    assert.equal(await value(selector),option);
  };
  const reset=async()=>{await click('#nfReset');await checkRows(ids);};
  const review=async expected=>{
    if(!await p.isVisible('#nfDialog'))await click('#nfReview');
    await wait('#nfDialog[open]');
    assert.deepEqual((await byAttr(selected,'data-nf-remove')).sort(),[...expected].sort());
  };
  const closeReview=async()=>{await click('#nfClose');await hidden('#nfDialog');};
  async function screenshot(){
    if(!process.argv.includes('--screenshots')||process.argv.includes('--webkit'))return;
    if(mobile){
      await filter('Department','');
      await filter('Signal','different');
      await click('#nfExpand');await hidden('#nfFields');
      await checkRows(pick([9,31]));
    }
    await p.evaluate(async mobile=>{
      await document.fonts.ready;document.activeElement?.blur();
      const first=document.querySelector(mobile?'.nfPanel':'#nfList');
      window.scrollTo(0,Math.max(0,scrollY+first.getBoundingClientRect().top-16));
    },mobile);
    await p.mouse.move(1,1);await p.waitForTimeout(400);
    await safe();
    await p.screenshot({path:join(import.meta.dirname,'../docs/images/node-list'+(mobile?'-mobile':'')+'.png')});
    if(mobile){
      await filter('Signal','');
      await filter('Department','='+departments[0]);
    }
  }

  await p.goto(base+'/#nodes');
  await login(mobile?operator:admin);await wait('#nfList');
  await checkRows(ids);await fit('initial');await safe();
  assert.match(await text('#nfSummary'),/\b61\b/);
  assert.match(await text('#nfSummary'),/\b228\b/);
  assert.ok(await p.isDisabled('#nfPrev'));
  const seen=await visible();
  for(let page=2;page<=6;page++){
    await click('#nfNext');await checkRows(ids,page);
    seen.push(...await visible());
  }
  assert.deepEqual(seen,ids);assert.ok(await p.isDisabled('#nfNext'));
  await fit('long device name');
  await click('#nfPrev');await checkRows(ids,5);

  // Search all pages. Two devices can share a label but must have distinct controls.
  await p.fill('#search','门店周报');await checkRows(pick([2,42]));
  await p.fill('#search','STUDIO-MINI-43');await checkRows(pick([42]));
  await p.fill('#search','mini-99');await checkRows([]);
  await p.fill('#search','');
  for(const [name,option,indices] of [
    ['Department','=华东',[56]],['Department','未分配',[59]],['Department','',[54]],
    ['Group','',[53]],['Tag','',[58]],['Agent','report',[42]],
    ['Claw',otherClaw,[16]],['Claw','',[55]],['Worker',older,[9,31]],['Worker','',[17]]
  ]){
    await filter(name,'='+option);await checkRows(pick(indices));
    await filter(name,'');
  }
  // The only node reporting this version upgrades. A poll must never silently
  // widen a zero-match query to the rest of the fleet.
  await filter('Worker','='+older);
  beat(9,{workerVersion:releaseVersion});beat(31,{workerVersion:releaseVersion});
  await refresh();await checkRows([]);
  assert.equal(await value('#nfWorker'),'='+older);
  assert.ok(await p.isDisabled('#nfPickAll'));
  beat(9);beat(31);await refresh();
  await checkRows(pick([9,31]));await filter('Worker','');
  for(const [state,indices] of [['paused',[8]],['unhealthy',[7,24]],['offline',[60]]]){
    await p.selectOption('#status',state);await checkRows(pick(indices));
  }
  await p.selectOption('#status','');
  for(const [signal,indices] of [
    ['busy',[3,10]],['pressure',[15,25]],['disk',[44]],['different',[9,31]],
    ['unreported',[17]],['delivery',[7,38]]
  ]){
    await filter('Signal',signal);await checkRows(pick(indices));
  }
  await filter('Signal','free');
  await checkRows(ids.filter((_,i)=>![3,7,8,10,24,60].includes(i)));
  await filter('Signal','');
  assert.equal(await count('#nfGrants,#nfUpdateMode,#nfSignal option[value=commissioning]'),mobile?0:3);
  for(const [sort,first] of [['cpu',[15,28]],['memory',[25,28]],['free',[37,0]],['active',[3,10]],['disk',[44,45]],['seen',[60,0]]]){
    await filter('Sort',sort);assert.deepEqual((await visible()).slice(0,2),pick(first));
  }
  await click('#nfExpand');await hidden('#nfFields');
  await click('#nfApplied [data-nf-clear=sort]');await checkRows(ids);
  assert.equal(await value('#nfSort'),'');
  await filter('Department','='+departments[0]);
  await filter('Group','='+groups[0]);
  await filter('Tag','=office');
  await filter('Agent','=report');
  await filter('Claw','='+claw);
  await filter('Worker','='+releaseVersion);
  await filter('Signal','free');
  await p.fill('#search','周报');await p.selectOption('#status','online');
  await checkRows(pick([42]));
  await refresh();await checkRows(pick([42]));await fit('combined filters');
  await reset();
  assert.equal(await value('#search'),'');assert.equal(await value('#status'),'');
  console.log('PASS',mobile?'touch':'desktop','61 Macs across 6 pages, missing and exact metadata, version, pressure, disk, delivery, agent caps and ranks');

  // Heartbeats can change the ranking. Preserve the selected device identities
  // while the current page and the hidden count change.
  await filter('Sort','cpu');
  await click(box(28));
  if(mobile)await click(box(15));
  else{
    // Holding down the mouse while a heartbeat changes CPU ranking must not
    // select the replacement row that would otherwise slide under the pointer.
    const target=p.locator(box(15));
    await target.scrollIntoViewIfNeeded();
    const rect=await target.boundingBox();
    await p.mouse.move(rect.x+rect.width/2,rect.y+rect.height/2);
    await p.mouse.down();
    try{
      beat(15,{cpu:2});await refresh();
      assert.equal((await visible())[0],ids[15]);
    }finally{await p.mouse.up();}
  }
  beat(15,{cpu:2});await refresh();
  assert.ok(!(await visible()).includes(ids[15]));
  assert.equal(await p.isChecked(box(28)),true);
  assert.match(await text('#batchSize'),/已选 2 台.*隐藏的 1 台/);
  await review(pick([15,28]));
  // Review actions apply to the page that was shown when the dialog opened.
  beat(15);await refresh();
  assert.ok((await visible()).includes(ids[15]));
  await click('#nfDropHidden');await review(pick([28]));await closeReview();
  await reset();
  await click('[data-action=clearBatch]');await hidden('#nfReview');

  const scoped=ids.filter((_,i)=>department(i)===departments[0]);
  await filter('Department','='+departments[0]);
  await checkRows(scoped);
  await screenshot();
  if(mobile){
    for(const [width,height] of [[844,390],[320,640]]){
      await p.setViewportSize({width,height});await more();await fit('rotated filters');
    }
  }
  await click('#nfNext');await checkRows(scoped,2);
  await click(box(42));
  await click('#nfRows [data-action=node][data-id="'+ids[42]+'"]');
  await wait('.machine');assert.equal(new URL(p.url()).hash,'#nodes/'+ids[42]);
  await p.goBack();await wait('#nfList');await checkRows(scoped,2);
  await more();assert.equal(await value('#nfDepartment'),'='+departments[0]);
  await hidden('#nfReview');assert.equal(await count('[data-select-node]:checked'),0);
  await click('#nfRows [data-action=node][data-id="'+ids[42]+'"]');
  await wait('.machine');await click('a.back[href="#nodes"]');await wait('#nfList');await checkRows(scoped,2);
  await reset();await fit('returned list');
  // A device removed by someone else must not leave an actionable selection.
  await click(box(4));omitted=ids[4];await refresh();await wait('#nfMissing');
  assert.ok(await p.isDisabled(pause));await review(pick([4]));
  assert.ok((await text('#nfSelected')).includes('不在清单中'));
  await click(remove(4));await hidden('#nfDialog');await hidden('#nfMissing');
  omitted='';await refresh();await checkRows(ids);

  // A 50-node action must be all-or-nothing, even if the hidden device is
  // outside the current filter. The same union is allowed when it overlaps.
  await p.fill('#search',ids[60]);await click(box(60));await reset();
  await filter('Tag','=office');
  await click('#nfPickAll');
  await review(pick([60]));await fit('hidden long selection');
  await closeReview();
  await click('[data-action=clearBatch]');
  await click(box(0));await click('#nfPickAll');
  await review(ids.slice(0,50));await fit('review 50');
  await click('#nfDropHidden');await review(ids.slice(0,12));
  await click(remove(4));await review(ids.slice(0,12).filter(id=>id!==ids[4]));
  await closeReview();assert.equal(await p.isChecked(box(4)),false);
  await click('[data-action=clearBatch]');
  await reset();await click('#nfPickPage');
  await review(ids.slice(0,12));await closeReview();
  await click('#nfPickPage');await hidden('#nfReview');
  await click(box(1));await click('#nfNext');await click(box(13));
  await click(box(14));await review(pick([1,13,14]));
  await click(remove(13));await review(pick([1,14]));await closeReview();
  assert.match(await text('#batchSize'),/已选 2 台.*隐藏的 1 台/);
  await fit('batch');await safe();
  assert.deepEqual(writes,[]);assert.deepEqual(dialogs,[]);
  console.log('PASS heartbeat rerank, return from detail, page selection, atomic 50 limit, review, drop hidden and remove one');

  offline=true;
  await p.evaluate(()=>window.dispatchEvent(new Event('offline')));await wait('#warning');
  for(const s of [pause,'[data-action=batchCommand]','#nfPickPage','#nfPickAll',box(14)])
    assert.ok(await p.isDisabled(s),s);
  await p.evaluate(()=>document.querySelector('[data-action=batchPause]').click());
  assert.deepEqual(dialogs,[]);assert.deepEqual(writes,[]);
  await ready();offline=false;
  await p.evaluate(()=>window.dispatchEvent(new Event('online')));await hidden('#warning');await ready();
  await checkRows(ids,2);await review(pick([1,14]));await closeReview();
  await click(pause);await ready();
  assert.equal(dialogs.length,1);
  assert.ok(pick([1,14]).every(id=>dialogs[0].includes(id)));
  assert.ok(!dialogs[0].includes(ids[13]));
  assert.deepEqual(writes,[]);
  assert.deepEqual(paused(),pick([8]));
  allow=true;
  const [response]=await Promise.all([p.waitForResponse(r=>r.url()===base+'/api/nodes/intake'),click(pause)]);
  assert.equal(response.status(),200);
  await ready();allow=false;
  assert.deepEqual(dialogs,[dialogs[0],dialogs[0]]);
  assert.deepEqual(writes,[{ids:pick([1,14]),paused:true}]);
  assert.deepEqual(paused(),pick([1,8,14]));
  await hidden('#nfReview');
  assert.equal(await count('[data-select-node]:checked'),0);

  // A logout with the review open must drop both the selection and all filters.
  await p.fill('#search',ids[42]);await click(box(42));await review(pick([42]));
  await p.evaluate(()=>signOut());await hidden('#nfDialog');await login(viewer);
  await wait('#nfList');await more();await checkRows(ids);
  assert.equal(await value('#search'),'');
  assert.equal(await count('#nfGrants,#nfUpdateMode,#nfSignal option[value=commissioning],#nfSignal option[value=ceiling],#nfSignal option[value=startup]'),0);
  assert.equal(await count('[data-select-node],[data-nf-remove],#nfWorker,#nfSignal option[value=different],'+
    '#nfSignal option[value=unreported],#nfSignal option[value=delivery],[data-action=batchCommand],[data-action=batchPause]'),0);
  await hidden('#nfReview');await hidden('#nfPickAll');await hidden('#nfPickPage');
  await p.fill('#search',older);await checkRows([]);
  await p.fill('#search','');
  await filter('Signal','disk');await checkRows(pick([44]));await fit('viewer');await safe();
  await p.evaluate(()=>signOut());await login(employee);
  await wait('nav a[aria-current=page][href="#jobs"]');
  await hidden('nav a[href="#nodes"]');
  assert.equal(await count('#nfList,[data-nf-remove],[data-node-id],[data-select-node]'),0);
  assert.ok(!(await text('body')).includes(ids[42]));
  assert.equal(writes.length,1);assert.equal(dialogs.length,2);
  assert.deepEqual(errors,[]);
  console.log('PASS offline block, reconnect, cancelled then exact intake, viewer and employee isolation');
  await p.close();
}

try{
  browser=await launchPhone(tmp);
  await exercise(false);
  await exercise(true);
}finally{
  await browser?.close();
  for(const s of servers){
    s.closeAllConnections();
    await new Promise(resolve=>s.close(resolve));
  }
  rmSync(tmp,{recursive:true,force:true});
}
