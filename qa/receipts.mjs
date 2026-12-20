// End-to-end app receipt checks, using real controller routes, isolated synthetic
// workers and a controllable server clock. No model, CLI or desktop is invoked.
import {controllerOffline,launchPhone} from './phone-browser.mjs';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import assert from 'node:assert/strict';

const root=join(import.meta.dirname,'../.local/tmp');
mkdirSync(root,{recursive:true,mode:0o700});
const tmp=mkdtempSync(join(root,'receipts-'));
process.env.TMPDIR=tmp;
const key=()=>randomBytes(32).toString('base64url');
const desktop={width:1440,height:1060},phone={width:430,height:932},small={width:320,height:658};
const appId='office',otherId='office-hub',node='mini-01';
const lookup='apps/'+appId+'/receipts',otherLookup='apps/'+otherId+'/receipts';
const prompt='模拟业务原文仅可在任务详情出现',output='模拟输出仅可在详情显示';
const requestIds=['Order-8412','Order-8413','Order-8414','Order-8415','Order-8416','Order-8417'];
const [done,missing,review,pending,waiting,resolved]=requestIds;
const longId='job-'+'x'.repeat(60);
const entry=id=>'[data-action=appReceipts][data-id="'+id+'"]';
const appJobs='[data-action=appJobs][data-id="'+appId+'"]';
const filter=name=>'[data-ar-filter='+name+']';
const pager=id=>'[data-action=jobHistory][data-id='+id+']';
const servers=[];
let browser;

async function fixture(){
  const admin=key(),workers={[node]:key()};
  let now=Date.parse('2027-04-16T02:20:00Z');
  const {server,pool,fleet,apps}=createPoolServer({admin,workers,file:':memory:',clock:()=>now,recoveryEnv:{},accountingEnv:{}});
  servers.push(server);
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  const issue=(id,role,extra={})=>pool.access.issue({id,role,...extra},master).token;
  const operator=issue('operations','operator'),viewer=issue('observer','viewer');
  const employee=issue('desk-a','employee',{agents:['writer'],department:'市场部'});
  const api=async(endpoint,body,token=admin,status)=>{
    const r=await fetch(base+'/api/'+endpoint,{method:body?'POST':'GET',redirect:'error',
      headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:body?JSON.stringify(body):undefined});
    const result=await r.json();
    assert.ok(status?r.status===status:r.ok,endpoint+' HTTP '+r.status+' '+(result.error||''));
    return result;
  };
  const beat=()=>fleet.heartbeat({id:node,instance:node,mock:false,agents:['writer'],tags:[],slots:4,running:[],cpu:12,memory:34,
    machine:{fingerprint:'e'.repeat(64),managed:true,hostname:'private-host-a',ready:true,gateway:true,checkedAt:now,
      skills:[],agents:[{id:'writer'}]}});
  beat();
  const make=(id,name)=>api('apps',{id,name,days:30,dailyLimit:500,maxActive:200,
    capabilities:['weekly','digest','layout'].map(code=>({id:code,agent:'writer',description:'模拟办公任务',nodes:[node],
      approval:code==='layout'}))});
  const main=await make(appId,'华东零售周报'),other=await make(otherId,'办公协作平台');
  const send=async(requestId,capability='weekly',token=main.token)=>{
    now+=2000;
    return (await api('v1/jobs',{capability,requestId,prompt},token)).id;
  };
  const finish=(id,uncertain=false)=>{
    beat();
    const {job}=pool.claim(node);assert.equal(job?.id,id);
    now+=13000;
    pool.finish({id:node,jobId:id,lease:job.lease,output:id===ids[waiting]?'   ':output,...(uncertain?{uncertain:true}:{ok:true})});
  };
  const ids={};
  ids[done]=await send(done);finish(ids[done]);
  ids[review]=await send(review,'digest');finish(ids[review],true);
  ids[resolved]=await send(resolved,'digest');finish(ids[resolved],true);
  pool.resolve(ids[resolved],{note:'模拟结案说明',expectedAttempt:1},'admin');
  ids[pending]=await send(pending,'layout');
  ids[waiting]=await send(waiting);
  const otherJob=await send(done,'digest',other.token);
  const foreign=await send(missing,'weekly',other.token);
  const direct=pool.access.job(master,{agent:'writer',prompt:'office 虚构任务，排除模糊命中'}).id;
  beat();
  const marker=()=>pool.sql('SELECT id,status,attempts,updatedAt FROM jobs ORDER BY rowid').all();
  const secrets=[admin,operator,viewer,employee,...Object.values(workers),main.token,other.token,'private-host-a'];
  const clean=text=>secrets.every(s=>!text.includes(s)&&!text.includes(encodeURIComponent(s)));
  const safe=text=>clean(text)&&![prompt,output,'模拟结案说明'].some(value=>text.includes(value));
  const bulk=()=>{
    const app=apps.authenticate('Bearer '+main.token);
    const more=[];
    for(let i=0;i<101;i++)more.push(apps.submit(app,{capability:'weekly',requestId:'archive-'+i,prompt:'归档对账 '+i}).id);
    return more;
  };
  return {base,admin,operator,viewer,employee,api,marker,ids,otherJob,foreign,direct,safe,bulk,
    progress:()=>finish(ids[waiting]),revoke:()=>api('apps/'+appId+'/revoke',{})};
}

async function exercise(mobile){
  const {base,admin,operator,viewer,employee,api,marker,ids,otherJob,foreign,direct,safe,bulk,progress,revoke}=await fixture();
  const before=marker(),expected={requestIds,includeOutputWarnings:true};
  for(const token of [viewer,employee,operator]){
    await api(lookup,expected,token,403);
    await api('jobs?appId='+appId,undefined,token,403);
  }
  const p=await browser.newPage({viewport:mobile?phone:desktop,hasTouch:mobile,isMobile:mobile,timezoneId:'Asia/Shanghai'});
  p.setDefaultTimeout(9000);
  await p.clock.setFixedTime(new Date('2027-04-16T02:22:10Z'));
  const reads=[],details=[],posts=[],errors=[];
  let fail='',delayed=null,malformed=false;
  p.on('pageerror',e=>errors.push(e.message));
  await p.route('**/*',async route=>{
    const req=route.request(),address=req.url();
    if(!address.startsWith(base+'/'))return route.abort();
    const endpoint=address.slice((base+'/api/').length);
    if(!safe(address+' '+(req.postData()||'')))errors.push('Unexpected private field');
    if(req.method()==='POST'&&[lookup,otherLookup].includes(endpoint)){
      assert.equal(req.headers()['x-clawpool-app-status'],'effective');
      posts.push({endpoint,body:req.postDataJSON()});
      if(malformed){
        malformed=false;
        const response=await route.fetch({maxRedirects:0});
        return route.fulfill({json:{...await response.json(),prompt}});
      }
    }else if(req.method()!=='GET'){
      errors.push('Unexpected write '+new URL(address).pathname);return route.abort();
    }else if(endpoint.startsWith('jobs?'))reads.push(new URL(address).searchParams);
    else if(endpoint.startsWith('jobs/'))details.push(endpoint);
    if(fail&&fail===endpoint){fail='';return route.abort();}
    if(delayed?.endpoint===endpoint){
      const hold=delayed;delayed=null;
      const reply=await route.fetch({maxRedirects:0});assert.ok(reply.ok());
      hold.arrived.resolve();await hold.release.promise;
      await route.fulfill({response:reply});hold.done.resolve();
      return;
    }
    return route.continue();
  });
  const delay=async(endpoint,trigger,inspect)=>{
    const hold=delayed={endpoint,arrived:Promise.withResolvers(),release:Promise.withResolvers(),done:Promise.withResolvers()};
    const timed=async promise=>{
      let timer;
      const timeout=new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Delayed '+endpoint)),9200);});
      try{return await Promise.race([promise,timeout]);}finally{clearTimeout(timer);}
    };
    try{await trigger();await timed(hold.arrived.promise);await inspect();}
    finally{hold.release.resolve();}
    await timed(hold.done.promise);await p.waitForTimeout(150);
  };
  const wait=s=>p.locator(s).first().waitFor({state:'visible'});
  const hidden=s=>p.locator(s).first().waitFor({state:'hidden'});
  const click=s=>p.locator(s).first()[mobile?'tap':'click']();
  const text=s=>p.locator(s).first().textContent();
  const ready=()=>p.waitForFunction(()=>!syncing&&!submitting);
  const login=async token=>{
    await p.fill('#login [name=token]',token);await click('#login [type=submit]');await wait('#shell');await ready();
  };
  const close=async()=>{await click('#arClose');await hidden('#receiptsDialog');await ready();};
  const fit=async label=>{
    const issues=await p.evaluate(()=>[document.documentElement,...document.querySelectorAll(
      '#workspace,.appProfile,.appProfile :is(form,fieldset,label,article,div,p,section,button,a,small,span,b,strong),dialog[open],dialog[open] :is(form,fieldset,article,details,summary,div,button,p,small,strong,label,section,ul,li,dl,dd)')]
      .filter(e=>e.clientWidth&&e.scrollWidth>e.clientWidth+2).map(e=>[e.id||e.className||e.tagName,e.scrollWidth,e.clientWidth]));
    assert.deepEqual(issues,[],label+' overflow');
  };
  const screenshot=async()=>{
    if(!process.argv.includes('--screenshots'))return;
    await p.evaluate(()=>{
      document.activeElement?.blur();scrollTo(0,0);
      const dialog=document.querySelector('#receiptsDialog[open]');
      if(dialog)dialog.scrollTop=0;
    });
    await p.mouse.move(1,1);await p.waitForTimeout(450);
    assert.ok(safe(await text('#receiptsDialog')));
    await p.screenshot({path:join(import.meta.dirname,'../docs/images/receipts'+(mobile?'-mobile':'')+'.png')});
  };
  const navigate=hash=>p.evaluate(hash=>{location.hash=hash;},hash);
  const visibility=hidden=>p.evaluate(hidden=>{
    if(hidden)Object.defineProperty(document,'hidden',{configurable:true,value:true});
    else delete document.hidden;
    document.dispatchEvent(new Event('visibilitychange'));
  },hidden);
  const switchTo=async token=>{await p.evaluate(()=>signOut());await login(token);};
  const open=async(id=appId)=>{
    await click(entry(id));await wait('#receiptsDialog');await wait('#arInput');
    assert.equal(await p.inputValue('#arInput'),'');assert.ok(await p.isDisabled('#arCheck'));
    assert.ok((await text('.arHead')).includes(id));await fit('receipt form');
  };
  const fill=value=>p.fill('#arInput',value);
  const lookupIds=async(ids,button='#arCheck',endpoint=lookup)=>{
    const n=posts.length;
    const [response]=await Promise.all([p.waitForResponse(r=>r.url()===base+'/api/'+endpoint),click(button)]);
    assert.equal(response.status(),200);assert.deepEqual(response.request().postDataJSON(),{requestIds:ids,includeOutputWarnings:true});
    const data=await response.json();
    assert.ok(safe(JSON.stringify(data)));assert.equal(posts.length,n+1);
    assert.deepEqual(data.items.map(item=>item.requestId),ids);
    await wait('#arResults');await wait('#arRefresh:enabled');await ready();
    assert.ok(safe(await text('#receiptsDialog')));await fit('lookup results');
    return data.items;
  };
  const checkStorage=async()=>{
    const stored=await p.evaluate(()=>JSON.stringify([location.href,history.state,sessionStorage,localStorage]));
    for(const id of [...requestIds,longId])assert.equal(stored.includes(id),false);
  };
  const visibleIds=()=>p.locator('.arNumber strong').allTextContents();
  const filtered=async(name,ids)=>{
    const n=posts.length;
    await click(filter(name));await wait(filter(name)+'[aria-pressed=true]');
    assert.deepEqual(await visibleIds(),ids);assert.equal(posts.length,n);await fit('filter '+name);
  };
  const openTask=id=>'#arRows [data-action=job][data-id="'+id+'"]';
  const clearOnHide=async()=>{
    await visibility(true);await hidden('#detail');await hidden('#arResults');
    assert.equal(await p.inputValue('#arInput'),'');assert.equal(await p.locator('.arRow').count(),0);
    assert.ok(safe(await text('#detailBody')));await checkStorage();
    const n=posts.length;
    await visibility(false);await ready();await wait('#arMessage');
    assert.ok(await p.isDisabled('#arCheck'));assert.equal(posts.length,n);
  };
  const jobQuery=async(trigger,expected)=>{
    const n=reads.length;
    const [response]=await Promise.all([p.waitForResponse(r=>r.url().startsWith(base+'/api/jobs?')),
      typeof trigger==='string'?click(trigger):trigger()]);
    assert.equal(response.status(),200);
    const body=await response.json();
    assert.equal(reads.length,n+1);
    assert.deepEqual(Object.fromEntries(reads.at(-1)),{limit:'100',...expected});
    await p.waitForFunction(()=>!historyRequest&&!!jobHistory&&!historyFailure);
    await ready();
    assert.deepEqual(await p.locator('tbody td:first-child [data-action=job]').evaluateAll(el=>el.map(b=>b.dataset.id)),
      body.jobs.map(j=>j.id));
    if(expected.appId)assert.ok(body.jobs.every(j=>j.appId===expected.appId));
    return body;
  };

  await p.goto(base+'/#apps/'+appId);
  await login(admin);await wait(entry(appId));
  // Keep the real clipboard untouched even when checking the copy action.
  await p.evaluate(()=>Object.defineProperty(navigator,'clipboard',{configurable:true,value:{
    writeText:async value=>{window.copiedCommand=value;}
  }}));
  if(mobile)await p.setViewportSize(small);
  await click('[data-action=appConnect]');await wait('#mcpReceipts');
  const checkGuide=async mode=>{
    assert.equal(await p.inputValue('#platformMode'),mode);
    await wait('#guideOutputRule');
    assert.match(await text('#guideOutputRule'),/succeeded.*没有 outputWarning.*output.*非空白文本.*review.*人工核查.*勿自动重投/);
    assert.equal(await p.isVisible('#resultCli'),mode==='cli');
    assert.ok(safe(await text('#editor')));await fit(mode+' guide');
  };
  await checkGuide('mcp');
  const guideId=JSON.parse(await text('#mcpPayload')).requestId;
  assert.match(guideId,/^trial-[a-f0-9-]{36}$/);
  assert.equal(await text('#guideRequest'),guideId);
  assert.deepEqual(JSON.parse(await text('#mcpReceipts')),{requestIds:[guideId],includeOutputWarnings:true});
  assert.ok((await text('#editor')).includes('clawpool_receipts'));
  await p.selectOption('#platformMode','http');await wait('#receiptUrl');
  assert.ok((await text('#receiptUrl')).endsWith('/api/v1/apps/'+appId+'/receipts'));
  await checkGuide('http');
  assert.equal(JSON.parse(await text('#sampleBody')).requestId,guideId);
  await p.selectOption('#guideCapability','digest');
  const sample=JSON.parse(await text('#sampleBody'));
  assert.equal(sample.capability,'digest');assert.notEqual(sample.requestId,guideId);
  assert.deepEqual(JSON.parse(await text('#receiptBody')),{requestIds:[sample.requestId],includeOutputWarnings:true});
  await p.selectOption('#platformMode','cli');
  await checkGuide('cli');
  assert.ok((await text('#submitCli')).includes('--capability digest --request-id '+sample.requestId));
  assert.equal(await text('#receiptCli'),'node integrations/agent-cli.mjs receipts --app-id '+appId+' --include-output-warnings --request-id '+sample.requestId);
  assert.equal(await text('#waitCli'),'node integrations/agent-cli.mjs wait --app-id '+appId+' --id JOB_ID --seconds 30');
  const resultCommand='node integrations/agent-cli.mjs result --app-id '+appId+' --id JOB_ID';
  assert.equal(await text('#resultCli'),resultCommand);
  await click('[data-action=copyText][data-id=resultCli]');
  const copied='.guideCode:has(#resultCli) [data-copy-status]';
  await wait(copied);
  assert.equal(await text(copied),'已复制');
  assert.equal(await p.evaluate(()=>window.copiedCommand),resultCommand);
  await p.evaluate(()=>{delete navigator.clipboard;delete window.copiedCommand;});
  assert.equal(await text('#guideRequest'),sample.requestId);
  await fit('CLI result copied');
  await p.selectOption('#guideCapability','weekly');
  assert.equal(await text(copied),'');
  assert.equal(await text('#guideRequest'),guideId);
  await click('#guideRenew');
  const freshKey=await text('#guideRequest');
  assert.notEqual(freshKey,guideId);
  await p.selectOption('#platformMode','stdio');
  await checkGuide('stdio');
  assert.equal(JSON.parse(await text('#mcpPayload')).requestId,freshKey);
  assert.deepEqual(JSON.parse(await text('#mcpReceipts')),{requestIds:[freshKey],includeOutputWarnings:true});
  assert.deepEqual(marker(),before);
  await p.keyboard.press('Escape');await hidden('#editor');
  await p.waitForSelector('#resultCli',{state:'detached'});
  if(mobile)await p.setViewportSize(phone);
  console.log('PASS',mobile?'320px':'desktop','MCP, stdio, HTTP and CLI output guidance, copy result command without submitting');

  await open();
  const invalid=['  ',done+', '+done,'Order.000','<input>','A'.repeat(65),
    'cp_'+'A'.repeat(43),'prefixcp_'+'y'.repeat(43),'Bearer '+admin,Array.from({length:51},(_,i)=>'R'+i).join('\n')];
  for(const value of invalid){
    await fill(value);assert.ok(await p.isDisabled('#arCheck'));assert.equal(posts.length,0);
  }
  await click('#arClear');assert.equal(await p.inputValue('#arInput'),'');
  if(mobile&&process.argv.includes('--screenshots')){
    const sample=requestIds.slice(0,5);
    await fill(sample.join(' '));await lookupIds(sample);await screenshot();await click('#arEdit');
  }
  await fill(done+', '+missing+'\n'+review+'，'+pending+' '+waiting+'\t'+resolved);
  const result=await lookupIds(requestIds);
  assert.deepEqual(result.map(i=>i.status),['succeeded',undefined,'review','pending','queued','cancelled']);
  assert.deepEqual(result[1],{requestId:missing,found:false});
  assert.ok(result[5].needsReview);assert.equal(await p.locator(openTask(foreign)).count(),0);
  assert.deepEqual(await visibleIds(),requestIds);
  assert.equal(details.length,0);
  for(const [index,name] of ['all','found','missing','review'].entries())
    assert.equal(await text(filter(name)+' strong'),String([6,5,1,2][index]));
  if(!mobile)await screenshot();
  if(mobile)for(const size of [small,{width:375,height:812},{width:390,height:844},{width:716,height:380},small]){
    await p.setViewportSize(size);await fit(size.width+'px receipts');
  }
  await checkStorage();await filtered('missing',[missing]);await filtered('review',[review,resolved]);
  assert.match(await text('#arRows'),/已核查结案/);
  await filtered('found',requestIds.filter(id=>id!==missing));await filtered('all',requestIds);
  await click(openTask(ids[done]));await wait('#detail');
  assert.ok((await text('#detailBody')).includes(prompt));assert.ok((await text('#detailBody')).includes(output));
  assert.ok(safe(await text('#receiptsDialog')));
  await click('#detail .dialogHead button');await hidden('#detail');
  await p.waitForFunction(()=>!document.querySelector('#detailBody').textContent);
  assert.deepEqual(await visibleIds(),requestIds);
  assert.deepEqual(marker(),before);
  progress();
  const updated=await lookupIds(requestIds,'#arRefresh');
  assert.equal(updated[4].status,'succeeded');
  assert.equal(updated[0].outputWarning,'');
  assert.equal(updated[4].outputWarning,'empty');
  assert.equal(updated[4].needsReview,false);
  assert.equal(await text(filter('review')+' strong'),'3');
  await filtered('review',[review,waiting,resolved]);
  assert.equal(await text('.arRow .resultHint'),'结果需核对');
  await filtered('all',requestIds);
  const after=marker();
  await click(openTask(ids[done]));await wait('#detail');
  await delay('jobs/'+ids[done]+'/attempts',()=>click('#detail [data-action=attempts]'),clearOnHide);
  assert.equal(await p.locator('#attemptsDialog,#detail[open]').count(),0);
  assert.equal(await p.textContent('#detailBody'),'');
  await fill(done);await lookupIds([done]);
  await click(openTask(ids[done]));await click('#detail [data-action=attempts]');await wait('#runsList .runEntry');
  await controllerOffline(p,true);
  await hidden('#arResults');await wait('#arMessage');
  assert.equal(await p.locator('#attemptsDialog,#detail[open]').count(),0);
  assert.equal(await p.inputValue('#arInput'),done);
  assert.equal(await p.textContent('#detailBody'),'');
  await controllerOffline(p,false);await hidden('#warning');
  await fill(done);
  await delay(lookup,()=>click('#arCheck'),async()=>{
    await fill(missing);
    await lookupIds([missing]);
  });
  assert.deepEqual(await visibleIds(),[missing]);
  await click('#arEdit');await fill(done);fail=lookup;
  await click('#arCheck');await wait('#arMessage');await hidden('#arResults');
  assert.equal(await p.inputValue('#arInput'),done);
  malformed=true;await click('#arCheck');await wait('#arMessage:not([hidden])');await hidden('#arResults');
  assert.ok(safe(await text('#receiptsDialog')));await wait('#arCheck:enabled');
  await lookupIds([done]);await click('#arEdit');
  const fifty=[done,done.toLowerCase(),longId,'CP_'+'Y'.repeat(43),...Array.from({length:46},(_,i)=>'sample-'+i)];
  await fill(fifty.join('\n'));const rows=await lookupIds(fifty);
  assert.equal(rows.filter(i=>i.found).length,1);assert.equal(await p.locator('.arRow').count(),50);
  await checkStorage();await close();assert.equal(await p.locator('#receiptsDialog').count(),0);
  await open();
  await fill(done);
  await delay(lookup,()=>click('#arCheck'),async()=>{
    await close();await open();
  });
  assert.equal(await p.inputValue('#arInput'),'');await hidden('#arResults');
  await fill(done);
  await delay(lookup,()=>click('#arCheck'),clearOnHide);
  await fill(done);await lookupIds([done]);
  await delay('jobs/'+ids[done],()=>click(openTask(ids[done])),async()=>{
    await click('#arEdit');await fill(missing);await lookupIds([missing]);
  });
  assert.equal(await p.isVisible('#detail'),false);assert.deepEqual(await visibleIds(),[missing]);
  await click('#arEdit');await fill(done);await lookupIds([done]);
  await delay('jobs/'+ids[done],()=>click(openTask(ids[done])),clearOnHide);
  assert.equal(await p.isVisible('#detail'),false);assert.ok(safe(await text('#detailBody')));
  await close();assert.deepEqual(marker(),after);await checkStorage();

  // Search a prefix of a second app's ID. A matching manual prompt and
  // identically numbered requests from that app must never enter this scope.
  // Change the application counters while a user is physically pressing
  // the link. Replacing the DOM node here suppresses the native click.
  if(!mobile){
    const link=p.locator(appJobs).first();
    await link.evaluate(e=>e.scrollIntoView({block:'center'}));
    const box=await link.boundingBox();
    await p.mouse.move(box.x+box.width/2,box.y+box.height/2);
    await p.mouse.down();
  }
  const more=bulk(),snapshot=marker();
  if(!mobile){
    const pressed=await p.locator(appJobs).first().elementHandle();
    await p.evaluate(()=>refresh(false));
    assert.ok(await pressed.evaluate(e=>e.isConnected),'a state poll removed the pressed navigation control');
    await pressed.dispose();
  }
  const scoped=await jobQuery(mobile?appJobs:()=>p.mouse.up(),{appId});
  assert.ok(scoped.nextBefore);assert.equal(scoped.jobs.length,100);await wait('#jobAppScope');
  assert.ok((await text('#jobAppScope')).includes(appId));assert.equal(await p.inputValue('#search'),'');
  assert.ok(!scoped.jobs.some(j=>j.id===direct||j.id===otherJob));
  const older=await jobQuery(pager('older'),{appId,before:scoped.nextBefore});
  assert.equal(older.jobs.length,6);assert.ok(older.jobs.some(j=>j.id===ids[done]));
  await jobQuery(pager('newer'),{appId});
  const confirmed=await jobQuery(()=>p.selectOption('#status','succeeded'),{appId,status:'succeeded'});
  assert.equal(confirmed.jobs.length,2);
  await fit('scoped task filter');
  await p.fill('#search','模拟业务');
  assert.equal(await p.locator('tbody [data-id="'+otherJob+'"]').count(),0);
  const narrowed=await jobQuery('#searchHistory',{q:'模拟业务',appId,status:'succeeded'});
  assert.equal(narrowed.jobs.length,2);
  await click('#requestLookup');await p.fill('#search',done);
  await p.fill('#search','prefixcp_'+'A'.repeat(43));assert.ok(await p.isDisabled('#searchHistory'));
  await p.fill('#search','CP_'+'A'.repeat(43));assert.ok(await p.isEnabled('#searchHistory'));
  await p.fill('#search',done);
  const exact=await jobQuery('#searchHistory',{appId,status:'succeeded',appRequestId:done});
  assert.deepEqual(exact.jobs.map(j=>j.id),[ids[done]]);
  assert.equal(exact.jobs[0].appRequestId,done);
  await jobQuery(()=>p.selectOption('#status',''),{appId,appRequestId:done});
  const combined=await jobQuery('#jobClearApp',{appRequestId:done});
  assert.deepEqual(new Set(combined.jobs.map(j=>j.id)),new Set([ids[done],otherJob]));
  await hidden('#jobAppScope');
  await click('#clearHistory');await hidden('#jobAppScope');assert.ok(!await p.isChecked('#requestLookup'));
  await p.fill('#search',appId);
  const broad=await jobQuery('#searchHistory',{q:appId});
  assert.ok(broad.jobs.some(j=>j.id===more.at(-1)));
  await navigate('apps/'+appId);await wait(entry(appId));
  await jobQuery(appJobs,{appId});await click('#clearHistory');await hidden('#jobAppScope');
  assert.ok(await p.locator('tbody [data-id="'+direct+'"]').count());
  assert.deepEqual(marker(),snapshot);

  await navigate('apps/'+otherId);await wait(entry(otherId));await open(otherId);await fill(missing);
  const other=await lookupIds([missing],'#arCheck',otherLookup);assert.equal(other[0].id,foreign);
  await close();await revoke();
  await navigate('apps/'+appId);await p.evaluate(()=>refresh(false));await ready();await wait(entry(appId));
  assert.equal(await p.isVisible('[data-action=appConnect]'),false);
  const archived=marker();
  await open();await fill(done);await lookupIds([done]);
  await click('#arEdit');await fill(done);
  await delay(lookup,()=>click('#arCheck'),()=>switchTo(operator));
  assert.equal(await p.locator('#receiptsDialog').count(),0);await checkStorage();
  for(const token of [operator,viewer,employee]){
    const n=posts.length;
    if(token!==operator)await switchTo(token);
    await navigate('apps/'+appId);await ready();
    assert.equal(await p.isVisible('nav a[href="#apps"]'),false);
    assert.equal(await p.locator('[data-action=appReceipts],#receiptsDialog').count(),0);
    await navigate('jobs');await p.waitForFunction(()=>page==='jobs');
    assert.equal(await p.locator('#jobAppScope,#requestLookup').count(),0);
    assert.equal(n,posts.length);
  }
  assert.deepEqual(marker(),archived);assert.deepEqual(errors,[]);
  await p.close();
}

try{
  browser=await launchPhone(tmp);
  await exercise(false);await exercise(true);
  console.log('应用回执通过。桌面、手机 320px、50 条核对、状态和原请求号筛选、应用隔离、断网和退出清理。');
}finally{
  await browser?.close();
  for(const server of servers){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
  rmSync(tmp,{recursive:true,force:true});
}
