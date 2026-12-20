// Execution history on an isolated loopback controller. All workers, identities,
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
const tmp=mkdtempSync(join(root,'executions-'));
process.env.TMPDIR=tmp;
const key=()=>randomBytes(32).toString('base64url');
const desktop={width:1440,height:1228},phone={width:440,height:956},small={width:320,height:658};
const endpoint='executions/history',day=86400000;
const row=(id,attempt=1)=>'.exRow[data-id="'+id+'"][data-attempt="'+attempt+'"]';
const removed='retired-'+'n'.repeat(56),archived='archive-'+'a'.repeat(56);
const nodes=['mini-01','mini-02','mini-03',removed];
const names=['上海编辑室','杭州内容中心','北京数字工坊'];
const members=[['writer','analyst'],['writer','Writer'],['editor','proofreader'],[archived]];
const role='editorial',department='内容运营部';
const prompt='把本月访谈整理成一份业务简报。',result='仅任务详情可见的结果';
const lateText='仅主动核查可读的补传原文',note='仅核查可读的关闭说明';
const servers=[];
let browser;

async function fixture(){
  let now=Date.parse('2027-04-22T09:50:00+08:00');
  const admin=key(),workers=Object.fromEntries(nodes.slice(0,3).map(id=>[id,key()]));
  const {server,pool,fleet}=createPoolServer({admin,workers:{...workers},file:':memory:',clock:()=>now,recoveryEnv:{},accountingEnv:{}});
  servers.push(server);
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  const issue=(id,role,extra={})=>pool.access.issue({id,role,...extra},master).token;
  const operator=issue('shift','operator'),viewer=issue('observer','viewer');
  const employee=issue('member','employee',{department,agents:['writer']});
  const secrets=[admin,operator,viewer,employee,...Object.values(workers),prompt,result,note,lateText,'private-host-'];
  const clean=text=>secrets.every(s=>!text.includes(s)&&!text.includes(encodeURIComponent(s)));
  const api=async(route,body,token=admin,status=200)=>{
    const response=await fetch(base+'/api/'+route,{method:body?'POST':'GET',redirect:'error',
      headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:body&&JSON.stringify(body)});
    assert.equal(response.status,status,route);
    return response.json();
  };
  const worker=async(i,verb,body={})=>api('worker/'+verb,{id:nodes[i],instance:'fixture-'+i,...body},workers[nodes[i]]);
  const beat=(i,agents=members[i])=>worker(i,'heartbeat',{agents,slots:4,tags:[],cpu:12,memory:30,running:[],mock:false,
    machine:{fingerprint:String(i+1).repeat(64),hostname:'private-host-'+i,managed:true,ready:true,gateway:true,
      checkedAt:now,skills:[],agents:agents.map(id=>({id,skills:[]}))}});
  for(const i of [0,1,2]){
    await beat(i);
    fleet.settings(nodes[i],{name:names[i],department});
    fleet.agentSettings(nodes[i],members[i][0],{roles:[role],paused:false,limit:3},master.id);
  }
  const submit=(agent,extra={})=>pool.create({agent,prompt,...extra}).id;
  const claim=async(i,id,agent)=>{
    now+=6000;
    await beat(i);
    const {job}=await worker(i,'claim');
    assert.equal(job?.id,id);assert.equal(job.agent,agent);
    secrets.push(job.lease);
    return {jobId:job.id,lease:job.lease};
  };
  const finish=async(i,run,outcome,total)=>{
    now+=12000;
    await worker(i,'finish',{...run,...outcome,output:result,usage:{total}});
  };
  // A closed review, manual retry on the same agent ID on a different Mac,
  // and an automatic replay with a different role member and a late report.
  const closed=submit('analyst');
  await finish(0,await claim(0,closed,'analyst'),{uncertain:true},92);
  await api('jobs/'+closed+'/resolve',{expectedAttempt:1,note});
  const manual=submit('writer');
  await finish(0,await claim(0,manual,'writer'),{ok:false},0);
  await api('jobs/'+manual+'/retry',{expectedAttempt:1});
  await finish(1,await claim(1,manual,'writer'),{ok:true},1350);
  const auto=submit(role,{byRole:true,maxAttempts:2,safeToReplay:true});
  const lost=await claim(0,auto,'writer');
  now+=47000;pool.expire();assert.equal(pool.get(auto).status,'queued');
  await finish(2,await claim(2,auto,'editor'),{ok:true},1072);
  await beat(0);
  const delivered=await worker(0,'finish',{...lost,durable:true,ok:true,output:lateText,usage:{total:861}});
  assert.equal(delivered.late,true);
  const review=submit('proofreader');
  await finish(2,await claim(2,review,'proofreader'),{uncertain:true},275);
  const running=submit(role,{byRole:true});
  const current=await claim(1,running,'writer');
  now+=9000;
  for(const i of [0,1,2])await beat(i);
  const initial=[[running,1],[review,1],[auto,2],[auto,1],[manual,2],[manual,1],[closed,1]];
  const marker=()=>pool.sql('SELECT id,status,attempts,updatedAt,node FROM jobs ORDER BY rowid').all();

  // Keep real time monotone. Add execution records exactly on each period
  // boundary and an older multi-attempt job whose current state is review.
  const bulk=async()=>{
    await finish(1,current,{ok:true},240);
    const multi=submit(role,{byRole:true});
    await finish(1,await claim(1,multi,'writer'),{ok:false},90);
    await api('jobs/'+multi+'/retry',{expectedAttempt:1});
    await finish(2,await claim(2,multi,'editor'),{uncertain:true},191);
    const anchor=now+31*day,edges=[];
    for(const days of [30,7,1]){
      now=anchor-days*day;
      await beat(1);
      const id=submit('Writer',{pin:nodes[1]});
      const {job}=await worker(1,'claim');
      assert.equal(job.id,id);
      await finish(1,{jobId:id,lease:job.lease},{ok:true},days);
      edges.unshift(id);
    }
    now=anchor-60000;
    const invitation=(await api('invitations',{ids:[removed]},admin,201)).invitations[0];
    const registration=await api('enroll',invitation,'');
    workers[removed]=registration.token;
    secrets.push(invitation.code,registration.token);
    const retired=submit(archived);
    await finish(3,await claim(3,retired,archived),{ok:true},527);
    await api('nodes/'+removed+'/revoke',{});
    // Exercise tie-breaking within equal millisecond batches, with actual
    // scheduler assignments. Older rows are beyond the recent jobs snapshot.
    now=anchor-1000;await beat(0);
    // More than one page of attempts for a single job. A deep link into
    // its first run must not silently select the most recent one.
    const retries=submit('analyst',{pin:nodes[0]});
    for(let attempt=1;attempt<=22;attempt++){
      if(attempt>1)pool.action(retries,'retry',attempt-1);
      const {job}=pool.claim(nodes[0]);assert.equal(job.id,retries);
      pool.finish({id:nodes[0],jobId:retries,lease:job.lease,ok:false,output:result});
    }
    const batches=[];
    pool.transaction(()=>{
      for(let i=0;i<204;i++){
        if(i%34===0){now+=100;batches.unshift([]);}
        const id=submit('analyst',{pin:nodes[0]});
        const {job}=pool.claim(nodes[0]);assert.equal(job?.id,id);
        pool.finish({id:nodes[0],jobId:id,lease:job.lease,ok:true,output:result});
        batches[0].push(id);
      }
    });
    now=anchor;
    await beat(2,['proofreader']);
    const extra=batches.flatMap(batch=>batch.sort().reverse());
    const ids=[...extra.map(id=>[id,1]),...Array.from({length:22},(_,i)=>[retries,22-i]),
      ...[retired,...edges].map(id=>[id,1]),[multi,2],[multi,1],...initial];
    return {multi,retired,retries,edges,ids};
  };
  return {base,api,admin,operator,viewer,employee,clean,marker,initial,closed,manual,auto,review,running,bulk};
}

async function exercise(mobile){
  const {base,api,admin,operator,viewer,employee,clean,marker,initial,closed,manual,auto,review,running,bulk}=await fixture();
  const url=part=>base+'/api/'+part;
  const before=marker();
  for(const token of [viewer,employee])await api(endpoint,{},token,403);
  const p=await browser.newPage({viewport:mobile?phone:desktop,hasTouch:mobile,isMobile:mobile,timezoneId:'Asia/Shanghai'});
  p.setDefaultTimeout(9000);
  await p.addInitScript(()=>{
    window.copies=[];
    Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async value=>window.copies.push(value)}});
  });
  const reads=[],errors=[];
  let fail='',delayed=null;
  p.on('pageerror',e=>errors.push(e.message));
  await p.route('**/*',async route=>{
    const req=route.request(),address=req.url();
    if(!address.startsWith(base+'/'))return route.abort();
    if(!clean(address+' '+(req.postData()||'')))errors.push('Unexpected private field');
    const part=address.slice((base+'/api/').length);
    if(req.method()==='POST'&&address===url(endpoint))reads.push(req.postDataJSON());
    else if(req.method()!=='GET'&&!(req.method()==='POST'&&address===url('agents/directory'))){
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
    const finish=async()=>{hold.release.resolve();await timed(hold.done.promise);};
    try{await trigger();await timed(hold.arrived.promise);await inspect(finish);}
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
      '#workspace,#exPage,#exPage :is(form,fieldset,label,article,div,p,section,button,a,small,span,b,strong),dialog[open],dialog[open] :is(form,fieldset,article,details,summary,div,button,p,small,strong,label,section,ul,li,dl,dd)')]
      .filter(e=>e.clientWidth&&e.scrollWidth>e.clientWidth+2).map(e=>[e.id||e.className||e.tagName,e.scrollWidth,e.clientWidth]));
    assert.deepEqual(issues,[],label+' overflow');
  };
  const screenshot=async()=>{
    if(!process.argv.includes('--screenshots'))return;
    await p.evaluate(()=>{
      document.activeElement?.blur();scrollTo(0,0);
      const dialog=document.querySelector('#detail[open]');
      if(dialog)dialog.scrollTop=0;
    });
    await p.mouse.move(1,1);await p.waitForTimeout(450);
    assert.ok(clean(await p.innerText('#exPage')));
    if(!mobile)assert.ok(await p.locator('.exRow').last().evaluate(e=>e.getBoundingClientRect().bottom<=innerHeight));
    await p.screenshot({path:join(import.meta.dirname,'../docs/images/executions'+(mobile?'-mobile':'')+'.png')});
  };
  const response=async trigger=>{
    const [reply]=await Promise.all([p.waitForResponse(r=>r.url()===url(endpoint)),
      typeof trigger==='string'?click(trigger):trigger()]);
    assert.equal(reply.status(),200,endpoint);
    return {body:await reply.json(),sent:reply.request().postDataJSON()};
  };
  const navigate=hash=>p.evaluate(hash=>{location.hash=hash;},hash);
  const visibility=hidden=>p.evaluate(hidden=>{
    if(hidden)Object.defineProperty(document,'hidden',{configurable:true,value:true});
    else delete document.hidden;
    document.dispatchEvent(new Event('visibilitychange'));
  },hidden);
  const switchTo=async token=>{await p.evaluate(()=>signOut());await login(token);};
  const pairs=body=>body.items.map(j=>[j.id,j.attempt]);
  const fields=['id','attempt','node','agent','target','byRole','startedAt','endedAt','outcome','requeued',
    'later','tokens','late','status','attempts','resolvedAt'].sort();
  const query=async(trigger,filters={})=>{
    const expected={page:1,node:'',agent:'',q:'',filter:'',target:'',period:'',...filters};
    const {body,sent}=await response(trigger);
    assert.deepEqual(sent,expected);
    assert.equal(body.page,expected.page);assert.equal(body.pageSize,20);
    assert.equal(body.total,body.counts[expected.filter||'all']);
    assert.ok(clean(JSON.stringify(body)));
    for(const item of body.items){
      assert.deepEqual(Object.keys(item).sort(),fields);
      if(item.late)assert.deepEqual(Object.keys(item.late).sort(),['outcome','receivedAt','tokens']);
    }
    await wait('#exSummary');await ready();
    await p.waitForFunction(items=>{
      const rows=Array.from(document.querySelectorAll('.exRow'),el=>el.dataset);
      return rows.length===items.length&&rows.every(({id,attempt,outcome,status},i)=>id===items[i].id&&
        +attempt===items[i].attempt&&status===items[i].status&&outcome===items[i].outcome);
    },body.items);
    for(const [state,count] of Object.entries(body.counts))
      assert.equal(await text('#exSummary [data-state='+state+'] strong'),String(count));
    const shown=await text('#exPage');
    assert.ok(clean(shown));
    assert.equal(await p.locator('#exPage :is([data-action=retry],[data-action=cancel],[data-action=resolveJob])').count(),0);
    assert.ok(new URL(p.url()).hash.startsWith('#executions'));
    assert.ok(!/[?&](?:q|page)=/.test(p.url()));
    return body;
  };
  const expand=async()=>{
    if(!await p.isVisible('#exNodeFilter'))await click('#exToggle');
    await wait('#exNodeFilter');
  };
  const search=async(filters={})=>{
    await expand();
    for(const [name,key] of [['NodeFilter','node'],['AgentFilter','agent'],['Q','q']])
      await p.fill('#ex'+name,filters[key]||'');
    for(const [name,key] of [['Period','period'],['Filter','filter'],['Target','target']])
      await p.selectOption('#ex'+name,filters[key]||'');
    return query('#exSearch',filters);
  };
  const reset=async()=>{await expand();return query('#exReset');};
  const trace=async(id,attempt)=>{
    await click(row(id,attempt)+' [data-action=attempts]');
    await wait('#attemptsDialog .lateTarget[data-run="'+attempt+'"]');
    assert.ok(clean(await text('#attemptsDialog')));
    await fit('attempt '+attempt);
  };
  const closeTrace=async()=>{await click('#runsClose');await hidden('#attemptsDialog');await ready();};
  const goBack=async hash=>{
    await click('#exBack');await hidden('#exPage');
    assert.equal(new URL(p.url()).hash,hash);
  };
  const first=await api(endpoint,{});
  assert.deepEqual(pairs(first),initial);
  await p.goto(base+'/#jobs');await login(admin);
  const all=await query('#exJobs');
  assert.deepEqual(pairs(all),initial);
  assert.deepEqual(all.counts,{all:7,jobs:5,running:1,succeeded:2,failed:1,uncertain:3,requeued:1,later:2,late:1,review:1});
  const [active,check,replayed,unconfirmed,retried,failure,ended]=all.items;
  assert.ok(active.endedAt===null&&active.tokens===null&&active.byRole);
  assert.ok(check.status==='review'&&!check.resolvedAt&&check.outcome==='uncertain');
  assert.ok(ended.status==='cancelled'&&ended.resolvedAt&&ended.outcome==='uncertain');
  assert.ok(unconfirmed.later&&unconfirmed.requeued&&unconfirmed.outcome==='uncertain');
  assert.deepEqual([unconfirmed.node,unconfirmed.agent,unconfirmed.target,unconfirmed.status,unconfirmed.late.outcome,
    unconfirmed.tokens,unconfirmed.late.tokens],[nodes[0],'writer',role,'succeeded','succeeded',861,861]);
  assert.deepEqual([replayed.node,replayed.agent,replayed.target,replayed.tokens,replayed.late],[nodes[2],'editor',role,1072,null]);
  assert.ok(failure.later&&!failure.requeued&&failure.outcome==='failed'&&failure.status==='succeeded');
  assert.deepEqual([failure.node,failure.agent,failure.tokens,retried.node,retried.agent,retried.tokens],
    [nodes[0],'writer',0,nodes[1],'writer',1350]);
  const replayText=await text(row(auto));
  for(const marker of ['不确定','已自动重排','已有后续尝试','补传','861'])assert.ok(replayText.includes(marker));
  assert.match(await text(row(closed)),/人工结案/);
  assert.match(await text(row(manual)),/0 Token/);
  assert.match(await text(row(running)),/未上报/);
  assert.equal(await p.locator('#exDemo').count(),0);
  await fit('initial');await screenshot();
  if(mobile)for(const size of [small,{width:658,height:320},{width:730,height:410},{width:820,height:920},small]){
    await p.setViewportSize(size);await fit('initial '+size.width);
  }
  await trace(auto,1);
  const prior=await text('.lateTarget');
  assert.ok(prior.includes(nodes[0])&&prior.includes('writer')&&prior.includes('补传')&&prior.includes('861'));
  assert.equal(await p.locator('[data-late-output="1"]').count(),1);
  await closeTrace();
  await click(row(auto,1)+' [data-action=job]');await wait('#detail[open]');
  assert.ok((await text('#detailBody')).includes(prompt)&&(await text('#detailBody')).includes(result));
  assert.ok(!(await text('#detailBody')).includes(lateText));await close();
  await trace(manual,1);assert.match(await text('.lateTarget'),/执行失败/);await closeTrace();
  await trace(closed,1);await closeTrace();
  const buckets={running:[[running,1]],succeeded:[[auto,2],[manual,2]],failed:[[manual,1]],
    uncertain:[[review,1],[auto,1],[closed,1]],requeued:[[auto,1]],later:[[auto,1],[manual,1]],
    late:[[auto,1]],review:[[review,1]]};
  for(const [filter,records] of Object.entries(buckets)){
    const selected=await query('#exSummary [data-state='+filter+']',{filter});
    assert.deepEqual(pairs(selected),records);assert.deepEqual(selected.counts,all.counts);
  }
  await query('#exSummary [data-state=all]');
  const scope={node:nodes[0],agent:'writer'};
  assert.deepEqual(pairs(await search(scope)),[[auto,1],[manual,1]]);
  assert.deepEqual(pairs(await search({...scope,target:'agent'})),[[manual,1]]);
  assert.deepEqual(pairs(await search({target:'role',q:'EDITORIAL'})),[[running,1],[auto,2],[auto,1]]);
  assert.deepEqual(pairs(await search({agent:'editor'})),[[auto,2]]);
  await reset();
  const uppercase=manual.toUpperCase();
  await p.fill('#exQ',uppercase);
  // Also exercise activation without a focus transfer. The field can
  // commit its change after the results have already arrived.
  const submitQuery=mobile?()=>p.locator('#exSearch').evaluate(b=>b.click()):()=>p.press('#exQ','Enter');
  assert.deepEqual(pairs(await query(submitQuery,{q:uppercase})),[[manual,2],[manual,1]]);
  await p.locator('#exQ').blur();
  assert.ok(await p.isVisible(row(manual,2)),'execution result survives keyboard dismissal');
  await trace(manual,2);await closeTrace();
  for(const filters of [{agent:'Writer'},{node:'MINI-01'},{q:'%_'},{q:'访谈整理'}])
    assert.equal((await search(filters)).total,0);
  const share={...scope,filter:'late',target:'role',period:'24h'};
  assert.deepEqual(pairs(await search({...share,q:auto})),[[auto,1]]);
  await click('#exShare');
  const [shared]=await p.evaluate(()=>window.copies);
  assert.ok(shared.startsWith(base+'/#executions/?')&&!shared.includes(auto));
  assert.deepEqual(Object.fromEntries(new URLSearchParams(shared.split('?')[1])),share);
  const invalid=reads.length;
  for(const value of ['invalid id','cp_'+'x'.repeat(43)]){
    await p.fill('#exNodeFilter',value);await click('#exSearch');await wait('#exListError');
    assert.equal(reads.length,invalid);
    assert.ok(await p.isDisabled('#exShare'));
    assert.ok(!p.url().includes(value));
  }
  await reset();
  await goBack('#jobs');

  const agentHash='nodes/'+nodes[0]+'/agents/writer';
  await navigate('nodes/'+nodes[0]);await wait('#exNode');
  assert.deepEqual(pairs(await query('#exNode',{node:nodes[0]})),[[auto,1],[manual,1],[closed,1]]);
  await goBack('#nodes/'+nodes[0]);
  await navigate(agentHash);await wait('#exAgent');
  assert.deepEqual(pairs(await query('#exAgent',scope)),[[auto,1],[manual,1]]);
  await goBack('#'+agentHash);
  const entry='.adAgent[data-node="'+nodes[1]+'"][data-agent="writer"] [data-ad=executions]';
  await navigate('agents');await wait(entry);
  assert.deepEqual(pairs(await query(entry,{node:nodes[1],agent:'writer'})),[[running,1],[manual,2]]);
  await goBack('#agents');await wait(entry);
  await query(()=>navigate(new URL(shared).hash),share);
  assert.equal(await p.inputValue('#exQ'),'');
  const validReads=reads.length;
  await navigate('executions/?agent=writer&agent=editor');
  await wait('#exListError');await hidden('.exRow');
  assert.equal(reads.length,validReads);assert.equal(await p.isVisible('#exRetry'),false);
  await reset();
  assert.deepEqual(marker(),before);

  // Execution history is explicitly requested. Its transport cannot steal
  // network fault injection from an unrelated state poll or job detail.
  fail=endpoint;
  await click('#exRefresh');await wait('#exListError');await hidden('.exRow');
  await query('#exRetry');
  await delay(endpoint,()=>click('#exRefresh'),()=>search(scope));
  assert.equal(await p.locator('.exRow').count(),2);
  await delay(endpoint,()=>click('#exRefresh'),async()=>{
    await p.evaluate(()=>window.dispatchEvent(new Event('offline')));
    await wait('#exListError');await hidden('.exRow');
  });
  await wait('#exListError');await hidden('.exRow');await ready();
  await query(()=>p.evaluate(()=>window.dispatchEvent(new Event('online'))),scope);
  await ready();await visibility(true);await hidden('.exRow');
  const count=reads.length;
  await query(()=>visibility(false),scope);
  assert.equal(reads.length,count+1);
  await reset();
  assert.deepEqual(marker(),before);

  const {ids,edges,retired,multi,retries}=await bulk(),after=marker();
  const state=await api('state');
  assert.equal(state.jobs.length,200);
  assert.ok(!state.nodes.some(n=>n.id===removed));
  assert.ok(!state.jobs.some(j=>j.id===auto||j.id===retired));
  const page1=await query('#exRefresh');
  assert.deepEqual(page1.counts,{all:239,jobs:215,running:0,succeeded:211,failed:24,uncertain:4,requeued:1,later:24,late:1,review:3});
  const seen=pairs(page1);
  for(let page=2;page<=12;page++)seen.push(...pairs(await query('#exNext',{page})));
  assert.deepEqual(seen,ids);
  assert.ok(await p.isDisabled('#exNext'));
  await fit('removed device');
  await trace(retries,1);assert.equal(await text('#runsPage'),'指定记录');await closeTrace();
  await trace(auto,1);await closeTrace();
  await trace(retired,1);await closeTrace();
  await query('#exPrev',{page:11});await query('#exFirst');
  assert.deepEqual(pairs(await search({node:removed,agent:archived})),[[retired,1]]);
  await fit('retired filter');
  await navigate('nodes/'+removed);await wait('#exNode');
  assert.deepEqual(pairs(await query('#exNode',{node:removed})),[[retired,1]]);
  await query('#reload',{node:removed});
  // A slow automatic /state poll must neither eat a tap nor unlock a newer
  // manual refresh when the poll arrives during its history request.
  const beforeRefresh=reads.length;
  await delay('state',()=>p.evaluate(()=>{window.heldPoll=refresh(false);}),async finishPoll=>{
    assert.ok(await p.isEnabled('#reload'),'manual refresh available during a background poll');
    await delay(endpoint,()=>click('#reload'),async()=>{
      await finishPoll();
      await p.evaluate(()=>window.heldPoll);
      assert.ok(await p.isDisabled('#reload'));
      assert.ok(await p.evaluate(()=>syncing));
    });
  });
  await ready();await wait('#exSummary');
  assert.ok(await p.isEnabled('#reload'));
  assert.equal(reads.length,beforeRefresh+1);
  assert.deepEqual(reads.at(-1),reads.at(-2));
  assert.equal(await p.locator(row(retired)).count(),1);
  await navigate('nodes/'+nodes[2]+'/agents/editor');await wait('#exAgent');
  assert.deepEqual(pairs(await query('#exAgent',{node:nodes[2],agent:'editor'})),[[multi,2],[auto,2]]);
  for(const [index,period] of ['24h','7d','30d'].entries()){
    const range=await search({period,agent:'Writer'});
    assert.deepEqual(pairs(range),edges.slice(0,index+1).map(id=>[id,1]));
    assert.equal(range.items.at(-1).startedAt,range.now-day*[1,7,30][index]);
  }
  // A pending review affects both attempts of this task. One is a known
  // failure. The review filter must not be treated as uncertain outcome.
  const reviews=await search({filter:'review'});
  assert.deepEqual(pairs(reviews),[[multi,2],[multi,1],[review,1]]);
  assert.equal(reviews.items[1].outcome,'failed');
  assert.equal(reviews.items[1].status,'review');
  assert.deepEqual(pairs(await search({agent:'writer',node:nodes[1]})),[[multi,1],[running,1],[manual,2]]);
  await reset();

  // The application must ignore a late list if the account or view changes.
  await delay(endpoint,()=>click('#exRefresh'),async()=>{
    await navigate('jobs');await wait('#exJobs');await hidden('#exPage');
  });
  assert.equal(await p.locator('#exPage,.exRow').count(),0);
  await query('#exJobs');await query(()=>switchTo(operator));
  assert.deepEqual(pairs(await search({q:auto})),[[auto,2],[auto,1]]);
  await trace(auto,1);await closeTrace();
  const restricted=async token=>{
    const start=reads.length;
    await switchTo(token);await navigate('executions');await ready();
    assert.equal(await p.locator('#exPage,.exRow,#attemptsDialog,#detail[open]').count(),0);
    await navigate('jobs');await p.waitForFunction(()=>page==='jobs');
    assert.equal(await p.locator('#exJobs').count(),0);
    assert.equal(reads.length,start);
  };
  await delay(endpoint,()=>click('#exRefresh'),()=>restricted(employee));
  assert.equal(await p.locator('#exPage,.exRow').count(),0);
  assert.ok(!(await text('body')).includes(auto));
  await restricted(viewer);
  assert.deepEqual(marker(),after);assert.deepEqual(errors,[]);
  await p.close();
}

try{
  browser=await launchPhone(tmp);
  await exercise(false);await exercise(true);
  console.log('执行记录通过。桌面与 320px 手机、239 次执行、12 页、同名成员、跨机重派、补传、核查、退役设备、离线与账号隔离。');
}finally{
  await browser?.close();
  for(const server of servers){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
  rmSync(tmp,{recursive:true,force:true});
}
