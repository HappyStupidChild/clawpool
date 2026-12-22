// Local controller, synthetic accounts, durable job history in memory. A
// browser may only issue result searches and personal star updates.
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
const tmp=mkdtempSync(join(root,'results-'));
process.env.TMPDIR=tmp;
const key=()=>randomBytes(32).toString('base64url');
const desktop={width:1380,height:952},phone={width:390,height:844},small={width:320,height:568};
const at=t=>Date.parse('2027-04-19T'+t+'+08:00'),day=86400000;
const node='mini-shanghai',actual='studio-pro',department='内容运营部';
const admin=key(),worker=key(),app='weekly-hub',capability='digest';
let now=at('08:00:00')-35*day,base,browser;
const {server,pool,fleet,apps,schedules}=createPoolServer({admin,workers:{[node]:worker},file:':memory:',
  clock:()=>now,recoveryEnv:{},accountingEnv:{}});
const issue=(id,role,extra={})=>pool.access.issue({id,role,...extra},master).token;
const long='archive-'.padEnd(64,'x');
const scope={agents:['report','writer','translate','analyst',long],roles:['weekly-brief','research'],department};
const mine=issue('editor','employee',scope),peer=issue('colleague','employee',scope);
const operator=issue('shift','operator'),viewer=issue('observer','viewer');
const prompt='只在任务详情中展示的指令',privatePeer='同事自己的执行结果',failure='非成功任务的执行信息';
const hidden=[admin,worker,mine,peer,operator,viewer,prompt,failure,'private-host','private-request-'];
const safe=s=>hidden.every(v=>!s.includes(v)&&!s.includes(encodeURIComponent(v)));
const report=[
  '华东门店周报 · 4 月 12 日至 18 日','',
  '12 家门店接待 8,640 人次，周环比增长 8%。','',
  '01   客流变化',
  '上海静安店和杭州湖滨店贡献近半新增客流。','',
  '02   商品反馈',
  '轻量系列售出 326 件，浅灰色最受欢迎。','',
  '03   下周安排',
  '周二前完成跨店调货，周五复核周末排班。'
].join('\n');
const exact='\n  首行\r\n第二行 · 🌿\t<&乙>\r\n</pre><b id="unsafeOutput">原文</b>\r\n尾行  \r\n';
const outputs={empty:'',truncated:'节选正文\n[结果过长，已截断]',
  omitted:'仅文字正文\n[仅返回文本，附件未传输]',invalid:'已转换的正文\n[文本含无效字符，已替换]'};
const rows=[],ids={},mark=()=>pool.sql('SELECT id,node,status,attempts,updatedAt FROM jobs ORDER BY rowid').all();
const endpoint='jobs/results',result=id=>'jobs/'+id+'/result',star=id=>'jobs/'+id+'/star';
const defaults={page:1,q:'',period:'',source:'',starred:false};
const row=id=>'.rsRow[data-id="'+id+'"]',tab=name=>'[data-rs-tab="'+name+'"]';
const path=name=>base+'/api/'+name;
async function seed(){
  let seq=0;
  async function api(route,body,token=mine,status=200){
    const r=await fetch(path(route),{method:'POST',redirect:'error',body:JSON.stringify(body),
      headers:{authorization:'Bearer '+token,'content-type':'application/json','idempotency-key':'private-request-'+(++seq)}});
    const data=await r.json();
    assert.equal(r.status,status,route+' '+(data.error||''));
    return data;
  }
  const send=(verb,data={})=>api('worker/'+verb,{id:node,instance:'fixture',...data},worker);
  const agents=[...scope.agents,actual];
  const heartbeat=()=>({mock:false,agents,slots:3,tags:[],cpu:18,memory:32,running:[],
    machine:{fingerprint:'a'.repeat(64),hostname:'private-host',managed:true,ready:true,gateway:true,
      checkedAt:now,skills:[],agents:agents.map(id=>({id,skills:[]}))}});
  await send('heartbeat',heartbeat());
  fleet.settings(node,{department,name:'上海内容中心'});
  fleet.agentSettings(node,actual,{roles:scope.roles,paused:false,limit:2},master.id);
  const record=(id,agent,output,source='manual',warning='',personal=true)=>{
    rows.unshift({id,agent,output,source,warning,personal,updatedAt:now});
  };
  // More than the 200 recent jobs. Exercise real dispatch for every claim.
  const owner=pool.access.identity('editor');
  pool.transaction(()=>{
    for(let i=0;i<205;i++){
      if(i===203)now=at('08:00:00')-15*day;
      if(i===204)now=at('08:00:00')-3*day;
      if(i%15===0||i>=203)fleet.heartbeat({id:node,instance:'fixture',...heartbeat()});
      const agent='writer',output='历史周报 '+(i+1);
      const {id}=pool.access.job(owner,{agent,prompt});
      const {job}=pool.claim(node);assert.equal(job?.id,id);
      now+=1000;
      pool.finish({id:node,jobId:id,lease:job.lease,output,ok:true});
      record(id,agent,output);
      if(i===0)ids.oldest=id;
    }
  });
  async function run(label,agent,output,{id,source='manual',token=mine,warning='',outcome={ok:true}}={}){
    now+=60000;
    const byRole=scope.roles.includes(agent);
    id??=(await api('jobs',{agent,byRole,prompt},token,201)).id;
    ids[label]=id;
    await send('heartbeat',heartbeat());
    const {job}=await send('claim');
    assert.equal(job?.id,id);assert.equal(job.agent,byRole?actual:agent);
    hidden.push(job.lease);
    now+=12000;
    await send('finish',{jobId:id,lease:job.lease,...outcome,output});
    if(outcome.ok)record(id,agent,output,source,warning,token===mine);
    if(outcome.ok&&source==='manual'&&!warning)forwardable.set(id,token);
  }
  now=at('09:10:00');
  await run('failed','writer',failure,{outcome:{ok:false}});
  await run('review','writer',failure,{outcome:{uncertain:true}});
  await run('peer','report',privatePeer,{token:peer});
  await run('long',long,'历史分析\n'+'门店 🧭 汇总 '.repeat(6000));
  for(const [warning,output] of Object.entries(outputs)){
    const target={empty:'analyst',omitted:'research',truncated:'writer',invalid:'translate'}[warning];
    await run(warning,target,output,{warning});
  }
  await run('exact','writer',exact);
  const {token}=apps.issue({id:app,name:'运营工作台',days:30,capabilities:[
    {id:capability,nodes:[node],agent:'report',description:'模拟摘要',approval:false}]});
  hidden.push(token);
  const external=await api('v1/jobs',{capability,prompt,requestId:'private-request-digest'},token,201);
  await run('app','report','应用周报已完成',{id:external.id,token,source:'app'});
  await run('translated','translate','新版试用指南已完成中英双语校对。');
  const plan={name:'工作日市场摘要',agent:'research',byRole:true,prompt,time:'09:54',zone:'Asia/Shanghai',days:[1,2,3,4,5],limit:1};
  const expectedNextAt=(await api('schedules/preview',plan)).slots[0];
  assert.equal(expectedNextAt,at('09:54:00'));
  const schedule=await api('schedules',{...plan,expectedNextAt,confirm:true},mine,201);
  now=expectedNextAt;schedules.tick();
  const planned=schedules.detail(owner,schedule.id).runs[0].jobId;
  await run('scheduled','research','本周市场摘要\n'+report,{id:planned,source:'schedule'});
  now=at('10:22:00');
  await run('analysis','analyst','华南区域门店分析\n'+report);
  now=at('11:10:00');
  await run('report','weekly-brief',report);
}

const baseFields=['id','agent','byRole','source','createdAt','updatedAt','attempts','starred','bytes','outputWarning'];
const staffFields=['node','assignedAgent','appId','capability'];
const records=new Map();
const forwardable=new Map();
function compareRow(j,expected,user,preview=false){
  const staff=user===admin||user===operator;
  const handoff=preview&&forwardable.get(expected.id)===user;
  const expectedKeys=[...baseFields,...(staff?staffFields:[]),...(preview?['output']:[]),...(handoff?['canHandoff']:[])].sort();
  assert.deepEqual(Object.keys(j).sort(),expectedKeys);
  if(handoff)assert.equal(j.canHandoff,true);
  assert.deepEqual([j.id,j.agent,j.byRole,j.source,j.updatedAt,j.bytes,j.outputWarning,j.starred],
    [expected.id,expected.agent,scope.roles.includes(expected.agent),expected.source,expected.updatedAt,
      Buffer.byteLength(expected.output),expected.warning,records.get(user).has(expected.id)]);
  if(staff){
    assert.equal(j.node,node);
    assert.equal(j.assignedAgent,j.byRole?actual:j.agent);
    if(expected.source==='app')assert.deepEqual([j.appId,j.capability],[app,capability]);
  }
  if(preview)assert.equal(j.output,expected.output);
}
function expectedRows(user,params){
  const staff=user===admin||user===operator;
  const found=rows.filter(r=>{
    if(!staff&&(user===mine?!r.personal:r.id!==ids.peer))return false;
    if(params.source&&params.source!==r.source)return false;
    if(params.period&&r.updatedAt<now-day*({'24h':1,'7d':7,'30d':30}[params.period]))return false;
    const fields=[r.id,r.agent];
    if(staff){
      fields.push(node);
      if(scope.roles.includes(r.agent))fields.push(actual);
      if(r.source==='app')fields.push(app,capability);
    }
    return fields.some(field=>field.toLowerCase().includes(params.q.toLowerCase()));
  });
  const saved=r=>records.get(user).has(r.id);
  const warningCounts={any:0,empty:0,truncated:0,invalid:0,omitted:0};
  for(const row of found){
    if(!row.warning||params.starred&&!saved(row))continue;
    warningCounts.any++;warningCounts[row.warning]++;
  }
  const matches=found.filter(r=>!params.warning||(params.warning==='any'?r.warning:r.warning===params.warning));
  const starred=matches.filter(saved);
  return {warningCounts,counts:{all:matches.length,starred:starred.length},items:params.starred?starred:matches};
}
async function openDevice(mobile){
  // WebKit can displace synthetic mouse coordinates on a secondary macOS
  // display. Use touch at both widths there, and a desktop mouse in Chromium.
  const touch=mobile||process.argv.includes('--webkit');
  const p=await browser.newPage({viewport:mobile?phone:desktop,hasTouch:touch,isMobile:mobile,
    timezoneId:'Asia/Shanghai',serviceWorkers:'block'});
  p.setDefaultTimeout(8500);
  let user,delayed=null,corrupt=null,disconnected=false,loseStar=false;
  const errors=[],queries=[],details=[],previews=[],writes=[],files=[];
  p.on('pageerror',e=>errors.push(e.message));
  p.on('download',d=>files.push(d));
  // Avoid the actual system clipboard and verify the exact string sent by the UI.
  await p.addInitScript(()=>{
    window.copies=[];
    Object.defineProperty(navigator,'clipboard',{value:{writeText:async value=>{
      if(window.rejectCopy)throw Error('Clipboard unavailable');
      window.copies.push(value);
    }}});
  });
  await p.route('**/*',async route=>{
    const req=route.request(),address=req.url();
    if(!address.startsWith(base+'/')||!safe(address+' '+(req.postData()||''))){
      errors.push('Unexpected browser origin or private request field');return route.abort();
    }
    if(!address.startsWith(path('')))return route.continue();
    const api=address.slice(path('').length);
    if(disconnected&&api==='state')return route.abort();
    if(req.method()==='POST'&&api===endpoint)queries.push(req.postDataJSON());
    else if(req.method()==='POST'&&/^jobs\/[\w-]+\/star$/.test(api))writes.push({api,body:req.postDataJSON()});
    else if(req.method()!=='GET'){errors.push('Unexpected browser write '+api);return route.abort();}
    else if(/^jobs\/[\w-]+\/result$/.test(api))previews.push(api);
    else if(/^jobs\/[\w-]+$/.test(api))details.push(api);
    if(loseStar&&api===star(ids.analysis)){
      loseStar=false;
      const response=await route.fetch({maxRedirects:0});
      assert.equal(response.status(),200);
      return route.abort();
    }
    if(delayed?.api===api){
      const hold=delayed;delayed=null;
      const response=await route.fetch({maxRedirects:0});
      hold.started.resolve(response.ok());await hold.release.promise;
      await route.fulfill({response});hold.done.resolve();return;
    }
    if(corrupt?.api===api){
      const change=corrupt.change;corrupt=null;
      const response=await route.fetch({maxRedirects:0}),json=await response.json();
      change(json);return route.fulfill({response,json});
    }
    return route.continue();
  });
  const click=s=>p.locator(s).first()[touch?'tap':'click']();
  const wait=s=>p.locator(s).first().waitFor({state:'visible'});
  const hidden=s=>p.locator(s).first().waitFor({state:'hidden'});
  const text=s=>p.locator(s).first().textContent();
  const go=hash=>p.evaluate(hash=>{location.hash=hash;},hash);
  const event=name=>p.evaluate(name=>window.dispatchEvent(new Event(name)),name);
  const visible=show=>p.evaluate(show=>{
    if(show)delete document.hidden;
    else Object.defineProperty(document,'hidden',{configurable:true,value:true});
    document.dispatchEvent(new Event('visibilitychange'));
  },show);
  const ready=()=>p.waitForFunction(()=>!syncing&&!submitting);
  const login=async token=>{
    user=token;
    if(!records.has(user))records.set(user,new Set());
    await p.fill('#login [name=token]',token);
    await click('#login [type=submit]');await wait('#shell');await ready();
  };
  const out=()=>p.evaluate(()=>signOut());
  const fit=async label=>{
    const bad=await p.evaluate(()=>[document.documentElement,...document.querySelectorAll(
      '#workspace,#rsPage,#rsPage :is(form,section,article,div,button,label,span,a,h2,pre),#detail[open] .resultText')]
      .filter(el=>el.clientWidth&&el.scrollWidth>el.clientWidth+2)
      .map(el=>[el.id||el.className||el.tagName,el.scrollWidth,el.clientWidth]));
    assert.deepEqual(bad,[],label+' overflow '+p.viewportSize().width);
  };
  async function delay(api,button,whilePending){
    const hold=delayed={api,started:Promise.withResolvers(),release:Promise.withResolvers(),done:Promise.withResolvers()};
    const timed=async promise=>{
      let timer;
      try{return await Promise.race([promise,new Promise((_,reject)=>{
        timer=setTimeout(()=>reject(Error('Delayed read timeout '+api)),8500);
      })]);}finally{clearTimeout(timer);}
    };
    try{
      await click(button);assert.ok(await timed(hold.started.promise));await whilePending();
    }finally{hold.release.resolve();}
    await timed(hold.done.promise);
    await p.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
  }
  async function query(trigger,patch={}){
    const expected={...defaults,...patch};
    const [r]=await Promise.all([p.waitForResponse(path(endpoint)),typeof trigger==='string'?click(trigger):trigger()]);
    assert.equal(r.status(),200);
    assert.deepEqual(r.request().postDataJSON(),expected);
    const data=await r.json(),match=expectedRows(user,expected);
    assert.deepEqual(data.counts,match.counts);
    assert.deepEqual(data.warningCounts,match.warningCounts);
    assert.equal(data.total,match.items.length);
    assert.equal(data.page,expected.page);assert.equal(data.pageSize,20);
    const wanted=match.items.slice((data.page-1)*20,data.page*20);
    assert.deepEqual(data.items.map(j=>j.id),wanted.map(j=>j.id));
    data.items.forEach((j,i)=>compareRow(j,wanted[i],user));
    assert.ok(safe(JSON.stringify(data)));
    await wait('#rsRows');await ready();
    await p.waitForFunction(items=>{
      const rows=Array.from(document.querySelectorAll('.rsRow'));
      return rows.length===items.length&&rows.every((el,i)=>el.dataset.id===items[i].id&&
        el.querySelector('.rsStar').getAttribute('aria-pressed')===String(items[i].starred));
    },data.items);
    assert.equal(await text('#rsAttention b'),String(match.warningCounts.any));
    assert.equal(await p.locator('#rsAttention').getAttribute('aria-pressed'),String(!!expected.warning));
    assert.equal(await p.locator('#rsWarning').isVisible(),!!expected.warning);
    if(expected.warning){
      assert.equal(await p.inputValue('#rsWarning'),expected.warning);
      assert.deepEqual(await p.locator('#rsWarning option').evaluateAll(options=>
        Object.fromEntries(options.map(opt=>[opt.value,Number(opt.textContent.split(' · ').at(-1))]))),match.warningCounts);
    }
    const shown=await text('#rsRows');
    assert.ok(safe(shown)&&!shown.includes(report)&&!shown.includes(privatePeer));
    if(user===mine||user===peer)assert.ok(!shown.includes(node)&&!shown.includes(actual));
    return data;
  }
  async function open(id,button=row(id)+' .rsOpen'){
    const count=details.length;
    const [r]=await Promise.all([p.waitForResponse(path(result(id))),click(button)]);
    assert.equal(r.status(),200);
    const data=await r.json();
    compareRow(data,rows.find(j=>j.id===id),user,true);
    assert.ok(safe(JSON.stringify(data)));
    await wait('#rsPreview[open] .resultText');
    assert.equal(await p.locator('#rsHandoff').isVisible(),forwardable.get(id)===user);
    assert.equal(details.length,count);
    assert.ok(safe(await text('#rsPreview')));
    if(user===mine)assert.ok(!(await text('#rsPreview')).includes(node));
    return data;
  }
  const close=async()=>{
    await click('#rsClose');await hidden('#rsPreview');
    await p.waitForFunction(()=>!document.querySelector('#rsBody')?.textContent);
  };
  async function favorite(id,starred,patch={},inPreview=false){
    const button=(inPreview?'#rsPreview':row(id))+' .rsStar';
    const before=writes.length;
    const set=records.get(user);
    if(starred)set.add(id);else set.delete(id);
    const [r]=await Promise.all([p.waitForResponse(path(star(id))),query(button,patch)]);
    assert.ok(r.ok());assert.equal(writes.length,before+1);
    assert.deepEqual(writes.at(-1),{api:star(id),body:{starred}});
    if(inPreview)await wait('#rsPreview[open] .rsStar[aria-pressed="'+starred+'"]');
  }
  async function screenshot(attention=false){
    if(process.argv.includes('--webkit')||!process.argv.includes(attention?'--attention-screenshot':'--screenshots'))return;
    await p.evaluate(async()=>{
      await document.fonts.ready;document.activeElement?.blur();scrollTo(0,0);
      const preview=document.querySelector('#rsPreview[open]');
      if(preview)preview.scrollTop=0;
    });
    await p.mouse.move(1,1);await p.waitForTimeout(350);
    assert.ok(safe(await text('#rsPage')));
    await p.screenshot({path:join(import.meta.dirname,'../docs/images/results'+(attention?'-attention':'')+(mobile?'-mobile':'')+'.png')});
  }

  const inside='#rsPreview ',copy='[data-result-copy]',download='[data-result-download]';
  async function transfer(prefix,original,partial=false){
    const id=await p.locator(prefix+'.resultText').getAttribute('data-job');
    assert.equal(await text(prefix+'.resultText pre'),original);
    assert.equal(await p.locator(prefix+'#unsafeOutput').count(),0);
    const n=await p.evaluate(()=>window.copies.length),count=files.length;
    await click(prefix+copy);
    await p.waitForFunction(n=>window.copies.length===n+1,n);
    assert.equal(await p.evaluate(()=>window.copies.at(-1)),original);
    const [file]=await Promise.all([p.waitForEvent('download'),click(prefix+download)]);
    assert.equal(files.length,count+1);
    assert.equal(file.suggestedFilename(),'ClawPool-'+id+(partial?'-partial':'')+'.txt');
    const stream=await file.createReadStream(),chunks=[];
    for await(const chunk of stream)chunks.push(chunk);
    assert.deepEqual(Buffer.concat(chunks),Buffer.from(original,'utf8'));
    await file.delete();
  }
  async function search(q,patch={}){
    await p.fill('#rsQ',q);
    await hidden('#rsRows');
    return query(()=>p.press('#rsQ','Enter'),{q,...patch});
  }
  const reset=()=>query('#rsClear');
  const source=(value,patch)=>query(()=>p.selectOption('#rsSource',value),{source:value,...patch});
  const signIn=async token=>{
    await out();await login(token);await go('jobs');await wait('[data-results]');
    return query('[data-results]');
  };
  async function start(){
    await p.bringToFront();
    await p.goto(base+'/#jobs');await login(mine);
    const data=await query('[data-results]');
    assert.ok(data.total>200);
    assert.deepEqual([details,previews],[[],[]]);
    assert.equal(new URL(p.url()).hash,'#results');
    assert.deepEqual(await p.locator('#rsSource option').evaluateAll(els=>els.map(o=>o.value)),['','manual','schedule']);
    await fit('result list');
    return data;
  }
  async function capture(){
    if(!mobile){
      await favorite(ids.report,true);
      await favorite(ids.scheduled,true);
      await favorite(ids.translated,true);
      assert.deepEqual([details,previews],[[],[]]);
      await screenshot();
    }else{
      const starred=await query(tab('starred'),{starred:true});
      assert.deepEqual(starred.items.map(j=>j.id),[ids.report,ids.scheduled,ids.translated]);
      await open(ids.report);await fit('mobile preview');
      assert.ok(await p.locator(inside+'.resultText pre').evaluate(el=>el.scrollHeight<=el.clientHeight+1));
      await screenshot();await close();
      await p.setViewportSize(small);await fit('320px list');
      await open(ids.translated);
      const count=previews.length;
      await favorite(ids.translated,false,{starred:true},true);
      assert.equal(count,previews.length);
      assert.ok((await text('#rsBody')).includes('双语校对'));
      await close();await hidden(row(ids.translated));
      await reset();
    }
  }
  async function exercise(){
    await p.bringToFront();
    const initial=await query('#rsRefresh');
    if(mobile){
      await p.setViewportSize({width:667,height:320});await fit('landscape list');
      await open(ids.report);await fit('landscape preview');await close();
      await p.setViewportSize(small);
    }
    assert.equal(initial.counts.starred,2);
    if(mobile)await p.setViewportSize(phone);
    const flagged=await query('#rsAttention',{warning:'any'});
    assert.equal(flagged.total,4);
    assert.equal(new URL(p.url()).hash,'#results/?warning=any');
    await fit('warning filter');
    if(mobile){
      await screenshot(true);
      await p.setViewportSize(small);await fit('320px warning filter');
    }
    const warn=(warning,patch={})=>query(()=>p.selectOption('#rsWarning',warning),{warning,...patch});
    for(const warning of Object.keys(outputs)){
      const list=await warn(warning);
      assert.deepEqual(list.items.map(j=>j.id),[ids[warning]]);
      await open(ids[warning]);await fit('warning detail '+warning);await close();
    }
    await warn('omitted');
    const one={warning:'omitted'},saved={...one,starred:true};
    assert.equal((await search('RESEARCH',one)).total,1);
    await favorite(ids.omitted,true,{...one,q:'RESEARCH'});
    await query(tab('starred'),{...saved,q:'RESEARCH'});
    await favorite(ids.omitted,false,{...saved,q:'RESEARCH'});
    assert.match(await text('#rsRows'),/没有需核对/);
    await reset();
    assert.equal(new URL(p.url()).hash,'#results');
    await query(()=>go('results/?warning=empty'),{warning:'empty'});
    await query('#rsAttention');
    await query(()=>go('results/?warning=any'),{warning:'any'});
    assert.equal((await source('schedule',{warning:'any'})).total,0);
    await reset();
    const n=queries.length;
    await go('results/?warning=any&q=search-phrase');
    await wait('#rsPage a[href="#results"]');
    await p.evaluate(()=>renderResults());
    assert.equal(new URL(p.url()).hash,'#results/');
    assert.equal(queries.length,n);
    await query('#rsPage a[href="#results"]');
    corrupt={api:endpoint,change:json=>{json.warningCounts.any++;}};
    await click('#rsAttention');await wait('#rsRetry');await hidden('.rsRow');
    assert.equal(await text('#rsAttention b'),'');
    corrupt={api:endpoint,change:json=>{json.items[0].outputWarning='';}};
    await click('#rsRetry');await wait('#rsRetry');await hidden('.rsRow');
    await query('#rsRetry',{warning:'any'});await reset();
    console.log('PASS',mobile?'touch':'desktop','result warning counts, filtering by type, stars, direct links and invalid replies');
    const next=await query('#rsNext',{page:2});
    assert.equal(next.items.length,20);
    await query('#rsPrev');
    for(const period of ['24h','7d','30d']){
      const recent=await query(()=>p.selectOption('#rsPeriod',period),{period});
      assert.ok(recent.items.length&&recent.total<initial.total);
    }
    const scheduled=await source('schedule',{period:'30d'});
    assert.deepEqual(scheduled.items.map(j=>j.id),[ids.scheduled]);
    await query(tab('starred'),{period:'30d',source:'schedule',starred:true});
    assert.equal((await search('RESEARCH',{period:'30d',source:'schedule',starred:true})).total,1);
    await reset();
    assert.equal((await search(ids.oldest)).total,1);
    await open(ids.oldest);assert.match(await text('#rsBody'),/历史周报 1/);await close();
    for(const q of [actual,node,ids.peer,ids.app,ids.failed,ids.review]){
      const empty=await search(q);assert.equal(empty.total,0);await hidden('.rsRow');
    }
    const count=queries.length;
    for(const value of ['x'.repeat(121),'cp_'+'z'.repeat(43)]){
      await p.fill('#rsQ',value);await click('#rsSubmit');await wait('#rsError');
      assert.equal(await p.inputValue('#rsQ'),'');
    }
    assert.equal(queries.length,count);await reset();
    corrupt={api:endpoint,change:json=>{json.items[1]=json.items[0];}};
    await click('#rsRefresh');await wait('#rsRetry');await hidden('.rsRow');await query('#rsRetry');
    corrupt={api:result(ids.exact),change:json=>{json.id=ids.peer;}};
    await click(row(ids.exact)+' .rsOpen');await wait('#rsPreviewError');
    await hidden(inside+'.resultText');
    await open(ids.exact,'#rsPreviewRetry');await fit('escaped text');
    await transfer(inside,exact);
    await p.evaluate(()=>window.rejectCopy=true);
    await click(inside+copy);
    await p.waitForFunction(()=>getSelection().toString().includes('第二行'));
    await p.evaluate(()=>window.rejectCopy=false);
    assert.ok((await text(inside+'.resultFeedback')).length);
    await close();
    assert.deepEqual(details,[]);
    await open(ids.long);await fit('long result');
    await transfer(inside,rows.find(r=>r.id===ids.long).output);await close();
    for(const [warning,original] of Object.entries(outputs)){
      await open(ids[warning]);
      await wait(inside+'.resultWarning');
      assert.equal(await p.locator(inside+'.resultText').getAttribute('data-warning'),warning);
      if(warning==='empty'){
        await hidden(inside+copy);await hidden(inside+download);
        assert.ok((await text('#rsBody')).includes('没有')||(await text('#rsBody')).includes('无正文'));
      }else{
        assert.equal(await text(inside+'.resultText pre'),original);
        if(warning==='truncated'){
          await transfer(inside,original,true);
          assert.match(await text(inside+'.resultFeedback'),/现有文本/);
        }
      }
      await fit('warning '+warning);await close();
    }
    console.log('PASS',mobile?'touch':'desktop','ownership, paging beyond 200 results, filtering, invalid data, clipboard, UTF-8 download and warnings');
    // No detail fetch until the user explicitly asks for instructions.
    assert.deepEqual(details,[]);
    await open(ids.exact);await click('#rsDetail');
    await hidden('#rsPreview');await wait('#detail #pgDetail .resultText');
    assert.equal(details[0],'jobs/'+ids.exact);assert.ok((await text('#detailBody')).includes(prompt));
    await transfer('#detail ',exact);
    await click('#detail .dialogHead button');await hidden('#detail');await wait('#rsRows');
    await p.waitForFunction(()=>!document.querySelector('#detailBody').textContent);
    assert.ok(!await p.evaluate(exact=>JSON.stringify([location.href,history.state,sessionStorage,localStorage]).includes(exact),exact));

    // A reply can be lost after the star has already been stored. Reconcile
    // by reading the list, without repeating the write or editing any job.
    const before=writes.length;
    loseStar=true;
    await click(row(ids.analysis)+' .rsStar');
    await wait('#rsRetry');await hidden('.rsRow');
    records.get(user).add(ids.analysis);
    await query('#rsRetry');
    assert.equal(writes.length,before+1);
    await favorite(ids.analysis,false);
    await delay(result(ids.report),row(ids.report)+' .rsOpen',async()=>{
      await close();await open(ids.analysis);
    });
    assert.ok((await text('#rsBody')).includes('华南区域'));await close();
    await delay(endpoint,'#rsRefresh',()=>go('jobs'));await hidden('#rsPage');
    await query('[data-results]');
    await delay(result(ids.report),row(ids.report)+' .rsOpen',()=>visible(false));
    await hidden('#rsPreview');await hidden('.rsRow');await ready();
    assert.equal(await text('#rsBody'),'');
    await query(()=>visible(true));
    await delay(endpoint,'#rsRefresh',async()=>{
      disconnected=true;await event('offline');await wait('#warning');
    });
    await wait('#rsError');await hidden('.rsRow');await ready();disconnected=false;
    await query(()=>event('online'));
    await delay(result(ids.report),row(ids.report)+' .rsOpen',async()=>{
      await go('jobs');await wait('[data-results]');
      const foreign=await signIn(peer);
      assert.deepEqual(foreign.items.map(r=>r.id),[ids.peer]);
      await open(ids.peer);
    });
    assert.ok((await text('#rsBody')).includes(privatePeer));
    assert.ok(!(await text('#rsBody')).includes(report));await close();
    await click('#rsBack');await wait('[data-results]');
    console.log('PASS slow preview replacement, navigation, background, offline and account change');
    const staff=await signIn(admin);
    assert.equal(staff.counts.starred,0);
    assert.equal(staff.total,rows.length);
    await source('app');const appRows=await search('DIGEST',{source:'app'});
    assert.deepEqual(appRows.items.map(j=>j.id),[ids.app]);
    await open(ids.app);await fit('admin app result');
    assert.ok((await text('#rsBody')).includes(app));await close();
    await reset();await search(actual);await open(ids.report);
    await click('#rsDetail');await wait('#detail .resultText');
    await transfer('#detail ',report);
    await click('#detail .dialogHead button');await hidden('#detail');
    await click('#rsBack');await wait('[data-results]');
    await signIn(operator);
    await search(node);await open(ids.exact);await transfer(inside,exact);await close();
    await click('#rsBack');await wait('[data-results]');
    const last=queries.length;
    await out();await login(viewer);await go('results');
    await p.waitForFunction(()=>pool&&!canOperate()&&page!=='results');
    await p.evaluate(()=>renderResults());
    assert.equal(await p.locator('#rsPage,[data-results]').count(),0);
    assert.equal(queries.length,last);
    assert.deepEqual(errors,[]);
    console.log('PASS staff search and explicit task detail, personal stars isolated, viewer excluded');
    await p.close();
  }
  return {start,capture,exercise};
}

try{
  server.listen(0,'127.0.0.1');await once(server,'listening');
  base='http://127.0.0.1:'+server.address().port;
  await seed();
  const before=mark();
  browser=await launchPhone(tmp);
  const large=await openDevice(false),handheld=await openDevice(true);
  await large.start();await large.capture();
  await handheld.start();await handheld.capture();
  await large.exercise();await handheld.exercise();
  assert.deepEqual(mark(),before);
  const favorites=pool.sql('SELECT owner,job FROM result_stars ORDER BY owner,job').all();
  assert.deepEqual(favorites.map(r=>[r.owner,r.job]),[ids.report,ids.scheduled].sort().map(id=>['editor',id]));
}finally{
  await browser?.close();server.closeAllConnections();
  await new Promise(resolve=>server.close(resolve));
  rmSync(tmp,{recursive:true,force:true,maxRetries:3});
}
