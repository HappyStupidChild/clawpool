// Real loopback UI with isolated Worker reports. No active Worker or desktop integration.
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {master} from '../lib/access.mjs';
import {createPoolServer} from '../lib/http.mjs';
import {launchPhone} from './phone-browser.mjs';

const root=join(import.meta.dirname,'../.local/tmp');
mkdirSync(root,{recursive:true,mode:0o700});
const tmp=mkdtempSync(join(root,'navigation-'));
process.env.TMPDIR=tmp;
const key=()=>randomBytes(32).toString('base64url');
const now=Date.now(),admin=key();
const machines=['loopback','https','worker-lan',undefined,...Array(9).fill('worker-lan')];
const workers=Object.fromEntries(machines.map((_,i)=>['mini-'+i,key()]));
const {server,fleet,pool}=createPoolServer({admin,workers,file:':memory:',clock:()=>now,accountingEnv:{},recoveryEnv:{},
  workerUrl:'https://192.168.7.46:9443'});
let browser;
try{
  machines.forEach((transport,i)=>fleet.heartbeat({
    id:'mini-'+i,instance:'qa',mock:false,cpu:10,memory:15,slots:2,tags:[],agents:['main'],running:[],
    machine:{fingerprint:(i+1).toString(16).repeat(64),hostname:'Mac',checkedAt:now,ready:true,gateway:true,
      transport,transportInferred:i===2,agents:[{id:'main'}],skills:[]}}));
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  browser=await launchPhone(tmp);
  const p=await browser.newPage({viewport:{width:1366,height:960},hasTouch:true,serviceWorkers:'block'});
  const errors=[];
  p.on('pageerror',e=>errors.push(e.message));
  p.setDefaultTimeout(6500);
  const wait=s=>p.waitForSelector(s);
  const go=async(hash,s)=>{await p.evaluate(h=>{location.hash=h},hash);await wait(s);};
  const tap=s=>p.tap(s);
  await p.goto(base+'/#management');
  await p.fill('#login [name=token]',admin);
  await tap('#login [type=submit]');
  await wait('[data-manage=workerConsole]');
  assert.equal(await p.locator('#mgCenter .mgTabs').count(),0);
  const catalog=await p.evaluate(()=>managementSections().map(item=>({
    key:item.id,path:item.destination,listed:document.querySelectorAll('[data-manage="'+item.id+'"]').length,
    alias:quickFeatures().find(f=>f.id===item.id)?.destination
  })));
  for(const item of catalog){
    assert.equal(item.listed,1,item.key);
    assert.equal(item.path,item.alias,item.key);
  }
  assert.equal(new Set(catalog.map(item=>item.path)).size,catalog.length);
  for(const [term,id] of [['远程管理','remote'],['模型中心','models'],['技能市场','skillMarket'],['动态并发','mgElastic']]){
    await p.fill('#mgSearch',term);
    await wait('[data-manage="'+id+'"]');
    assert.equal(await p.locator('[data-manage="'+id+'"]').count(),1);
  }
  await tap('#mgClear');
  assert.equal(await p.locator('.mgGroup[data-search-only]:visible').count(),0);
  for(const [term,path,label=term] of [['群聊','chat/groups','智能体群聊'],['项目管理','teams/projects'],['成本分析','analytics/cost'],['员工绩效','analytics/staff'],['岗位管理','users/positions'],['部门管理','users/departments']]){
    await tap('#quickOpen');
    await p.fill('#quickQ',term);
    const first=p.locator('#quickRows button').first();
    assert.equal(await first.locator('strong').innerText(),label);
    await first.tap();
    await p.waitForFunction(path=>location.hash==='#'+path,path);
    assert.equal(await p.innerText('#title'),label);
    assert.equal(await p.getAttribute('nav [aria-current]','href'),'#'+path);
  }
  await go('management','#mgSearch');
  async function verify(links){
    const invalid=await p.evaluate(links=>{
      const seen=[...document.querySelectorAll(links)].filter(e=>e.getBoundingClientRect().width>0);
      if(!seen.length||document.documentElement.scrollWidth>innerWidth+1)return ['missing entries or overflow'];
      return seen.filter(item=>{
        const svg=item.querySelector('svg');
        if(!svg||!svg.getBBox().width||!svg.getBBox().height||svg.getBoundingClientRect().width<15)return true;
        return item.scrollWidth>item.clientWidth+2||item.getBoundingClientRect().width<44;
      }).map(item=>item.getAttribute('href')||item.id);
    },links);
    assert.deepEqual(invalid,[],links);
  }
  for(const width of [1920,1440,1366,1220,1081,990,986,860,741]){
    await p.setViewportSize({width,height:950});
    const groups=await p.locator('#moduleBar button:visible').evaluateAll(bs=>bs.map(b=>b.dataset.module));
    assert.equal(groups.length,9);
    await verify('#moduleBar button');
    for(const group of groups){
      await tap('#moduleBar [data-module="'+group+'"]');
      await verify('nav a');
      assert.equal(await p.locator('nav a:visible:not([data-section="'+group+'"])').count(),0);
    }
    await p.focus('#moduleBar [data-module="work"]');
    await p.keyboard.press('ArrowRight');await p.keyboard.press('ArrowDown');
    assert.equal(await p.evaluate(()=>document.activeElement.hash),'#chat');
    await p.keyboard.press('Escape');
    assert.equal(await p.getAttribute('nav a[aria-current]','href'),'#management');
  }
  await tap('[data-module="staff"]');await tap('nav a[href="#teams"]');
  await wait('#tmRoot');
  await tap('[data-module="resources"]');await tap('nav a[href="#models"]');
  await wait('#mcRoot');
  for(const width of [1366,1081,860,741,390,320]){
    await p.setViewportSize({width,height:950});
    await go('management/notifications','.mgTabs');
    await verify('nav a,nav #more');await verify('.mgTabs a');
    await go('users','#orgTabs');await verify('#orgTabs a');await verify('#contextAction');
    await go('nodes/mini-0','.deviceTabs');await verify('.deviceTabs a');
  }
  await tap('#more');await verify('#moreLinks a');
  assert.equal(await p.locator('#moreLinks h3').count(),9);
  assert.equal(await p.locator('nav [href="#following"] #followBadge').count(),1);
  // Test changing counters without submitting work, creating approvals or sending notifications.
  const badges=await p.evaluate(async()=>{
    const follow=document.querySelector('#followBadge'),message=document.querySelector('#msgBadge');
    const menu=document.querySelector('#more'),badge=document.querySelector('#moreCount');
    const saved=[follow,message].map(b=>[b,b.hidden,b.textContent,b.getAttribute('aria-label')]);
    const followCopy=document.querySelector('#moreLinks [data-counter="followBadge"]');
    follow.hidden=false;follow.textContent='3';follow.setAttribute('aria-label','3 项关注任务有新动态');
    message.hidden=false;message.textContent='4';message.setAttribute('aria-label','4 条未读消息');
    await Promise.resolve();
    const result=[menu.getAttribute('aria-label'),badge.textContent,followCopy.textContent];
    for(const [b,hidden,text,label] of saved){
      b.hidden=hidden;b.textContent=text;
      if(label)b.setAttribute('aria-label',label);
      else b.removeAttribute('aria-label');
    }
    await Promise.resolve();
    return [...result,followCopy.hidden===follow.hidden];
  });
  assert.match(badges[0],/3 项关注任务有新动态/);
  assert.match(badges[0],/4 条未读消息/);
  assert.deepEqual(badges.slice(1),['!','3',true]);
  await tap('#moreLinks [href="#management"]');await tap('[data-manage=workerConsole]');
  await wait('#editor[open]');
  assert.match(await p.innerText('#fields'),/执行机控制台\.command/);
  await p.keyboard.press('Escape');
  await go('certificates','.mgCert');
  await verify('.mgCertDevices a');
  for(const [key,count] of [['reported',9],['inferred',1],['local',1],['other',1],['unknown',1]])
    assert.equal(await p.locator('[data-cm-transport='+key+'] a').count(),count);
  await tap('[data-cm-transport=inferred] a');await wait('.neStage');
  assert.match(await p.innerText('#content'),/私网 HTTPS · 9443（推断）/);
  await tap('[data-action=workerConsole]');await wait('#editor[open]');
  const guide=await p.innerText('#fields');
  for(const detail of ['mini-2','执行机控制台.command','空闲 30 分钟'])assert.ok(guide.includes(detail));
  await p.keyboard.press('Escape');
  await go('nodes','#nfExpand');await tap('#nfExpand');
  await p.selectOption('#nfTransport','=私网 HTTPS · 9443（推断）');
  assert.equal(await p.locator('[data-transport]').count(),1);
  assert.match(await p.innerText('#nfRows'),/mini-2/);
  await p.selectOption('#nfTransport','=私网 HTTPS · 9443');
  assert.equal(await p.locator('[data-transport]').count(),9);
  await p.selectOption('#nfTransport','=待确认');
  assert.match(await p.innerText('#nfRows'),/mini-3/);
  for(const role of ['operator','viewer','employee']){
    const token=pool.access.issue({id:'test-'+role,role,...(role==='employee'?{department:'研发',agents:['main']}: {})},master).token;
    await p.evaluate(()=>signOut());
    await p.goto(base+'/#management/versions');
    await p.fill('#login [name=token]',token);await tap('#login [type=submit]');
    await wait('#routeNotice');
    assert.match(await p.innerText('#routeNotice'),/当前账号无法访问/);
    assert.equal(await p.innerText('#title'),role==='employee'?'我的任务':'集群概览');
    assert.equal(await p.locator('#mgCenter').count(),0);
    const pages=await p.evaluate(()=>quickFeatures().map(f=>f.destination));
    assert.ok(!pages.some(d=>d.startsWith('management')));
    assert.equal(pages.includes('chat/groups'),role!=='viewer');
    assert.equal(pages.includes('teams/projects'),role==='operator');
    if(role!=='employee'){
      await go('nodes/mini-0/location','.deviceTabs');
      assert.match(await p.innerText('#routeNotice'),/已显示运行状态/);
    }
    await go('jobs','#title');
    await p.waitForSelector('#routeNotice',{state:'hidden'});
  }
  assert.deepEqual(errors,[]);
  console.log('PASS navigation, shortcut targets, role fallback notices, live mobile badges, worker instructions, transport filters and certificate groups');
}finally{
  await browser?.close();
  server.closeAllConnections();
  server.close();
  rmSync(tmp,{recursive:true,force:true});
}
