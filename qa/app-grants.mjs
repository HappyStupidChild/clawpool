// Disposable controller and local fixture clients only. Exercise a capability
// change through the actual UI, then verify the same app token and request IDs.
import {launchPhone} from './phone-browser.mjs';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';
import {once} from 'node:events';
import {randomBytes,randomUUID} from 'node:crypto';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import assert from 'node:assert/strict';

const root=join(import.meta.dirname,'../.local/tmp');
mkdirSync(root,{recursive:true,mode:0o700});
const tmp=mkdtempSync(join(root,'app-grants-'));
process.env.TMPDIR=tmp;
const key=()=>randomBytes(32).toString('base64url');
const id='content-flow',name='内容协作平台',basePath='apps/'+id+'/grants/';
const ids=['mini-01','mini-02','mini-03'];
const names=['上海内容中心','杭州创意中心','北京研究室'];
const agents=[['writer'],['editor','translator','reviewer'],['editor','archivist']];
const defaults={byRole:false,tag:'',skill:'',desktop:false,approval:true,timeoutSec:300};
const weekly={...defaults,id:'weekly',description:'整理公开资料，生成周报。',nodes:[ids[0]],agent:'writer'};
const digest={...defaults,id:'digest',description:'生成双语摘要。',nodes:[ids[1]],agent:'translator',approval:false};
const archive={...defaults,id:'archive',description:'归档已审核的周报。',nodes:[ids[2]],agent:'archivist',approval:false};
const edited={...weekly,agent:'brief',byRole:true,nodes:ids.slice(1),tag:'office',skill:'doc.report',approval:false,timeoutSec:420};
const added={...defaults,id:'proof',description:'核对报告版式和图表。',nodes:[ids[1]],agent:'reviewer',desktop:true};
const prompt='把三项公开资料整理成部门简报。',output='历史回执保留验证';
const phone={width:412,height:915},small={width:320,height:658},desktop={width:1440,height:1040};
let browser;
const servers=[];
async function fixture(){
  let now=Date.parse('2027-04-16T02:36:00Z');
  const admin=key(),workers=Object.fromEntries(ids.map(id=>[id,key()]));
  const {server,pool,fleet}=createPoolServer({admin,workers,file:':memory:',clock:()=>now,recoveryEnv:{},accountingEnv:{}});
  servers.push(server);
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  const op=pool.access.issue({role:'operator',id:'shift'},master).token;
  const viewer=pool.access.issue({role:'viewer',id:'observer'},master).token;
  const employee=pool.access.issue({role:'employee',id:'operator-a',department:'内容部',agents:['writer']},master).token;
  const api=async(path,body,token=admin,status)=>{
    const r=await fetch(base+'/api/'+path,{method:body?'POST':'GET',redirect:'error',
      headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:body?JSON.stringify(body):undefined});
    const result=await r.json();
    assert.ok(status?r.status===status:r.ok,path+' HTTP '+r.status+' '+(result.error||''));
    return result;
  };
  for(const [i,node] of ids.entries()){
    const list=agents[i];
    fleet.heartbeat({id:node,instance:node,mock:false,slots:4,agents:list,tags:['office'],cpu:12,memory:36,running:[],
      machine:{fingerprint:String(i+1).repeat(64),hostname:'internal-name-'+i,ready:true,gateway:true,managed:true,checkedAt:now,
        agents:list.map(id=>({id,skills:[{name:'doc.report',enabled:true,eligible:true}]})),skills:[]}});
    fleet.settings(node,{name:names[i],department:'内容部'});
    if(i)fleet.agentSettings(node,'editor',{roles:['brief'],limit:3,paused:false},master.id);
  }
  const app=await api('apps',{id,name,days:30,dailyLimit:200,maxActive:10,capabilities:[weekly,digest,archive]});
  const worker=(i,action,extra={})=>api('worker/'+action,{id:ids[i],instance:ids[i],...extra},workers[ids[i]]);
  const send=(capability,requestId,status)=>api('v1/jobs',{capability,requestId,prompt},app.token,status);
  const get=job=>api('v1/jobs/'+job.id,undefined,app.token);
  const finish=(i,job)=>worker(i,'finish',{jobId:job.id,lease:job.lease,ok:true,output,usage:{total:1280}});
  const catalog=()=>api('v1/capabilities',undefined,app.token);
  const profile=async()=>(await api('state')).apps.find(a=>a.id===id);
  const start=async(i,cap,requestId)=>{
    const entry=await send(cap.id,requestId);
    if(cap.approval)await api('apps/'+id+'/jobs/'+entry.id+'/approve',{});
    const {job}=await worker(i,'claim');
    assert.equal(job?.id,entry.id);
    return job;
  };
  const completed=await start(1,digest,'old-result');
  await finish(1,completed);
  const changing=await start(0,weekly,'old-running');
  const unchanged=await start(1,digest,'same-running');
  const pending=await send(weekly.id,'to-review'),queued=await send(archive.id,'to-archive');
  const kept=await send(digest.id,'keep-queued');
  assert.equal(pending.status,'pending');assert.equal(queued.status,'queued');
  const privateFields=[...Object.values(workers),admin,app.token,op,employee,viewer,changing.lease,unchanged.lease];
  const statuses=async()=>Promise.all([completed,changing,unchanged,pending,queued,kept].map(async job=>(await get(job)).status));
  const original=['succeeded','running','running','pending','queued','queued'];
  assert.deepEqual(await statuses(),original);
  const expire=()=>{now=app.expiresAt;};
  return {admin,base,op,viewer,employee,expire,api,worker,send,get,finish,catalog,profile,app,privateFields,
    completed,changing,unchanged,pending,queued,kept,statuses,original};
}

async function exercise(mobile){
  const {admin,base,op,viewer,employee,expire,api,worker,send,get,finish,catalog,profile,app,privateFields,
    completed,changing,unchanged,pending,queued,kept,statuses,original}=await fixture();
  const grants=(action,body,token,status)=>api(basePath+action,body,token,status);
  const url=base+'/api/'+basePath;
  const edit='[data-action=appEdit][data-id="'+id+'"]',history='[data-action=appGrantHistory][data-id="'+id+'"]';
  const limit='#editor [name=dailyLimit]',maximum='#editor [name=maxActive]';
  const first=await profile();
  assert.equal(first.revision,0);
  const changeLimit=async value=>{
    const {revision,maxActive,capabilities}=await profile();
    const body={revision,dailyLimit:value,maxActive,capabilities:capabilities.map(({availability,...c})=>c)};
    const {confirmation}=await grants('preview',body);
    return grants('apply',{...body,confirmation,confirmId:id,confirm:true,changeId:randomUUID()});
  };
  for(const token of [op,viewer,employee]){
    await grants('history',undefined,token,403);
    await grants('preview',{},token,403);
    await grants('apply',{},token,403);
  }

  const p=await browser.newPage({viewport:mobile?phone:desktop,isMobile:mobile,hasTouch:mobile,timezoneId:'Asia/Shanghai'});
  p.setDefaultTimeout(8500);
  const errors=[],writes=[],previews=[],reads=[];
  let fail='',delayed=null;
  const clean=s=>privateFields.every(secret=>!s.includes(secret));
  p.on('pageerror',e=>errors.push(e.name));
  p.on('dialog',d=>d.accept());
  await p.route('**/*',async route=>{
    const r=route.request();
    if(!r.url().startsWith(base+'/'))return route.abort();
    if(!r.url().startsWith(url)){
      if(r.method()==='GET'||r.url()===base+'/api/dispatch/preview')return route.continue();
      errors.push('Unexpected write outside grants');return route.abort();
    }
    if(!clean(r.url()+(r.postData()||'')))errors.push('Unexpected credential');
    const action=r.url().slice(url.length).split('?')[0];
    if(action==='apply')writes.push(r.postDataJSON());
    else if(action==='preview')previews.push(r.postDataJSON());
    else if(action==='history')reads.push(new URL(r.url()).searchParams);
    else errors.push('Unexpected grants endpoint');
    if(fail===action||fail==='before'&&action==='apply'){fail='';return route.abort();}
    if(fail==='after'&&action==='apply'){
      fail='';
      const reply=await route.fetch({maxRedirects:0});
      assert.ok(reply.ok());
      return route.abort();
    }
    if(delayed?.action===action){
      const hold=delayed;delayed=null;
      const reply=await route.fetch({maxRedirects:0});
      assert.ok(reply.ok());
      hold.started.resolve();await hold.release.promise;
      await route.fulfill({response:reply});hold.done.resolve();return;
    }
    return route.continue();
  });
  const wait=s=>p.locator(s).first().waitFor({state:'visible'});
  const hidden=s=>p.locator(s).first().waitFor({state:'hidden'});
  const click=s=>p.locator(s).first()[mobile?'tap':'click']();
  const count=s=>p.locator(s).count();
  const text=s=>p.locator(s).first().innerText();
  const ready=()=>p.waitForFunction(()=>!syncing&&!submitting);
  const login=async token=>{
    await p.fill('#login [name=token]',token);await click('#login [type=submit]');await wait('#shell');await ready();
  };
  const close=async()=>{
    await click('#editor .dialogHead button');await hidden('#editor');await ready();
  };
  const fit=async label=>{
    const issues=await p.evaluate(()=>[document.documentElement,...document.querySelectorAll(
      '#workspace,.appProfile,.appIdentity,.appProfile .tools,#editor[open],#editor[open] :is(form,fieldset,label,article,p,div,span,b,h2,h3,button,section,li,strong,small,pre)')]
      .filter(e=>e.clientWidth&&e.scrollWidth>e.clientWidth+2).map(e=>[e.id||e.className||e.tagName,e.scrollWidth,e.clientWidth]));
    assert.deepEqual(issues,[],label+' overflow');
    if(p.viewportSize().width<=560&&await p.isVisible('#editor')){
      const box=await p.locator('#editor').boundingBox();
      assert.ok(Math.abs(2*box.x+box.width-p.viewportSize().width)<3,label+' unbalanced margins '+box.x+'/'+box.width+'/'+p.viewportSize().width);
    }
  };
  const privacy=async()=>{
    const html=await p.content(),stored=await p.evaluate(()=>JSON.stringify([localStorage,sessionStorage]));
    assert.ok(!html.includes(app.token)&&!stored.includes(app.token));
    assert.equal(await count('#appSecret,#editor .secret'),0);
    if(await p.isVisible('#editor')){
      const shown=await text('#editor');
      assert.ok(clean(shown)&&!shown.includes(prompt)&&!shown.includes(output));
    }
  };
  const holdResponse=async(action,trigger,inspect)=>{
    const hold=delayed={action,started:Promise.withResolvers(),release:Promise.withResolvers(),done:Promise.withResolvers()};
    const bounded=async promise=>{
      let timer;
      const timeout=new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Expected deferred '+action)),8200);});
      try{return await Promise.race([promise,timeout]);}finally{clearTimeout(timer);}
    };
    try{await trigger();await bounded(hold.started.promise);await inspect();}
    finally{hold.release.resolve();}
    await bounded(hold.done.promise);await p.waitForTimeout(150);
  };
  const visibility=hidden=>p.evaluate(hidden=>{
    if(hidden)Object.defineProperty(document,'hidden',{configurable:true,value:true});
    else delete document.hidden;
    document.dispatchEvent(new Event('visibilitychange'));
  },hidden);
  const open=async()=>{await ready();await click(edit);await wait('#agForm');await wait('#grantEditor');await ready();};
  const entry=async key=>{
    const i=await p.locator('#grantEditor [name=capId]').evaluateAll((xs,id)=>xs.findIndex(x=>x.value===id),key);
    assert.notEqual(i,-1,'Missing '+key);
    return '#grantEditor > .grantEntry:nth-child('+(i+1)+')';
  };
  const field=(box,key)=>box+' [name='+key+']';
  const pick=(box,i)=>click(field(box,'node')+'[value="'+ids[i]+'"]');
  const checkRoute=async cap=>{
    const box=await entry(cap.id);
    for(const [name,value] of Object.entries({description:cap.description,routeType:cap.byRole?'role':'agent',
      routeTarget:cap.agent,tag:cap.tag,skill:cap.skill,timeoutSec:String(cap.timeoutSec)}))
      assert.equal(await p.inputValue(field(box,name)),value,name);
    for(const k of ['approval','desktop'])assert.equal(await p.isChecked(field(box,k)),cap[k]);
    const nodes=await p.locator(field(box,'node')+':checked').evaluateAll(xs=>xs.map(x=>x.value));
    assert.deepEqual(nodes.sort(),[...cap.nodes].sort());
  };
  const post=async(action,selector,status=200)=>{
    const [reply]=await Promise.all([p.waitForResponse(r=>r.url()===url+action),click(selector)]);
    assert.equal(reply.status(),status);
    return reply.json();
  };
  const review=async()=>{
    const n=writes.length;
    const report=await post('preview','#save');
    await wait('#agReview');await wait('#agImpact');await ready();
    assert.equal(report.id,id);
    assert.ok(report.confirmation);
    assert.equal(writes.length,n);
    for(const [phase,n] of Object.entries(report.impact))
      assert.equal(await text('#agImpact [data-impact='+phase+'] b'),String(n));
    assert.ok(!(await text('#editor')).includes(report.confirmation));
    assert.equal(await p.inputValue('#agId'),'');
    assert.equal(await p.isChecked('#agConsent'),false);
    assert.equal(await p.isDisabled('#save'),true);
    await privacy();await fit('confirmation');
    return report;
  };
  const consent=async()=>{
    const n=writes.length;
    await p.fill('#agId',id);assert.ok(await p.isDisabled('#save'));
    await p.fill('#agId',id+'-other');await click('#agConsent');assert.ok(await p.isDisabled('#save'));
    await p.fill('#agId',id);await wait('#save:enabled');assert.equal(writes.length,n);
  };
  const checkWrite=(report,n)=>{
    assert.equal(writes.length,n+1);
    const {changeId,confirmation,confirmId,confirm,...body}=writes.at(-1);
    assert.equal(confirm,true);assert.equal(confirmId,id);
    assert.ok(confirmation===report.confirmation);
    assert.match(changeId,/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i);
    assert.deepEqual(body,previews.at(-1));
    return changeId;
  };
  const revision=version=>p.waitForFunction(({id,version})=>pool.apps.find(a=>a.id===id)?.revision===version,{id,version});
  const record=version=>'.agRecord[data-revision="'+version+'"]';
  const draft=async value=>{await p.fill(limit,String(value));return review();};

  await p.goto(base+'/#apps/'+id);await login(admin);await wait(edit);await wait(history);await fit('profile');
  await open();
  for(const cap of [weekly,digest,archive])await checkRoute(cap);
  assert.equal(await p.inputValue(limit),'200');assert.equal(await p.inputValue(maximum),'10');
  await click('#save');await wait('#editError:not(:empty)');await ready();
  assert.equal(writes.length,0);await wait('#agForm');
  await p.fill(maximum,'5');
  const reduced=await draft(6);
  assert.equal(reduced.proposed.dailyLimit,reduced.limits.today);
  assert.deepEqual(reduced.impact,{pending:0,queued:0,running:0});
  await wait('#agBlocked');await hidden('#agSwitched');
  assert.match(await text('#agBlocked'),/今日已提交 6 .*仍有 5 项未完成/);
  await fit('reduced quota');await click('#agBack');await wait('#agForm');
  assert.equal(writes.length,0);
  await p.fill(limit,'400');await p.fill(maximum,'16');
  const a=await entry(weekly.id);
  await pick(a,0);await pick(a,1);await pick(a,2);
  await p.selectOption(field(a,'routeType'),'role');await p.fill(field(a,'routeTarget'),edited.agent);
  await p.fill(field(a,'tag'),edited.tag);await p.fill(field(a,'skill'),edited.skill);
  await p.fill(field(a,'timeoutSec'),String(edited.timeoutSec));await click(field(a,'approval'));
  await click(await entry(archive.id)+' [data-action=capRemove]');
  await checkRoute(edited);await checkRoute(digest);await fit('draft');
  await click(a+' [data-action=capPreflight]');await wait('#pfResult');await wait('#pfNodes .pfNode');
  const candidates=await p.locator('#pfNodes .pfNode').evaluateAll(nodes=>nodes.map(n=>n.dataset.node));
  assert.deepEqual(candidates.sort(),edited.nodes);
  await click('#pfClose');await hidden('#preflightDialog');await wait('#agForm');
  fail='preview';await click('#save');await wait('#editError:not(:empty)');await ready();
  assert.equal(writes.length,0);
  await checkRoute(edited);await checkRoute(digest);
  const proposed=await review();
  assert.deepEqual(proposed.impact,{pending:1,queued:1,running:1});
  await hidden('#agBlocked');
  assert.match(await text('#agSwitched'),/^weekly .*改为自动排队/);
  assert.deepEqual(proposed.proposed,{dailyLimit:400,maxActive:16});
  assert.deepEqual(proposed.limits,{dailyLimit:200,maxActive:10,today:6,active:5});
  assert.equal(proposed.changes.length,2);
  await wait('.agDiff[data-capability=weekly][data-kind=update]');
  await wait('.agDiff[data-capability=archive][data-kind=remove]');
  const diff=await text('.agDiff[data-capability=weekly]');
  for(const detail of ['writer','brief','doc.report','office','420',...ids])assert.ok(diff.includes(detail));
  assert.deepEqual(await statuses(),original);
  if(process.argv.includes('--screenshots')){
    await p.evaluate(()=>{document.activeElement?.blur();document.querySelector('#editor').scrollTop=0;});
    await p.mouse.move(1,1);await p.waitForTimeout(450);
    assert.ok(clean(await p.innerText('body')));
    await p.screenshot({path:join(import.meta.dirname,'../docs/images/app-grants'+(mobile?'-mobile':'')+'.png')});
  }
  if(mobile){
    for(const size of [small,{width:375,height:812},{width:390,height:844},{width:716,height:380},{width:820,height:940},small]){
      await p.setViewportSize(size);await fit(size.width+'px confirmation');
    }
  }
  await consent();await click('#agBack');await wait('#agForm');
  await checkRoute(edited);await checkRoute(digest);
  assert.equal(await p.inputValue(maximum),'16');
  assert.equal(await p.inputValue(limit),'400');
  await click('#editor [data-action=capAdd]');
  const last='#grantEditor > .grantEntry:last-child';
  await p.fill(field(last,'capId'),added.id);await p.fill(field(last,'description'),added.description);
  await pick(last,1);await p.fill(field(last,'routeTarget'),added.agent);
  await click(field(last,'desktop'));assert.ok(await p.isDisabled(field(last,'approval')));
  await checkRoute(added);await fit('add capability');
  const final=await review();
  await wait('.agDiff[data-capability=proof][data-kind=add]');
  assert.deepEqual(final.impact,proposed.impact);
  assert.equal(final.revision,0);
  assert.equal(writes.length,0);
  await consent();
  const outcome=await post('apply','#save');
  const changeId=checkWrite(final,0);
  assert.equal(outcome.changeId,changeId);assert.equal(outcome.revision,1);
  await hidden('#editor');await revision(1);await ready();await privacy();

  // A real application still using its original credential can look up completed jobs
  // and safely repeat the exact same submissions, including a removed capability.
  assert.deepEqual(await statuses(),['succeeded','running','running','cancelled','cancelled','queued']);
  const after=await profile();
  assert.equal(after.id,id);assert.equal(after.name,name);assert.equal(after.expiresAt,first.expiresAt);
  assert.deepEqual(after.stats,{...first.stats,active:3});
  const manifest=await catalog();
  assert.deepEqual(manifest.capabilities.map(c=>c.id).sort(),['digest','proof','weekly']);
  assert.deepEqual(manifest.limits,{dailyLimit:400,maxActive:16,today:6,active:3});
  assert.equal((await get(completed)).output,output);
  for(const j of [pending,queued]){
    const same=await send(j.capability,j.requestId,200);
    assert.equal(same.id,j.id);assert.equal(same.status,'cancelled');assert.equal(same.duplicate,true);
  }
  await send('archive','new-archive',403);
  assert.equal((await catalog()).limits.today,6);
  await finish(0,changing);await finish(1,unchanged);
  const {job}=await worker(1,'claim');assert.equal(job.id,kept.id);await finish(1,job);
  assert.deepEqual(await statuses(),['succeeded','succeeded','succeeded','cancelled','cancelled','succeeded']);
  const fresh=await send('weekly','new-weekly');
  assert.equal(fresh.status,'queued');assert.equal((await worker(0,'claim')).job,null);
  const {job:run}=await worker(2,'claim');
  assert.equal(run.id,fresh.id);assert.equal(run.agent,'editor');await finish(2,run);
  assert.equal((await send('proof','approval')).status,'pending');

  const receipt=async cid=>(await grants('history?changeId='+cid)).items;
  const [logged]=await receipt(changeId);
  assert.equal(logged.actor,'admin');assert.equal(logged.revision,1);
  assert.deepEqual(logged.impact,final.impact);
  assert.deepEqual(logged.changes,final.changes.map(({id,kind,fields})=>({id,kind,fields})));
  assert.ok(clean(JSON.stringify(logged)));
  fail='history';await click(history);await wait('#agRetry');await click('#agRetry');
  await wait(record(1));await ready();await fit('history');await privacy();
  await close();
  await open();
  for(const cap of [edited,digest,added])await checkRoute(cap);
  await close();

  if(!mobile){
    // A second administrator makes quota-only changes. Verify both pages and
    // ensure that the most recent change does not overwrite the original.
    for(let i=2;i<=21;i++)await changeLimit(400+i);
    await p.evaluate(()=>refresh());await revision(21);
    await click(history);await wait(record(21));
    assert.equal(await count('.agRecord'),20);await click('#agNext');await wait(record(1));
    assert.equal(await count('.agRecord'),1);await fit('second page');
    assert.equal(reads.at(-1).get('page'),'2');
    await click('#agPrev');await wait(record(21));await ready();
    assert.equal(await count('.agRecord'),20);await close();

    // The application expires while the confirmation screen is open.
    await open();const stale=await draft(430),n=writes.length;await consent();
    expire();await post('apply','#save',409);checkWrite(stale,n);
    await wait('#agConflict');await ready();await click('#agReload');await wait('#agUnavailable');
    await close();await p.evaluate(()=>refresh());await hidden(edit);await wait(history);
    assert.equal((await profile()).revision,21);
  }else{
    // The task counts in a quota preview can change even when the grant
    // revision has not changed. Require a fresh preview in that case too.
    await open();const staleUsage=await draft(440),previous=writes.length;
    const newEntry=await send('digest','other-client');await consent();
    await post('apply','#save',409);checkWrite(staleUsage,previous);
    await wait('#agConflict');await ready();await click('#agReload');await wait('#agForm');
    assert.equal((await profile()).revision,1);
    assert.equal((await get(newEntry)).status,'queued');
    assert.equal(await p.inputValue(limit),'400');
    const stale=await draft(450);
    await changeLimit(460);
    const v=writes.length;
    await consent();await post('apply','#save',409);checkWrite(stale,v);
    await wait('#agConflict');await ready();await fit('conflict');await privacy();
    await click('#agReload');await wait('#agForm');await ready();
    assert.equal(await p.inputValue(limit),'460');
    assert.equal((await profile()).revision,2);
    await close();

    // Simulate a write never reaching the controller, then one that committed
    // but whose answer never arrived. Checking either receipt must be read-only.
    const checkReceipt=async(cid,n,committed)=>{
      await wait('#agConflict');await ready();await fit('uncertain response');
      await click('#agCheck');await wait('#agResult');await ready();await fit('receipt');await privacy();
      assert.equal(reads.at(-1).get('changeId'),cid);
      assert.equal(writes.length,n+1);assert.equal((await receipt(cid)).length,committed?1:0);
      if(committed)assert.ok((await text('#agResult')).includes(cid));
      else await wait('#agCheck');
      await close();await p.evaluate(()=>refresh());await ready();
    };
    for(const [mode,value,version] of [['before',470,2],['after',480,3]]){
      await open();const preview=await draft(value),n=writes.length;
      await consent();fail=mode;await click('#save');await wait('#agConflict');
      await checkReceipt(checkWrite(preview,n),n,mode==='after');
      await revision(version);
      assert.equal((await profile()).dailyLimit,mode==='after'?480:460);
    }

    await open();await draft(485);await consent();const before=writes.length;
    await visibility(true);await wait('#agCleared');
    assert.equal(await count('#agReview,#agId,#agForm'),0);
    await visibility(false);await wait('#agReload');await ready();await close();
    assert.equal(writes.length,before);

    await open();const proposed=await draft(490);await consent();
    await holdResponse('apply',()=>click('#save'),async()=>{
      await visibility(true);await wait('#agCleared');await visibility(false);await wait('#agConflict');
    });
    await checkReceipt(checkWrite(proposed,before),before,true);
    await revision(4);assert.equal((await profile()).dailyLimit,490);
    assert.equal(new Set(writes.map(w=>w.changeId)).size,writes.length);
  }

  // A delayed admin response must never populate another user's screen.
  await holdResponse('history',()=>click(history),async()=>{
    await p.evaluate(()=>signOut());await login(op);
  });
  const noGrantAccess=async()=>{
    await ready();
    assert.equal(await p.isVisible('#editor'),false);
    assert.equal(await count('#agForm,#agReview,#agHistory,#agResult,.agRecord,'+edit+','+history),0);
    assert.ok(!(await p.innerText('body')).includes(name));
  };
  await noGrantAccess();
  for(const token of [employee,viewer]){
    await p.evaluate(()=>signOut());await login(token);await noGrantAccess();
  }
  assert.deepEqual(errors,[]);
  await p.close();
}

try{
  browser=await launchPhone(tmp);
  await exercise(false);
  await exercise(true);
  console.log('应用修改授权通过。电脑、触屏、320px，变更影响与审批、历史幂等、旧令牌续用、断网核对、冲突与切换账号。');
}finally{
  await browser?.close();
  for(const s of servers){s.closeAllConnections();await new Promise(resolve=>s.close(resolve));}
  rmSync(tmp,{recursive:true,force:true});
}
