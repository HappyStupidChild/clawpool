// Only synthetic local applications and Workers. Browser actions never submit
// an approval or a task, even when a pending request is opened.
import {controllerOffline,launchPhone} from './phone-browser.mjs';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';
import {once} from 'node:events';
import {randomBytes,randomUUID} from 'node:crypto';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import assert from 'node:assert/strict';

const root=join(import.meta.dirname,'../.local/tmp');
mkdirSync(root,{recursive:true,mode:0o700});
const tmp=mkdtempSync(join(root,'app-orders-'));
process.env.TMPDIR=tmp;
const key=()=>randomBytes(32).toString('base64url');
const desktop={width:1440,height:1060},phone={width:402,height:874},small={width:320,height:658};
const node='mini-01',east='retail',west='insights',same='Order-8412';
const prompt='模拟业务原文仅可在详情出现',output='模拟输出仅可在详情显示';
const item=id=>'.aoRow[data-id="'+id+'"]',filter=k=>'[data-ao-filter="'+k+'"]';
const servers=[];
let browser;

async function fixture(){
  const admin=key(),workers={[node]:key()};
  let now=Date.parse('2027-04-02T01:20:00Z');
  const {server,pool,fleet,apps}=createPoolServer({admin,workers,file:':memory:',clock:()=>now,recoveryEnv:{},accountingEnv:{}});
  servers.push(server);
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  const issue=(id,role,extra={})=>pool.access.issue({id,role,...extra},master).token;
  const operator=issue('operations','operator'),viewer=issue('observer','viewer');
  const employee=issue('desk-a','employee',{agents:['writer'],department:'市场部'}),peer=issue('manager','admin');
  const beat=()=>fleet.heartbeat({id:node,instance:node,mock:false,agents:['writer'],tags:[],slots:4,running:[],cpu:12,memory:34,
    machine:{fingerprint:'e'.repeat(64),managed:true,hostname:'private-host-a',ready:true,gateway:true,checkedAt:now,
      skills:[],agents:[{id:'writer'}]}});
  beat();
  const credentials={};
  for(const [id,name] of [[east,'华东零售周报'],[west,'市场洞察助手']]){
    credentials[id]=apps.issue({id,name,days:30,dailyLimit:500,maxActive:200,
      capabilities:['weekly','digest','brief'].map(code=>({id:code,agent:'writer',description:'模拟办公任务',
        nodes:[node],approval:code==='weekly'}))}).token;
  }
  const send=(app,capability,requestId)=>{
    now+=2000;beat();
    return apps.submit(apps.authenticate('Bearer '+credentials[app]),{capability,requestId,prompt}).id;
  };
  const decide=(id,actor='admin',action='approve',decisionId=randomUUID(),app=east)=>{
    now+=2000;
    apps.decide(app,id,action,actor,decisionId?{decisionId}:{});
    return decisionId;
  };
  const finish=(id,options={})=>{
    beat();
    const {job}=pool.claim(node);assert.equal(job?.id,id);
    now+=11000;
    pool.finish({id:node,jobId:id,lease:job.lease,output,...(options.uncertain?options:{ok:true,...options})});
  };
  for(let i=0;i<35;i++){
    const id=send(west,'brief','archive-'+i);finish(id);
  }
  now=Date.parse('2027-04-16T01:51:00Z');
  const long=send(east,'weekly','x'.repeat(64));
  decide(long,'manager','reject',null);
  const resolved=send(west,'digest','Report-7191');
  finish(resolved,{uncertain:true});
  pool.resolve(resolved,{note:'模拟结案说明',expectedAttempt:1},'admin');
  const review=send(west,'digest','Report-7192');finish(review,{uncertain:true});
  const rejected=send(east,'weekly','Order-8411');decide(rejected,'manager','reject');
  const done=send(west,'weekly',same);
  const decisionId=decide(done,'manager','approve',randomUUID(),west);finish(done);
  const warning=send(east,'weekly',same);
  decide(warning,'admin','approve',decisionId);finish(warning,{output:'   '});
  const queued=send(west,'brief','Report-7193');
  const pending=send(east,'weekly','Order-8413');
  pool.access.job(master,{agent:'writer',prompt:'其他来源任务'});
  beat();
  const state=()=>pool.sql('SELECT id,status,attempts,updatedAt FROM jobs ORDER BY rowid').all();
  const safe=value=>![admin,operator,employee,peer,viewer,...Object.values(workers),...Object.values(credentials),
    prompt,output,'模拟结案说明','private-host-a','其他来源任务'].some(s=>value.includes(s));
  return {base,admin,operator,employee,peer,viewer,state,safe,long,resolved,review,rejected,done,warning,queued,pending,decisionId,
    advance:()=>finish(queued)};
}

async function exercise(mobile){
  const {base,admin,operator,employee,peer,viewer,state,safe,long,resolved,review,rejected,done,warning,queued,pending,
    decisionId,advance}=await fixture();
  const p=await browser.newPage({isMobile:mobile,hasTouch:mobile,viewport:mobile?phone:desktop,
    timezoneId:'Asia/Shanghai',serviceWorkers:'block'});
  p.setDefaultTimeout(9000);
  const errors=[],reads=[],details=[],approvals=[];
  let intercept=null,unavailable=false,failures=0;
  const url=base+'/api/apps/orders';
  p.on('pageerror',e=>errors.push(e.message));
  await p.route('**/*',async route=>{
    const request=route.request(),address=request.url();
    if(!address.startsWith(base+'/')){errors.push('Off-origin request');return route.abort();}
    if(!safe(address+(request.postData()||'')))errors.push('Unexpected private field');
    if(request.method()==='GET'){
      if(address.startsWith(base+'/api/jobs/'))details.push(address);
      if(address.endsWith('/review'))approvals.push(address);
      return route.continue();
    }
    if(request.method()!=='POST'||address!==url){errors.push('Unexpected write');return route.abort();}
    reads.push(request.postDataJSON());
    if(unavailable){failures++;return route.fulfill({status:503,json:{error:'unavailable'}});}
    if(!intercept)return route.continue();
    const action=intercept;intercept=null;
    return action(route);
  });
  const click=s=>p.locator(s).first()[mobile?'tap':'click']();
  const wait=s=>p.locator(s).first().waitFor({state:'visible'});
  const hidden=s=>p.locator(s).first().waitFor({state:'hidden'});
  const text=s=>p.locator(s).first().innerText();
  const ready=()=>p.waitForFunction(()=>!syncing&&!submitting);
  const nav=hash=>p.evaluate(hash=>{location.hash=hash;},hash);
  const login=async token=>{
    await p.fill('#login [name=token]',token);
    await click('#login [type=submit]');await wait('#shell');await ready();
  };
  const switchTo=async token=>{await p.evaluate(()=>signOut());await login(token);};
  const fit=async label=>{
    const overflow=await p.evaluate(()=>[document.documentElement,...document.querySelectorAll(
      '#aoPage,#aoPage :is(div,article,h2,h3,button,small,label,b,span,strong)')]
      .filter(e=>e.clientWidth&&e.scrollWidth>e.clientWidth+2).map(e=>[e.id||e.className||e.tagName,e.scrollWidth,e.clientWidth]));
    assert.deepEqual(overflow,[],label+' overflow');
    if(mobile&&p.viewportSize().width<=820){
      const tiny=await p.locator('#aoPage :is(button,#aoBack,.aoMine,select,input[type=search])').evaluateAll(buttons=>buttons.filter(b=>b.offsetWidth&&b.getBoundingClientRect().height<43.9)
        .map(b=>b.id||b.className));
      assert.deepEqual(tiny,[],label+' tap targets');
    }
    assert.ok(safe(await text('#aoPage')));
  };
  const read=async(trigger,filters={})=>{
    const expected={page:1,appId:'',capability:'',actor:'',requestId:'',decisionId:'',period:'',action:'',mine:false,filter:'',...filters};
    const [response]=await Promise.all([
      p.waitForResponse(r=>r.url()===url&&Object.entries(expected).every(([key,value])=>r.request().postDataJSON()[key]===value)),
      typeof trigger==='string'?click(trigger):trigger()
    ]);
    assert.deepEqual(response.request().postDataJSON(),expected);
    assert.equal(response.status(),200);
    const data=await response.json();
    assert.ok(safe(JSON.stringify(data)));
    await wait('#aoList');
    await p.waitForFunction(ids=>{
      const shown=Array.from(document.querySelectorAll('.aoRow'),r=>r.dataset.id);
      return shown.length===ids.length&&shown.every((id,i)=>id===ids[i]);
    },data.items.map(r=>r.id));
    await ready();
    for(const [key,n] of Object.entries(data.counts))assert.equal(await text(filter(key)+' strong'),String(n));
    assert.equal(await p.getAttribute(filter(filters.filter||'all'),'aria-pressed'),'true');
    await fit('query');
    return data;
  };
  const screenshot=async()=>{
    if(!process.argv.includes('--screenshots')||process.argv.includes('--webkit'))return;
    await p.evaluate(()=>{document.activeElement?.blur();window.scrollTo(0,0);});
    await p.mouse.move(1,1);await p.waitForTimeout(450);
    await p.screenshot({path:join(import.meta.dirname,'../docs/images/app-orders'+(mobile?'-mobile':'')+'.png')});
  };

  let original=state();
  await p.goto(base+'/#apps');await login(admin);await wait('#aoGlobal');
  const data=await read('#aoGlobal');
  assert.deepEqual(data.counts,{all:43,active:1,pending:1,attention:3,done:37,cancelled:3});
  assert.deepEqual(data.items.slice(0,8).map(j=>j.id),[pending,queued,warning,done,rejected,review,resolved,long]);
  assert.match(await text(item(warning)),/无正文/);
  assert.match(await text(item(resolved)),/人工核查已结案/);
  if(!mobile)await screenshot();
  await click(item(long)+' .aoIds');await fit('expanded');
  assert.match(await text(item(long)+' .aoRefs'),/未记录/);
  if(mobile){
    const widths=[320,344,360,375,379,380,381,390,393,402,412,430,480,540,568,640,667,716,
      729,730,731,768,800,819,820,821,834,912,1024,1079,1080,1081,1180,1280,1440];
    for(const open of [true,false]){
      await click('#aoToggle');
      await (open?wait:hidden)('#aoFilters');
      for(const width of widths){
        await p.setViewportSize({width,height:width>500&&width<920?360:790});
        await fit(width+'px, expanded filters '+open);
      }
      await p.setViewportSize(small);
    }
    console.log('PASS',widths.length,'viewport widths, filters open and closed, long ID and tap targets');
  }
  await click(item(long)+' .aoIds');
  const second=await read('#aoNext',{page:2}),last=await read('#aoNext',{page:3});
  assert.equal(new Set([...data.items,...second.items,...last.items].map(r=>r.id)).size,43);
  await read('#aoPrev',{page:2});await read('#aoFirst');
  for(const key of ['pending','active','attention','done','cancelled'])await read(filter(key),{filter:key});
  await read('#aoReset');await click('#aoToggle');await fit('filters');
  await p.fill('#aoDecision',decisionId.toUpperCase());
  assert.deepEqual((await read('#aoSearch',{decisionId:decisionId.toUpperCase()})).items.map(j=>j.id),[warning,done]);
  await p.fill('#aoDecision','');await p.fill('#aoActor','manager');await p.fill('#aoCap','weekly');
  await p.fill('#aoAppId',east);
  await read(()=>p.selectOption('#aoAction','reject'),{appId:east,actor:'manager',capability:'weekly',action:'reject'});
  await click('#aoToggle');await fit('summary');await read('#aoReset');
  assert.equal((await read(()=>p.selectOption('#aoPeriod','7d'),{period:'7d'})).total,8);
  await read('#aoReset');
  assert.deepEqual((await read('#aoMine',{mine:true})).items.map(j=>j.id),[warning]);
  await read('#aoMine');
  assert.equal(details.length+approvals.length,0);
  console.log('PASS',mobile?'touch':'desktop','43 app orders, 3 pages, overlap, mine, shared decision ID and effective filters');

  await p.fill('#aoRequest',same);await hidden('.aoRow');
  const two=await read('#aoSearch',{requestId:same});
  assert.deepEqual(two.items.map(j=>[j.id,j.appId]),[[warning,east],[done,west]]);
  if(mobile){
    await p.setViewportSize(phone);await screenshot();await p.setViewportSize(small);
  }
  const close=async()=>{await click('#editor .dialogHead button');await hidden('#editor');await ready();};
  const view=async id=>{
    await click(item(id)+' .aoDetail');
    await wait('#detail[open] [data-action=attempts]');
    assert.ok((await text('#detailBody')).includes(id));
    assert.equal(details.at(-1),base+'/api/jobs/'+id);
  };
  for(const [id,app,actor] of [[warning,east,'admin'],[done,west,'manager']]){
    await click(item(id)+' .aoIds');
    assert.ok((await text(item(id)+' .aoRefs')).includes(decisionId));
    await view(id);assert.ok((await text('#detailBody')).includes(same));
    await click('#detail .dialogHead button');await hidden('#detail');
    await click(item(id)+' .aoDecision');await wait('#apResult');
    assert.equal(approvals.at(-1),base+'/api/apps/'+app+'/jobs/'+id+'/review');
    const record=await text('#apResult');
    assert.ok(record.includes(id)&&record.includes(actor)&&record.includes(same));
    assert.ok(!record.includes(prompt));await close();
    assert.equal(await p.inputValue('#aoRequest'),same);
  }
  assert.ok(!await p.evaluate(ids=>{
    const stored=JSON.stringify([location.href,localStorage,sessionStorage,history.state]);
    return ids.some(id=>stored.includes(id));
  },[warning,same,decisionId]));
  // A detail with the right job ID but the wrong app must never be displayed.
  const endpoint=base+'/api/jobs/'+warning;
  await p.route(endpoint,async route=>{
    const reply=await route.fetch({maxRedirects:0});
    return route.fulfill({response:reply,json:{...await reply.json(),appId:west}});
  },{times:1});
  await Promise.all([p.waitForResponse(endpoint),click(item(warning)+' .aoDetail')]);
  await hidden('#detail');assert.equal(await p.textContent('#detailBody'),'');
  await read('#aoReset');
  await click(item(pending)+' .aoDecision');await wait('#apReview');
  assert.ok((await text('#apReview')).includes(prompt));assert.ok(await p.isDisabled('#save'));
  await close();assert.deepEqual(state(),original);
  await nav('apps/'+east);await wait('#aoApp');
  assert.equal((await read('#aoApp',{appId:east})).total,4);
  assert.equal(await p.locator('#aoAppId').count(),0);
  await p.fill('#aoRequest',same);
  const scoped=await read('#aoSearch',{appId:east,requestId:same});
  assert.deepEqual(scoped.items.map(j=>j.id),[warning]);
  await read('#aoReset',{appId:east});
  await read('#aoScope a');
  const before=reads.length;
  for(const invalid of ['/', '/retail/extra','/%2Fretail','/tk_'+'x'.repeat(29)]){
    await nav('appOrders'+invalid);await wait('#aoPage .empty');await hidden('#aoList');
    await p.waitForFunction(()=>location.hash==='#appOrders/invalid/');
  }
  assert.equal(reads.length,before);
  await read(()=>nav('appOrders'));
  const previous=reads.length;
  for(const forbidden of ['cp_'+'x'.repeat(43),'tk_'+'x'.repeat(29),'y'.repeat(65),'abc\u200Dxyz']){
    await p.fill('#aoRequest',forbidden);await click('#aoSearch');
    assert.equal(await p.inputValue('#aoRequest'),'');
    assert.match(await text('#aoResults'),/凭据/);
  }
  await click('#aoToggle');await p.fill('#aoDecision','no-id');await click('#aoSearch');
  assert.equal(await p.inputValue('#aoDecision'),'');
  await p.evaluate(()=>refresh(true));assert.equal(reads.length,previous);
  await read('#aoReset');
  console.log('PASS',mobile?'touch':'desktop','same request across apps, exact scoped details and decisions, pending review, no writes or persisted filters');

  advance();original=state();
  await read(()=>p.evaluate(()=>refresh(false)));
  assert.equal(await p.getAttribute(item(queued),'data-state'),'succeeded');
  const mutate=change=>async route=>{
    const reply=await route.fetch({maxRedirects:0}),json=await reply.json();change(json);
    return route.fulfill({response:reply,json});
  };
  for(const change of [
    data=>data.items[0].prompt=prompt,
    data=>data.items[0].status='unknown',
    data=>data.items[0].outputWarning='invalid',
    data=>data.items[2].decision.actor='',
    data=>data.items[3].appId=east,
    data=>data.counts.done=data.counts.all
  ]){
    intercept=mutate(change);
    await click('#aoRefresh');await wait('#aoRetry');await hidden('.aoRow');
    const count=reads.length;
    await p.evaluate(()=>refresh(false));assert.equal(reads.length,count);
    await read('#aoRetry');
  }
  // A poll can run before the click resolves. Wait for both actual requests.
  intercept=route=>route.abort();
  const recovered=p.waitForResponse(r=>r.url()===url&&r.status()===200);
  await Promise.all([p.waitForEvent('requestfailed',r=>r.url()===url),click('#aoRefresh')]);
  await p.evaluate(()=>refresh(false));
  await recovered;await wait('#aoList');
  unavailable=true;
  await click('#aoRefresh');await wait('#aoRetry');await hidden('.aoRow');
  await ready();await p.evaluate(()=>refresh(false));
  await p.waitForFunction(()=>document.querySelector('.aoNotice')?.textContent.includes('未能核对工单'));
  for(let i=0;i<3;i++){await ready();await p.evaluate(()=>refresh(false));}
  assert.equal(failures,2);
  unavailable=false;
  await read('#aoRetry');
  console.log('PASS',mobile?'touch':'desktop','one automatic retry on network failure, repeated 503 waits for manual query');
  for(const status of [400,403,404,409]){
    intercept=route=>route.fulfill({status,json:{error:'test'}});
    await click('#aoRefresh');
    if(status===400)await p.waitForFunction(()=>document.querySelector('.aoNotice')?.textContent.includes('已清除'));
    else await wait('#aoRetry');
    await hidden('.aoRow');await ready();
    const count=reads.length;
    await p.evaluate(()=>refresh(false));assert.equal(reads.length,count);
    await read('#aoReset');
  }
  const delay=async during=>{
    const start=Promise.withResolvers(),release=Promise.withResolvers(),done=Promise.withResolvers();
    let timer;
    const fail=new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Order read timeout')),9000);});
    intercept=async route=>{
      const response=await route.fetch();start.resolve();await release.promise;
      await route.fulfill({response});done.resolve();
    };
    try{
      await click('#aoRefresh');await Promise.race([start.promise,fail]);
      await during();release.resolve();await Promise.race([done.promise,fail]);
      await p.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    }finally{release.resolve();clearTimeout(timer);}
  };
  await delay(()=>read(filter('attention'),{filter:'attention'}));
  assert.equal(await p.locator('.aoRow').count(),3);
  await delay(async()=>{
    await controllerOffline(p,true);await wait('#warning');
  });
  await hidden('.aoRow');
  await read(()=>controllerOffline(p,false),{filter:'attention'});
  const visibility=value=>p.evaluate(hidden=>{
    Object.defineProperty(document,'hidden',{configurable:true,value:hidden});
    document.dispatchEvent(new Event('visibilitychange'));
  },value);
  await delay(()=>visibility(true));await hidden('.aoRow');
  await read(()=>visibility(false),{filter:'attention'});
  await view(warning);await visibility(true);await hidden('#detail');await hidden('.aoRow');
  assert.equal(await p.textContent('#detailBody'),'');
  await read(()=>visibility(false),{filter:'attention'});
  console.log('PASS',mobile?'touch':'desktop','state refresh, invalid data, transient failure and recovery, old responses, hidden detail, offline and reconnect');
  await delay(()=>read(()=>switchTo(peer)));
  assert.equal(await p.inputValue('#aoRequest'),'');
  assert.deepEqual((await read('#aoMine',{mine:true})).items.map(j=>j.id),[done,rejected,long]);
  const authorized=reads.length;
  for(const role of [operator,employee,viewer]){
    await switchTo(role);await hidden('#aoPage');
    await nav('appOrders/'+east);await ready();await hidden('#aoPage');
  }
  assert.equal(reads.length,authorized);
  assert.deepEqual(state(),original);assert.deepEqual(errors,[]);
  console.log('PASS',mobile?'touch':'desktop','admin switch during read, staff and viewer isolation, no implicit approvals or job changes');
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
