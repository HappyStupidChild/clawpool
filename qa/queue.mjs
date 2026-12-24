import {navTarget} from './nav-target.mjs';
// End-to-end queue diagnostics, using real controller routes, isolated synthetic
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
const tmp=mkdtempSync(join(root,'queue-'));
process.env.TMPDIR=tmp;
const key=()=>randomBytes(32).toString('base64url');
const desktop={width:1536,height:1200},phone={width:430,height:932},small={width:320,height:658};
const analysis='queue/analysis',path=id=>'queue/'+id+'/inspection';
const row=id=>'.qaRow[data-id="'+id+'"]';
const inspect=id=>row(id)+' [data-qa=inspect]';
const nodes=['mini-01','mini-02','mini-03','mini-04','mini-05'];
const names=['上海内容中心','杭州创意中心','深圳运营中心','北京编辑室','广州工作室'];
const roster=[['writer-cn','writer-en'],['editor'],['writer'],['editor-cn'],['editor-en']];
const role='editorial',department='内容运营部',tag='office',missing='brief.compose',skill='doc.report';
const prompt='仅在任务正文中可读的模拟指令',knowledge='仅供模拟使用的材料内容',docName='测试知识.txt';
const appId='office-hub',capability='digest',description='生成合成简报。';
const servers=[];
let browser;

// The oldest three waits are strictly longer than five minutes. The
// fourth is exactly at the boundary until another simulated second elapses.
async function fixture(){
  const origin=Date.parse('2027-04-16T02:00:59Z');
  let now=origin-940000;
  const admin=key(),workers=Object.fromEntries(nodes.map(id=>[id,key()]));
  const integration={id:'reporting',token:key(),nodes:[nodes[3]],agent:'main'};
  const {server,pool,fleet,workflows,schedules}=createPoolServer({admin,workers,integrations:[integration],
    file:':memory:',clock:()=>now,recoveryEnv:{},accountingEnv:{}});
  servers.push(server);
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  const issue=(id,role,extra={})=>pool.access.issue({id,role,...extra},master).token;
  const operator=issue('operations','operator'),viewer=issue('observer','viewer');
  const employee=issue('desk-a','employee',{roles:[role],department});
  const api=async(endpoint,body,token=admin,status,requestId)=>{
    const headers={authorization:'Bearer '+token,'content-type':'application/json'};
    if(requestId)headers['idempotency-key']=requestId;
    const r=await fetch(base+'/api/'+endpoint,{method:body?'POST':'GET',redirect:'error',headers,
      body:body?JSON.stringify(body):undefined});
    const result=await r.json();
    assert.ok(status?r.status===status:r.ok,endpoint+' HTTP '+r.status+' '+(result.error||''));
    return result;
  };
  const doc=pool.access.upload(master,{kind:'knowledge',name:docName,department,data:Buffer.from(knowledge).toString('base64')});
  const submit=(opts,user=master)=>pool.access.job(user,{agent:'main',prompt,...opts}).id;
  const editorial={agent:role,byRole:true,tag};
  const first=submit({...editorial,skill:missing,priority:7,knowledge:[doc.id]});
  now=origin-603000;
  const locked=submit({pin:nodes[1],desktop:true,priority:4});
  now=origin-301000;
  const full=submit({pin:nodes[0],agent:'writer-en',skill,priority:3});
  now=origin-300000;
  const paused=submit({pin:nodes[4]});
  now=origin-78000;
  const open=submit({...editorial,skill});
  now=origin;
  const initial=[first,locked,full,paused,open];
  for(const [i,id] of nodes.entries()){
    const agents=[...roster[i],'main'];
    fleet.heartbeat({id,instance:id,mock:false,agents,tags:[tag],slots:4,running:[],cpu:13,memory:33,
      machine:{fingerprint:String(i+1).repeat(64),managed:true,hostname:'private-host-'+i,ready:true,gateway:true,
        checkedAt:now,skills:[],agents:agents.map(id=>({id,skills:[{name:skill,enabled:true,eligible:i!==3}]}))}});
    fleet.settings(id,{name:names[i],department:i<2?department:'产品研发部'});
    for(const a of roster[i])fleet.agentSettings(id,a,{roles:[role],limit:a==='writer-en'?1:4,paused:false},master.id);
  }
  pool.action(nodes[4],'pause');
  const occupy=(i,agent,desktop=false)=>{
    const id=submit({agent,pin:nodes[i],desktop,priority:9});
    const {job}=pool.claim(nodes[i]);assert.equal(job?.id,id);
    return job.lease;
  };
  const leases=[occupy(0,'writer-en'),occupy(1,'main',true)];
  const app=await api('apps',{id:appId,name:'内容协作平台',days:30,dailyLimit:5,maxActive:2,
    capabilities:[{id:capability,description,nodes:[nodes[0],nodes[2]],...editorial,skill,desktop:false,
      approval:false,timeoutSec:300}]});
  const privateFields=[admin,operator,viewer,employee,app.token,integration.token,...Object.values(workers),...leases,
    'private-host-',doc.id,docName,knowledge,prompt,description,'desk-a','private-queue-request'];
  const clean=text=>privateFields.every(s=>!text.includes(s)&&!text.includes(encodeURIComponent(s)));
  const marker=()=>pool.sql('SELECT id,status,attempts,updatedAt,node FROM jobs ORDER BY rowid').all();
  const cancel=id=>pool.action(id,'cancel');
  const bulk=async()=>{
    const plan={agent:'main',prompt,name:'每日简报',zone:'Asia/Shanghai',time:'10:01',days:[1,2,3,4,5,6,7],limit:1};
    const schedule=schedules.create(master,{...plan,expectedNextAt:origin+1000,confirm:true},'daily-receipt');
    now+=1000;schedules.tick();
    const scheduled=schedules.detail(master,schedule.id).runs[0].jobId;
    const member=submit({agent:role,byRole:true},pool.access.identity('desk-a'));
    const external=await api('v1/jobs',{capability,requestId:'private-queue-request',prompt},app.token);
    const integrated=await api('integration/jobs',{prompt},integration.token,201,'queue-integration');
    const flow=workflows.start({name:'内容审核',requestId:'review',steps:[{agent:'main',prompt},{agent:'writer',prompt}]},master.id);
    const workflow=pool.sql('SELECT jobId FROM workflows WHERE id=?').get(flow.id).jobId;
    const node=nodes[2],agent='main';
    const snapshot=await api('readiness?nodes='+node+'&agent='+agent);
    const version=snapshot.nodes[0].agents.find(a=>a.id===agent).version;
    const trial=await api('trials',{confirm:true,targets:[{node,agent,version}]},admin,201,'queue-trial');
    const sources={schedule:scheduled,employee:member,app:external.id,integration:integrated.id,workflow,trial:trial.items[0].jobId};
    // Exercise both progressive candidate lists on a larger simulated
    // fleet without touching the five-node showcase or existing grants.
    for(let i=6;i<=13;i++){
      const id='mini-'+String(i).padStart(2,'0'),agents=Array.from({length:i===13?15:1},(_,a)=>'lab-'+(a+1));
      pool.enabled.add(id);
      fleet.heartbeat({id,instance:id,mock:false,agents,tags:['lab'],slots:4,running:[],cpu:15,memory:30,
        machine:{fingerprint:i.toString(16).repeat(64),hostname:'private-host-'+i,ready:true,gateway:true,managed:true,
          checkedAt:now,skills:[],agents:agents.map(id=>({id,skills:[]}))}});
      if(i===13)for(const a of agents)fleet.agentSettings(id,a,{roles:['analyst'],limit:1,paused:false},master.id);
    }
    const lab=submit({agent:'analyst',byRole:true,pin:'mini-13'});
    const many=[];
    for(let i=0;i<197;i++)many.push(submit({tag}));
    const edge=submit({agent:'x'.repeat(64),skill:'long.'+'y'.repeat(95),tag:'z'.repeat(64)});
    return {sources,edge,lab,ids:[...initial,...Object.values(sources),lab,...many,edge]};
  };
  return {base,admin,operator,viewer,employee,api,initial,first,locked,full,paused,open,bulk,cancel,clean,marker};
}

async function exercise(mobile){
  const {base,admin,operator,viewer,employee,api,initial,first,locked,full,paused,open,bulk,cancel,clean,marker}=await fixture();
  const url=part=>base+'/api/'+part;
  const before=marker();
  for(const token of [viewer,employee]){
    await api(analysis,{},token,403);await api(path(first),undefined,token,403);
  }
  const p=await browser.newPage({viewport:mobile?phone:desktop,hasTouch:mobile,isMobile:mobile,timezoneId:'Asia/Shanghai'});
  p.setDefaultTimeout(9000);
  const reads=[],details=[],errors=[];
  let fail='',delayed=null;
  p.on('pageerror',e=>errors.push(e.message));
  await p.route('**/*',async route=>{
    const req=route.request(),address=req.url();
    if(!address.startsWith(base+'/'))return route.abort();
    if(!clean(address+' '+(req.postData()||'')))errors.push('Unexpected private field');
    const endpoint=address.slice((base+'/api/').length);
    if(req.method()==='POST'&&address===url(analysis))reads.push(req.postDataJSON());
    else if(req.method()==='POST'&&address===url('executions/history')){
      const {node,agent,filter}=req.postDataJSON();
      assert.deepEqual([node,agent,filter],[nodes[1],'main','running']);
    }else if(req.method()!=='GET'){
      errors.push('Unexpected write '+new URL(address).pathname);return route.abort();
    }else if(address.startsWith(url('queue/'))&&endpoint.endsWith('/inspection'))details.push(endpoint);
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
  const close=async()=>{await click('#qaClose');await hidden('#qaDialog');await ready();};
  const fit=async label=>{
    const issues=await p.evaluate(()=>[document.documentElement,...document.querySelectorAll(
      '#workspace,#qaPage,#qaPage :is(form,fieldset,label,article,div,p,section,button,a,small,span,b,strong),dialog[open],dialog[open] :is(form,fieldset,article,details,summary,div,button,p,small,strong,label,section,ul,li,dl,dd)')]
      .filter(e=>e.clientWidth&&e.scrollWidth>e.clientWidth+2).map(e=>[e.id||e.className||e.tagName,e.scrollWidth,e.clientWidth]));
    assert.deepEqual(issues,[],label+' overflow');
  };
  const screenshot=async()=>{
    if(!process.argv.includes('--screenshots'))return;
    await p.evaluate(()=>{
      document.activeElement?.blur();scrollTo(0,0);
      const dialog=document.querySelector('#qaDialog[open]');
      if(dialog)dialog.scrollTop=0;
    });
    await p.mouse.move(1,1);await p.waitForTimeout(450);
    assert.ok(clean(await p.innerText('body')));
    if(!mobile)assert.ok(await p.locator('.qaPaging').evaluate(e=>e.getBoundingClientRect().bottom<=innerHeight));
    await p.screenshot({path:join(import.meta.dirname,'../docs/images/queue'+(mobile?'-mobile':'')+'.png')});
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
  const resultIds=page=>page.items.map(i=>i.id);
  const query=async(trigger,filters={})=>{
    const expected={page:1,q:'',source:'',pin:'',availability:'',cause:'',longWait:false,desktop:false,byRole:false,...filters};
    const {body,sent}=await response(analysis,trigger,200,request=>
      request.page===expected.page&&request.q===expected.q&&request.cause===expected.cause&&request.availability===expected.availability);
    assert.deepEqual(sent,expected);assert.equal(body.page,expected.page);
    assert.equal(body.pageSize,25);assert.equal(body.thresholdSeconds,300);
    assert.ok(clean(JSON.stringify(body)));
    assert.ok(body.items.every(item=>!['options','prompt','output','owner','requestId','jobId'].some(k=>k in item)));
    await wait('#qaPage');await wait('#qaSummary');await ready();
    await p.waitForFunction(items=>{
      const shown=Array.from(document.querySelectorAll('.qaRow'),el=>el.dataset);
      return shown.length===items.length&&shown.every(({id,cause},i)=>id===items[i].id&&cause===items[i].cause);
    },body.items);
    for(const [state,n] of Object.entries({...body.counts,long:body.longCount}))
      assert.equal(await text('#qaSummary [data-state='+state+'] strong'),String(n));
    for(const [cause,n] of Object.entries(body.causes)){
      const target='#qaCauses [data-cause='+cause+'] strong';
      if(n)assert.equal(await text(target),String(n));
      else assert.equal(await p.locator(target).count(),0);
    }
    assert.ok(clean(await text('#qaPage')));
    if(expected.page===1)await fit('queue analysis');
    return body;
  };
  const search=async(filters={})=>{
    await p.fill('#qaQ',filters.q||'');
    if(!await p.isVisible('#qaPin'))await click('#qaToggle');
    await wait('#qaPin');
    await p.fill('#qaPin',filters.pin||'');
    for(const [id,key] of [['Source','source'],['Availability','availability'],['Cause','cause']])
      await p.selectOption('#qa'+id,filters[key]||'');
    for(const [id,key] of [['Long','longWait'],['Desktop','desktop'],['ByRole','byRole']]){
      if(await p.isChecked('#qa'+id)!==!!filters[key])await click('#qa'+id);
    }
    await hidden('.qaRow');await fit('queue filters');
    return query('#qaSearch',filters);
  };
  const option=node=>'.qaOption[data-node="'+node+'"]';
  const detail=async(id,trigger=inspect(id))=>{
    const {body}=await response(path(id),trigger);
    assert.equal(body.id,id);assert.ok(clean(JSON.stringify(body)));
    assert.ok(!['prompt','output','owner','requestId','lease'].some(k=>k in body));
    await wait('#qaDialog');await wait('#qaDetail');await ready();
    assert.ok(clean(await text('#qaDialog')));
    assert.equal(await p.locator('#qaDetail .qaOption').count(),Math.min(12,body.summary.total));
    if(body.summary.total>12){
      await click('#qaMore');await hidden('#qaMore');
      assert.equal(await p.locator('#qaDetail .qaOption').count(),body.summary.total);
    }
    for(const item of body.options){
      const device=p.locator('#qaDetail '+option(item.id));
      assert.ok((await device.textContent()).includes(item.id));
      assert.equal(await device.locator('.qaAgent').count(),Math.min(12,item.agents.length));
      if(item.agents.length>12){
        await click(option(item.id)+' .qaAgents button');
        assert.equal(await device.locator('.qaAgent').count(),item.agents.length);
      }
      for(const agent of item.agents)assert.equal(await device.locator('.qaAgent[data-id="'+agent.id+'"]').count(),1);
    }
    await fit('inspection');
    return body;
  };

  await p.goto(base+'/#queue');
  const page=await query(()=>login(admin));
  assert.deepEqual(resultIds(page),initial);
  assert.equal(page.total,5);assert.equal(page.longCount,3);
  assert.equal(page.oldestAt,page.now-940000);
  assert.deepEqual(page.counts,{ready:1,busy:2,unavailable:2});
  assert.deepEqual(page.items.map(i=>i.cause),['skill','desktop','capacity','paused','ready']);
  assert.deepEqual(page.items.map(i=>i.priority),[7,4,3,0,0]);
  assert.equal(page.items[3].since,page.now-300000);
  if(!mobile)await screenshot();
  const available=await detail(open);
  assert.equal(available.availability,'ready');
  assert.deepEqual(available.options.map(o=>o.cause),['ready','ready','ready','skill','paused']);
  const [primary]=available.options;
  assert.equal(primary.candidate,'writer-cn');assert.equal(primary.freeSlots,3);
  assert.deepEqual(primary.agents.map(a=>a.availability),['ready','busy']);
  await wait(option(primary.id)+'[open] .qaAgent');
  if(mobile){
    await screenshot();
    for(const size of [small,{width:375,height:812},{width:390,height:844},{width:716,height:380},{width:820,height:940},small]){
      await p.setViewportSize(size);await fit(size.width+'px candidates');
    }
  }
  await click(option(nodes[3])+' summary');await wait(option(nodes[3])+'[open] .qaAgent');
  assert.ok((await text(option(nodes[3]))).includes('技能'));
  fail=path(open);await click('#qaRecheck');await wait('#qaError');await hidden('#qaDetail');
  await fit('inspection offline');
  await detail(open,'#qaRetry');
  // Returning from the background should request exactly one fresh
  // snapshot and one detail, even though both share the session refresh.
  const previous=[reads.length,details.length];
  await visibility(true);await wait('#qaError');await hidden('#qaDetail');
  await detail(open,()=>visibility(false));await wait('#qaSummary');await ready();
  assert.equal(reads.length,previous[0]+1);assert.equal(details.length,previous[1]+1);
  await close();
  const skillReport=await detail(first);
  assert.equal(skillReport.skill,missing);assert.equal(skillReport.cause,'skill');
  assert.equal(skillReport.summary.freeSlots,0);assert.equal(skillReport.options.length,5);
  assert.equal(skillReport.options[0].agents.length,2);
  // The queue view itself never carries a prompt. Reading it requires
  // deliberately opening a normal task through the separate detail endpoint.
  await click('#qaDetail [data-action=job]');await hidden('#qaDialog');await wait('#detail');
  await p.waitForFunction(t=>document.querySelector('#detailBody')?.textContent.includes(t),prompt);
  assert.ok((await text('#detailBody')).includes(knowledge));
  await click('#detail .dialogHead button');await hidden('#detail');await ready();
  await wait('#qaPage');assert.ok(clean(await text('#qaPage')));

  // Numeric filters retain the entire breakdown. The five-minute boundary
  // is strict, and a fresh query must supersede an older delayed reply.
  const long=await query('#qaSummary [data-state=long]',{longWait:true});
  assert.deepEqual(resultIds(long),[first,locked,full]);
  const busy=await query('#qaSummary [data-state=busy]',{longWait:true,availability:'busy'});
  assert.deepEqual(resultIds(busy),[locked,full]);assert.deepEqual(busy.counts,long.counts);
  const mismatch=await query('#qaCauses [data-cause=skill]',{longWait:true,cause:'skill'});
  assert.deepEqual(resultIds(mismatch),[first]);assert.deepEqual(mismatch.causes,long.causes);
  await query('#qaReset');
  await delay(analysis,()=>click('#qaRefresh'),async()=>{
    await p.fill('#qaQ',missing);
    await query('#qaSearch',{q:missing});
  });
  assert.equal(await p.inputValue('#qaQ'),missing);
  assert.equal(await p.locator('.qaRow').count(),1);await wait(row(first));
  await query('#qaReset');
  const desktopOnly=await search({desktop:true,pin:nodes[1],cause:'desktop'});
  assert.deepEqual(resultIds(desktopOnly),[locked]);
  const exclusive=await detail(locked);
  assert.equal(exclusive.summary.total,1);assert.equal(exclusive.options[0].id,nodes[1]);
  assert.equal(exclusive.desktop,true);assert.equal(exclusive.cause,'desktop');
  assert.deepEqual(exclusive.options[0].occupants,[{agent:'main',startedAt:exclusive.now,desktop:true}]);
  assert.equal(await text('.qaHolders strong'),'main');
  assert.equal(await text('.qaHolders .qaDesk'),'占用桌面');
  assert.equal(await p.getAttribute('.qaUtil [data-load]','href'),'#load/'+nodes[1]);
  await close();
  assert.deepEqual(resultIds(await search({pin:nodes[0],availability:'busy'})),[full]);
  assert.deepEqual(resultIds(await search({q:role.toUpperCase(),byRole:true})),[first,open]);
  assert.deepEqual(resultIds(await search({cause:'paused'})),[paused]);
  assert.equal((await search({q:'%_'})).total,0);
  const empty=await search({q:'仅在任务正文'});
  assert.equal(empty.total,0);assert.equal(empty.oldestAt,null);
  await query('#qaReset');
  const readsBefore=reads.length;
  await p.fill('#qaQ','cp_'+'x'.repeat(43));await click('#qaSearch');await wait('#qaListError');
  assert.equal(reads.length,readsBefore);await query('#qaReset');
  assert.deepEqual(marker(),before);

  const {sources,ids,edge,lab}=await bulk();
  const queued=marker();
  assert.equal(queued.filter(j=>j.status==='queued').length,210);
  const state=await api('state');
  assert.equal(state.jobs.length,200);assert.equal(state.jobs.some(j=>j.id===first),false);
  fail=analysis;await click('#qaRefresh');await wait('#qaListError');await fit('analysis offline');
  const all=await query('#qaListRetry');
  assert.equal(all.total,210);assert.equal(all.longCount,4);
  assert.deepEqual(all.counts,{ready:205,busy:2,unavailable:3});
  const seen=resultIds(all);
  for(let page=2;page<=9;page++)seen.push(...resultIds(await query('#qaNext',{page})));
  assert.deepEqual(seen,ids);assert.ok(await p.isDisabled('#qaNext'));await fit('last page');
  const max=await detail(edge);assert.equal(max.agent.length,64);assert.equal(max.skill.length,100);await close();
  await query('#qaPrev',{page:8});await query('#qaFirst');assert.ok(await p.isDisabled('#qaPrev'));
  await p.fill('#qaQ',first);
  // Also exercise activation without a focus transfer. The field can
  // commit its change after the results have already arrived.
  const submitQuery=mobile?()=>p.locator('#qaSearch').evaluate(b=>b.click()):()=>p.press('#qaQ','Enter');
  assert.deepEqual(resultIds(await query(submitQuery,{q:first})),[first]);
  await p.locator('#qaQ').blur();
  assert.ok(await p.isVisible(inspect(first)),'queue result survives keyboard dismissal');
  await detail(first);await close();
  assert.deepEqual(resultIds(await search({q:appId})),[sources.app]);
  assert.deepEqual(resultIds(await search({q:capability})),[sources.app]);
  assert.equal((await search({source:'manual'})).total,204);
  for(const [source,id] of Object.entries(sources)){
    const section=await search({source});
    assert.deepEqual(resultIds(section),[id]);assert.equal(section.items[0].source,source);
    const data=await detail(id);
    if(source==='employee'){
      assert.equal(data.byRole,true);
      assert.deepEqual(data.options.map(o=>o.id),nodes.slice(0,2));
    }
    if(source==='app'){
      assert.equal(data.appId,appId);assert.equal(data.capability,capability);
      assert.deepEqual(data.options.map(o=>o.id),[nodes[0],nodes[2]]);
    }
    if(source==='integration')assert.deepEqual(data.options.map(o=>o.id),[nodes[3]]);
    await close();
  }
  await query('#qaReset');assert.deepEqual(marker(),queued);
  // The holder has already fallen off the last 200 jobs. The link uses
  // actual claims across all pages and must remain a read-only action.
  await detail(locked);
  const {body:live}=await response('executions/history','.qaHolders a');
  assert.deepEqual(live.items.map(x=>[x.node,x.agent,x.desktop]),[[nodes[1],'main',true]]);
  await hidden('#qaDialog');await wait('.exRow .exDesktop');
  await fit('active desktop holder');
  await query(()=>navigate('queue'));
  assert.deepEqual(marker(),queued);
  const concurrent=await detail(lab);
  assert.equal(concurrent.options[0].agents.length,15);
  assert.equal(concurrent.summary.freeSlots,4);await close();
  const expanded=await detail(first);
  assert.equal(expanded.summary.total,13);
  const loads=details.length;
  await p.fill('#qaMatch','writer-cn');
  assert.equal(await p.locator('.qaOption').count(),1);await wait(option(nodes[0]));
  await p.fill('#qaMatch','杭州');await wait(option(nodes[1]));
  await p.selectOption('#qaFilter','ready');assert.equal(await p.locator('.qaOption').count(),0);
  await fit('candidate search');assert.equal(details.length,loads);await close();
  await detail(first);
  const nodeLink=option(nodes[0])+' a[href="#nodes/'+nodes[0]+'"]';
  await click(nodeLink);await hidden('#qaDialog');await hidden('#qaPage');
  assert.equal(new URL(p.url()).hash,'#nodes/'+nodes[0]);
  await navigate('overview');await wait('#qaOverview');
  await query('#qaOverview');
  await navigate('jobs');await wait('#qaJobs');
  await query('#qaJobs');
  await navigate('overview');await wait('#qaOverview');
  if(mobile){
    await click('#more');await wait('#moreMenu');
    await query('#moreLinks a[href="#queue"]');await hidden('#moreMenu');
  }else await query(await navTarget(p,'nav a[href="#queue"]'));
  await query(()=>switchTo(operator));
  assert.deepEqual(marker(),queued);
  const manual=await search({source:'manual',cause:'skill'});
  assert.deepEqual(resultIds(manual),[first]);
  await detail(first);
  // Remove exactly one local fixture row from the queue as a concurrent
  // actor. The diagnostic should never cancel or replay anything itself.
  cancel(first);
  const left=marker();
  assert.equal(left.find(j=>j.id===first).status,'cancelled');
  await response(path(first),'#qaRecheck',409);
  await wait('#qaError');await hidden('#qaDetail');await wait('#qaReturn');await fit('left queue');
  const refreshed=await query('#qaReturn',{source:'manual',cause:'skill'});
  await hidden('#qaDialog');assert.equal(refreshed.total,0);assert.equal(refreshed.causes.skill,0);
  await query('#qaReset');
  assert.equal(await p.locator(row(first)).count(),0);
  assert.deepEqual(marker(),left);

  // A late success must not replace a more recent detail or cross sign-out.
  await delay(path(locked),()=>click(inspect(locked)),async()=>{
    await close();await detail(full);
  });
  assert.ok((await text('#qaDialog')).includes('writer-en'));
  assert.ok(!(await text('#qaDialog')).includes(locked));await close();
  const restricted=async token=>{
    const count=reads.length+details.length;
    await switchTo(token);await navigate('queue');await p.waitForTimeout(150);await ready();
    assert.ok(await p.locator('nav a[href="#queue"]').evaluate(link=>link.hidden));
    assert.equal(await p.isVisible('a[href="#queue"]'),false);
    assert.equal(await p.locator('#qaPage,.qaRow,#qaDetail,#qaDialog[open]').count(),0);
    await navigate('jobs');await p.waitForTimeout(150);await ready();
    assert.equal(await p.isVisible('#qaJobs'),false);
    assert.equal(reads.length+details.length,count);
  };
  await delay(path(locked),()=>click(inspect(locked)),()=>restricted(viewer));
  assert.equal(await p.isVisible('#qaDialog'),false);assert.equal(await p.locator('.qaRow').count(),0);
  await restricted(employee);
  assert.deepEqual(marker(),left);assert.deepEqual(errors,[]);await p.close();
}

try{
  browser=await launchPhone(tmp);
  await exercise(false);await exercise(true);
  console.log('排队诊断通过。桌面、手机 320px、210 条全队列、7 种来源、技能和设备筛选、离队刷新、账号隔离与只读检查。');
}finally{
  await browser?.close();
  for(const server of servers){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
  rmSync(tmp,{recursive:true,force:true});
}
