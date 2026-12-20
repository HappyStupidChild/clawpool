// Personal progress on an isolated loopback controller. All workers, identities,
// prompts and time advances are synthetic. Never launch OpenClaw or read a clipboard.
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
const tmp=mkdtempSync(join(root,'progress-'));
process.env.TMPDIR=tmp;
const key=()=>randomBytes(32).toString('base64url');
const desktop={width:1440,height:880},phone={width:402,height:880},small={width:320,height:658};
const endpoint='jobs/progress',path=id=>'jobs/'+id;
const row=id=>'.pgRow[data-id="'+id+'"]';
const inspect=id=>row(id)+' [data-action=job]';
const target='brief',department='市场部',longName='analyst-'+'a'.repeat(56);
const node='private-worker',actual='private-agent',hostname='internal-machine';
const failedText='private-worker-error',unknownText='private-uncertain',note='internal-review-note';
const successful='本周重点关注门店到访、试用转化和客户回访。建议补充华东试点门店的对照数据。';
const missingFile='本周门店到访量较上周增长 8%，各区域数据见附件。\n[仅返回文本，附件未传输]';
const request='整理本周零售运营简报，提炼三条观察，并给出一项改进建议。';
const otherText='仅同事可见的任务正文';
const servers=[];
let browser;

async function fixture(){
  const at=clock=>Date.parse('2027-04-19T'+clock+'+08:00');
  let now=at('09:45:00');
  const admin=key(),worker=key();
  const {server,pool,fleet,schedules}=createPoolServer({admin,workers:{[node]:worker},file:':memory:',
    clock:()=>now,recoveryEnv:{},accountingEnv:{}});
  servers.push(server);
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  const issue=(id,role,extra={})=>pool.access.issue({id,role,...extra},master).token;
  const scope={department,agents:[target,'translate',longName],roles:[target,'research','audit']};
  const mine=issue('editor','employee',scope),peer=issue('colleague','employee',scope);
  const staff=issue('shift','operator'),viewer=issue('viewer','viewer');
  const secrets=[admin,worker,mine,peer,staff,viewer,node,actual,hostname,failedText,unknownText,note,'private-req-'];
  const clean=text=>secrets.every(s=>!text.includes(s)&&!text.includes(encodeURIComponent(s)));
  const api=async(route,body,token=mine,status=200,id)=>{
    const headers={authorization:'Bearer '+token,'content-type':'application/json'};
    if(id)headers['idempotency-key']=id;
    const res=await fetch(base+'/api/'+route,{headers,method:body?'POST':'GET',body:body&&JSON.stringify(body),redirect:'error'});
    assert.equal(res.status,status,route);
    return res.json();
  };
  const send=(name,body={})=>api('worker/'+name,{id:node,instance:'fixture',...body},worker);
  const beat=async()=>{
    const agents=[target,'translate',actual];
    await send('heartbeat',{agents,slots:2,tags:[],cpu:12,memory:30,running:[],mock:false,
      machine:{fingerprint:'a'.repeat(64),hostname,managed:true,ready:true,gateway:true,
        checkedAt:now,skills:[],agents:agents.map(id=>({id,skills:[]}))}});
  };
  await beat();
  fleet.settings(node,{name:hostname,department});
  fleet.agentSettings(node,actual,{roles:scope.roles,limit:1,paused:false},master.id);
  let seq=0;
  const create=async(agent,byRole,prompt,who=mine)=>(await api('jobs',{agent,byRole,prompt},who,201,'private-req-'+(++seq))).id;
  const claim=async(id,expected,exclude=[])=>{
    await beat();
    const {job}=await send('claim',{exclude});
    assert.equal(job?.id,id);assert.equal(job.agent,expected);
    secrets.push(job.lease);
    return {jobId:job.id,lease:job.lease};
  };
  const finish=async(execution,result)=>{now+=2000;await send('finish',{...execution,...result});};
  const retry=id=>api(path(id)+'/retry',{expectedAttempt:pool.get(id).attempts},admin);
  const failed=await create('translate',false,'将产品介绍翻译为英文，保持原有段落。');
  await finish(await claim(failed,'translate'),{ok:false,output:failedText});
  now=at('09:47:00');
  const review=await create('audit',true,'核对供应商资料中的更新记录，列出待确认事项。');
  await finish(await claim(review,actual),{uncertain:true,output:unknownText});
  now=at('09:51:00');
  const done=await create(target,true,request);
  await finish(await claim(done,actual),{ok:false,output:failedText});
  now+=8000;
  await retry(done);
  await finish(await claim(done,actual),{ok:true,output:successful});
  const plan={name:'工作日市场摘要',agent:'research',byRole:true,prompt:'整理 {{date}} 市场动态并概括核心变化。',
    time:'09:54',zone:'Asia/Shanghai',days:[1,2,3,4,5],limit:3};
  const preview=await api('schedules/preview',plan);
  const expectedNextAt=preview.slots[0];
  assert.equal(expectedNextAt,at('09:54:00'));
  const schedule=await api('schedules',{...plan,expectedNextAt,confirm:true},mine,201,'private-req-plan');
  now=expectedNextAt;schedules.tick();
  const scheduled=schedules.detail(pool.access.identity('editor'),schedule.id).runs[0].jobId;
  const waitingUntil=expectedNextAt+30*60000;
  now=at('10:00:00');
  const running=await create(target,false,'将访谈纪要整理成可分享的项目周报。');
  await claim(running,target,[scheduled]);
  now+=9000;
  const other=await create(target,true,otherText,peer);
  const first=[running,scheduled,done,review,failed];
  const marker=()=>pool.sql('SELECT id,status,attempts,updatedAt FROM jobs ORDER BY rowid').all();
  const expire=async()=>{
    now=at('10:01:00');
    pool.expire();
    assert.equal(pool.get(running).status,'review');
    now=waitingUntil;
    pool.expire();
    assert.equal(pool.get(scheduled).status,'cancelled');
    now+=1000;
    await api(path(review)+'/resolve',{expectedAttempt:1,note},admin);
    assert.equal(pool.get(review).status,'cancelled');
  };
  const bulk=async()=>{
    const history=await create('translate',false,'交付前复核翻译术语。');
    for(let i=0;i<12;i++){
      if(i)await retry(history);
      await finish(await claim(history,'translate',[other]),{ok:false,output:failedText});
    }
    now+=1000;
    await retry(history);
    const owner=pool.access.identity('editor');
    const records=[];
    pool.transaction(()=>{
      for(let i=0;i<204;i++){
        now++;
        const {id}=pool.access.job(owner,{agent:'translate',prompt:'历史样本 '+i});
        pool.action(id,'cancel');
        records.unshift(id);
      }
    });
    now+=1000;
    const recent=await create(longName,false,'待取消的长名称任务');
    return {recent,history,ids:[recent,...records,history,review,scheduled,running,done,failed]};
  };
  const warningJobs=async history=>{
    const empty=await create('translate',false,'翻译客户来信。');
    await finish(await claim(empty,'translate',[other,history]),{ok:true,output:''});
    const omitted=await create(target,true,'汇总本周门店到访量，附上各区域对比表。');
    await finish(await claim(omitted,actual,[other,history]),{ok:true,output:missingFile});
    return {empty,omitted};
  };
  const rotate=()=>pool.access.rotate('editor',master,{confirmId:'editor',version:1});
  return {base,admin,mine,peer,staff,viewer,api,clean,first,other,schedule,waitingUntil,expire,bulk,marker,rotate,warningJobs};
}

async function exercise(mobile){
  const {base,admin,mine,peer,staff,viewer,api,clean,first,other,schedule,waitingUntil,expire,bulk,marker,rotate,warningJobs}=await fixture();
  const [running,scheduled,done,review,failed]=first;
  const url=part=>base+'/api/'+part;
  for(const token of [admin,staff,viewer])await api(endpoint,{},token,403);
  await api(path(other),undefined,mine,404);
  await api(path(done),undefined,peer,404);
  const before=marker();
  const p=await browser.newPage({viewport:mobile?phone:desktop,hasTouch:mobile,isMobile:mobile,timezoneId:'Asia/Shanghai'});
  p.setDefaultTimeout(9000);
  await p.addInitScript(()=>{
    window.progressCopies=[];
    Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async value=>window.progressCopies.push(value)}});
  });
  const reads=[],writes=[],errors=[];
  let permit='',accept=false;
  p.on('dialog',async d=>{
    if(d.type()!=='confirm'||!d.message().includes('取消'))errors.push('Unexpected prompt');
    if(accept)await d.accept();else await d.dismiss();
  });
  let fail='',delayed=null;
  p.on('pageerror',e=>errors.push(e.message));
  await p.route('**/*',async route=>{
    const req=route.request(),address=req.url();
    if(!address.startsWith(base+'/'))return route.abort();
    if(!clean(address+' '+(req.postData()||'')))errors.push('Unexpected private field');
    const part=address.slice((base+'/api/').length);
    if(req.method()==='POST'&&address===url(endpoint))reads.push(req.postDataJSON());
    else if(req.method()==='POST'&&permit&&address===url(permit)){
      writes.push([permit,req.postDataJSON()]);permit='';
    }
    else if(req.method()!=='GET'){
      errors.push('Unexpected write '+new URL(address).pathname);return route.abort();
    }
    if(fail&&fail===part){fail='';return route.abort();}
    if(delayed?.endpoint===part){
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
  const close=async()=>{await click('#detail [data-action=close]');await hidden('#detail');await ready();};
  const fit=async label=>{
    const issues=await p.evaluate(()=>[document.documentElement,...document.querySelectorAll(
      '#workspace,#pgPage,#pgPage :is(form,fieldset,label,article,div,p,section,button,a,small,span,b,strong),dialog[open],dialog[open] :is(form,fieldset,article,details,summary,div,button,p,small,strong,label,section,ul,li,dl,dd)')]
      .filter(e=>e.clientWidth&&e.scrollWidth>e.clientWidth+2).map(e=>[e.id||e.className||e.tagName,e.scrollWidth,e.clientWidth]));
    assert.deepEqual(issues,[],label+' overflow');
  };
  const screenshot=async(attention=false)=>{
    if(!process.argv.includes('--screenshots'))return;
    await p.evaluate(()=>{
      document.activeElement?.blur();scrollTo(0,0);
      const dialog=document.querySelector('#detail[open]');
      if(dialog)dialog.scrollTop=0;
    });
    await p.mouse.move(1,1);await p.waitForTimeout(450);
    assert.ok(clean(await p.innerText('body')));
    if(!mobile)assert.ok(await p.locator('.pgRow').last().evaluate(e=>e.getBoundingClientRect().bottom<=innerHeight));
    await p.screenshot({path:join(import.meta.dirname,'../docs/images/progress'+(attention?'-attention':'')+(mobile?'-mobile':'')+'.png')});
  };
  const response=async(part,trigger,status=200,match=()=>true)=>{
    const [reply]=await Promise.all([p.waitForResponse(r=>r.url()===url(part)&&match(r.request().postDataJSON())),
      typeof trigger==='string'?click(trigger):trigger()]);
    assert.equal(reply.status(),status,part);
    return {body:await reply.json(),sent:reply.request().postDataJSON()};
  };
  const navigate=hash=>p.evaluate(hash=>{location.hash=hash;},hash);
  const visibility=hidden=>p.evaluate(hidden=>{
    if(hidden)Object.defineProperty(document,'hidden',{configurable:true,value:true});
    else delete document.hidden;
    document.dispatchEvent(new Event('visibilitychange'));
  },hidden);
  const switchTo=async token=>{await p.evaluate(()=>signOut());await login(token);};
  const ids=data=>data.items.map(j=>j.id);
  const query=async(trigger,filters={})=>{
    const expected={page:1,filter:'',q:'',source:'',target:'',...filters};
    const {body,sent}=await response(endpoint,trigger);
    assert.deepEqual(sent,expected);
    assert.equal(body.page,expected.page);
    assert.equal(body.pageSize,20);
    assert.ok(clean(JSON.stringify(body)));
    assert.ok(body.items.every(item=>!['prompt','output','owner','node','assignedAgent','requestId'].some(k=>k in item)));
    await wait('#pgSummary');await ready();
    await p.waitForFunction(items=>{
      const shown=Array.from(document.querySelectorAll('.pgRow'),el=>el.dataset);
      return shown.length===items.length&&shown.every(({id,status,code},i)=>id===items[i].id&&
        status===items[i].status&&code===items[i].progress.code);
    },body.items);
    for(const state of ['all','attention','queued','running'])
      assert.equal(await text('#pgSummary [data-state='+state+'] strong'),String(body.counts[state]));
    assert.equal(await p.locator('#pgResults [data-action=cancel]').count(),0);
    const visible=await text('#pgPage');
    assert.ok(clean(visible)&&!visible.includes(otherText)&&!visible.includes(request)&&!visible.includes(successful));
    assert.equal(p.url(),base+'/#progress');
    return body;
  };
  const search=async(filters={})=>{
    await p.fill('#pgQ',filters.q||'');
    for(const [selector,key] of [['Status','filter'],['Source','source'],['Target','target']])
      await p.selectOption('#pg'+selector,filters[key]||'');
    return query('#pgSearch',filters);
  };
  const show=async(id,trigger=inspect(id))=>{
    const {body:j}=await response(path(id),trigger);
    assert.equal(j.id,id);
    assert.ok(clean(JSON.stringify(j)));
    const {code,needsReview,totalRuns,runs}=j.progress;
    assert.equal(needsReview,code==='review'||code==='resolved');
    assert.equal(j.output,j.status!=='succeeded'||j.outputWarning==='empty'?'':j.outputWarning==='omitted'?missingFile:successful);
    assert.equal(runs.length,Math.min(10,totalRuns));
    for(const run of runs)assert.deepEqual(Object.keys(run).sort(),['attempt','endedAt','outcome','requeued','startedAt']);
    await wait('#pgDetail[data-id="'+id+'"][data-code="'+code+'"]');
    await p.waitForFunction(()=>!personalPending);
    const body=await text('#detailBody');
    assert.ok(clean(body)&&body.includes(j.progress.reason)&&body.includes(j.prompt));
    assert.equal(await text('#pgTaskId'),id);
    assert.equal(await p.locator('#detail :is([data-action=attempts],[data-action=retry],[data-action=diagnose],[data-action=resolveJob])').count(),0);
    assert.equal(await p.locator('#detail [data-action=cancel]').count(),Number(j.status==='queued'));
    assert.equal(await p.locator('#detail [data-action=schedule]').count(),Number(j.progress.source==='schedule'));
    assert.equal(await p.locator('#detail [data-scroll-key=pg-output]').count(),Number(!!j.output));
    if(j.output)assert.ok(body.includes(j.output));
    return j;
  };
  const attempts=async numbers=>{
    await click('#pgAttempts summary');
    await wait('.pgAttempt');
    assert.deepEqual(await p.locator('.pgAttempt').evaluateAll(rows=>rows.map(r=>+r.dataset.attempt)),numbers);
  };
  await p.goto(base+'/#jobs');await login(mine);
  await wait('#epProgress');
  const initial=await query('#epProgress');
  assert.deepEqual(ids(initial),first);
  assert.deepEqual(initial.counts,{all:5,attention:3,queued:1,running:1,succeeded:1,failed:1,review:1,cancelled:0});
  assert.ok(!initial.items[0].byRole&&initial.items[2].byRole);
  assert.ok(initial.items[0].progress.startedAt&&initial.items[1].progress.attention);
  assert.match(await text(row(scheduled)),/6 分钟/);
  await fit('initial');
  if(!mobile)await screenshot();
  const plan=await show(scheduled);
  assert.equal(plan.progress.waitingUntil,waitingUntil);
  assert.equal(plan.scheduleId,schedule.id);
  assert.match(await text('#pgDetail'),/10:24/);
  await fit('schedule');
  if(mobile)await screenshot();
  await click('#pgCopy');await wait('#pgFeedback');
  assert.deepEqual(await p.evaluate(()=>window.progressCopies),[scheduled]);
  await click('#detail [data-action=schedule]');await hidden('#detail');
  await wait('#scPause');await click('#scClose');await hidden('#schedulesDialog');
  if(mobile){
    for(const size of [small,{width:658,height:320},{width:716,height:380},{width:820,height:940},small]){
      await p.setViewportSize(size);await fit('list '+size.width);
    }
  }
  const completed=await show(done);
  assert.deepEqual(completed.progress.runs.map(r=>r.outcome),['succeeded','failed']);
  await attempts([2,1]);await fit('retry');await close();
  for(const id of [review,failed,running]){
    const detail=await show(id);
    assert.equal(detail.progress.code,id===review?'review':id===failed?'failed':'running');
    await attempts([1]);await close();
  }
  assert.deepEqual(ids(await query('#pgSummary [data-state=attention]',{filter:'attention'})),[scheduled,review,failed]);
  assert.deepEqual(ids(await query('#pgSummary [data-state=all]')),first);
  assert.deepEqual(ids(await search({q:'BRIEF',target:'agent',source:'manual'})),[running]);
  assert.deepEqual(ids(await search({q:'brief',target:'role',filter:'succeeded'})),[done]);
  assert.deepEqual(ids(await search({target:'role',source:'schedule'})),[scheduled]);
  for(const q of ['%_',other,'零售运营简报'])assert.equal((await search({q})).total,0);
  const prior=reads.length;
  await p.fill('#pgQ','cp_'+'x'.repeat(43));await click('#pgSearch');await wait('#pgListError');
  assert.equal(reads.length,prior);
  await query('#pgReset');
  assert.deepEqual(marker(),before);

  // Real clock transitions on the synthetic controller. A queued schedule
  // times out, a lost lease is uncertain and an operator closes a review.
  await expire();
  const next=await query('#pgRefresh');
  assert.deepEqual(ids(next),[review,scheduled,running,done,failed]);
  const closed=await show(review);
  assert.ok(closed.progress.resolvedAt&&closed.progress.code==='resolved');
  assert.match(await text('#pgDetail'),/已核查结案/);
  await close();
  const timedOut=await show(scheduled);
  assert.equal(timedOut.status,'cancelled');assert.equal(timedOut.progress.waitingUntil,null);
  await close();
  assert.equal((await show(running)).progress.code,'review');await close();
  const history=await bulk(),after=marker();
  const state=await api('state');
  assert.equal(state.jobs.length,200);
  assert.ok(!state.jobs.some(j=>first.includes(j.id)||j.id===history.history||j.id===other));
  const long=await query('#pgRefresh');
  assert.equal(long.total,211);assert.equal(long.counts.attention,4);
  assert.equal(long.items[0].progress.code,'unavailable');
  await fit('long target');
  const pages=ids(long);
  for(let page=2;page<=11;page++)pages.push(...ids(await query('#pgNext',{page})));
  assert.deepEqual(pages,history.ids);
  assert.ok(await p.isDisabled('#pgNext'));
  const old=await show(history.history);
  assert.equal(old.progress.totalRuns,12);
  await attempts([12,11,10,9,8,7,6,5,4,3]);await fit('last ten attempts');await close();
  await query('#pgPrev',{page:10});await query('#pgFirst');
  await p.fill('#pgQ',done);
  // Also exercise activation without a focus transfer. The field can
  // commit its change after the results have already arrived.
  const submitQuery=mobile?()=>p.locator('#pgSearch').evaluate(b=>b.click()):()=>p.press('#pgQ','Enter');
  assert.deepEqual(ids(await query(submitQuery,{q:done})),[done]);
  await p.locator('#pgQ').blur();
  assert.ok(await p.isVisible(inspect(done)),'progress result survives keyboard dismissal');
  await show(done);await close();

  // Offline and stale reads cannot restore actionable detail or replace
  // a newer search. Returning from background refreshes one snapshot.
  fail=endpoint;
  await click('#pgRefresh');await wait('#pgListError');await hidden('.pgRow');
  await query('#pgRetry',{q:done});
  await show(done);
  await show(done,'#pgRefreshDetail');
  // Fail the next automatic detail read. Arming a one-shot failure before a
  // tap instead would let a periodic read remove the button during the tap.
  fail=path(done);
  await wait('#pgDetailError');await hidden('#pgDetail');
  assert.equal(fail,'');
  assert.ok(!(await text('#detailBody')).includes(successful));
  await show(done,'#pgDetailRetry');
  await ready();await visibility(true);
  await hidden('#pgDetail');await hidden('.pgRow');
  const seen=reads.length;
  await query(()=>visibility(false),{q:done});
  await wait('#pgDetail');assert.equal(reads.length,seen+1);
  await close();
  await delay(endpoint,()=>click('#pgRefresh'),()=>search({q:review}));
  assert.equal(await p.locator(row(done)).count(),0);await wait(row(review));
  await query('#pgReset');await show(history.recent);
  await delay(path(history.recent),async()=>{},async()=>{
    await p.evaluate(()=>window.dispatchEvent(new Event('offline')));
    await wait('#pgDetailError');await hidden('#detail [data-action=cancel]');
    await wait('#pgListError');
  });
  await hidden('#detail [data-action=cancel]');
  await ready();
  await query(()=>p.evaluate(()=>window.dispatchEvent(new Event('online'))));
  await wait('#pgDetail');await fit('long target detail');
  if(mobile){
    await p.setViewportSize({width:658,height:320});await fit('landscape');
    await p.setViewportSize(small);await fit('small portrait');
  }
  // Dismissing the confirmation has no effect. Allow exactly one guarded
  // mutation across all pages, reloads, retries and identity changes.
  await click('#detail [data-action=cancel]');await wait('#pgDetail');
  assert.deepEqual(writes,[]);assert.deepEqual(marker(),after);
  accept=true;
  const cancel=permit=path(history.recent)+'/cancel';
  const cancelled=await query(()=>response(cancel,'#detail [data-action=cancel]'));
  await hidden('#detail');accept=false;
  assert.equal(cancelled.items[0].id,history.recent);
  assert.equal(cancelled.items[0].status,'cancelled');
  assert.deepEqual(writes,[[cancel,{expectedAttempt:0}]]);
  assert.deepEqual(marker().filter(j=>j.id!==history.recent),after.filter(j=>j.id!==history.recent));

  // The Worker reported success but the deliverable still needs checking.
  const warnings=await warningJobs(history.history),left=marker();
  const attention=await query('#pgSummary [data-state=attention]',{filter:'attention'});
  assert.deepEqual(ids(attention).slice(0,2),[warnings.omitted,warnings.empty]);
  assert.equal(attention.counts.succeeded,3);
  assert.equal(attention.counts.attention,5);
  assert.ok(!(await text('#pgPage')).includes(missingFile));
  await fit('flagged results');
  for(const [warning,id] of Object.entries(warnings)){
    const item=attention.items.find(j=>j.id===id);
    assert.equal(item.status,'succeeded');assert.equal(item.progress.code,'succeeded');
    assert.equal(item.outputWarning,warning);
    assert.equal(item.progress.attention,true);assert.equal(item.progress.needsReview,false);
    assert.equal(await text(row(id)+' .pgAdvice b'),'需关注');
    assert.equal(await text(row(id)+' .pgAdvice strong'),item.progress.reason);
    assert.equal(await text(row(id)+' .pgAdvice small'),item.progress.action);
    if(mobile&&warning==='omitted')await p.setViewportSize(phone);
    const detail=await show(id);
    assert.equal(detail.outputWarning,warning);
    assert.equal(await text('#pgDetail .pgHero[data-attention=true] h3'),item.progress.reason);
    assert.equal(await text('#pgDetail .pgHero p'),item.progress.action);
    assert.equal(await p.locator('#pgDetail .resultText').getAttribute('data-warning'),warning);
    assert.equal(await p.locator('#pgDetail [data-result-copy]').count(),Number(warning!=='empty'));
    if(warning!=='empty')assert.ok(await p.locator('#pgDetail .resultWarning').evaluate(e=>
      e.nextElementSibling.getBoundingClientRect().top-e.getBoundingClientRect().bottom>=8));
    await fit('flagged '+warning);
    if(mobile&&warning==='omitted')await screenshot(true);
    await close();
  }

  // Hold successful HTTP responses until another identity is in the
  // foreground, then release them and inspect even the closed detail DOM.
  const peerOnly=async()=>{
    assert.deepEqual(ids(await query(()=>switchTo(peer))),[other]);
  };
  const isolated=async()=>{
    assert.equal(await p.locator('.pgRow').count(),1);await wait(row(other));
    assert.equal(await p.locator('#detail[open],#pgDetail').count(),0);
    const body=await text('body');
    assert.ok(clean(body)&&![successful,request,done,failed,history.recent].some(s=>body.includes(s)));
  };
  await search({q:done});
  await delay(path(done),()=>click(inspect(done)),peerOnly);
  await isolated();assert.equal((await show(other)).prompt,otherText);await close();
  await query(()=>switchTo(mine));await search({q:done});
  await delay(endpoint,()=>click('#pgRefresh'),peerOnly);
  await isolated();assert.equal(await p.inputValue('#pgQ'),'');
  for(const token of [viewer,staff,admin]){
    const count=reads.length;
    await switchTo(token);await navigate('progress');await ready();
    assert.equal(await p.locator('#pgPage,.pgRow,#pgDetail').count(),0);
    await navigate('jobs');await p.waitForFunction(()=>page==='jobs');await ready();
    assert.equal(await p.locator('#epProgress').count(),0);assert.equal(reads.length,count);
  }
  await switchTo(mine);await query('#epProgress');await search({q:done});await show(done);
  await ready();rotate();
  await p.evaluate(()=>refresh());await wait('#login');
  assert.equal(await p.locator('#pgPage,.pgRow,#pgDetail,#detail[open]').count(),0);
  assert.ok(!(await text('body')).includes(successful));
  assert.deepEqual(marker(),left);assert.deepEqual(errors,[]);
  await p.close();
}
try{
  browser=await launchPhone(tmp);
  await exercise(false);await exercise(true);
  console.log('个人任务进度通过。桌面与 320px 手机、无正文和缺附件提醒、211 条全量分页、同名岗位与智能体、12 次尝试、定时过期、核查结案、失联与登录隔离。');
}finally{
  await browser?.close();
  for(const server of servers){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
  rmSync(tmp,{recursive:true,force:true});
}
