// Exercise the actual heartbeat and staff state endpoints. The control plane,
// registrations, clock and Worker payloads never leave this loopback fixture.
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
const tmp=mkdtempSync(join(root,'connections-'));
process.env.TMPDIR=tmp;
const key=()=>randomBytes(32).toString('base64url');
const servers=[];
const desktop={width:1440,height:1228},phone={width:440,height:956},small={width:320,height:658};
const node=i=>'mini-'+String(i).padStart(2,'0');
const fp=i=>i.toString(16).padStart(64,'a');
const old='1.0.0-rc.26';
const names=['上海编辑室','杭州内容中心','','北京数字工坊','深圳创作室','苏州研发中心','','成都运营部'];
const department='内容运营部';
const extra='north-'.padEnd(64,'n');
let browser;

async function fixture(){
  let now=Date.parse('2027-04-22T09:30:00+08:00');
  const admin=key(),workers=Object.fromEntries(names.map((_,i)=>[node(i+1),key()]));
  const {server,pool,fleet}=createPoolServer({admin,workers:{...workers},file:':memory:',clock:()=>now,recoveryEnv:{},accountingEnv:{}});
  servers.push(server);
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  const issue=(id,role,options={})=>pool.access.issue({id,role,...options},master).token;
  const operator=issue('shift','operator'),viewer=issue('observer','viewer');
  const employee=issue('member','employee',{department,agents:['writer']});
  const secrets=[admin,employee,operator,viewer,...Object.values(workers),
    'private-','internal-','hidden-host','secret-log','a'.repeat(48)];
  const clean=value=>secrets.every(s=>!value.includes(s));
  async function api(path,body,token=admin,status=200,code=null){
    const response=await fetch(base+'/api/'+path,{method:body?'POST':'GET',redirect:'error',
      headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:body&&JSON.stringify(body)});
    assert.equal(response.status,status,path);
    assert.equal(response.headers.get('x-clawpool-heartbeat'),code);
    return response.json();
  }
  const beat=(i,patch={},status=200,code=null)=>{
    const id=typeof i==='number'?node(i):i;
    const machine={fingerprint:fp(typeof i==='number'?i:100),hostname:'hidden-host',managed:true,
      gateway:true,ready:true,version:'2026.12.14',checkedAt:now,skills:[],agents:[{id:'writer',skills:[]}]};
    return api('worker/heartbeat',{id,instance:'private-'+id.slice(0,32),workerVersion:releaseVersion,
      slots:3,agents:['writer'],tags:[],memory:33,cpu:12,running:[],mock:false,...patch,
      machine:patch.machine===null?null:{...machine,...patch.machine}},workers[id],status,code);
  };
  // One offline device, one recovered restart and one still-conflicting new
  // process. Accepted and rejected reports must not overwrite each other.
  const next={instance:'internal-new'};
  await beat(6,{workerVersion:old});
  now+=7*60_000;
  await beat(4,{workerVersion:old});
  now+=4_000;
  await beat(4,next,409,'instance_busy');
  now+=17_000;
  await beat(4,next);
  await beat(2);
  await beat(2,{...next,machine:{fingerprint:fp(91)}},409,'fingerprint_changed');
  await beat(3,{machine:{fingerprint:fp(2)}},409,'device_duplicate');
  now+=1_000;
  await beat(1,{workerVersion:old});
  now+=4_000;
  await beat(1,next,409,'instance_busy');
  now+=4_000;
  await beat(1,{workerVersion:old});
  now+=4_000;
  await beat(1,next,409,'instance_busy');
  await beat(5,{workerVersion:undefined,machine:{gateway:false}});
  await beat(8);
  for(const [i,name] of names.entries())if(name)
    fleet.settings(node(i+1),{name,department:i<2?department:'企业服务部'});
  const check=async()=>{
    const state=await api('state');
    assert.equal(state.workerConnections.length,4);
    assert.ok(clean(JSON.stringify(state.workerConnections)));
    const conflict=state.workerConnections.find(r=>r.id===node(1));
    const prior=state.nodes.find(r=>r.id===node(1));
    assert.ok(prior.online&&prior.workerVersion===old);
    assert.deepEqual([conflict.code,conflict.count,conflict.version,conflict.recoveredAt],
      ['instance_busy',2,releaseVersion,null]);
    assert.equal(conflict.retryAt,prior.lastSeen+20_001);
    assert.ok(state.workerConnections.find(r=>r.id===node(4)).recoveredAt);
    assert.ok(!state.nodes.some(r=>r.id===node(3)));
    for(const token of [employee,viewer])assert.ok(!Object.hasOwn(await api('state',null,token),'workerConnections'));
    assert.deepEqual((await api('state',null,operator)).workerConnections,state.workerConnections);
  };
  const boundary=async()=>{
    now+=16_000;
    await beat(1,next,409,'instance_busy'); // exactly 20 seconds after the accepted heartbeat
  };
  const recover=async()=>{
    now++;
    await beat(1,next);
    const state=await api('state');
    const event=state.workerConnections.find(r=>r.id===node(1));
    assert.deepEqual([event.count,event.lastAt,event.recoveredAt],[3,now-1,now]);
  };
  const extend=async()=>{
    const ids=[...Array.from({length:15},(_,i)=>node(i+9)),extra];
    const {invitations}=await api('invitations',{ids},admin,201);
    for(const invitation of invitations){
      const {token}=await api('enroll',invitation,'');
      workers[invitation.id]=token;secrets.push(token,invitation.code);
    }
    // Reproduce a paused placeholder retained after disaster recovery. Its
    // old name and group cannot identify a newly registered device.
    await beat(14);
    fleet.settings(node(14),{name:'private-company',group:'private-group',department:'private-department'});
    pool.sql('UPDATE nodes SET lastSeen=0,paused=1 WHERE id=?').run(node(14));
    pool.sql('UPDATE inventory SET fingerprint=NULL,instance=NULL,machine=NULL WHERE node=?').run(node(14));
    await beat(9);
    await beat(9,{machine:null},409,'protocol_old');
    await beat(10,{agents:['editor']},400,'agent_mismatch');
    await beat(11,{receipt:{id:'internal-receipt',ok:false,message:'secret-log'}},409,'receipt_mismatch');
    await beat(12,{mock:true},403,'mock_mismatch');
    await beat(13,{slots:0},400,'invalid_report');
    await beat(extra);
    fleet.settings(extra,{name:'组'.repeat(64),department:'d'.repeat(64)});
    await beat(extra,next,409,'instance_busy');
    return [...Object.keys(workers)].sort();
  };
  return {base,admin,operator,viewer,employee,api,clean,check,boundary,recover,extend,
    expire:()=>{now+=30*60_000;},revoke:()=>api('users/shift/revoke',{})};
}

const row=i=>'.cnRow[data-id="'+(typeof i==='number'?node(i):i)+'"]';
const filter=state=>'#cnSummary button[data-state="'+state+'"]';
async function exercise(mobile){
  const f=await fixture();
  await f.check();
  const page=await browser.newPage({viewport:mobile?phone:desktop,hasTouch:mobile,isMobile:mobile,
    timezoneId:'Asia/Shanghai',serviceWorkers:'block'});
  page.setDefaultTimeout(8000);
  const errors=[];
  let offline=false,legacy=false;
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',async route=>{
    const req=route.request(),address=req.url();
    if(!address.startsWith(f.base+'/')||!f.clean(address)||req.method()!=='GET'){
      errors.push('unexpected destination or write');return route.abort();
    }
    if(address===f.base+'/api/state'){
      if(offline)return route.abort();
      if(legacy){
        // Older snapshots did not report rejections, and some did not
        // include registrations. Absence of evidence must not report zero.
        const reply=await route.fetch({maxRedirects:0});
        const data=await reply.json();
        delete data.workerConnections;delete data.registeredNodes;
        return route.fulfill({response:reply,json:data});
      }
    }
    return route.continue();
  });
  const wait=s=>page.locator(s).first().waitFor({state:'visible'});
  const hidden=s=>page.locator(s).first().waitFor({state:'hidden'});
  const click=s=>page.locator(s).first()[mobile?'tap':'click']();
  const text=s=>page.locator(s).first().innerText();
  const ready=()=>page.waitForFunction(()=>!syncing&&!submitting);
  const refresh=async()=>{await ready();await page.evaluate(()=>refresh(false));await ready();};
  const login=async token=>{
    await page.fill('#login input',token);await click('#login [type=submit]');await wait('#shell');await ready();
  };
  const navigate=async hash=>{
    await page.evaluate(hash=>{location.hash=hash;},hash);
    await page.waitForFunction(()=>!syncing&&page===(canOpen(location.hash.slice(1).split('/')[0])?
      location.hash.slice(1).split('/')[0]:role()==='employee'?(location.hash==='#overview'?'workbench':'jobs'):'overview'));
  };
  const fit=async label=>{
    const issues=await page.evaluate(()=>[document.documentElement,...document.querySelectorAll(
      '#workspace,#cnPage,#cnPage :is(form,label,article,div,p,section,button,a,small,span,b,strong,summary,details)')]
      .filter(e=>e.clientWidth&&e.scrollWidth>e.clientWidth+2).map(e=>[e.id||e.className||e.tagName,e.scrollWidth,e.clientWidth]));
    assert.deepEqual(issues,[],label+' overflow');
  };
  const ids=()=>page.locator('.cnRow').evaluateAll(els=>els.map(el=>el.dataset.id));
  const rows=async list=>{
    const expected=list.map(i=>typeof i==='number'?node(i):i).sort();
    assert.deepEqual((await ids()).sort(),expected);
    assert.ok(f.clean(await page.innerHTML('#cnPage')));
  };
  const counters=async counts=>{
    for(const [state,count] of Object.entries(counts))
      assert.equal(await text(filter(state)+' strong'),String(count),state);
  };
  const outcome=async(i,code,recovered=false)=>{
    const s=row(i);
    assert.equal(await page.getAttribute(s,'data-code'),code);
    assert.equal(await page.getAttribute(s,'data-recovered'),String(recovered));
    assert.equal(await text(s+' .cnOutcome'),recovered?'同一实例已恢复':'恢复未确认');
    assert.ok((await text(s+' .cnHint')).trim());
  };
  const initial=[1,2,3,4,5,6,7,8];
  await page.goto(f.base+'/#nodes');await login(f.admin);
  assert.equal(await text('#cnNodes .cnCount'),'3');
  await click('#cnNodes');await wait('#cnPage');await ready();
  assert.equal(new URL(page.url()).hash,'#connections');
  assert.equal(await text('#title'),'接入诊断');
  await rows(initial);
  await counters({all:8,rejected:4,missing:2,offline:1,different:2,unknown:1});
  await outcome(1,'instance_busy');await outcome(2,'fingerprint_changed');
  await outcome(3,'device_duplicate');await outcome(4,'instance_busy',true);
  assert.equal(await text(row(1)+' .cnStatus'),'在线');
  assert.ok((await text(row(1)+' .cnWorker')).includes(old));
  assert.ok((await text(row(1)+' .cnAdvice')).includes(releaseVersion));
  assert.match(await text(row(1)+' .cnAdvice'),/2 次/);
  assert.match(await text(row(1)+' .cnHint'),/20 秒/);
  assert.match(await text(row(5)+' .cnWorker'),/网关 未确认/);
  assert.match(await text(row(6)+' .cnStatus'),/离线/);
  for(const i of [3,7]){
    assert.match(await text(row(i)+' .cnStatus'),/未报到/);
    assert.equal(await page.locator(row(i)+' .cnDevice').count(),0);
  }
  await fit('initial');
  if(process.argv.includes('--screenshots')){
    await page.mouse.move(1,1);
    await page.evaluate(()=>{document.activeElement?.blur();scrollTo(0,0);});
    await page.waitForTimeout(350);
    assert.ok(f.clean(await text('body')));
    const visible=mobile?row(1):'.cnRow:last-child';
    const original=page.viewportSize();
    const height=Math.ceil(await page.locator(visible).evaluate(el=>el.getBoundingClientRect().bottom))+(mobile?88:28);
    if(height>original.height)await page.setViewportSize({...original,height});
    assert.ok(await page.locator(visible).evaluate(el=>el.getBoundingClientRect().bottom<=innerHeight));
    await page.screenshot({path:join(import.meta.dirname,'../docs/images/connections'+(mobile?'-mobile':'')+'.png')});
    if(height>original.height)await page.setViewportSize(original);
  }
  if(mobile)for(const size of [small,{width:658,height:320},{width:768,height:920},small]){
    await page.setViewportSize(size);await fit('initial '+size.width);
  }
  await click('#cnGuide summary');await wait('#cnGuide p');await fit('expanded guide');
  await click('#cnGuide summary');
  for(const [state,expected] of Object.entries({
    rejected:[1,2,3,4],missing:[3,7],offline:[6],different:[1,6],unknown:[5],all:initial
  })){
    await click(filter(state));await rows(expected);
    assert.equal(await page.getAttribute(filter(state),'aria-pressed'),'true');
    await counters({all:8,rejected:4});
    if(state==='rejected'){
      await page.selectOption('#cnRecovery','unconfirmed');await rows([1,2,3]);await fit('pending');
      await page.selectOption('#cnRecovery','recovered');await rows([4]);await fit('recovered');
    }else await hidden('#cnRecovery');
  }
  for(const [q,list] of [[department,[1,2]],['MINI-03',[3]],[old,[1,6]],['未注册测试',[]]]){
    await page.fill('#cnQ',q);await rows(list);await counters({all:list.length});
  }
  await page.fill('#cnQ',department);await click(filter('different'));await rows([1]);
  await refresh();await rows([1]);
  assert.equal(await page.inputValue('#cnQ'),department);
  assert.ok(!page.url().includes(encodeURIComponent(department)));
  await click('#cnReset');await rows(initial);

  // Scope links and the overview triage shortcut must retain exactly the
  // specified device or recent rejections.
  await click(row(1)+' .cnDevice');await wait('#cnNode');
  assert.equal(new URL(page.url()).hash,'#nodes/'+node(1));
  await click('#cnNode');await wait('#cnAll');await rows([1]);await fit('device');
  assert.equal(new URL(page.url()).hash,'#connections/'+node(1));
  await click('#cnBack');await wait('#cnNode');await click('#cnNode');await wait('#cnAll');
  await click('#cnAll');await hidden('#cnAll');await rows(initial);
  await click('#cnBack');await wait('#cnNodes');
  await navigate('overview');await wait('#cnOverview');await click('#cnOverview');await wait('#cnPage');
  await rows([1,2,3]);await counters({all:8,rejected:4});
  assert.equal(await page.inputValue('#cnRecovery'),'unconfirmed');
  await page.selectOption('#cnRecovery','');await rows([1,2,3,4]);
  await click('#cnReset');await rows(initial);
  await page.fill('#cnQ',node(1));await click(filter('rejected'));
  offline=true;await refresh();await wait('#cnStale');await hidden('.cnRow');
  offline=false;await refresh();await hidden('#cnStale');await rows([1]);
  await f.boundary();await refresh();await outcome(1,'instance_busy');
  assert.match(await text(row(1)+' .cnHint'),/重复/);
  assert.equal(await text(row(1)+' .cnStatus'),'在线');
  await f.recover();await refresh();await rows([1]);await outcome(1,'instance_busy',true);
  assert.equal(await page.inputValue('#cnQ'),node(1));
  assert.equal(await page.getAttribute(filter('rejected'),'aria-pressed'),'true');
  assert.ok((await text(row(1)+' .cnWorker')).includes(releaseVersion));
  assert.match(await text(row(1)+' .cnAdvice'),/3 次/);
  await click('#cnReset');await counters({different:1,rejected:4});
  legacy=true;await refresh();await wait('#cnNotice');
  await counters({missing:'—',rejected:'—'});
  for(const state of ['rejected','missing'])assert.ok(await page.isDisabled(filter(state)));
  await rows([1,2,4,5,6,8]);
  legacy=false;await refresh();await hidden('#cnNotice');await rows(initial);

  const expected=await f.extend();await refresh();
  await counters({all:24,rejected:10,missing:16});
  await page.fill('#cnQ','private');await rows([]);
  await click('#cnReset');await click(filter('missing'));await wait(row(14));
  assert.match(await text(row(14)+' .cnStatus'),/未报到/);
  assert.ok(f.clean(await page.innerHTML('#cnPage')));
  await navigate('overview');await wait('#cnCapacityOverview');
  assert.doesNotMatch(await text('#content'),/private-company|private-department|private-group/);
  assert.equal(await page.locator('[data-action=resume][data-id=mini-14]').count(),0);
  await navigate('nodes');await wait('#nfRows');await page.fill('#search',node(14));
  assert.equal(await page.locator('#nfRows [data-node-id=mini-14]').count(),0);
  await navigate('connections');await wait('#cnSummary');
  await click('#cnReset');await fit('long labels and identifiers');
  const first=await ids();assert.equal(first.length,20);
  await click('#cnNext');assert.ok(await page.isDisabled('#cnNext'));
  const second=await ids();assert.equal(second.length,4);
  assert.deepEqual([...first,...second].sort(),expected);
  await refresh();await rows(second);
  await click('#cnPrev');await rows(first);
  await click(filter('rejected'));
  await rows([1,2,3,4,9,10,11,12,13,extra]);
  for(const [i,code] of ['protocol_old','agent_mismatch','receipt_mismatch','mock_mismatch','invalid_report'].entries())
    await outcome(i+9,code);
  await page.fill('#cnQ',extra);await rows([extra]);await fit('long filter');
  await f.api('nodes/'+extra+'/revoke',{});await refresh();await rows([]);
  await click('#cnReset');await counters({all:23,rejected:9});
  await navigate('connections/'+extra);await wait('#cnAll');await rows([]);
  await click('#cnAll');await hidden('#cnAll');
  await page.evaluate(()=>signOut());
  await hidden('#cnPage');await login(f.operator);await wait('#cnPage');
  await counters({all:23,rejected:9});
  await click(filter('rejected'));await outcome(10,'agent_mismatch');
  f.expire();await refresh();await rows([]);await counters({rejected:0});
  await click('#cnReset');await wait('.cnRow');
  await f.revoke();await refresh();await wait('#auth');
  assert.equal(await page.locator('#cnPage,.cnRow').count(),0);
  for(const token of [f.viewer,f.employee]){
    await login(token);
    for(const hash of ['nodes','nodes/'+node(1),'connections','connections/'+node(1),'overview']){
      await navigate(hash);
      assert.equal(await page.locator('#cnNodes,#cnNode,#cnPage,#cnOverview,.cnRow').count(),0);
    }
    await page.evaluate(()=>signOut());
  }
  assert.deepEqual(errors,[]);
  await page.close();
}

try{
  browser=await launchPhone(tmp);
  await exercise(false);await exercise(true);
  console.log('接入诊断通过。桌面与 320px 手机、24 个登记节点、8 类心跳拒绝、同一实例恢复、版本对比、离线重连与账号隔离。');
}finally{
  await browser?.close();
  for(const server of servers){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
  rmSync(tmp,{recursive:true,force:true});
}
