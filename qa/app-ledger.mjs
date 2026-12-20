// Loopback only. Exercise real app submissions and Worker accounting, then
// compare the browser with the submitted work, not just the report's totals.
import {launchPhone} from './phone-browser.mjs';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import assert from 'node:assert/strict';

const root=join(import.meta.dirname,'../.local/tmp');
mkdirSync(root,{recursive:true,mode:0o700});
const tmp=mkdtempSync(join(root,'app-ledger-'));
process.env.TMPDIR=tmp;
const key=()=>randomBytes(32).toString('base64url');
const desktop={width:1340,height:980},phone={width:390,height:868},small={width:320,height:568};
const main='weekly-hub',other='sales-desk',brief=main+'/brief';
const longApp='office-'.padEnd(64,'x'),longCap='brief-'.padEnd(64,'z');
const nodes=['mini-01','mini-02'],department='内容运营部',agent='writer';
const admin=key(),workers=Object.fromEntries(nodes.map(id=>[id,key()]));
const month='2027-03',prompt='合成指令正文',output='合成执行结果',prefix='private-request-';
const sensitive=[admin,...Object.values(workers),prompt,output,prefix,'private-machine'];
const safe=s=>sensitive.every(v=>!s.includes(v)&&!s.includes(encodeURIComponent(v)));
const accountingEnv={
  MODEL_RATES:JSON.stringify({'sample/editor':{input:2,output:8,cacheRead:0.5,cacheWrite:1}}),
  AGENT_DEPARTMENTS:JSON.stringify({[agent]:department})
};
let now=Date.parse('2027-02-16T02:30:00Z');
const {server,pool,fleet,apps}=createPoolServer({admin,workers,clock:()=>now,file:':memory:',accountingEnv,recoveryEnv:{}});
const issue=(id,role,extra={})=>pool.access.issue({id,role,...extra},master).token;
const operator=issue('shift','operator'),viewer=issue('observer','viewer');
const employee=issue('lin','employee',{department,agents:[agent]});
sensitive.push(operator,viewer,employee);
const auditCount=()=>pool.sql("SELECT count(*) n FROM audits WHERE action='导出用量月报'").get().n;
const mark=()=>pool.sql('SELECT id,status,attempts,updatedAt FROM jobs ORDER BY rowid').all();
const history=[];
let browser,base,retried;

async function seed(){
  const heartbeat=()=>nodes.forEach((id,i)=>fleet.heartbeat({id,instance:id,mock:false,slots:2,agents:[agent],
    tags:[],memory:25,cpu:14,running:[],machine:{fingerprint:String(i+1).repeat(64),hostname:'private-machine',
      ready:true,gateway:true,managed:true,checkedAt:now,skills:[],agents:[{id:agent,skills:[]}]}}));
  heartbeat();
  function grant(id,name,ids){
    const {token}=apps.issue({id,name,days:90,capabilities:ids.map(id=>({
      id,nodes,agent,description:'模拟办公能力',approval:false
    }))});
    sensitive.push(token);
    return token;
  }
  const primary=grant(main,'周报工作台',['brief','translate','review','research']);
  const secondary=grant(other,'销售工作台',['brief']);
  const archive=grant(longApp,'归档协作平台',[longCap]);
  async function post(path,body,token){
    const r=await fetch(base+'/api/'+path,{method:'POST',redirect:'error',
      headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify(body)});
    const result=await r.json();
    assert.ok(r.ok,path+' '+r.status+' '+(result.error||''));
    return result;
  }
  async function run(token,capability,i,kind='priced',retry){
    now+=20000;heartbeat();
    const {id}=retry?{id:retry}:token?await post('v1/jobs',{capability,prompt,requestId:prefix+capability.slice(0,16)+'-'+i},token):
      pool.access.job(master,{agent,prompt});
    const node=nodes[i%2],worker=(path,data)=>post('worker/'+path,{id:node,instance:node,...data},workers[node]);
    const {job}=await worker('claim');
    assert.equal(job?.id,id);
    sensitive.push(job.lease);
    now+=12000;
    const usage={provider:'sample',model:kind==='missing'?'unlisted':'editor',
      input:42500+i*500,output:8000,cacheRead:6000,cacheWrite:1500};
    await worker('finish',{jobId:id,lease:job.lease,output,ok:kind!=='failed',usage});
    return {id,node,at:now,usage};
  }
  // One old entry, two apps with identical request numbers and capabilities,
  // a maximum-length application/capability pair, and an unrelated manual job.
  await run(primary,'brief',99);
  // Force both the old execution and its matching timeline entry off page one.
  for(let attempt=1;attempt<=22;attempt++){
    if(retried)pool.action(retried,'retry',attempt-1);
    retried=(await run(null,null,attempt,attempt<22?'failed':'priced',retried)).id;
  }
  now=Date.parse('2027-03-18T05:30:00Z');
  for(let i=0;i<24;i++)history.unshift(await run(primary,'brief',i,i===23?'missing':i===7?'failed':'priced'));
  for(const [id,n] of [['translate',11],['review',6],['research',3]])
    for(let i=0;i<n;i++)await run(primary,id,i);
  for(let i=0;i<5;i++)await run(secondary,'brief',i);
  await run(archive,longCap,0);
  await run(null,null,0);heartbeat();
}

const group=id=>'[data-lg-group="'+id+'"]',quality=id=>'[data-lg-quality="'+id+'"]';
const entry='details.lgEntry[data-job][data-attempt]';
const link='[data-action=appLedger][data-id="'+main+'"]';
const fromApp=link+':not([data-capability])',fromBrief='.routeRow '+link+'[data-capability=brief]';
const byKey=(data,key)=>{
  const index=data.items.findIndex(row=>row.key===key);
  assert.ok(index>=0,'Expected monthly report row for '+key);
  return '[data-lg-item="'+index+'"]';
};
const summary='ledger',details='ledger/entries';
async function exercise(mobile){
  const p=await browser.newPage({viewport:mobile?phone:desktop,hasTouch:mobile,isMobile:mobile,
    timezoneId:'Asia/Shanghai',serviceWorkers:'block'});
  p.setDefaultTimeout(8500);
  // Keep ID copies in this page, with no access to the operating system clipboard.
  await p.addInitScript(()=>{
    window.copiedIds=[];
    Object.defineProperty(navigator,'clipboard',{value:{writeText:async value=>{
      if(window.denyCopy)throw Error('Clipboard not available');
      window.copiedIds.push(value);
    }}});
  });
  const errors=[],exports=[],downloads=[],jobReads=[];
  p.on('request',req=>{
    const path=new URL(req.url()).pathname;
    if(/^\/api\/jobs\/[^/]+$/.test(path))jobReads.push(path);
  });
  let reads=0;
  p.on('pageerror',e=>errors.push(e.message));
  p.on('download',d=>downloads.push(d));
  await p.route('**/*',r=>{
    const req=r.request(),url=new URL(req.url());
    if(url.origin!==base||!safe(url.href)){
      errors.push('Unexpected request origin or parameters');return r.abort();
    }
    if(req.method()==='POST'&&url.pathname==='/api/ledger/export')exports.push(url.searchParams);
    else if(req.method()!=='GET'){
      errors.push('Unexpected write '+url.pathname);return r.abort();
    }else if(url.pathname.startsWith('/api/ledger'))reads++;
    return r.continue();
  });
  const click=s=>p.locator(s).first()[mobile?'tap':'click']();
  const text=s=>p.locator(s).first().innerText();
  const wait=s=>p.locator(s).first().waitFor({state:'visible'});
  const hidden=s=>p.locator(s).first().waitFor({state:'hidden'});
  const login=async token=>{
    await p.fill('#login [name=token]',token);
    await click('#login [type=submit]');await wait('#shell');
    await p.waitForFunction(()=>!syncing&&!submitting);
  };
  const close=async()=>{await click('#lgClose');await hidden('#ledgerDialog');};
  const sizes=async label=>{
    const bad=await p.evaluate(()=>[document.documentElement,...document.querySelectorAll(
      '#workspace,.appProfile,.appTimeline,.routeRow,.appRecords,#ledgerDialog[open],#ledgerDialog[open] :is(div,section,button,details,summary,form,.lgKey,.lgJobId,.lgPrice)')]
      .filter(el=>el.clientWidth&&el.scrollWidth>el.clientWidth+2)
      .map(el=>[el.id||el.className||el.tagName,el.scrollWidth,el.clientWidth]));
    assert.deepEqual(bad,[],label+' overflow at '+p.viewportSize().width);
  };
  const pattern='**/api/ledger/entries?*';
  async function delay(url,button,whilePending){
    const started=Promise.withResolvers(),resume=Promise.withResolvers();
    await p.route(url,async route=>{
      const r=await route.fetch({maxRedirects:0});
      started.resolve(r.ok());await resume.promise;
      await route.fulfill({response:r});
    },{times:1});
    let late,timeout;
    try{
      await click(button);
      assert.ok(await Promise.race([started.promise,new Promise((_,reject)=>{
        timeout=setTimeout(()=>reject(Error('Failed to read delayed response')),8500);
      })]));
      await whilePending();
      late=p.waitForResponse(url);
    }finally{clearTimeout(timeout);resume.resolve();}
    await (await late).finished();
    await p.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
  }
  async function rejectMismatchedPage(trigger,change){
    await p.route(pattern,async route=>{
      const raw=await route.fetch({maxRedirects:0}),json=await raw.json();
      change(json.items);
      await route.fulfill({response:raw,json});
    },{times:1});
    await Promise.all([p.waitForResponse(pattern),click(trigger)]);
    await wait('#lgRetry');await hidden('#lgDetails');
    assert.ok(!(await text('#ledgerDialog')).includes(other));
  }
  const inspect=async(selector,path,scope={})=>{
    const [r]=await Promise.all([p.waitForResponse(r=>r.url().startsWith(base+'/api/'+path+'?')),click(selector)]);
    assert.equal(r.status(),200,path);
    assert.equal(r.request().method(),'GET');
    const params=new URL(r.url()).searchParams;
    for(const [k,v] of Object.entries(scope))assert.equal(params.get(k),String(v),path+' scope '+k);
    const body=await r.json();
    assert.ok(safe(JSON.stringify(body)));
    await wait(path===details?'#lgDetails':'#lgReport');
    assert.ok(safe(await text('#ledgerDialog')));
    if(path===details){
      const rows=await p.locator(entry).evaluateAll(els=>els.map(el=>[el.dataset.job,Number(el.dataset.attempt)]));
      assert.deepEqual(rows,body.items.map(j=>[j.jobId,j.attempt]));
      assert.equal(await p.locator('#lgCSV,#lgJSON').count(),0);
    }
    return body;
  };
  const report=(selector,scope)=>inspect(selector,summary,scope);
  const entries=(selector,scope)=>inspect(selector,details,scope);
  async function download(format,scope){
    const before=auditCount();
    const [file]=await Promise.all([p.waitForEvent('download'),click('#lg'+format.toUpperCase())]);
    assert.ok(file.suggestedFilename().endsWith('.'+format));
    const stream=await file.createReadStream(),parts=[];
    for await(const chunk of stream)parts.push(chunk);
    const content=Buffer.concat(parts).toString('utf8');
    await file.delete();
    assert.ok(safe(content));
    assert.ok(history.every(row=>!content.includes(row.id)));
    assert.equal(auditCount(),before+1);
    assert.ok(!exports.at(-1).has('page'));
    for(const [k,v] of Object.entries(scope))assert.equal(exports.at(-1).get(k),v);
    return format==='json'?JSON.parse(content):content;
  }

  await p.goto(base+'/#apps/'+main);await login(admin);await wait(fromApp);
  assert.ok((await text('.appIdentity')).includes(main));
  await sizes('profile');
  const start=p.url(),scope={app:main,group:'capability'};
  const app=await report(fromApp,scope);
  assert.equal(app.month,month);
  assert.equal(app.group,'capability');
  assert.equal(app.summary.reported,44);
  assert.equal(app.summary.unpriced,1);
  assert.equal(app.summary.costUsd,null);
  assert.equal(app.summary.failed,1);
  assert.deepEqual(app.items.map(r=>[r.key,r.reported]),[
    [brief,24],[main+'/translate',11],[main+'/review',6],[main+'/research',3]
  ]);
  assert.match(await text('.lgTotal'),/已估部分[\s\S]*金额不完整/);
  assert.ok((await text('[data-lg-remove=app]')).includes(main));
  assert.equal(p.url(),start);
  await sizes('by capability');
  if(process.argv.includes('--screenshots')&&!process.argv.includes('--webkit')){
    await p.evaluate(async()=>{
      await document.fonts.ready;
      document.activeElement?.blur();document.querySelector('.lgBody').scrollTop=0;
    });
    await p.mouse.move(1,1);await p.waitForTimeout(300);
    await p.screenshot({path:join(import.meta.dirname,'../docs/images/app-ledger'+(mobile?'-mobile':'')+'.png')});
  }
  if(mobile)await p.setViewportSize(small);
  await sizes('by capability');
  const json=await download('json',scope);
  assert.deepEqual(json.filters,{app:main});
  assert.deepEqual(json.items,app.items);
  const feb=await report('#lgEarlier',{...scope,month:'2027-02'});
  assert.equal(feb.summary.reported,1);assert.equal(feb.items[0].key,brief);
  await report('#lgLater',{...scope,month});
  await close();assert.equal(p.url(),start);await wait(fromBrief);await sizes('capability button');

  const narrow={app:main,capability:brief,group:'node'};
  const byNode=await report(fromBrief,narrow);
  assert.equal(byNode.group,'node');
  assert.deepEqual(byNode.items.map(r=>[r.key,r.reported]),nodes.map(id=>[id,12]));
  assert.equal(byNode.summary.reported,24);
  assert.equal(await p.locator('[data-lg-remove]').count(),2);
  assert.equal(p.url(),start);
  await rejectMismatchedPage('#lgEntries',items=>{items[1]=items[0];});
  const first=await entries('#lgRetry',narrow);
  assert.equal(first.total,24);assert.equal(first.page,1);assert.equal(first.items.length,20);
  assert.equal(first.items[0].pricing,'missing_rate');
  assert.equal(first.items[0].costUsd,null);
  await click(entry+' summary');await wait(entry+'[open] .lgJobId');
  const expanded=entry+'[open]';
  assert.equal(await text(expanded+' .lgJobId'),history[0].id);
  assert.match(await text(expanded+' .lgCharge'),/缺少单价/);
  assert.deepEqual(await p.locator(expanded+' .lgBreakdown strong').allInnerTexts(),['54,000','8,000','6,000','1,500']);
  await sizes('expanded missing price');
  await click(expanded+' .lgCopy');
  await p.waitForFunction(()=>window.copiedIds.length===1);
  assert.deepEqual(await p.evaluate(()=>window.copiedIds),[history[0].id]);
  const last=await entries('#lgNext',{...narrow,page:2});
  assert.equal(last.items.length,4);
  for(const [i,item] of [...first.items,...last.items].entries()){
    const expected=history[i];
    assert.deepEqual([item.jobId,item.attempt,item.at,item.node,item.agent,item.department,item.app,item.capability],
      [expected.id,1,expected.at,expected.node,agent,department,main,brief]);
    assert.equal(item.outcome,i===16?'failed':'succeeded');
    assert.equal(item.inputTokens,expected.usage.input);
  }
  await click(entry+' summary');await wait(entry+'[open] .lgJobId');
  await sizes('expanded priced entry');
  const trace=expanded+' .lgTrace';
  await click(trace);await wait('.runEntry.lateTarget[data-run="1"]');
  assert.ok((await text('#attemptsDialog')).includes(history[20].id));
  assert.ok(safe(await text('#attemptsDialog')));
  assert.deepEqual(jobReads,[]);
  const position=await p.locator('.lgBody').evaluate(el=>el.scrollTop);
  await click('#runsClose');await hidden('#attemptsDialog');await wait(trace);
  assert.equal(await p.locator('.lgBody').evaluate(el=>el.scrollTop),position);
  assert.equal(await text(expanded+' .lgJobId'),history[20].id);
  await click(trace);await wait('.runEntry.lateTarget');await click('#runsDetail');
  await wait('#detail [data-action=attempts]');
  assert.ok((await text('#detailBody')).includes(output));
  assert.equal(jobReads[0],'/api/jobs/'+history[20].id);
  await click('#detail .dialogHead button');await hidden('#detail');
  await p.waitForFunction(()=>!document.querySelector('#detailBody').textContent);
  assert.equal(await text(expanded+' .lgJobId'),history[20].id);
  assert.equal(p.url(),start);
  await p.evaluate(()=>window.denyCopy=true);
  await click(expanded+' .lgCopy');
  await p.waitForFunction(()=>document.querySelector('#lgStatus').textContent.includes('手动复制'));
  assert.equal(await p.evaluate(()=>getSelection().toString()),history[20].id);
  assert.deepEqual(await p.evaluate(()=>window.copiedIds),[history[0].id]);
  if(mobile){
    await p.setViewportSize({width:667,height:320});await sizes('landscape entries');
    await p.setViewportSize(small);
  }
  await entries('#lgPrev',{...narrow,page:1});
  const back=await report('#lgBack',narrow);
  assert.deepEqual(back.items,byNode.items);
  const partial=await report(quality('unpriced'),{...narrow,quality:'unpriced'});
  assert.equal(partial.summary.reported,1);assert.equal(partial.items[0].key,nodes[1]);
  assert.match(await text('.lgAmount'),/待核算/);
  // An out-of-scope payload must not replace this report. A retry keeps
  // both the selected capability and the unpriced-only condition.
  await rejectMismatchedPage('#lgEntries',items=>{items[0].capability=other+'/brief';});
  await rejectMismatchedPage('#lgRetry',items=>{items[0]=first.items[1];});
  const unpriced=await entries('#lgRetry',{...narrow,quality:'unpriced'});
  assert.deepEqual(unpriced.items.map(r=>r.jobId),[history[0].id]);
  await report('#lgBack',{...narrow,quality:'unpriced'});
  await close();assert.equal(p.url(),start);
  console.log('PASS',mobile?'touch':'desktop','application and capability shortcuts, month, scoped JSON, 24 attempts, missing price, mismatched pages, copy and back');

  // A capability is scoped to its application. Removing the application
  // must clear its capability as well, without dropping the node filter.
  await p.evaluate(()=>location.hash='usage');
  await wait('#openLedger');
  const all=await report('#openLedger');
  assert.equal(all.summary.reported,51);assert.equal(all.group,'department');
  await report('#lgEarlier',{month:'2027-02'});
  await entries('#lgEntries');
  const older=await entries('#lgNext',{month:'2027-02',page:2});
  assert.equal(older.items.find(item=>item.jobId===retried&&item.attempt===1).outcome,'failed');
  await click(entry+'[data-job="'+retried+'"][data-attempt="1"] summary');
  const n=jobReads.length;
  await click(trace);await wait('.runEntry.failed.lateTarget[data-run="1"]');
  assert.ok((await text('#attemptsDialog')).includes(retried));
  assert.equal(await text('#runsPage'),'指定记录');
  assert.equal(jobReads.length,n);
  await click('#runsClose');await wait(trace);
  assert.equal(await text(expanded+' .lgJobId'),retried);
  await report('#lgBack');await report('#lgLater',{month});
  console.log('PASS exact attempt across 22 runs, explicit detail only, original expanded row and page preserved');
  const byApp=await report(group('app'));
  assert.equal(byApp.total,4);
  const caps=await report(byKey(byApp,main),scope);
  assert.deepEqual(caps.items,app.items);
  const scoped=await report(byKey(caps,brief),narrow);
  assert.deepEqual(scoped.items,byNode.items);
  const csv=await download('csv',narrow);
  assert.equal(csv.trimEnd().split('\r\n').length,4);
  assert.ok(csv.includes(brief)&&!csv.includes(other));
  const device=await report(byKey(scoped,nodes[1]),{app:main,capability:brief,node:nodes[1]});
  assert.equal(device.summary.reported,12);
  const onDevice=await entries('#lgEntries',{app:main,capability:brief,node:nodes[1]});
  assert.deepEqual(onDevice.items.map(r=>r.jobId),history.filter(j=>j.node===nodes[1]).map(j=>j.id));
  await report('#lgBack',{app:main,capability:brief,node:nodes[1]});
  const removed=await report('[data-lg-remove=app]',{node:nodes[1]});
  assert.equal(removed.summary.reported,23);
  assert.equal(await p.locator('[data-lg-remove=app],[data-lg-remove=capability]').count(),0);
  await report('#lgClear');
  const allCaps=await report(group('capability'));
  assert.equal(allCaps.total,7);
  assert.match(await text('.lgTable'),/无能力归属/);
  await sizes('maximum-length capability');
  const pair=longApp+'/'+longCap;
  const longest=await report(byKey(allCaps,pair),{capability:pair});
  assert.equal(longest.summary.reported,1);await sizes('long capability chip');
  const long=await entries('#lgEntries',{capability:pair});
  assert.equal(long.total,1);assert.equal(long.items[0].capability,pair);
  await click(entry+' summary');await wait(entry+'[open] .lgJobId');
  await sizes('long capability details');
  await report('#lgBack');await report('#lgReset');
  const allApps=await report(group('app'));
  const noApp=await report(byKey(allApps,null),{app:''});
  assert.equal(noApp.summary.reported,1);
  const manual=await entries('#lgEntries',{app:''});
  assert.deepEqual(manual.items.map(j=>[j.source,j.app,j.capability]),[['manual',null,null]]);
  await report('#lgBack');await report('#lgReset');
  const together=await report(group('capability'));
  const sales=await report(byKey(together,other+'/brief'),{capability:other+'/brief'});
  assert.equal(sales.summary.reported,5);
  assert.equal(sales.summary.unpriced,0);
  const none=await report(quality('unpriced'),{capability:other+'/brief',quality:'unpriced'});
  assert.equal(none.total,0);await wait('.lgEmpty');await hidden('#lgEntries');
  await report('#lgUnfilter');
  console.log('PASS matching capability IDs in separate apps, manual records, long IDs, combined filters, CSV and empty selection');

  // Delay a real details response past logout and login as a new account.
  // The next user's report must survive, with no detail or file from the old one.
  const appRows=await report(group('capability'));
  await report(byKey(appRows,brief),{capability:brief});
  await delay(pattern,'#lgEntries',async()=>{
    await p.evaluate(()=>signOut());await login(operator);await hidden('#ledgerDialog');
    await wait('#openLedger');await report('#openLedger');
  });
  await wait('#lgReport');await hidden('#lgDetails');
  assert.equal(await p.locator('#lgCSV,#lgJSON,[data-lg-remove]').count(),0);
  assert.ok(!(await text('#ledgerDialog')).includes(history[0].id));
  const operatorRows=await report(group('app'));
  const bySales=await report(byKey(operatorRows,other),{app:other,group:'capability'});
  assert.equal(bySales.summary.reported,5);
  const items=await entries('#lgEntries',{app:other});
  assert.equal(items.total,5);assert.ok(items.items.every(r=>r.capability===other+'/brief'));
  await click(entry+' summary');await wait(entry+'[open] .lgJobId');
  await click(trace);await wait('.runEntry.lateTarget');
  assert.ok((await text('#attemptsDialog')).includes(items.items[0].jobId));
  await p.evaluate(()=>window.dispatchEvent(new Event('offline')));
  await hidden('#ledgerDialog');await hidden('#attemptsDialog');
  await p.evaluate(()=>window.dispatchEvent(new Event('online')));
  await hidden('#warning');
  await report('#openLedger');const latest=await entries('#lgEntries');
  await click(entry+' summary');await click(trace);await wait('.runEntry.lateTarget');
  await delay(base+'/api/jobs/'+latest.items[0].jobId,'#runsDetail',async()=>{
    await wait('#detail[open]');
    await p.evaluate(()=>window.dispatchEvent(new Event('pagehide')));
    await report('#openLedger');
  });
  assert.equal(await p.locator('#attemptsDialog,#detail[open],#lgDetails').count(),0);
  assert.equal(await p.textContent('#detailBody'),'');
  await entries('#lgEntries');await click(entry+' summary');await click(trace);await wait('.runEntry.lateTarget');
  await click('#runsDetail');await wait('#detail [data-action=attempts]');
  await click('#detail [data-action=attempts]');await wait('#runsList .runEntry');
  await p.evaluate(()=>window.dispatchEvent(new Event('pagehide')));
  assert.equal(await p.locator('#ledgerDialog,#attemptsDialog,#detail[open]').count(),0);
  assert.equal(await p.textContent('#detailBody'),'');
  const count=reads;
  for(const token of [viewer,employee]){
    await click('#logout');await login(token);
    await p.evaluate(()=>location.hash='usage');
    await p.waitForFunction(label=>document.querySelector('#title')?.textContent===label,token===viewer?'用量统计':'我的任务');
    await hidden('#openLedger');
    await p.evaluate(()=>openLedger());
    assert.equal(await p.locator('#ledgerDialog,[data-action=appLedger]').count(),0);
    assert.ok(!(await text('body')).includes(brief));
  }
  assert.equal(reads,count);
  assert.equal(downloads.length,2);assert.equal(exports.length,2);
  assert.deepEqual(errors,[]);
  console.log('PASS operator read access, restricted exports, viewer and employee exclusion, logout during slow read, background and offline cleanup');
  await p.close();
}

try{
  server.listen(0,'127.0.0.1');await once(server,'listening');
  base='http://127.0.0.1:'+server.address().port;
  await seed();
  const before=mark();
  browser=await launchPhone(tmp);
  await exercise(false);await exercise(true);
  assert.deepEqual(mark(),before);
  assert.equal(auditCount(),4);
}finally{
  await browser?.close();
  server.closeAllConnections();
  await new Promise(resolve=>server.close(resolve));
  rmSync(tmp,{recursive:true,force:true,maxRetries:3});
}
