// The time source, accounts, workers, applications and their requests are all
// disposable. Drive the real approval centre against a loopback-only controller.
import {launchPhone} from './phone-browser.mjs';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';
import {once} from 'node:events';
import {randomBytes,randomUUID} from 'node:crypto';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import assert from 'node:assert/strict';

const home=join(import.meta.dirname,'../.local/tmp');
mkdirSync(home,{recursive:true,mode:0o700});
const tmp=mkdtempSync(join(home,'approvals-'));
process.env.TMPDIR=tmp;
const key=()=>randomBytes(32).toString('base64url');
const minute=60_000,sessionAt=Date.parse('2027-04-16T02:36:00Z');
const desktop={width:1400,height:980},phone={width:414,height:896},small={width:320,height:659};
const listPath='apps/approvals';
const routeFor=(job,action='review')=>'apps/'+job.appId+'/jobs/'+job.id+'/'+action;
const marker='验收专用正文';
const longText='\n'+marker+'\r\n\u2066参考资料\u2069\u200b'+'通知'.repeat(7970)+' <strong>核对结尾</strong>';
const servers=[];
let browser;

async function fixture(){
  let now=sessionAt-(1440-4)*minute;
  const admin=key(),workers={'mini-01':key(),'mini-02':key()};
  const {server,pool,fleet}=createPoolServer({admin,workers,file:':memory:',clock:()=>now,recoveryEnv:{},accountingEnv:{}});
  servers.push(server);
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  const issue=(id,role,extra={})=>pool.access.issue({id,role,...extra},master).token;
  const other=issue('second-admin','admin'),operator=issue('shift','operator'),viewer=issue('observer','viewer');
  const employee=issue('desk-a','employee',{agents:['writer'],department:'市场部'});
  const api=async(path,body,token=admin,status)=>{
    const r=await fetch(base+'/api/'+path,{method:body?'POST':'GET',redirect:'error',
      headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:body?JSON.stringify(body):undefined});
    const result=await r.json();
    assert.ok(status?r.status===status:r.ok,path+' HTTP '+r.status+' '+(result.error||''));
    return result;
  };
  const heartbeat=()=>{
    for(const [i,id] of Object.keys(workers).entries()){
      const agents=i?['translator','writer']:['layout','writer'];
      fleet.heartbeat({id,instance:id,mock:false,slots:4,agents,tags:['office'],cpu:12,memory:36,running:[],
        machine:{fingerprint:String(i+1).repeat(64),hostname:id,ready:true,gateway:true,managed:true,checkedAt:now,
          agents:agents.map(id=>({id,skills:[{name:'doc.report',enabled:true,eligible:true}]})),skills:[]}});
    }
  };
  heartbeat();
  for(const [i,id] of Object.keys(workers).entries()){
    fleet.settings(id,{name:i?'北京研究室':'上海内容中心',department:'市场部'});
    fleet.agentSettings(id,'writer',{roles:['research'],limit:3,paused:false},master.id);
  }
  const apps={};
  const register=async(id,name,capabilities,days=30)=>{
    const scope={id,name,capabilities,days,maxActive:250,dailyLimit:500};
    apps[id]={...scope,...await api('apps',scope)};
  };
  const cap={byRole:false,tag:'office',skill:'doc.report',desktop:false,approval:true,timeoutSec:360,nodes:['mini-01','mini-02']};
  await register('studio','品牌设计工作台',[
    {...cap,id:'layout',description:'检查海报排版。',nodes:['mini-01'],agent:'layout',desktop:true}
  ],1);
  now=sessionAt-52*minute;
  await register('insights','市场洞察助手',[
    {...cap,id:'weekly',description:'生成本周行业分析。',agent:'research',byRole:true},
    {...cap,id:'brief',description:'生成简报摘要。',agent:'writer'}
  ]);
  await register('service','客户服务中心',[
    {...cap,id:'translate',description:'翻译产品指南。',agent:'translator',nodes:['mini-02']},
    {...cap,id:'brief',description:'整理客服简报。',agent:'writer'}
  ]);
  const submit=async(appId,capability,requestId,prompt=marker+' · 仅整理公开资料。')=>{
    const app=apps[appId];
    const job=await api('v1/jobs',{requestId,capability,prompt},app.token);
    assert.equal(job.status,'pending');
    return {...job,appId,prompt,expiresAt:Math.min(now+60*minute,app.expiresAt)};
  };
  const report=await submit('insights','weekly','market-W16');
  now=sessionAt-39*minute;
  const translation=await submit('service','translate','guide-042');
  now=sessionAt-28*minute;
  const concise=await submit('insights','brief','summary-105');
  now=sessionAt-17*minute;
  const duplicate=await submit('service','brief','summary-105');
  now=sessionAt-2*minute;
  const poster=await submit('studio','layout','poster-018');
  now=sessionAt;heartbeat();
  const initial=[poster,report,translation,concise,duplicate];
  const load=async()=>{
    // Most share an exact timestamp. The final request is beyond the first
    // hundred available to the original embedded approval queue.
    const jobs=[];
    for(let i=0;i<100;i++)jobs.push(await submit('insights','weekly','market-'+String(i).padStart(3,'0')));
    now++;
    jobs.push(await submit('insights','weekly','market-W16-extra',longText));
    return jobs;
  };
  const move=at=>{assert.ok(at>=now);now=at;heartbeat();};
  const decide=(j,action)=>api(routeFor(j,action),{decisionId:randomUUID()},other);
  const check=j=>api(routeFor(j));
  const state=()=>api('state');
  const get=j=>api('v1/jobs/'+j.id,undefined,apps[j.appId].token);
  const privateValues=[admin,other,operator,viewer,employee,...Object.values(workers),...Object.values(apps).map(a=>a.token)];
  const clean=s=>privateValues.every(secret=>!s.includes(secret));
  return {base,admin,operator,employee,viewer,api,apps,clean,load,initial,move,decide,check,state,get,
    poster,report,translation,concise,duplicate};
}

async function exercise(mobile){
  const {base,admin,operator,employee,viewer,api,apps,clean,load,initial,move,decide,check,state,get,
    poster,report,translation,concise,duplicate}=await fixture();
  const listURL=base+'/api/'+listPath;
  const endpoint=(j,verb)=>base+'/api/'+routeFor(j,verb);
  for(const token of [operator,employee,viewer]){
    await api(listPath,undefined,token,403);await api(routeFor(report),undefined,token,403);
    for(const v of ['approve','reject'])await api(routeFor(report,v),{decisionId:randomUUID()},token,403);
  }
  const everyone='[data-action=approvals][data-id=""]',oneApp='[data-action=approvals][data-id=insights]';
  const row=j=>'.apRow[data-job="'+j.id+'"]';
  const approve='#save',reject='#apReview [data-action=appReject]',consent='#apReview [name=checked]';
  const p=await browser.newPage({viewport:mobile?phone:desktop,isMobile:mobile,hasTouch:mobile,timezoneId:'Asia/Shanghai'});
  p.setDefaultTimeout(9000);
  const errors=[],writes=[],reads=[],prompts=[];
  let fail='',delayed=null,dismiss=false,offline=false;
  p.on('pageerror',e=>errors.push(e.name));
  p.on('dialog',d=>{
    prompts.push(d.type());
    return dismiss?d.dismiss():d.accept();
  });
  await p.route('**/*',async route=>{
    const req=route.request(),url=req.url();
    if(!url.startsWith(base+'/'))return route.abort();
    const action=url.split('?')[0].split('/').at(-1);
    if(offline&&action==='state')return route.abort();
    const reading=action==='approvals'||action==='review';
    const write=action==='approve'||action==='reject';
    if(!reading&&!write){
      if(req.method()==='GET')return route.continue();
      errors.push('Unexpected write');return route.abort();
    }
    const data=req.postData()||'';
    if(!clean(url+data)||data.includes(marker))errors.push('Unexpected private data');
    if(reading){
      if(req.method()!=='GET')errors.push('Read must use GET');
      reads.push(url);
    }else{
      if(req.method()!=='POST')errors.push('Decision must use POST');
      writes.push({url,body:req.postDataJSON()});
    }
    if(fail===action||fail==='before'&&write){fail='';return route.abort();}
    if(fail==='after'&&write){
      fail='';
      const r=await route.fetch({maxRedirects:0});
      assert.ok(r.ok());
      return route.abort();
    }
    if(delayed?.action===action){
      const gate=delayed;delayed=null;
      const r=await route.fetch({maxRedirects:0});assert.ok(r.ok());
      gate.started.resolve();await gate.release.promise;
      await route.fulfill({response:r});gate.done.resolve();return;
    }
    return route.continue();
  });
  const hold=async(action,trigger,inspect)=>{
    const gate=delayed={action,started:Promise.withResolvers(),release:Promise.withResolvers(),done:Promise.withResolvers()};
    const bounded=async promise=>{
      let timer;
      const timeout=new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Expected deferred '+action)),8500);});
      try{return await Promise.race([promise,timeout]);}finally{clearTimeout(timer);}
    };
    try{await trigger();await bounded(gate.started.promise);await inspect();}
    finally{gate.release.resolve();}
    await bounded(gate.done.promise);await p.waitForTimeout(150);
  };
  const visibility=hidden=>p.evaluate(hidden=>{
    if(hidden)Object.defineProperty(document,'hidden',{configurable:true,value:true});
    else delete document.hidden;
    document.dispatchEvent(new Event('visibilitychange'));
  },hidden);
  const wait=s=>p.locator(s).first().waitFor({state:'visible'});
  const hidden=s=>p.locator(s).first().waitFor({state:'hidden'});
  const click=s=>p.locator(s).first()[mobile?'tap':'click']();
  const text=s=>p.locator(s).first().textContent();
  const ready=()=>p.waitForFunction(()=>!syncing&&!submitting);
  const login=async token=>{
    await p.fill('#login [name=token]',token);await click('#login [type=submit]');await wait('#shell');await ready();
  };
  const go=async route=>{
    await p.evaluate(route=>{location.hash=route;},route);
    await p.waitForFunction(route=>page===route.split('/')[0],route);await ready();
  };
  const close=async()=>{
    await click('#editor .dialogHead button');await hidden('#editor');await ready();
  };
  const fit=async label=>{
    const issues=await p.evaluate(()=>[document.documentElement,...document.querySelectorAll(
      '#workspace,#editor[open],#editor[open] :is(form,fieldset,label,article,p,div,span,b,h2,h3,button,section,li,strong,small,pre)')]
      .filter(e=>e.clientWidth&&e.scrollWidth>e.clientWidth+2).map(e=>[e.id||e.className||e.tagName,e.scrollWidth,e.clientWidth]));
    assert.deepEqual(issues,[],label+' overflow');
    const box=await p.locator('#editor').boundingBox();
    if(box&&p.viewportSize().width<=560)assert.ok(Math.abs(2*box.x+box.width-p.viewportSize().width)<3,label+' unbalanced dialog');
  };
  const noPrompt=async()=>{
    const html=await p.innerHTML('#editor');
    assert.ok(clean(html)&&!html.includes(marker));
    assert.equal(await p.locator('#editor .approvalText,#editor .controlText').count(),0);
  };
  const expectResult=async(match,trigger,status=200)=>{
    const [response]=await Promise.all([p.waitForResponse(r=>match(r.url())),trigger()]);
    assert.equal(response.status(),status);
    return response.json();
  };
  const displayed=()=>p.locator('.apRow').evaluateAll(rows=>rows.map(r=>r.dataset.job));
  const query=async(trigger,params={},before=[])=>{
    const n=writes.length;
    const body=await expectResult(u=>u.split('?')[0]===listURL,typeof trigger==='string'?()=>click(trigger):trigger);
    const url=reads.findLast(u=>u.split('?')[0]===listURL);
    assert.deepEqual(Object.fromEntries(new URL(url).searchParams),params);
    assert.ok(clean(JSON.stringify(body))&&!JSON.stringify(body).includes(marker));
    assert.ok(body.items.every(x=>!('prompt' in x)&&!('rule' in x)));
    await wait('#apList');await wait('#apSummary');await ready();
    const summary=await p.locator('#apSummary strong').evaluateAll(values=>values.map(el=>Number(el.textContent)));
    assert.deepEqual(summary,[body.total,body.urgent,body.desktop]);
    const ids=[...before,...body.items.map(x=>x.id)];
    await p.waitForFunction(n=>document.querySelectorAll('.apRow').length===n,ids.length);
    assert.deepEqual(await displayed(),ids);
    assert.equal(writes.length,n);await noPrompt();
    return body;
  };
  const reviewButton=j=>row(j)+' [data-action=appReview]';
  const review=async(j,trigger=reviewButton(j))=>{
    const n=writes.length;
    const response=await expectResult(u=>u===endpoint(j),typeof trigger==='string'?()=>click(trigger):trigger);
    assert.equal(response.id,j.id);assert.equal(response.prompt,j.prompt);assert.equal(response.status,'pending');
    assert.equal(response.decision,null);assert.equal(response.expiresAt,j.expiresAt);
    await wait('#apReview');await wait('.approvalText');await ready();
    assert.equal(await text('.approvalText'),j.prompt);
    assert.equal(await p.isChecked(consent),false);
    assert.equal(await p.evaluate(()=>document.querySelector('#editForm').checkValidity()),false);
    const shown=await text('#apReview');
    assert.ok(clean(shown)&&shown.includes(j.requestId)&&shown.includes(j.appId));
    assert.equal(writes.length,n);await fit('review');
    return response;
  };
  const checkWrite=(j,verb,n)=>{
    assert.equal(writes.length,n+1);
    const {url,body}=writes.at(-1);
    assert.equal(url,endpoint(j,verb));
    assert.deepEqual(Object.keys(body),['decisionId']);
    assert.match(body.decisionId,/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i);
    return body.decisionId;
  };
  const submit=async(j,verb,status=200)=>{
    const n=writes.length;
    const response=await expectResult(u=>u===endpoint(j,verb),()=>click(verb==='approve'?approve:reject),status);
    const cid=checkWrite(j,verb,n);
    if(status===200){
      const pageStatus=verb==='approve'?'queued':'cancelled';
      assert.equal(response.id,j.id);assert.equal(response.status,pageStatus);
      assert.equal(response.decision.decisionId,cid);
      assert.equal((await get(j)).status,pageStatus);
      const current=await check(j);
      assert.deepEqual(current.decision,response.decision);
      assert.equal(current.decision.action,verb);assert.equal(current.decision.actor,'admin');
      assert.ok(!current.prompt&&!current.rule);
    }
    return cid;
  };

  await p.goto(base+'/#apps/insights');await login(admin);await wait(everyone);
  const first=await query(everyone);
  assert.equal(first.now,sessionAt);assert.equal(first.total,5);
  assert.equal(first.urgent,2);assert.equal(first.desktop,1);
  assert.deepEqual(first.items.map(j=>j.expiresAt),initial.map(j=>j.expiresAt));
  assert.deepEqual(first.items.map(j=>j.id),initial.map(j=>j.id));
  assert.equal(poster.expiresAt,apps.studio.expiresAt);
  assert.ok(poster.expiresAt<poster.createdAt+60*minute);
  await wait(row(poster)+'[data-urgent=true]');await wait(row(report)+'[data-urgent=true]');
  await wait(row(translation)+'[data-urgent=false]');await fit('first page');
  if(process.argv.includes('--screenshots')){
    await p.evaluate(()=>{document.activeElement?.blur();document.querySelector('#editor').scrollTop=0;});
    await p.mouse.move(1,1);await p.waitForTimeout(450);
    assert.ok(clean(await p.innerText('body')));await noPrompt();
    await p.screenshot({path:join(import.meta.dirname,'../docs/images/approvals'+(mobile?'-mobile':'')+'.png')});
  }
  if(mobile){
    for(const size of [small,{width:375,height:812},{width:390,height:844},{width:716,height:380},{width:820,height:940},small]){
      await p.setViewportSize(size);await fit(size.width+'px list');
    }
  }

  // Filtering changes only the next read, and never implies approval.
  await click('#apUrgent');await hidden('.apRow');
  assert.equal((await query('#apSearch',{urgent:'1'})).total,2);
  await click('#apDesktop');await hidden('.apRow');
  assert.equal((await query('#apSearch',{urgent:'1',desktop:'1'})).total,1);
  const scoped=await review(poster);
  assert.ok(scoped.rule.desktop);assert.equal(scoped.rule.agent,'layout');
  assert.equal(await p.isHidden('#apExpand'),true);
  assert.deepEqual(scoped.rule.nodes,['mini-01']);assert.equal(scoped.rule.skill,'doc.report');
  for(const part of ['layout','mini-01','doc.report','office'])assert.ok((await text('#apReview')).includes(part));
  await query('#apBack',{urgent:'1',desktop:'1'});
  assert.ok(await p.isChecked('#apDesktop')&&await p.isChecked('#apUrgent'));
  await click('#apUrgent');
  assert.equal((await query('#apSearch',{desktop:'1'})).total,1);
  await query('#apReset');
  assert.equal(await p.isChecked('#apUrgent')||await p.isChecked('#apDesktop'),false);

  const countBeforeInvalid=reads.length;
  for(const [field,value] of [['#apCapability','bad id'],['#apRequest','q'.repeat(65)],['#apRequest','cp_'+'x'.repeat(43)]]){
    await p.fill(field,value);await click('#apSearch');await wait('#apError');await fit('invalid ID');
    assert.equal(reads.length,countBeforeInvalid);
    await p.fill(field,'');
  }
  await p.fill('#apRequest','not-yet-submitted');
  await visibility(true);await wait('#apCleared');
  await query(()=>visibility(false));assert.equal(await p.inputValue('#apRequest'),'');
  await p.fill('#apCapability','brief');await p.fill('#apRequest',concise.requestId);
  const both={capability:'brief',requestId:concise.requestId};
  assert.equal((await query('#apSearch',both)).total,2);
  await p.selectOption('#apApp',concise.appId);
  const params={...both,appId:concise.appId};
  assert.equal((await query('#apSearch',params)).total,1);
  await wait(row(concise));
  fail='approvals';await click('#apRefresh');await wait('#apError');await fit('list offline');
  await query('#apRetry',params);await wait(row(concise));
  assert.equal(await p.inputValue('#apRequest'),concise.requestId);
  assert.equal(await p.inputValue('#apCapability'),'brief');
  await close();
  assert.equal((await query(oneApp,{appId:'insights'})).total,2);
  assert.equal(await p.inputValue('#apApp'),'insights');
  assert.equal(await p.inputValue('#apRequest'),'');
  await close();

  // A stale read should neither retain the old consent nor erase an in-flight
  // decision number. A successful state poll alone must not toggle consent.
  const disconnect=async()=>{
    offline=true;
    await p.evaluate(()=>refresh(false));await wait('#apOffline');await noPrompt();await fit('offline');
    assert.ok(await p.isHidden(approve)&&await p.isHidden(reject)&&await p.isHidden(consent));
  };
  const reconnect=async()=>{
    offline=false;
    await p.evaluate(()=>refresh(false));await ready();
  };
  const heartbeat=()=>p.evaluate(()=>refresh(false));
  await query(oneApp,{appId:'insights'});
  await review(report);await click(consent);
  const beforePoll=reads.length;
  await heartbeat();
  assert.equal(reads.length,beforePoll);
  assert.equal(await p.isChecked(consent),true);
  await disconnect();await visibility(true);await wait('#apCleared');await visibility(false);
  await wait('#apOffline');await noPrompt();
  await p.evaluate(()=>document.querySelector('#editForm').requestSubmit());
  assert.equal(writes.length,0);assert.equal(reads.length,beforePoll);
  await reconnect();await wait('#apReview');
  assert.equal(reads.length,beforePoll+1);
  assert.equal(await p.isChecked(consent),false);assert.equal(await p.isDisabled(approve),true);
  await query('#apBack',{appId:'insights'});
  await hold('review',()=>click(reviewButton(report)),disconnect);
  await wait('#apOffline');await noPrompt();await close();
  const beforeOpen=reads.length;
  await click(oneApp);await wait('#apOffline');assert.equal(reads.length,beforeOpen);
  await reconnect();await wait(row(report));
  assert.equal(await p.inputValue('#apApp'),'insights');
  assert.equal(reads.length,beforeOpen+1);
  await close();

  // The originating platform may withdraw a pending task while it is open.
  const recalled=await api('v1/jobs',{requestId:'withdraw-open',prompt:marker,capability:'weekly'},apps.insights.token);
  await heartbeat();await query(oneApp,{appId:'insights'});
  await click(reviewButton(recalled));await wait(consent);await click(consent);
  await api('v1/jobs/'+recalled.id+'/cancel',{},apps.insights.token);
  await heartbeat();await wait('#apResult');await noPrompt();
  assert.equal(writes.length,0);
  assert.ok(await p.isHidden(approve)&&await p.isHidden(reject));
  assert.match(await text('#apResult'),/已取消/);
  await close();
  console.log('PASS '+(mobile?'touch':'desktop')+' approval offline consent reset, late read, filtered reopen and live withdrawal without POST');

  // Another administrator wins before this browser can submit. A regular
  // state refresh should retire the stale approval form without sending it.
  const won={...await api('v1/jobs',{requestId:'approved-elsewhere',prompt:marker,capability:'weekly'},
    apps.insights.token),appId:'insights'};
  await heartbeat();await query(oneApp,{appId:'insights'});
  await click(reviewButton(won));await wait(consent);await click(consent);
  const winning=await decide(won,'approve');
  await heartbeat();await wait('#apResult');await noPrompt();
  assert.equal(writes.length,0);
  assert.ok(await p.isHidden(approve)&&await p.isHidden(reject));
  assert.match(await text('#apResult'),/second-admin/);
  assert.deepEqual((await check(won)).decision,winning.decision);
  await close();
  console.log('PASS',mobile?'touch':'desktop','competing approval before click updates the form without a second POST');

  // Exercise the overview entry and page through ties in the server sort order.
  const bulk=await load(),tail=bulk.at(-1);
  const snapshot=await state();
  assert.equal(snapshot.appApprovalCount,106);assert.ok(snapshot.appApprovals.length<=100);
  assert.ok(!snapshot.appApprovals.some(j=>j.id===tail.id));
  await p.evaluate(()=>refresh());await go('overview');
  let pageData=await query('.duty [data-action=approvals]');
  assert.equal(pageData.total,106);assert.equal(pageData.items.length,25);
  const seen=pageData.items.map(j=>j.id);
  while(pageData.nextAfter){
    assert.ok(seen.length<106);await fit('paged list');
    pageData=await query('#apMore',{after:pageData.nextAfter},seen);
    assert.equal(pageData.total,106);
    seen.push(...pageData.items.map(j=>j.id));
  }
  assert.deepEqual(seen,[...initial,...bulk].map(j=>j.id));
  await fit('last page');await wait(row(tail));
  fail='review';await click(reviewButton(tail));await wait('#apError');await noPrompt();
  const role=await review(tail,'#apRetry');
  assert.equal(role.byRole,true);assert.equal(role.agent,'research');
  // This request is not in the capped state preview. It is still pending.
  await click(consent);await heartbeat();assert.equal(await p.isChecked(consent),true);await click(consent);
  assert.match(await text('.controlText'),/⟦U\+2066⟧参考资料⟦U\+2069⟧⟦U\+200B⟧/);
  assert.equal(await p.locator('.approvalText strong').count(),0);
  assert.ok((await text('.approvalText')).endsWith('<strong>核对结尾</strong>'));
  const accessible=()=>p.locator('#apReview pre').evaluateAll(els=>els.map(el=>({
    label:el.getAttribute('aria-label'),focus:el.tabIndex,overflow:el.scrollHeight>el.clientHeight+1
  })));
  await wait('#apExpand');
  assert.equal(await p.getAttribute('#apExpand','aria-controls'),'apOriginal apAnnotated');
  const boxes=await accessible();
  assert.equal(boxes.length,2);
  assert.ok(boxes.every(x=>x.overflow&&x.focus===0&&x.label));
  await click('#apExpand');
  assert.equal(await p.getAttribute('#apExpand','aria-expanded'),'true');
  assert.ok((await accessible()).every(x=>!x.overflow));
  assert.equal(await text('#apOriginal'),longText);
  assert.equal(await p.isChecked(consent),false);
  if(mobile){
    for(const size of [{width:700,height:330},{width:820,height:940},small]){
      await p.setViewportSize(size);await fit('expanded review '+size.width);
      const undersized=await p.locator('#apReview button,#apReview .tick').evaluateAll(els=>els
        .filter(el=>el.getBoundingClientRect().height<43.9).map(el=>el.id||el.className));
      assert.deepEqual(undersized,[]);
    }
  }
  await click('#apExpand');
  assert.equal(await p.getAttribute('#apExpand','aria-expanded'),'false');
  assert.ok((await accessible()).every(x=>x.overflow&&x.focus===0));
  assert.equal(await text('#apOriginal'),longText);
  if(mobile){
    await p.setViewportSize({width:700,height:330});await fit('landscape review');
    await p.setViewportSize(small);await fit('portrait review');
  }
  await query('#apBack');
  assert.equal((await displayed()).length,25);
  await p.fill('#apRequest',report.requestId.toLowerCase());
  assert.equal((await query('#apSearch',{requestId:report.requestId.toLowerCase()})).total,0);
  await p.fill('#apRequest',report.requestId);
  assert.equal((await query('#apSearch',{requestId:report.requestId})).total,1);
  await wait(row(report));await hidden(row(tail));
  await p.fill('#apRequest',tail.requestId);
  assert.equal((await query('#apSearch',{requestId:tail.requestId})).total,1);
  await review(tail);await click(consent);
  await visibility(true);await wait('#apCleared');await noPrompt();
  await review(tail,()=>visibility(false));
  assert.equal(writes.length,0);
  await click(consent);await submit(tail,'approve');
  await wait('#apList');await wait('#apSummary');await ready();await noPrompt();
  assert.equal(await p.inputValue('#apRequest'),tail.requestId);
  assert.deepEqual(await displayed(),[]);await fit('filtered empty');await close();

  // Identical request numbers can belong to different apps. Only the selected
  // job can change. Declining the browser confirmation leaves everything open.
  await go('apps/insights');await query(everyone);
  await p.fill('#apRequest',concise.requestId);await query('#apSearch',{requestId:concise.requestId});
  await review(concise);dismiss=true;await click(reject);dismiss=false;
  assert.deepEqual(prompts,['confirm']);assert.equal(writes.length,1);
  await wait('#apReview');await submit(concise,'reject');await wait('#apList');await wait(row(duplicate));await ready();
  assert.deepEqual(prompts,['confirm','confirm']);assert.deepEqual(await displayed(),[duplicate.id]);
  assert.equal((await get(duplicate)).status,'pending');await noPrompt();
  await query('#apReset');

  const receipt=async(j,cid,matched)=>{
    await wait('#apUnknown');await ready();await noPrompt();await fit('decision in doubt');
    const count=writes.length;
    const after=await expectResult(u=>u===endpoint(j),()=>click('#apCheck'));
    await wait('#apResult[data-match="'+matched+'"]');await ready();await fit('decision lookup');
    await noPrompt();
    assert.equal(writes.length,count);
    assert.equal(after.decision?.decisionId===cid,matched);
    return after;
  };

  // Do not confuse another person's approval with this browser's own decision,
  // even when both administrators chose the same action.
  await review(report);await click(consent);
  // Let the browser issue its POST before the competing decision wins.
  // Otherwise a regular /state poll can correctly close the first review
  // before submit(), leaving no second request to receive the expected 409.
  let otherDecision;
  await p.route(endpoint(report,'approve'),async route=>{
    otherDecision=await decide(report,'approve');
    await route.fallback();
  },{times:1});
  const conflict=await submit(report,'approve',409);
  const actual=await receipt(report,conflict,false);
  assert.deepEqual(actual.decision,otherDecision.decision);
  assert.ok((await text('#apResult')).includes('second-admin'));
  await query('#apBack');await hidden(row(report));

  // The request never reached the controller. A lookup is not a replay or a
  // replacement for explicitly re-opening the full request and consenting.
  await review(translation);await click(consent);
  let n=writes.length;
  fail='before';await click(approve);await wait('#apUnknown');
  const absent=await receipt(translation,checkWrite(translation,'approve',n),false);
  assert.equal(absent.status,'pending');assert.equal(absent.decision,null);
  await review(translation,'#apReopen');await click(consent);
  n=writes.length;
  fail='after';await click(approve);await wait('#apUnknown');
  await disconnect();await reconnect();await wait('#apUnknown');await noPrompt();
  assert.ok((await text('#apUnknown')).includes(checkWrite(translation,'approve',n)));
  fail='review';
  await Promise.all([p.waitForEvent('requestfailed',req=>req.url()===endpoint(translation)),click('#apCheck')]);
  await wait('#apUnknown');await noPrompt();assert.equal(writes.length,n+1);
  const dropped=await receipt(translation,checkWrite(translation,'approve',n),true);
  assert.equal(dropped.status,'queued');assert.equal(dropped.decision.action,'approve');
  await query('#apBack');await hidden(row(translation));

  // Commit a rejection then background the tab before its response arrives.
  await review(duplicate);n=writes.length;
  await hold('reject',()=>click(reject),async()=>{
    await visibility(true);await wait('#apCleared');await noPrompt();
    await visibility(false);await wait('#apUnknown');
    await disconnect();offline=false;await heartbeat();await wait('#apUnknown');
    assert.equal(await p.isDisabled('#apCheck'),true);
  });
  const background=await receipt(duplicate,checkWrite(duplicate,'reject',n),true);
  assert.equal(background.status,'cancelled');assert.equal(background.decision.action,'reject');
  await query('#apBack');await hidden(row(duplicate));

  // The token expires well before the ordinary one-hour review window. Keep
  // the form open through the deadline, then ask the server for the outcome.
  n=writes.length;
  move(poster.expiresAt-1800);
  await click(reviewButton(poster));await wait('#apReview');
  await click(consent);await wait('#apError');await noPrompt();
  move(poster.expiresAt);
  await click('#apRetry');await wait('#apResult');await noPrompt();await ready();
  assert.equal(writes.length,n);
  const expired=await check(poster);
  assert.equal(expired.status,'cancelled');assert.equal(expired.decision,null);
  await close();

  // Cancellation after approval must not be presented as a rejection.
  await api('v1/jobs/'+tail.id+'/cancel',{},apps.insights.token);
  await p.evaluate(()=>refresh());await go('jobs');
  await click('[data-action=job][data-id="'+tail.id+'"]');
  const lookup=await expectResult(u=>u===endpoint(tail),()=>click('#detail [data-action=appDecision]'));
  assert.equal(lookup.status,'cancelled');assert.equal(lookup.decision.action,'approve');
  await wait('#apResult');await fit('historical decision');await noPrompt();
  assert.ok((await text('#apResult')).includes('admin'));
  await close();await go('apps/insights');
  assert.equal((await query(everyone)).total,100);
  assert.equal(writes.length,n);
  assert.equal(new Set(writes.map(w=>w.body.decisionId)).size,n);

  // An old response cannot reopen the editor under a new identity.
  await hold('review',()=>click(reviewButton(bulk[0])),async()=>{
    await p.evaluate(()=>signOut());await login(operator);
  });
  const isolated=async()=>{
    await ready();
    assert.equal(await p.isVisible('#editor'),false);
    assert.equal(await p.locator('#apList,#apReview,#apResult,.apRow,.approvalText,'+
      '[data-action=approvals],[data-action=appReview],[data-action=appDecision]').count(),0);
    await noPrompt();
  };
  await isolated();
  for(const token of [employee,viewer]){
    await p.evaluate(()=>signOut());await login(token);await isolated();
  }
  assert.deepEqual(errors,[]);await p.close();
}

try{
  browser=await launchPhone(tmp);
  await exercise(false);await exercise(true);
  console.log('审批中心通过。桌面、手机触屏和 320px，106 项翻页、条件查询、限时审批、冲突与断线核查、角色隔离。');
}finally{
  await browser?.close();
  for(const server of servers){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
  rmSync(tmp,{recursive:true,force:true});
}
