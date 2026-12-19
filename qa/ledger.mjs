// Real loopback ledger API and downloadable exports, in-memory synthetic data.
import {launchPhone} from './phone-browser.mjs';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';
import {once} from 'node:events';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';

const root=join(import.meta.dirname,'../.local/tmp');
mkdirSync(root,{recursive:true,mode:0o700});
const tmp=mkdtempSync(join(root,'ledger-'));
process.env.TMPDIR=tmp;
const key=()=>randomBytes(32).toString('base64url');
const admin=key(),workers={'mini-01':key(),'mini-02':key(),'mini-03':key(),'mini-04':key()};
const ids=Object.keys(workers),agents=['writer','engineer','service','analyst'];
const departments=['市场运营部','产品研发部','客户服务部','数据分析部'];
const models=Array.from({length:23},(_,i)=>'assistant-'+String(i+1).padStart(2,'0'));
models[0]='nested/'+'edition-'.repeat(21)+'001';
const accountingEnv={
  MODEL_RATES:JSON.stringify(Object.fromEntries(models.map(m=>['sample/'+m,{input:2,output:9,cacheRead:0.2}]))),
  AGENT_DEPARTMENTS:JSON.stringify({engineer:departments[1],service:departments[2],analyst:departments[3]}),
  NODE_AGENT_DEPARTMENTS:JSON.stringify({'mini-01/writer':departments[0]})
};
let now=Date.parse('2027-02-28T17:30:00Z');
const {server,pool,fleet,schedules}=createPoolServer({admin,workers,file:':memory:',clock:()=>now,accountingEnv,recoveryEnv:{}});
const heartbeat=()=>ids.forEach((id,i)=>fleet.heartbeat({id,instance:'fixture'+i,mock:false,slots:5,agents:[agents[i]],
  tags:[],memory:36,cpu:20,running:[],machine:{fingerprint:String(i+1).repeat(64),hostname:'private-hostname',ready:true,
    managed:true,gateway:true,checkedAt:now,agents:[{id:agents[i],skills:[]}],skills:[]}}));
const auditCount=()=>pool.sql("SELECT COUNT(*) n FROM audits WHERE action='导出用量月报'").get().n;
const secret='仅供测试的内部正文';
let browser;
try{
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  const shift=pool.access.issue({role:'operator',id:'shift'},master).token;
  const viewer=pool.access.issue({role:'viewer',id:'viewer'},master).token;
  const staff=pool.access.issue({role:'employee',id:'staff',department:departments[0],agents:['writer']},master).token;
  const worker=async(i,verb,data={})=>{
    const id=ids[i];
    const response=await fetch(base+'/api/worker/'+verb,{method:'POST',redirect:'error',
      headers:{authorization:'Bearer '+workers[id],'content-type':'application/json'},
      body:JSON.stringify({id,instance:'fixture'+i,...data})});
    const result=await response.json();
    assert.equal(response.status,200,result.error);
    return result;
  };
  const run=async(i,k,kind='ok')=>{
    if(kind!=='schedule')pool.access.job(master,{agent:agents[i],pin:ids[i],prompt:secret});
    const {job}=await worker(i,'claim');
    assert.ok(job);
    if(kind==='missing')return job;
    const model=kind==='unpriced'?'price-pending':models[k%models.length];
    const usage=kind==='incomplete'?{total:1240}:
      {provider:'sample',model,input:46_100+k*230,output:12_040+i*414,cacheRead:825};
    await worker(i,'finish',{jobId:job.id,lease:job.lease,output:secret,
      ...(kind==='uncertain'?{uncertain:true}:{ok:kind!=='failed'}),usage});
    return job;
  };
  heartbeat();
  await run(0,0); // Still February in UTC, March in Shanghai.
  now=Date.parse('2027-03-18T08:00:00Z');heartbeat();
  for(const [i,n] of [17,12,8,5].entries()){
    for(let k=0;k<n;k++){
      const kind=k===0?['unpriced','ok','incomplete','uncertain'][i]:i===0 && k===1?'failed':'ok';
      await run(i,i*9+k,kind);
    }
  }
  const planned={name:'数据分析简报',agent:agents[3],pin:ids[3],prompt:secret,limit:1,
    days:[1,2,3,4,5,6,7],time:'16:01',zone:'Asia/Shanghai'};
  const {slots}=schedules.preview(master,planned);
  schedules.create(master,{...planned,confirm:true,expectedNextAt:slots[0]},randomUUID());
  now=slots[0];heartbeat();schedules.tick();await run(3,9,'schedule');
  // A pre-upgrade usage row without a claim snapshot or node mapping.
  pool.sql('INSERT INTO usage_runs(jobId,attempt,agent,ok,recordedAt,tokens) VALUES(?,?,?,?,?,?)')
    .run('old-usage',1,'old-agent',1,now,1245);
  const lost=await run(0,99,'missing');
  now+=46000;pool.expire();heartbeat();
  browser=await launchPhone(tmp);
  const phone={width:390,height:844},desktop={width:1360,height:980};
  const p=await browser.newPage({viewport:phone,hasTouch:true,isMobile:true,timezoneId:'Asia/Shanghai'});
  p.setDefaultTimeout(8000);
  const errors=[],downloads=[],exports=[];
  p.on('pageerror',e=>errors.push(e.message));
  p.on('download',d=>downloads.push(d));
  p.on('request',r=>{
    if(r.url().startsWith(base+'/api/ledger/export?'))exports.push(new URL(r.url()).searchParams);
  });
  await p.route('**/*',r=>r.request().url().startsWith(base+'/')?r.continue():r.abort());
  const wait=s=>p.waitForSelector(s,{state:'visible'});
  const hidden=s=>p.waitForSelector(s,{state:'hidden'});
  const click=s=>p.locator(s).first().click();
  const text=s=>p.locator(s).first().innerText();
  const count=s=>p.locator(s).count();
  const group=name=>'[data-lg-group="'+name+'"]',quality=name=>'[data-lg-quality="'+name+'"]';
  const request=async s=>{
    const response=p.waitForResponse(r=>r.url().startsWith(base+'/api/ledger?'));
    await click(s);
    const res=await response;
    assert.ok(res.ok(),await res.text());
    await wait('#lgReport');
    return res.json();
  };
  const close=async()=>{await click('#lgClose');await hidden('#ledgerDialog');};
  const login=async token=>{
    await p.fill('#login input',token);await click('#login button');await wait('#shell');
    if(token!==staff){
      await p.evaluate(()=>location.hash='usage');
      await p.waitForFunction(()=>document.querySelector('#title')?.textContent==='用量统计');
    }
  };
  const switchUser=async token=>{await click('#logout');await login(token);};
  const widths=async()=>{
    for(const [width,height] of [[320,658],[375,812],[390,844],[716,385],[840,860],[960,700],[1360,980]]){
      await p.setViewportSize({width,height});
      const bad=await p.evaluate(()=>[document.documentElement,...document.querySelectorAll(
        'dialog[open],#workspace,header,.actions,.lgBody,.lgFoot,.lgExport,.lgPager,.lgRow,.lgMonth,.lgSummary,.lgSummary > div,#lgPeriod,.lgItem,.lgTable,.lgTabs,.lgChecks,.lgFilters,.lgFilters button,.lgKey,.lgPrice')]
        .filter(el=>el.clientWidth && el.scrollWidth>el.clientWidth+2).map(el=>[el.id||el.className||el.tagName,el.scrollWidth,el.clientWidth]));
      assert.deepEqual(bad,[],'width '+width);
    }
    await p.setViewportSize(phone);
  };
  async function download(format){
    const ready=p.waitForEvent('download');
    await click('#lg'+format.toUpperCase());
    const file=await ready;
    assert.ok(file.suggestedFilename().endsWith('.'+format));
    const stream=await file.createReadStream(),parts=[];
    for await(const chunk of stream)parts.push(chunk);
    const content=Buffer.concat(parts).toString('utf8');
    await file.delete();
    for(const value of [secret,'private-hostname','old-usage',lost.id,lost.lease,...Object.values(workers),admin])
      assert.ok(!content.includes(value));
    assert.ok(!exports.at(-1).has('page'));
    return format==='json'?JSON.parse(content):content;
  }
  await p.goto(base);await login(admin);await wait('#openLedger');await wait('#pricingOpen');await widths();
  await p.fill('#search','不存在的部门');
  await p.route('**/api/ledger?*',r=>r.abort(),{times:1});
  await click('#openLedger');await wait('#lgRetry');
  const initial=await request('#lgRetry');
  assert.equal(initial.zone,'Asia/Shanghai');
  assert.equal(initial.month,'2027-03');
  assert.equal(initial.total,5);
  assert.equal(initial.summary.reported,45);
  assert.equal(initial.summary.unreported,1);
  assert.equal(initial.summary.unpriced,3);
  assert.equal(initial.summary.legacy,1);
  assert.equal(initial.summary.costUsd,null);
  assert.match(await text('.lgTotal'),/已估部分[\s\S]*金额不完整/);
  assert.equal(await count('.lgItem'),5);
  assert.match(await text('.lgItem'),/市场运营部/);
  assert.match(await text('.lgPrice'),/部分/);
  await widths();
  if(process.argv.includes('--screenshots')){
    for(const [viewport,suffix] of [[desktop,''],[phone,'-mobile']]){
      await p.setViewportSize(viewport);
      await p.evaluate(()=>{document.activeElement?.blur();document.querySelector('.lgBody').scrollTop=0;});
      await p.mouse.move(1,1);await p.waitForTimeout(400);
      await p.screenshot({path:join(import.meta.dirname,'../docs/images/ledger'+suffix+'.png')});
    }
  }

  const initialExport=await download('json');
  assert.deepEqual(initialExport.summary,initial.summary);
  assert.equal(initialExport.items.length,5);
  assert.equal(auditCount(),1);
  const department=await request('.lgItem');
  assert.equal(department.group,'agent');
  assert.equal(department.items[0].key,'writer');
  assert.equal(department.summary.reported,18);
  const agent=await request('.lgItem');
  assert.equal(agent.group,'node');assert.equal(agent.items[0].key,'mini-01');
  const node=await request('.lgItem');
  assert.equal(node.group,'model');assert.equal(await count('[data-lg-remove]'),3);
  const gaps=await request(quality('unreported'));
  assert.equal(gaps.total,1);assert.equal(gaps.items[0].key,null);
  assert.equal(gaps.summary.unreported,1);
  assert.match(await text('.lgAmount'),/待核算/);
  assert.doesNotMatch(await text('.lgAmount'),/\$0/);
  await request('.lgItem');await widths();
  assert.match(await text('.lgFilters'),/未记录模型/);
  const exported=await download('json');
  assert.deepEqual(exported.filters,{department:departments[0],agent:'writer',node:'mini-01',quality:'unreported',model:''});
  assert.equal(exported.items[0].key,'manual');
  assert.equal(auditCount(),2);
  await request('[data-lg-remove=department]');assert.equal(await count('[data-lg-remove]'),3);
  await request('#lgClear');assert.equal(await count('[data-lg-remove]'),0);
  const sources=await request(group('source'));
  assert.deepEqual(new Set(sources.items.map(r=>r.key)),new Set(['manual','schedule',null]));
  assert.match(await text('.lgTable'),/定时派单/);
  const old=await request(quality('legacy'));
  assert.equal(old.total,1);assert.equal(old.summary.unpriced,1);
  const unpriced=await request(quality('unpriced'));
  assert.equal(unpriced.summary.reported,3);
  assert.equal(unpriced.summary.unreported,0);
  await request(quality('all'));
  const dept=await request(group('department'));
  const complete=dept.items.findIndex(row=>row.key===departments[1]);
  await request('[data-lg-item="'+complete+'"]');
  assert.match(await text('.lgTotal'),/预估费用/);
  assert.doesNotMatch(await text('.lgTotal'),/金额不完整/);
  assert.equal(await count('.lgPrice em'),0);
  await request('#lgReset');
  console.log('PASS independent month view, partial vs complete estimates, five dimensions, empty-key filtering and audit exports');

  const page=await request(group('model'));
  assert.equal(page.items.length,20);assert.ok(page.total>20);
  await widths();
  const longModel=page.items.findIndex(r=>r.key==='sample/'+models[0]);
  assert.ok(longModel>=0);
  await request('[data-lg-item="'+longModel+'"]');
  assert.ok((await text('[data-lg-remove=model]')).includes(models[0]));
  await widths();
  await request('#lgReset');await request(group('model'));
  const page2=await request('#lgNext');
  assert.equal(page2.page,2);
  assert.equal(await count('.lgItem'),page.total-20);
  const all=await download('json');
  assert.equal(all.items.length,page.total);assert.equal(all.group,'model');
  assert.equal(all.items[0].key,page.items[0].key);
  const csv=await download('csv');
  assert.ok(csv.includes('完整预估 USD'));
  assert.equal(csv.trimEnd().split('\r\n').length,page.total+2);
  assert.equal(auditCount(),4);
  await request('#lgPrev');
  await p.selectOption('#lgPeriod [name=zone]','UTC');
  assert.ok(await p.isHidden('#lgReport'));
  assert.ok(await p.isHidden('#lgCSV'));
  const utc=await request('#lgQuery');assert.equal(utc.summary.reported,44);
  const feb=await request('#lgEarlier');assert.equal(feb.month,'2027-02');
  assert.equal(feb.summary.reported,1);assert.equal(feb.summary.costUsd,feb.summary.knownCostUsd);
  const jan=await request('#lgEarlier');assert.equal(jan.month,'2027-01');
  assert.equal(jan.total,0);
  assert.match(await text('.lgEmpty'),/AGENT_DEPARTMENTS/);
  assert.equal(await count('#lgCSV'),0);
  await request('#lgLater');
  await p.fill('#lgPeriod [name=month]','2027-03');
  await request('#lgQuery');await request('#lgReset');
  await p.route('**/api/ledger/export?*',r=>r.abort(),{times:1});
  await click('#lgCSV');await wait('#lgError');
  assert.match(await text('#lgError'),/导出结果/);
  assert.equal(auditCount(),4);
  assert.equal(downloads.length,4);
  console.log('PASS paginated models, full filtered exports, rejected export recovery, UTC boundary and empty month guidance');

  // Preserve the historical outcome on late delivery. Its usage now counts once.
  const late=await worker(0,'finish',{durable:true,jobId:lost.id,lease:lost.lease,ok:true,output:secret,
    usage:{provider:'sample',model:models[0],input:2000,output:450}});
  assert.equal(late.late,true);
  const refreshed=await request('#lgQuery');
  assert.equal(refreshed.summary.unreported,0);
  assert.equal(refreshed.summary.uncertain,initial.summary.uncertain+1);
  assert.equal(refreshed.summary.reported,initial.summary.reported+1);
  assert.equal((await request(quality('unreported'))).total,0);
  await request('#lgUnfilter');
  await close();
  assert.equal(await p.inputValue('#search'),'不存在的部门');
  await p.fill('#search','');
  await wait('.reportRows');

  // An in-flight export still creates an audit record. Switching accounts
  // must prevent late data or a late download from reaching the next user.
  await request('#openLedger');
  const started=Promise.withResolvers(),resume=Promise.withResolvers();
  await p.route('**/api/ledger/export?*',async r=>{
    const response=await r.fetch();started.resolve();await resume.promise;await r.fulfill({response});
  },{times:1});
  await click('#lgJSON');await started.promise;
  await p.evaluate(()=>signOut());await login(shift);
  const stale=p.waitForResponse(r=>r.url().includes('/api/ledger/export?'));
  resume.resolve();await stale;
  assert.equal(auditCount(),5);
  assert.ok(await p.isHidden('#pricingOpen'));
  assert.equal(await count('#ledgerDialog'),0);
  await request('#openLedger');await widths();
  assert.equal(downloads.length,4);
  assert.equal(await count('#lgCSV,#lgJSON'),0);
  await request(group('agent'));
  assert.equal(await count('.lgItem'),5);
  await close();
  await switchUser(viewer);await wait('.reportRows');
  assert.ok(await p.isHidden('#openLedger'));assert.ok(await p.isHidden('#pricingOpen'));
  await p.evaluate(()=>openLedger());assert.equal(await count('#ledgerDialog'),0);
  await switchUser(staff);await p.evaluate(()=>location.hash='usage');
  await p.waitForFunction(()=>document.querySelector('#title')?.textContent==='我的任务');
  assert.ok(await p.isHidden('#openLedger'));
  await p.evaluate(()=>openLedger());assert.equal(await count('#ledgerDialog,.reportRows'),0);
  assert.deepEqual(errors,[]);
  console.log('PASS late usage reconciliation, no download on account change, operator read-only access, viewer totals and employee exclusion');

} finally {
  await browser?.close();
  await new Promise(resolve=>server.close(resolve));
  rmSync(tmp,{force:true,recursive:true,maxRetries:3});
}
