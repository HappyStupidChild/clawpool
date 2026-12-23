// End-to-end workflow checks, using real controller routes, isolated synthetic
// workers and a controllable server clock. No model, CLI or desktop is invoked.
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
const tmp=mkdtempSync(join(root,'flows-'));
process.env.TMPDIR=tmp;
const key=()=>randomBytes(32).toString('base64url');
const desktop={width:1440,height:1024},phone={width:414,height:896},small={width:320,height:658};
const history='workflows/history',receipt='workflows/receipt',start='workflows',preview='dispatch/preview';
const path=id=>start+'/'+id,cancel=id=>path(id)+'/cancel';
const agentIds=['analyst','writer','proof'],nodes=['mini-01','mini-02'];
const flowName='华东门店周报',newName='零售周报复核';
const seedSteps=[
  {agent:'research',byRole:true,pin:'',tag:'office',skill:'market.scan',desktop:false,prompt:'提取公开数据中的三项趋势。'},
  {agent:'writer',byRole:false,pin:nodes[1],tag:'office',skill:'doc.report',desktop:true,prompt:'根据整理结果起草周报。'},
  {agent:'proof',byRole:false,pin:nodes[0],tag:'',skill:'',desktop:false,prompt:'校对图表说明。'}
];
const steps=seedSteps.slice(0,2),output='仅在任务详情里检查的合成业务数据。';
const stepTag=i=>'#steps .flowStep:nth-child('+i+')';
const stepInput=(i,name)=>stepTag(i)+' [name='+name+']';
const row=id=>'.wfRow[data-id="'+id+'"]';
const step=i=>'#wfDetail .wfStep[data-step="'+i+'"]';
const servers=[];
let browser;

async function fixture(){
  let now=Date.parse('2027-04-16T02:12:00Z');
  const admin=key(),workers=Object.fromEntries(nodes.map(id=>[id,key()]));
  const {server,pool,fleet,workflows}=createPoolServer({admin,workers,file:':memory:',clock:()=>now,recoveryEnv:{},accountingEnv:{}});
  servers.push(server);
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  const issue=(id,role,extra={})=>pool.access.issue({id,role,...extra},master).token;
  const operator=issue('operations','operator'),viewer=issue('observer','viewer');
  const employee=issue('desk-a','employee',{agents:['writer'],department:'市场部'});
  const api=async(path,body,token=admin,status)=>{
    const headers={authorization:'Bearer '+token,'content-type':'application/json'};
    if(path===start)headers['idempotency-key']=body.requestId;
    const r=await fetch(base+'/api/'+path,{method:body?'POST':'GET',redirect:'error',headers,
      body:body?JSON.stringify(body):undefined});
    const result=await r.json();
    assert.ok(status?r.status===status:r.ok,path+' HTTP '+r.status+' '+(result.error||''));
    return result;
  };
  const advance=(seconds=1)=>{
    now+=seconds*1000;
    for(const [i,id] of nodes.entries()){
      const agents=i?['writer']:['analyst','proof'];
      fleet.heartbeat({id,instance:id,mock:false,agents,tags:['office'],slots:4,running:[],cpu:15,memory:33,
        machine:{fingerprint:String(i+1).repeat(64),hostname:'private-host-'+i,ready:true,gateway:true,managed:true,
          checkedAt:now,skills:[],agents:agents.map(id=>({id,skills:['market.scan','doc.report'].map(name=>({name,eligible:true,enabled:true}))}))}});
    }
  };
  advance(0);
  for(const [i,id] of nodes.entries())fleet.settings(id,{name:i?'杭州创意中心':'上海内容中心',department:'市场部'});
  fleet.agentSettings(nodes[0],'analyst',{roles:['research'],limit:2,paused:false},master.id);
  const current=id=>pool.sql('SELECT id,status,jobId,step FROM workflows WHERE id=?').get(id);
  const stats=()=>pool.sql('SELECT count(*) flows,(SELECT count(*) FROM workflow_jobs) jobs FROM workflows').get();
  const seed=(name,requestId,actor='admin',definition=steps)=>
    workflows.start({name,requestId,steps:definition},actor).id;
  const claim=(id,i)=>{
    const {job}=pool.claim(nodes[i===1?1:0]);
    assert.equal(job?.id,current(id).jobId);
    assert.equal(job.agent,agentIds[i]);
    assert.ok(job.prompt.includes(seedSteps[i].prompt));
    if(i)assert.ok(job.prompt.includes(output));
    return job;
  };
  const finish=(job,mode='success')=>{
    now+=1000;
    pool.finish({id:nodes[job.agent==='writer'?1:0],jobId:job.id,lease:job.lease,output,
      ...(mode==='review'?{uncertain:true}:{ok:mode==='success'})});
    workflows.tick();
  };
  const completed=seed('零售渠道简报','published','operations');
  finish(claim(completed,0));finish(claim(completed,1));
  advance(240);
  const cancelled=seed('门店物料抽查','archived');
  workflows.cancel(cancelled);
  advance(320);
  const failed=seed('竞品价格追踪','price-check','operations');
  finish(claim(failed,0),'failed');
  advance(360);
  const uncertain=seed('库存变动复核','review-stock');
  finish(claim(uncertain,0),'review');
  advance(480);
  const main=seed(flowName,'weekly','admin',seedSteps);
  const first=claim(main,0);finish(first);
  const second=claim(main,1);
  const progress=()=>{
    finish(second);
    return claim(main,2);
  };
  const initial=[main,uncertain,failed,cancelled,completed];
  const bulk=()=>{
    // Identical timestamps exercise the tie-breaker and leave the original
    // five workflows outside the bounded /state view.
    advance();
    const ids=[];
    for(let i=0;i<203;i++){
      const item=seed('渠道复盘 '+String(i).padStart(3,'0')+(i===202?' %_样本':''),'item-'+i);
      workflows.cancel(item);ids.unshift(item);
    }
    return ids;
  };
  const privateFields=[admin,operator,employee,viewer,first.lease,second.lease,...Object.values(workers),'private-host-'];
  const secrets=s=>privateFields.every(v=>!s.includes(v)&&!s.includes(encodeURIComponent(v)));
  const clean=s=>secrets(s)&&[...seedSteps.map(s=>s.prompt),output].every(v=>!s.includes(v)&&!s.includes(encodeURIComponent(v)));
  return {base,admin,operator,viewer,employee,api,initial,main,uncertain,completed,cancelled,failed,
    first,second,progress,finish,advance,stats,bulk,clean,secrets,current};
}

async function exercise(mobile){
  const {base,admin,operator,viewer,employee,api,initial,main,uncertain,completed,cancelled,failed,
    first,second,progress,finish,advance,stats,bulk,clean,secrets,current}=await fixture();
  const url=part=>base+'/api/'+part;
  const valid={requestId:'sample',name:newName,steps:steps.map((s,i)=>({...s,
    handoff:{steps:i?[i]:[],includeShared:true,jobs:[],files:[]}}))};
  for(const token of [viewer,employee]){
    await api(history,{},token,403);await api(path(main),undefined,token,403);
    await api(receipt,{requestId:'weekly'},token,403);
    await api(cancel(main),{cancelGuard:'stale'},token,403);
    await api(start,valid,token,403);
  }
  await api(receipt,{requestId:'weekly'},operator,404);
  // Keep desktop layout in both engines. On scaled macOS displays the
  // headless WebKit mouse may land outside the viewport. Use native touch
  // in that engine, retaining mouse coverage in Chromium.
  const touch=mobile||process.argv.includes('--webkit');
  const p=await browser.newPage({viewport:mobile?phone:desktop,hasTouch:touch,isMobile:mobile,timezoneId:'Asia/Shanghai'});
  p.setDefaultTimeout(9700);
  const errors=[],starts=[],reads=[],stops=[],checks=[],previews=[],dialogTypes=[];
  let fail='',delayed=null;
  p.on('pageerror',e=>errors.push(e.name));
  p.on('dialog',d=>{dialogTypes.push(d.type());return d.accept();});
  await p.route('**/*',async route=>{
    const req=route.request(),address=req.url();
    if(!address.startsWith(base+'/'))return route.abort();
    const endpoint=address.slice((base+'/api/').length),write=req.method()==='POST';
    const data=req.postData()||'';
    if(!clean(address)||!secrets(data)||endpoint!==start&&!clean(data))errors.push('Unexpected private field');
    if(!address.startsWith(base+'/api/'))return route.continue();
    if(!write&&!endpoint.startsWith(start+'/'))return route.continue();
    const body=write?req.postDataJSON():null;
    if(endpoint===history)reads.push(body);
    else if(endpoint===receipt)checks.push(body);
    else if(endpoint===start)starts.push({body,key:req.headers()['idempotency-key']});
    else if(endpoint===preview)previews.push(body);
    else if(write&&endpoint.startsWith(start+'/')&&endpoint.endsWith('/cancel'))stops.push({endpoint,body});
    else if(write){errors.push('Unexpected POST '+endpoint);return route.abort();}
    if(fail===endpoint){fail='';return route.abort();}
    if(fail==='lost:'+endpoint){
      fail='';
      const reply=await route.fetch({maxRedirects:0});assert.ok(reply.ok());
      return route.abort();
    }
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
  const click=s=>p.locator(s).first()[touch?'tap':'click']();
  const text=s=>p.locator(s).first().textContent();
  const ready=()=>p.waitForFunction(()=>!syncing&&!submitting);
  const login=async token=>{
    await p.fill('#login [name=token]',token);await click('#login [type=submit]');await wait('#shell');await ready();
  };
  const close=async()=>{await click('#wfClose');await hidden('#flowDialog');await ready();};
  const fit=async label=>{
    const issues=await p.evaluate(()=>[document.documentElement,...document.querySelectorAll(
      '#workspace,#wfPage,#wfPage :is(form,fieldset,label,article,div,p,section,button,a,small,span,b,strong),dialog[open],dialog[open] :is(form,fieldset,article,div,button,p,small,strong,label,section,ul,li,dl,dd)')]
      .filter(e=>e.clientWidth&&e.scrollWidth>e.clientWidth+2).map(e=>[e.id||e.className||e.tagName,e.scrollWidth,e.clientWidth]));
    assert.deepEqual(issues,[],label+' overflow');
  };
  const screenshot=async()=>{
    if(!process.argv.includes('--screenshots'))return;
    await p.evaluate(()=>{
      document.activeElement?.blur();scrollTo(0,0);
      const dialog=document.querySelector('#flowDialog[open]');
      if(dialog)dialog.scrollTop=0;
    });
    await p.mouse.move(1,1);await p.waitForTimeout(450);
    assert.ok(clean(await p.innerText('body')));
    await p.screenshot({path:join(import.meta.dirname,'../docs/images/flows'+(mobile?'-mobile':'')+'.png')});
  };
  const response=async(part,trigger,status=200,match=()=>true)=>{
    const [reply]=await Promise.all([p.waitForResponse(r=>r.url()===url(part)&&match(r.request().postDataJSON())),
      typeof trigger==='string'?click(trigger):trigger()]);
    assert.equal(reply.status(),status,part);
    return {body:await reply.json(),sent:reply.request().postDataJSON()};
  };
  const query=async(trigger,filter={})=>{
    const expected={page:1,q:'',status:'',...filter};
    const {body,sent}=await response(history,trigger,200,request=>
      request.page===expected.page&&request.status===expected.status&&request.q===expected.q);
    assert.deepEqual(sent,expected);assert.equal(body.page,expected.page);assert.equal(body.pageSize,25);
    assert.ok(clean(JSON.stringify(body)));
    assert.ok(body.items.every(r=>!('definition' in r)&&!('output' in r)));
    await wait('#wfPage');await wait('#wfSummary');await ready();
    const ids=body.items.map(w=>w.id);
    await p.waitForFunction(ids=>{
      const shown=Array.from(document.querySelectorAll('.wfRow'),row=>row.dataset.id);
      return shown.length===ids.length&&shown.every((id,i)=>id===ids[i]);
    },ids);
    for(const [status,n] of Object.entries(body.counts))
      assert.equal(await text('#wfSummary [data-state='+status+'] strong'),String(n));
    assert.ok(clean(await text('#wfPage')));
    await fit('workflow history');
    return body;
  };
  const search=async(q,status='')=>{
    await p.fill('#wfQ',q);await p.selectOption('#wfStatus',status);
    await hidden('.wfRow');
    return query('#wfSearch',{q,status});
  };
  const detail=async(id,trigger=row(id)+' [data-wf=detail]')=>{
    const {body}=await response(path(id),trigger);
    assert.equal(body.id,id);
    assert.ok(clean(JSON.stringify(body)));
    assert.ok(body.steps.every(r=>!('prompt' in r)&&!('output' in r)));
    await wait('#flowDialog');await wait('#wfDetail');await ready();
    for(const item of body.steps)await wait(step(item.step)+'[data-status='+item.status+']');
    assert.ok(clean(await text('#flowDialog')));
    await fit('flow details');
    return body;
  };
  const cancelPreview=async(id,trigger='#wfCancel')=>{
    const n=stops.length;
    const {body}=await response(path(id),trigger);
    assert.ok(body.cancelGuard);await wait('#wfReview');await wait('#wfConsent');await ready();
    assert.equal(await p.isChecked('#wfConsent'),false);assert.ok(await p.isDisabled('#wfConfirm'));
    assert.ok(clean(await text('#flowDialog')));
    assert.ok(!(await text('#flowDialog')).includes(body.cancelGuard));
    await fit('cancel preview');await click('#wfConsent');await wait('#wfConfirm:enabled');
    assert.equal(stops.length,n);
    return body.cancelGuard;
  };
  const decide=async(id,cancelGuard,status=200)=>{
    const n=stops.length;
    const {sent}=await response(cancel(id),'#wfConfirm',status);
    assert.deepEqual(sent,{cancelGuard});assert.equal(stops.length,n+1);
    assert.equal(stops.at(-1).endpoint,cancel(id));
  };
  const stored=()=>p.evaluate(()=>sessionStorage.getItem('clawpoolWorkflow.admin'));
  const create=async(inspect=false)=>{
    const before=stats(),writes=starts.length;
    await click('#contextAction');await wait('#editor');await wait('#steps');
    await p.fill('#editor [name=name]',newName);
    if(inspect){
      await click('[data-action=addStep]');await wait(stepTag(3));
      await click(stepTag(3)+' [data-action=removeStep]');await hidden(stepTag(3));
    }
    for(const [index,s] of steps.entries()){
      const i=index+1;
      await p.selectOption(stepInput(i,'route'),s.byRole?'role':'agent');
      await p.selectOption(stepInput(i,'pin'),s.pin);
      for(const k of ['agent','skill','tag','prompt'])await p.fill(stepInput(i,k),s[k]);
      if(s.desktop)await click(stepInput(i,'desktop'));
    }
    await fit('workflow draft');
    if(inspect){
      for(const [index,{prompt,...query}] of steps.entries()){
        const i=index+1;
        const {body,sent}=await response(preview,stepTag(i)+' [data-action=stepPreflight]');
        assert.deepEqual(sent,query);assert.deepEqual(body.query,query);
        assert.equal(body.availability,'ready');assert.ok(clean(JSON.stringify(body)));
        await wait('#pfResult');await fit('step preview');
        await click('#pfBack');await hidden('#preflightDialog');await wait('#editor');
        assert.equal(await p.inputValue(stepInput(i,'prompt')),prompt);
        assert.equal(await p.inputValue(stepInput(i,'agent')),query.agent);
        assert.equal(await p.inputValue(stepInput(i,'pin')),query.pin);
        assert.equal(await p.isChecked(stepInput(i,'desktop')),query.desktop);
      }
      assert.equal(await p.inputValue('#editor [name=name]'),newName);
    }
    assert.equal(starts.length,writes);assert.deepEqual(stats(),before);
  };
  const requestNumber=index=>{
    const {body,key}=starts[index];
    assert.equal(body.name,newName);
    assert.deepEqual(body.steps,valid.steps);
    assert.equal(key,body.requestId);assert.match(key,/^[a-zA-Z0-9_-]{1,64}$/);
    return key;
  };

  await p.goto(base+'/#workflows');
  const page=await query(()=>login(admin));
  assert.equal(page.total,5);assert.deepEqual(page.items.map(w=>w.id),initial);
  assert.deepEqual(page.counts,{running:1,review:1,succeeded:1,failed:1,cancelled:1});
  if(!mobile)await screenshot();
  const trace=await detail(main);
  assert.deepEqual(trace.steps.map(s=>s.status),['succeeded','running','waiting']);
  assert.deepEqual(trace.steps.map(s=>s.jobId),[first.id,second.id,null]);
  assert.deepEqual(trace.steps.map(s=>s.assignedAgent),['analyst','writer','']);
  assert.deepEqual(trace.steps.map(s=>s.node),[nodes[0],nodes[1],'']);
  for(const [i,{prompt,...route}] of seedSteps.entries()){
    for(const [key,value] of Object.entries(route))assert.equal(trace.steps[i][key],value,key);
  }
  for(const word of ['research','analyst','mini-01','market.scan'])assert.ok((await text(step(1))).includes(word));
  for(const word of ['writer','mini-02','doc.report'])assert.ok((await text(step(2))).includes(word));
  assert.equal(await p.locator(step(3)+' [data-action=job]:enabled').count(),0);
  if(mobile){
    await screenshot();
    for(const size of [small,{width:375,height:812},{width:390,height:844},{width:716,height:380},{width:820,height:940},small]){
      await p.setViewportSize(size);await fit(size.width+'px details');
    }
  }

  // Prompt and previous output are displayed only on the requested step's
  // own task screen. Closing that screen should keep the workflow open.
  await click(step(1)+' [data-action=job]');await wait('#detail');await wait('#detailBody');
  assert.ok((await text('#detailBody')).includes(first.id));
  assert.ok((await text('#detailBody')).includes(output));
  await click('#detail .dialogHead button');await hidden('#detail');await wait('#wfDetail');
  await click(step(2)+' [data-action=job]');await wait('#detail');
  assert.ok((await text('#detailBody')).includes(second.id));
  assert.ok((await text('#detailBody')).includes(seedSteps[1].prompt));
  assert.ok((await text('#detailBody')).includes(output));
  await click('#detail .dialogHead button');await hidden('#detail');await wait('#wfDetail');
  fail=path(main);await click('#wfReload');await wait('#wfError');await fit('trace offline');
  await detail(main,'#wfRetry');await close();
  assert.equal((await detail(uncertain)).steps[0].status,'review');await close();
  for(const [id,last] of [[failed,'skipped'],[cancelled,'skipped'],[completed,'succeeded']]){
    const data=await detail(id);
    assert.equal(data.steps.at(-1).status,last);
    assert.equal(data.cancelGuard,null);assert.equal(await p.isVisible('#wfCancel:enabled'),false);
    await close();
  }

  // The oldest steps are outside /state. Verify full pagination, a historical
  // step ID search, exact literal punctuation and status counts independent of
  // the status selected for the results below them.
  // Deliver a delayed background refresh after an explicit status filter.
  // The buttons must stay usable and the stale response must never win.
  let many;
  await delay(history,()=>{
    many=bulk();
    return p.evaluate(()=>refresh(false));
  },async()=>{
    const filtered=await query('#wfSummary [data-state=running]',{status:'running'});
    assert.deepEqual(filtered.items.map(w=>w.id),[main]);
  });
  assert.equal(await p.inputValue('#wfStatus'),'running');
  assert.equal(await p.locator('.wfRow').count(),1);
  await wait(row(main));
  await query('#wfReset');
  const recent=(await api('state')).workflows;
  assert.equal(recent.length,200);assert.equal(recent.some(w=>w.id===main),false);
  fail=history;await click('#wfRefresh');await wait('#wfListError');await fit('history offline');
  const all=await query('#wfListRetry');
  assert.equal(all.total,208);assert.equal(all.counts.cancelled,204);
  const seen=all.items.map(w=>w.id);
  for(let i=2;i<=9;i++){
    const next=await query('#wfNext',{page:i});
    seen.push(...next.items.map(w=>w.id));
  }
  assert.deepEqual(seen,[...many,...initial]);assert.ok(await p.isDisabled('#wfNext'));
  await query('#wfPrev',{page:8});await query('#wfFirst');
  assert.ok(await p.isDisabled('#wfPrev'));
  assert.equal((await search('%_')).items[0].id,many[0]);
  assert.equal((await search('OPERATIONS')).total,2);
  const done=await search('operations','succeeded');
  assert.equal(done.total,1);assert.equal(done.counts.failed,1);
  assert.equal(done.items[0].id,completed);
  assert.equal((await search('门店')).total,2);
  assert.equal((await search(first.id)).items[0].id,main);
  assert.equal((await search(main)).total,1);
  assert.equal((await search('不匹配记录')).total,0);
  await query('#wfReset');
  const running=await query('#wfSummary [data-state=running]',{status:'running'});
  assert.equal(running.total,1);assert.equal(running.items[0].id,main);

  // Advance between preview and confirmation. The second step and third
  // step can both look "running"; the old guard must still be rejected.
  await detail(main);
  const visibility=hidden=>p.evaluate(hidden=>{
    if(hidden)Object.defineProperty(document,'hidden',{configurable:true,value:true});
    else delete document.hidden;
    document.dispatchEvent(new Event('visibilitychange'));
  },hidden);
  await cancelPreview(main);await visibility(true);await hidden('#wfReview');
  await visibility(false);await wait('#wfError');await detail(main,'#wfRetry');
  assert.equal(stops.length,0);
  const stale=await cancelPreview(main);
  const third=progress();
  await decide(main,stale,409);await wait('#wfError');await fit('stale cancellation');
  assert.equal(current(main).status,'running');assert.equal(current(main).step,3);
  const changed=await detail(main,'#wfRetry');
  assert.equal(changed.steps[2].jobId,third.id);
  assert.equal(stops.length,1);
  const fresh=await cancelPreview(main);assert.notEqual(fresh,stale);
  await decide(main,fresh);
  await wait('#wfDetail');await ready();
  assert.equal(current(main).status,'cancelled');
  assert.equal((await api(path(main))).steps[2].status,'running');
  finish(third);
  const final=await detail(main,'#wfReload');
  assert.equal(final.status,'cancelled');assert.equal(final.steps[2].status,'succeeded');
  assert.equal(final.cancelGuard,null);await close();
  await query('#wfReset');

  // Simulate two network failures with different server outcomes. A lookup
  // is always scoped to the original user and never repeats a launch.
  const before=stats();
  await create(true);assert.equal(previews.length,2);
  fail=start;await click('#save');await wait('#wfReceipt');await hidden('#editor');await ready();
  assert.ok(await p.isDisabled('#contextAction'));
  const noCommit=requestNumber(0);assert.ok((await stored()).includes(noCommit));
  assert.deepEqual(stats(),before);await fit('missing launch response');
  const missing=await response(receipt,'#wfCheck',404);
  assert.deepEqual(missing.sent,{requestId:noCommit});await ready();
  assert.equal(starts.length,1);assert.equal(await p.isVisible('#wfInspect'),false);
  await click('#wfClear');await hidden('#wfReceipt');assert.equal(await stored(),null);
  assert.ok(dialogTypes.includes('confirm'));

  await create();fail='lost:'+start;
  await click('#save');await wait('#wfReceipt');await hidden('#editor');await ready();
  const lost=requestNumber(1);
  assert.notEqual(noCommit,lost);
  assert.equal(stats().flows,before.flows+1);assert.equal(stats().jobs,before.jobs+1);
  assert.ok((await stored()).includes(lost)&&clean(await stored())&&!(await stored()).includes(newName));
  assert.equal(starts.length,2);assert.equal(checks.length,1);
  await p.reload();await wait('#wfReceipt');await wait('#wfPage');await ready();
  assert.equal(starts.length,2);assert.equal(checks.length,1);
  assert.ok((await stored()).includes(lost));await fit('restored receipt');
  await api(receipt,{requestId:lost},operator,404);
  await p.evaluate(()=>signOut());await query(()=>login(operator));
  assert.equal(await p.isVisible('#wfReceipt'),false);
  assert.ok(!(await text('#wfPage')).includes(lost));
  assert.ok(await p.isEnabled('#contextAction'));
  await p.evaluate(()=>signOut());await query(()=>login(admin));await wait('#wfReceipt');
  assert.ok((await text('#wfReceipt')).includes(lost));
  assert.equal(starts.length,2);assert.equal(checks.length,1);
  fail=receipt;
  await Promise.all([p.waitForEvent('requestfailed',r=>r.url()===url(receipt)),click('#wfCheck')]);
  await wait('#wfCheck:enabled');
  const found=await response(receipt,'#wfCheck');
  assert.deepEqual(found.sent,{requestId:lost});
  await wait('#wfInspect');assert.equal(await stored(),null);
  const id=found.body.id;
  const saved=await detail(id,'#wfInspect');
  assert.equal(saved.step,1);assert.equal(saved.status,'running');
  assert.deepEqual(saved.steps.map(s=>s.status),['queued','waiting']);
  assert.equal(saved.actor,'admin');assert.equal(starts.length,2);
  await close();await hidden('#wfReceipt');
  const repeat=await api(start,{...valid,requestId:lost},admin,200);
  assert.equal(repeat.id,id);assert.equal(repeat.duplicate,true);
  assert.equal(stats().flows,before.flows+1);assert.equal(stats().jobs,before.jobs+1);
  await wait(row(id));
  const n=checks.length;
  await click('#wfLookup');await wait('#wfRequest');
  await p.fill('#wfRequest','cp_'+'x'.repeat(43));await click('#wfLookupCheck');
  await wait('#wfLookupNote:not(:empty)');assert.equal(checks.length,n);
  await p.fill('#wfRequest',noCommit);
  await response(receipt,'#wfLookupCheck',404);await wait('#wfLookupNote:not(:empty)');
  assert.equal(await stored(),null);assert.equal(starts.length,2);
  await p.fill('#wfRequest',lost);
  const manual=await response(receipt,'#wfLookupCheck');
  assert.deepEqual(manual.sent,{requestId:lost});assert.equal(manual.body.id,id);
  await wait('#wfInspect');await click('#wfClear');await hidden('#wfReceipt');
  assert.equal(starts.length,2);
  // A consent screen is time-limited even if its job did not progress.
  await cancelPreview(id,row(id)+' [data-wf=cancel]');
  advance(61);await p.evaluate(()=>refresh(false));await click('#wfConfirm');
  await wait('#wfError');await ready();assert.equal(stops.length,2);
  assert.equal(current(id).status,'running');
  await detail(id,'#wfRetry');
  const queuedGuard=await cancelPreview(id);
  fail='lost:'+cancel(id);await click('#wfConfirm');await wait('#wfError');
  assert.deepEqual(stops.at(-1),{endpoint:cancel(id),body:{cancelGuard:queuedGuard}});
  const stopped=await detail(id,'#wfRetry');
  assert.equal(stopped.status,'cancelled');assert.deepEqual(stopped.steps.map(s=>s.status),['cancelled','skipped']);
  assert.equal(stops.length,3);await close();

  await delay(path(id),()=>click(row(id)+' [data-wf=detail]'),async()=>{
    await p.evaluate(()=>signOut());await query(()=>login(operator));
  });
  assert.equal(await p.isVisible('#flowDialog'),false);
  assert.equal(await p.isVisible('#wfReceipt'),false);
  await create();const success=await response(start,'#save',201);
  await hidden('#editor');await wait(row(success.body.id));await ready();
  assert.equal((await api(path(success.body.id))).actor,'operations');
  assert.equal(starts.length,3);assert.equal(new Set(starts.map((_,i)=>requestNumber(i))).size,3);
  assert.equal(stats().flows,before.flows+2);assert.equal(stats().jobs,before.jobs+2);

  const restricted=async token=>{
    const n=reads.length;
    await p.evaluate(()=>signOut());await login(token);
    await p.evaluate(()=>{location.hash='workflows';});await p.waitForTimeout(150);await ready();
    assert.equal(await p.isVisible('a[href="#workflows"]'),false);
    assert.equal(await p.locator('#wfPage,.wfRow,#wfDetail,#wfReceipt').count(),0);
    assert.equal(reads.length,n);
  };
  await delay(history,()=>click('#wfRefresh'),()=>restricted(viewer));
  assert.equal(await p.locator('.wfRow').count(),0);
  await restricted(employee);
  assert.equal(starts.length,3);assert.equal(stops.length,3);
  assert.deepEqual(errors,[]);await p.close();
}

try{
  browser=await launchPhone(tmp);
  await exercise(false);await exercise(true);
  console.log('工作流通过。桌面、手机 320px、208 项全库检索、真实步骤轨迹、逐步预检、启动核查、过期取消与账号隔离。');
}finally{
  await browser?.close();
  for(const server of servers){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
  rmSync(tmp,{recursive:true,force:true});
}
