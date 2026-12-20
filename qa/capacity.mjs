// Run against actual registrations, policies and leases without calling a model.
import {launchPhone} from './phone-browser.mjs';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';
import {releaseVersion} from '../lib/protocol.mjs';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import assert from 'node:assert/strict';

const parent=join(import.meta.dirname,'../.local/tmp');
mkdirSync(parent,{recursive:true});
const tmp=mkdtempSync(join(parent,'capacity-'));
process.env.TMPDIR=tmp;
const key=()=>randomBytes(32).toString('base64url');
const id=i=>'mini-'+String(i).padStart(2,'0');
let browser;
async function test(mobile){
  let now=Date.parse('2027-05-06T01:35:00Z');
  const admin=key(),workers=Object.fromEntries(Array.from({length:8},(_,i)=>[id(i+1),key()]));
  const {pool,server,fleet}=createPoolServer({admin,workers,clock:()=>now,file:':memory:',recoveryEnv:{},accountingEnv:{}});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  const p=await browser.newPage({viewport:mobile?{width:414,height:1008}:{width:1440,height:1100},
    isMobile:mobile,hasTouch:mobile,timezoneId:'Asia/Shanghai',serviceWorkers:'block'});
  try{
    const account=(id,role,extra)=>pool.access.issue({id,role,...extra},master).token;
    const operator=account('duty','operator'),viewer=account('view','viewer');
    const employee=account('staff','employee',{department:'运营组',agents:['writer']});
    const beat=(i,agents=['writer'],slots=6,healthy=true,cpu=8)=>fleet.heartbeat({
      id:id(i),instance:'worker-'+i,mock:false,agents,slots,cpu,tags:[],running:[],memory:23,workerVersion:releaseVersion,
      machine:{fingerprint:String(i).repeat(64),hostname:'private-host',ready:healthy,gateway:healthy,
        checkedAt:now,agents:agents.map(id=>({id,skills:[]})),skills:[]}});
    const limit=(i,agent='writer')=>fleet.agentSettings(id(i),agent,{limit:1,paused:false,roles:['brief']},master.id);
    const occupy=i=>{
      const j=pool.create({agent:'writer',pin:id(i),prompt:'示例任务'}).id;
      const claimed=pool.claim(id(i)).job;
      assert.equal(claimed.id,j);return claimed;
    };
    let offline=false,legacy=false;
    const errors=[];
    p.setDefaultTimeout(9000);
    p.on('pageerror',e=>errors.push(e.message));
    await p.route('**/*',async r=>{
      const req=r.request(),url=req.url();
      if(req.method()!=='GET'||!url.startsWith(base+'/')){errors.push('unexpected request');return r.abort();}
      if(url===base+'/api/state'){
        if(offline)return r.abort();
        if(legacy){
          const response=await r.fetch({maxRedirects:0}),data=await response.json();
          delete data.registeredNodes;delete data.nodes.find(n=>n.id===id(2)).freeSlots;
          return r.fulfill({response,json:data});
        }
      }
      return r.continue();
    });
    const press=s=>p.locator(s).first()[mobile?'tap':'click']();
    const text=s=>p.locator(s).first().innerText();
    const wait=s=>p.locator(s).first().waitFor({state:'visible'});
    const reload=async()=>{await p.waitForFunction(()=>!syncing);await p.evaluate(()=>refresh(false));};
    const login=async token=>{
      await p.fill('#login input',token);await press('#login [type=submit]');await wait('#shell');
      await p.waitForFunction(()=>!syncing);
    };
    const navigate=async hash=>{
      await p.evaluate(hash=>{location.hash=hash;},hash);
      await p.waitForFunction(()=>page===(canOpen(location.hash.slice(1).split('/')[0])?
        location.hash.slice(1).split('/')[0]:role()==='employee'?'jobs':'overview'));
    };
    const fit=async()=>{
      const failed=await p.evaluate(()=>[document.documentElement,...document.querySelectorAll(
        '#cnPage,#cnPage :is(button,a,div,article,h2,span,strong,summary),.summary,.alerts,.guidance,.welcome')]
        .filter(el=>el.clientWidth>0&&el.scrollWidth>el.clientWidth+2).map(el=>[el.id||el.className,el.scrollWidth,el.clientWidth]));
      assert.deepEqual(failed,[]);
      if(mobile)assert.deepEqual(await p.locator('#cnMode button:visible,#cnSummary button:visible,#cnLimited:visible,.cnDevice:visible')
        .evaluateAll(list=>list.filter(el=>el.getBoundingClientRect().height<43.95).map(el=>el.id||el.className)),[]);
    };
    const filter=s=>'#cnSummary [data-state="'+s+'"]';
    const row=i=>'.cnSlotRow[data-id="'+id(i)+'"]';
    const counts=async expected=>{
      for(const [state,number] of Object.entries(expected))
        assert.equal(await text(filter(state)+' strong'),String(number),state);
    };
    const rows=async ids=>assert.deepEqual((await p.locator('.cnRow').evaluateAll(v=>v.map(el=>el.dataset.id))).sort(),ids.map(id).sort());
    await p.goto(base+'/#overview');await login(admin);
    assert.match(await text('.welcome h2'),/等待设备报到/);
    assert.match(await text('.welcome p'),/8 台/);await fit();
    await press('#cnFirst');await wait('#cnSummary');await counts({all:8,missing:8});
    assert.equal(await p.getAttribute(filter('missing'),'aria-pressed'),'true');
    beat(6);now+=30000;
    const describe=i=>fleet.settings(id(i),{department:i<=2?'运营组':'调研组',
      name:['','门店周报','文案校对','市场分析','日报归档','用户调研','销售简报','资料整理'][i]});
    beat(1);describe(1);limit(1);const first=occupy(1);
    await navigate('overview');await reload();
    assert.match(await text('.guidance'),/等待空闲并发/);
    assert.equal(await p.locator('.guidance [data-action=firstJob]').count(),0);
    beat(2,['writer','editor']);limit(2);limit(2,'editor');
    beat(3,['research'],3);pool.action(id(3),'pause');
    beat(4,['writer'],1);describe(4);occupy(4);
    beat(5,['writer'],4,false);beat(7,['research','editor'],4);
    for(const i of [2,3,5,6,7])describe(i);
    await reload();
    const figures=()=>p.locator('.summary .figure').evaluateAll(els=>els.map(e=>e.textContent.replace(/\s+/g,'')));
    assert.deepEqual((await figures()).slice(0,2),['6/8','6/17']);
    assert.match(await text('#cnMissingOverview'),/未报到/);
    await press('#cnCapacityOverview');await wait('#cnSlots');
    const initial={all:8,missing:1,offline:1,held:1,unhealthy:1,busy:2,ready:2,unverified:0};
    await counts(initial);await fit();
    assert.equal(await text('#cnSlotTotal'),'已确认空闲并发 6');
    assert.match(await text(row(5)),/Gateway|网关/);
    assert.match(await text(row(1)),/整机还剩 5 个空位，按智能体上限可再接 0 个/);
    assert.match(await text(row(2)),/整机还剩 6 个空位，按智能体上限可再接 2 个/);
    assert.match(await text(row(4)),/整机并发已满/);
    assert.equal(await p.locator(row(8)+' a').count(),0);
    assert.doesNotMatch(await p.innerHTML('#cnPage'),/private-host|示例任务/);
    await press('#cnLimited');await rows([1,2]);await counts({all:2,busy:1,ready:1});
    assert.match(await text('#cnSlotTotal'),/空闲并发 2/);
    if(process.argv.includes('--screenshots')){
      await p.mouse.move(1,1);await p.evaluate(()=>{document.activeElement?.blur();scrollTo(0,0);});
      await p.waitForTimeout(300);
      await p.screenshot({path:join(import.meta.dirname,'../docs/images/capacity'+(mobile?'-mobile':'')+'.png')});
    }
    await press(filter('busy'));await rows([1]);await reload();await rows([1]);
    await press('#cnReset');await p.fill('#cnQ','EDITOR');await rows([2,7]);
    assert.match(await text('#cnSlotTotal'),/空闲并发 6/);
    assert.ok(!p.url().includes('EDITOR'));
    await p.fill('#cnQ','运营组');await rows([1,2]);
    offline=true;await reload();await wait('#cnStale');await rows([]);
    assert.equal(await p.textContent('#cnSlotTotal'),'');
    offline=false;await reload();await rows([1,2]);await press('#cnReset');
    legacy=true;await reload();await wait('#cnNotice');await counts({all:7,missing:'—',unverified:1});
    assert.match(await text('#cnSlotTotal'),/空闲并发 4 · 1 台待确认/);
    legacy=false;await reload();await counts(initial);
    if(mobile){
      await p.route(base+'/connections.css',async route=>{
        const response=await route.fetch({maxRedirects:0});
        return route.fulfill({response,body:await response.text()+'\n#cnPage :is(button,small,strong,b,span,p,a,input,summary) {font-size:22px !important}'});
      });
      await p.reload();await wait('#cnSlots');await counts(initial);
      assert.equal(await p.locator('#cnCapacity').evaluate(el=>getComputedStyle(el).fontSize),'22px');
      for(const [width,height] of [[320,568],[658,320],[768,998],[896,414],[320,640]]){
        await p.setViewportSize({width,height});await fit();
      }
    }
    await press('#cnHealth');await wait('#cnRetention');await counts({all:8,missing:1,offline:1});
    await press('#cnCapacity');await wait('#cnSlots');await counts(initial);
    await press(row(1)+' a');await wait('#cnNode');
    assert.equal(new URL(p.url()).hash,'#nodes/mini-01/agents');
    await press('#quickOpen');await p.fill('#quickQ','接单诊断');await press('[data-quick-id=capacity]');
    await wait('#cnSlots');await counts(initial);
    await press(filter('busy'));await rows([1,4]);
    pool.finish({id:id(1),jobId:first.id,lease:first.lease,ok:true,output:'done'});
    await reload();await rows([4]);await counts({busy:1,ready:3});
    await p.evaluate(()=>signOut());await login(operator);await navigate('connections/?state=capacity');
    await wait('#cnSlots');await counts({ready:3});
    for(const token of [viewer,employee]){
      await p.evaluate(()=>signOut());await login(token);await navigate('connections/?state=capacity');
      assert.equal(await p.locator('#cnPage,#cnCapacityOverview,#cnFirst,#cnMissingOverview').count(),0);
    }
    assert.deepEqual(errors,[]);
    console.log('PASS',mobile?'phone':'desktop','dispatch capacity, 8 registrations, shared agent limits, occupied slots, offline and role isolation');
  }finally{await p.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
}
try{
  browser=await launchPhone(tmp);
  await test(false);await test(true);
}finally{await browser?.close();rmSync(tmp,{recursive:true,force:true});}
