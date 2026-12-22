// Responsive navigation and live scheduling on Chromium or WebKit, simulated Macs, no cloud accounts.
import {launchPhone} from './phone-browser.mjs';
import {createPoolServer} from '../lib/http.mjs';
import {randomBytes,createHash} from 'node:crypto';
import {once} from 'node:events';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,rmSync} from 'node:fs';
import {join} from 'node:path';

const key=()=>randomBytes(32).toString('base64url');
const root=join(import.meta.dirname,'../.local/tmp');
mkdirSync(root,{recursive:true,mode:0o700});
const tmp=mkdtempSync(join(root,'ui-mobile-'));
process.env.TMPDIR=tmp;
const snapshots=process.argv.includes('--screenshots');
const images=join(import.meta.dirname,'../docs/images');
const ids=['mini-01','mini-02','mini-03'];
const admin=key(),workers=Object.fromEntries(ids.map(id=>[id,key()]));
const {server,pool,fleet}=createPoolServer({admin,workers,demo:true});
const authServer=createPoolServer({admin,workers:{},file:':memory:',recoveryEnv:{}}).server;
let browser;
try{
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  authServer.listen(0,'127.0.0.1');
  await once(authServer,'listening');
  const loginSite='http://127.0.0.1:'+authServer.address().port;
  const agentIds=['main','research','writer'];
  const pulse=(id,k)=>{
    for(let i=0;i<24;i++)fleet.heartbeat({id,instance:id,mock:true,tags:['office'],agents:agentIds,slots:[5,4,6][k],
      memory:Math.round(44+14*k+8*Math.cos(i/3)),cpu:Math.round(36+7*k+16*Math.sin(i/3)),running:[],
      machine:{ready:true,managed:true,gateway:true,checkedAt:Date.now(),version:'2026.12.14',
        chip:'Apple M4 Pro',cores:12,ramGB:48,diskFreeGB:319,hostname:id,os:'模拟设备',
        fingerprint:createHash('sha256').update(id).digest('hex'),skills:[],agents:agentIds.map(a=>({id:a,
          isDefault:a==='main',model:'mock/demo',skills:[{name:'report.export',enabled:true,eligible:true,editable:true}]}))}});
  };
  for(const [index,id] of ids.entries()){
    pulse(id,index);
    fleet.settings(id,{name:['市场调研组','数据分析组','内容运营组'][index],department:'示例团队',group:'上海办公室'});
    for(const agent of agentIds)fleet.agentSettings(id,agent,{paused:false,limit:2,roles:['brief']},'admin');
  }
  for(const [i,prompt] of ['整理用户访谈纪要','提炼销售报告要点','归纳产品更新','编写市场月报','校对产品说明','生成客户周报'].entries()){
    const node=ids[i%3];
    pool.create({agent:'brief',byRole:true,prompt,pin:node});
    const {job}=pool.claim(node);
    if(i<3)pool.finish({id:node,jobId:job.id,lease:job.lease,ok:true,output:'模拟结果'});
  }
  browser=await launchPhone(tmp);
  const p=await browser.newPage({hasTouch:true,isMobile:true,deviceScaleFactor:1,viewport:{width:390,height:844}});
  p.setDefaultTimeout(6000);
  const errors=[];
  p.on('pageerror',e=>errors.push(e.name));
  await p.route('**/*',r=>[base,loginSite].includes(new URL(r.request().url()).origin)?r.continue():r.abort());
  const fit=async page=>{
    const problems=await p.evaluate(()=>{
      const doc=document.documentElement;
      const items=[...document.querySelectorAll('dialog[open],#workspace,.rack,.machineTitle,nav,.deviceTabs,.table,.records,.agentWorkspace,#filters,.summary,.entry,.toolbar,#auth,#login,#moreLinks,.topbar')];
      const bad=items.filter(el=>el.offsetWidth&&el.scrollWidth>el.clientWidth+3).map(el=>[el.id||el.className||el.tagName,el.scrollWidth,el.clientWidth]);
      if(doc.scrollWidth>doc.clientWidth+1 || Math.abs(doc.clientWidth-window.visualViewport.width)>2)bad.push(['page',doc.scrollWidth,doc.clientWidth,window.visualViewport.width]);
      return bad;
    });
    if(problems.length)errors.push([page,p.viewportSize(),problems]);
  };
  const view=async hash=>{
    await p.evaluate(hash=>{location.hash=hash;},hash);
    await p.waitForFunction(hash=>location.hash==='#'+hash && document.querySelector('nav [aria-current]')?.hash==='#'+hash.split('/')[0],hash);
    await p.waitForTimeout(50);
    await fit(hash);
  };
  await p.goto(loginSite);
  const credential='#login [name=token]';
  // Option-Tab includes buttons and links on macOS WebKit.
  const moveFocus=()=>p.keyboard.press(process.argv.includes('--webkit')?'Alt+Tab':'Tab');
  const active=selector=>p.waitForFunction(s=>document.activeElement?.matches(s),selector);
  const login=async token=>{
    await p.fill(credential,token);
    await p.press(credential,'Enter');
  };
  await active(credential);
  await p.press('.loginNote summary','Enter');
  await p.setViewportSize({width:320,height:520});
  await fit('first-login');
  assert.match(await p.innerText('.loginNote'),/手机或电脑登录.*个人令牌.*用户权限 → 添加用户/);
  const loginBox=await p.locator('#login').boundingBox();
  assert.ok(loginBox.y+(await p.evaluate(()=>window.scrollY))>=-1,'expanded mobile login must be scrollable to the top');
  await login(key());
  await p.waitForSelector('#authError:not(:empty)');
  await active(credential);
  assert.equal(await p.inputValue(credential),'');
  await login(admin);
  await p.waitForSelector('.welcome');
  await active('#title');
  await fit('welcome');
  await moveFocus();
  await active('#reload');
  const refreshed=p.waitForResponse(r=>r.url()===loginSite+'/api/state');
  await p.keyboard.press('Enter');
  assert.equal((await refreshed).status(),200);
  await p.waitForSelector('#toast:not([hidden])');
  await active('#reload');
  await p.press('#more','Enter');
  await p.waitForSelector('#more[aria-expanded=true]');
  await active('#closeMore');
  await moveFocus();
  await active('#moreLinks a');
  await fit('more menu');
  await p.keyboard.press('Escape');
  await p.waitForSelector('#more[aria-expanded=false]');
  await active('#more');
  await p.press('#more','Enter');
  await p.press('#moreLinks [href="#events"]','Enter');
  await p.waitForSelector('#more.current');
  await active('#title');
  assert.match(await p.getAttribute('#more','aria-label'),/操作日志/);
  console.log('PASS first login, invalid credentials, focus transfer, keyboard refresh, dialog keyboard and accessibility state');

  // Exercise browser lifecycle callbacks without requiring a physical phone or a network outage.
  await p.waitForFunction(()=>!syncing && !submitting);
  const resumed=await p.evaluate(()=>{
    const before=version;
    Object.defineProperty(document,'hidden',{configurable:true,value:true});
    document.dispatchEvent(new Event('visibilitychange'));
    const paused=version===before;
    delete document.hidden;
    document.dispatchEvent(new Event('visibilitychange'));
    return paused && version>before;
  });
  assert.equal(resumed,true);
  await p.waitForFunction(()=>!syncing);
  await p.evaluate(()=>window.dispatchEvent(new Event('offline')));
  await p.waitForSelector('.stale');
  assert.match(await p.textContent('#syncText'),/上次同步/);
  await p.evaluate(()=>window.dispatchEvent(new Event('online')));
  await p.waitForSelector('#warning',{state:'hidden'});
  await p.reload();
  await p.waitForSelector('#more.current');
  // With a signed-in account, the header also needs room for Sign out.
  // An over-wide header can offset the visual viewport and modal tap targets.
  await p.evaluate(()=>{
    location.hash='following';
    document.documentElement.style.setProperty('-webkit-text-size-adjust','150%');
  });
  await p.waitForSelector('#fwNotices:enabled');
  for(const width of [320,360,400,401,414,430,741,844,1024,1080]){
    await p.setViewportSize({width,height:568});
    await p.evaluate(()=>window.scrollTo(0,0));
    await p.waitForTimeout(50);
    await fit('account actions at large text size');
    for(const selector of ['#quickOpen','#logout','#fwNotices']){
      assert.ok(await p.locator(selector).evaluate(e=>{
        const r=e.getBoundingClientRect();
        return r.width>=43.99&&r.height>=43.99&&r.left>=0&&r.right<=visualViewport.width+1&&
          e.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
      }),selector+' at '+width);
    }
  }
  await p.setViewportSize({width:320,height:568});
  await p.tap('#fwNotices');
  await p.waitForSelector('#noticeSetup');
  await p.tap('#noticeGuide summary');
  await p.waitForSelector('#noticeGuide[open]');
  await fit('large phone reminder guide');
  await p.tap('#noticeClose');
  await p.waitForSelector('#noticesDialog',{state:'hidden'});
  await p.evaluate(()=>document.documentElement.style.removeProperty('-webkit-text-size-adjust'));
  console.log('PASS signed-in toolbar, sign out and reminder guide with enlarged mobile text');
  await p.press('#logout','Enter');
  await active(credential);
  assert.ok(await p.evaluate(()=>!location.hash && !sessionStorage.getItem(tokenKey) &&
    !document.querySelector('dialog[open],#content > *,#moreLinks > *')&&!document.querySelector('#mode').title));
  const issued=await fetch(loginSite+'/api/users',{method:'POST',headers:{
    Authorization:'Bearer '+admin,'Content-Type':'application/json'
  },body:JSON.stringify({role:'viewer',id:'mobile-reader'})});
  assert.ok(issued.ok);
  await login((await issued.json()).token);
  await p.waitForSelector('nav a[aria-current]');
  assert.equal(await p.isVisible('#more'),false);
  assert.equal(await p.isVisible('nav [href="#apps"]'),false);
  await p.evaluate(()=>{
    sessionStorage.removeItem(tokenKey);
    window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true}));
  });
  await active(credential);
  await p.setViewportSize({width:390,height:844});
  console.log('PASS background return, offline/online indicator, session reload, logout, role change, expired restored page');
  await p.goto(base);
  await p.waitForSelector('nav a.pocket');
  assert.equal(await p.locator('nav a:visible').count(),4);
  await p.tap('#more');
  await p.tap('#moreLinks a[href="#commands"]');
  await p.waitForSelector('#more.current');
  await p.tap('nav a[href="#overview"]');
  await p.waitForSelector('.capacity');
  if(snapshots){
    await p.waitForTimeout(700);
    await p.screenshot({path:join(images,'mobile.png')});
  }
  await p.tap('nav a[href="#nodes"]');
  await p.locator('[data-action=node]').first().tap();
  await p.waitForSelector('.machine');
  await p.tap('.deviceTabs a[href$="/agents"]');
  await p.waitForSelector('.agentWorkspace');
  await p.tap('#create');
  await p.fill('#composer textarea','只回复一次模拟验证结果');
  await p.selectOption('#composer select[name=byRole]','role');
  await p.fill('#composer input[name=agent]','brief');
  await p.tap('#scheduling summary');
  await p.fill('#composer input[name=skill]','report.export');
  await fit('composer');
  await p.tap('#composer [type=submit]');
  await p.waitForSelector('#composer',{state:'hidden'});
  assert.equal(pool.state().jobs[0].agent,'brief');
  await p.waitForSelector('#receiptBar.confirmed');
  assert.equal(await p.textContent('#receiptId'),pool.state().jobs[0].id);
  await p.tap('#inspectReceipt');
  await p.waitForSelector('#detailBody pre');
  assert.ok((await p.textContent('#detailBody')).includes('只回复一次模拟验证结果'));
  await fit('detail');
  await p.tap('#detail .dialogHead button');
  await p.tap('nav a[href="#apps"]');
  await p.waitForSelector('nav a[aria-current][href="#apps"]');
  console.log('PASS primary tabs, more menu, node, agents, role routing, job detail, app entry');
  const pages=['overview','nodes','agents','nodes/mini-01/agents','nodes/mini-01/power','jobs','apps','users','commands','files','workflows','usage','events'];
  for(const [width,height] of [[320,640],[375,812],[390,844],[430,932],[768,1024],[844,390],[1024,768]]){
    await p.setViewportSize({width,height});
    for(const hash of pages)await view(hash);
    if(width<=740)assert.equal(await p.locator('#more').isVisible(),true);
  }
  // The full admin navigation has three independent counters. Exercise
  // breakpoints with both approval counts full and with only a follow badge.
  await view('jobs');
  for(const width of [320,390,740,741,768,840,841,921,950,960,1080,1081,1211,1280,1281,1321,1366,1481,1680]){
    await p.setViewportSize({width,height:830});
    await p.evaluate(()=>window.scrollTo(0,0));
    await p.waitForTimeout(60);
    const issues=await p.evaluate(()=>{
      const nav=document.querySelector('nav'),problems=[];
      const badges=['followBadge','appCount','pendingCount','moreCount'].map(id=>document.getElementById(id));
      const original=badges.map(b=>[b.hidden,b.textContent]);
      for(const count of [0,213,1000]){
        for(const b of badges){
          b.hidden=b.id!=='followBadge'&&!count;
          b.textContent=b.id==='followBadge'?'30':String(count);
        }
        const bounds=nav.getBoundingClientRect();
        for(const e of [nav,document.querySelector('#workspace'),document.querySelector('.topbar')]){
          if(e.scrollWidth>e.clientWidth+1)problems.push([count,e.tagName,e.scrollWidth,e.clientWidth]);
        }
        const lines=new Map();
        for(const a of nav.querySelectorAll('a,#more')){
          const r=a.getBoundingClientRect();
          if(!r.width)continue;
          if(!a.querySelector('.icon')?.getBoundingClientRect().width)problems.push(['missing icon',a.hash||a.id]);
          const top=Math.round(r.top);
          lines.set(top,(lines.get(top)||0)+1);
          if(r.width<43.99||r.height<43.99||r.left<bounds.left-1||r.right>bounds.right+1||
            !a.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)))problems.push([count,a.hash||a.id,r.width,r.height]);
        }
        if(lines.size>1&&[...lines.values()].some(n=>n<2))problems.push([count,'isolated link',...lines.values()]);
      }
      badges.forEach((b,i)=>{[b.hidden,b.textContent]=original[i];});
      return problems;
    });
    if(issues.length)errors.push(['navigation counters',width,issues]);
  }
  // Five labels share 310px on a narrow phone. Keep the long names for
  // screen readers even when the visible captions use only two characters.
  await p.setViewportSize({width:320,height:568});
  await p.evaluate(()=>document.documentElement.style.setProperty('-webkit-text-size-adjust','150%'));
  await p.evaluate(()=>{location.hash='following';});
  await p.waitForSelector('#fwQ');
  for(const [hash,full,short] of [['overview','集群概览','概览'],['nodes','节点管理','节点'],
    ['jobs','任务队列','任务'],['apps','应用接入','应用']]){
    const link=p.locator('nav a[href="#'+hash+'"]');
    assert.equal(await link.locator('.navShort:visible').textContent(),short);
    assert.equal(await link.getAttribute('href'),'#'+hash);
    assert.equal(await p.locator('nav').getByRole('link',{name:new RegExp('^'+full)}).count(),1);
    assert.ok(await link.evaluate(a=>a.querySelector('.navShort').offsetWidth+8<=a.clientWidth));
  }
  assert.ok(await p.locator('#fwQ').evaluate(q=>{
    const style=getComputedStyle(q),placeholder=getComputedStyle(q,'::placeholder');
    const ctx=document.createElement('canvas').getContext('2d');
    ctx.font=placeholder.fontSize+' '+placeholder.fontFamily;
    return ctx.measureText(q.placeholder).width+parseFloat(style.paddingLeft)+parseFloat(style.paddingRight)<=q.clientWidth;
  }));
  await p.evaluate(()=>document.documentElement.style.removeProperty('-webkit-text-size-adjust'));
  await p.setViewportSize({width:431,height:870});
  await p.waitForSelector('nav .navShort',{state:'hidden'});
  assert.equal(await p.locator('nav .navFull:visible').count(),4);
  assert.deepEqual(errors,[]);
  console.log('PASS 320px enlarged captions, full accessible link names and search hint');
  console.log('PASS 19 navigation widths with follow and approval counts, fully visible 44px touch targets');
  console.log('PASS 7 mobile/tablet sizes × 13 views, no horizontal page overflow or JS errors');
}finally{
  await browser?.close();
  server.close();
  authServer.close();
  rmSync(tmp,{force:true,recursive:true,maxRetries:3});
}
