import {navTarget} from './nav-target.mjs';
// Real loopback controller, in-memory data and a fixed clock. No system commands,
// real Workers or remote services. Only synthetic device IDs receive test writes.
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
const tmp=mkdtempSync(join(root,'maintenance-'));
process.env.TMPDIR=tmp;
const key=()=>randomBytes(32).toString('base64url');
const ids=['mini-01','mini-02','mini-03','mini-04','maintenance'],selected=ids.slice(0,3);
const names=['上海内容中心','北京研究室','深圳运营中心','杭州创意中心','广州工作室'];
const agents=[['writer','editor'],['research','studio'],['editor'],['writer'],['research']];
const phone={width:414,height:909},desktop={width:1360,height:994},small={width:320,height:658};
const preview='nodes/maintenance/preview',pause='nodes/maintenance/confirm-pause';
const prompt='合成任务正文仅在详情展示',output='合成回执原文',planName='仅限内部的合成模拟计划';
let browser;
const servers=[];
async function fixture(){
  const admin=key(),workers=Object.fromEntries(ids.map(id=>[id,key()]));
  let now=Date.parse('2027-04-16T02:36:00Z');
  const {server,pool,fleet,schedules}=createPoolServer({admin,workers,file:':memory:',clock:()=>now,accountingEnv:{},recoveryEnv:{}});
  servers.push(server);
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  const op=pool.access.issue({id:'shift',role:'operator'},master).token;
  const viewer=pool.access.issue({id:'observer',role:'viewer'},master).token;
  const employee=pool.access.issue({id:'editor',role:'employee',agents:['writer'],department:'市场部'},master).token;
  const api=async(path,body,token=admin,status)=>{
    const res=await fetch(base+'/api/'+path,{method:body?'POST':'GET',redirect:'error',
      headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:body?JSON.stringify(body):undefined});
    const result=await res.json();
    assert.ok(status?res.status===status:res.ok,path+' HTTP '+res.status+' '+(result.error||''));
    return result;
  };
  const advance=(ms=1000)=>{now+=ms;};
  const worker=(i,path,body)=>api('worker/'+path,{id:ids[i],instance:'proc-'+ids[i],...body},workers[ids[i]]);
  const beat=(i,jobs=[],pending=0)=>worker(i,'heartbeat',{
    agents:agents[i],tags:['office'],slots:i===4?1:4,cpu:15,memory:32,mock:false,
    running:jobs.map(({id,lease})=>({id,lease})),
    delivery:pending===null?undefined:{pending,expired:0,fault:false,blocked:pending>0,oldestAt:pending?now-5000:null},
    machine:{fingerprint:String(i+1).repeat(64),ready:true,managed:true,gateway:true,checkedAt:now,
      hostname:'internal-host-'+i,agents:agents[i].map(id=>({id,skills:[]})),skills:[]}
  });
  const enqueue=(agent,extra={})=>pool.access.job(master,{agent,prompt,...extra}).id;
  const occupy=async i=>{
    const target=enqueue(agents[i][0],{pin:ids[i]});
    const {job}=await worker(i,'claim');
    assert.equal(job.id,target);
    return job;
  };
  for(const [i,id] of ids.entries()){
    await beat(i);
    fleet.settings(id,{name:names[i],department:'市场部'});
    if(agents[i].includes('writer'))fleet.agentSettings(id,'writer',{roles:['brief'],limit:2,paused:false},master.id);
  }
  // "maintenance" remains a valid Worker ID on the original intake endpoint.
  await api('nodes/maintenance/pause',{});
  assert.ok(pool.nodes().find(n=>n.id==='maintenance').paused);
  await api('nodes/maintenance/resume',{});
  const active=await occupy(0),busy=await occupy(4);
  await api('nodes/'+ids[2]+'/pause',{});
  advance();
  await beat(0,[active]);await beat(2,[],2);await beat(4,[busy]);
  const pinned=enqueue('editor',{pin:ids[0]}),covered=enqueue('brief',{byRole:true,tag:'office'});
  const waiting=enqueue('research'),uncovered=enqueue('studio');
  const app=await api('apps',{id:'external',name:'模拟办公应用',capabilities:[
    {id:'weekly',description:'撰写办公摘要',nodes:[ids[0],ids[3]],agent:'writer',approval:true}
  ]});
  const pending=await api('v1/jobs',{capability:'weekly',prompt,requestId:'fixture'},app.token);
  assert.equal(pending.status,'pending');
  const spec={name:planName,agent:'research',prompt,zone:'Asia/Shanghai',time:'18:00',days:[1,2,3,4,5],limit:7};
  const plan=schedules.create(master,{...spec,expectedNextAt:schedules.preview(master,spec).slots[0],confirm:true},randomUUID());
  const mine={...spec,time:'17:00',agent:'writer'},operator=pool.access.identity('shift');
  const own=schedules.create(operator,{...mine,expectedNextAt:schedules.preview(operator,mine).slots[0],confirm:true},randomUUID());
  const impacts=[[pinned,'queued','pinned'],[covered,'queued','covered'],[waiting,'queued','busy'],
    [uncovered,'queued','uncovered'],[pending.id,'pending','covered'],[own.id,'schedule','covered']];
  const privateData=[prompt,output,planName,'internal-host-','proc-mini-',active.lease,busy.lease,app.token,
    admin,op,viewer,employee,...Object.values(workers)];
  return {admin,op,viewer,employee,base,api,pool,advance,beat,worker,active,enqueue,privateData,impacts,plan};
}

async function exercise(mobile){
  const {admin,op,viewer,employee,base,api,pool,advance,beat,worker,active,enqueue,privateData,impacts,plan}=await fixture();
  const viewport=mobile?phone:desktop;
  const p=await browser.newPage({viewport,hasTouch:mobile,isMobile:mobile,timezoneId:'Asia/Shanghai'});
  p.setDefaultTimeout(9000);
  const errors=[],previews=[],writes=[],legacy=[],prompts=[];
  const paused=()=>pool.nodes().filter(n=>n.paused).map(n=>n.id);
  const safe=value=>privateData.every(s=>!value.includes(s));
  const batch='[data-action=maintenance][data-id=""]';
  const single=i=>'[data-action=maintenance][data-id="'+ids[i]+'"]';
  const row=i=>'[data-action=node][data-id="'+ids[i]+'"]';
  const pick=i=>'[data-select-node="'+ids[i]+'"]';
  const phase=(i,name)=>'.mtNode[data-node="'+ids[i]+'"][data-phase='+name+']';
  const tracking=drained=>'#mtTracking[data-drained='+drained+']';
  let fail='',revoke=false,delayed=null;
  p.on('pageerror',e=>errors.push(e.message));
  p.on('dialog',d=>{prompts.push(d.message());return d.accept();});
  await p.route('**/*',async route=>{
    const r=route.request();
    if(!r.url().startsWith(base+'/'))return route.abort();
    if(r.method()==='GET')return route.continue();
    const path=r.url().slice((base+'/api/').length),body=r.postDataJSON();
    if(path===preview){
      previews.push(body);
      if(fail==='preview'){fail='';return route.abort();}
      if(delayed){
        const h=delayed;delayed=null;
        const response=await route.fetch({maxRedirects:0});
        h.loaded.resolve();
        await h.release.promise;
        await route.fulfill({response});
        h.sent.resolve();
        return;
      }
    }else if(path===pause){
      writes.push(body);
      if(revoke){
        revoke=false;
        // Simulate an account retired by the primary administrator between
        // tapping Pause and the controller authenticating this request.
        const {version,confirmation}=await api('users/shift/lifecycle');
        await api('users/shift/revoke',{version,confirmation,confirmId:'shift'});
      }
      if(fail==='before'||fail==='after'){
        const committed=fail==='after';
        fail='';
        if(committed){
          const response=await route.fetch({maxRedirects:0});
          assert.equal(response.status(),200);
        }
        return route.abort();
      }
    }else if(path==='nodes/intake'||/^nodes\/mini-0[1-5]\/(pause|resume)$/.test(path)){
      legacy.push({path,body});
    }else{
      errors.push('Unexpected browser write');
      return route.abort();
    }
    return route.continue();
  });
  const wait=s=>p.locator(s).first().waitFor({state:'visible'});
  const hidden=s=>p.locator(s).first().waitFor({state:'hidden'});
  const click=s=>p.locator(s).first()[mobile?'tap':'click']();
  const count=s=>p.locator(s).count();
  const text=s=>p.locator(s).first().innerText();
  const ready=()=>p.waitForFunction(()=>!syncing&&!submitting);
  const visibility=hidden=>p.evaluate(hidden=>{
    if(hidden)Object.defineProperty(document,'hidden',{configurable:true,value:true});
    else delete document.hidden;
    document.dispatchEvent(new Event('visibilitychange'));
  },hidden);
  const holdPreview=async(trigger,check)=>{
    const hold=delayed={loaded:Promise.withResolvers(),release:Promise.withResolvers(),sent:Promise.withResolvers()};
    const bounded=async promise=>{
      let timer;
      const timeout=new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Expected delayed preview')),8500);});
      try{return await Promise.race([promise,timeout]);}finally{clearTimeout(timer);}
    };
    try{
      await trigger();await bounded(hold.loaded.promise);await check();
    }finally{hold.release.resolve();}
    await bounded(hold.sent.promise);
  };
  const login=async token=>{
    await p.fill('#login [name=token]',token);
    await click('#login [type=submit]');await wait('#shell');await ready();
  };
  const fit=async label=>{
    const bad=await p.evaluate(()=>[document.documentElement,...document.querySelectorAll(
      '#workspace,.toolbar,.rack,.machine,.rdDeviceLink,#maintenanceDialog[open],#maintenanceDialog[open] :is(div,article,section,h2,h3,p,li,span,b,strong,button,label,summary,small)')]
      .filter(e=>e.clientWidth&&e.scrollWidth>e.clientWidth+2).map(e=>[e.id||e.className||e.tagName,e.scrollWidth,e.clientWidth]));
    assert.deepEqual(bad,[],label+' overflow');
  };
  const select=async()=>{
    for(const i of [0,1,2])if(!await p.isChecked(pick(i)))await click(pick(i));
    await wait(batch);assert.equal(await count('.pick[data-select-node]:checked'),3);await fit('batch actions');
  };
  const response=path=>p.waitForResponse(r=>r.url()===base+'/api/'+path);
  const close=async(button='#mtClose')=>{await click(button);await hidden('#maintenanceDialog');await ready();};
  const verify=async(reply,targets)=>{
    assert.equal(reply.status(),200);
    const data=await reply.json();
    assert.ok(safe(JSON.stringify(data)),'Unexpected private data in report');
    assert.deepEqual(reply.request().postDataJSON(),{ids:targets});
    assert.deepEqual(data.ids,targets);
    await wait('#mtReport');await wait('#mtSummary');await wait('#mtNodes');
    for(const n of data.nodes)await wait(phase(ids.indexOf(n.id),n.phase));
    assert.equal(await count('.mtNode'),targets.length);
    const body=await text('#maintenanceDialog');
    assert.ok(safe(body));
    if(data.confirmation)assert.ok(!body.includes(data.confirmation));
    await fit('maintenance report');
    return data;
  };
  const read=async(button,targets=selected)=>{
    const [reply]=await Promise.all([response(preview),click(button)]);
    return verify(reply,targets);
  };
  const consent=async()=>{
    const n=writes.length;
    await wait('#mtConsent');
    assert.equal(await p.isChecked('#mtConsent'),false);
    assert.equal(await p.isDisabled('#mtPause'),true);
    await click('#mtConsent');await wait('#mtPause:enabled');
    assert.equal(writes.length,n);
  };
  const checkWrite=(data,n)=>{
    assert.equal(writes.length,n+1);
    const payload=writes.at(-1);
    assert.deepEqual(Object.keys(payload).sort(),['confirm','confirmation','ids']);
    assert.equal(payload.confirm,true);
    assert.deepEqual(payload.ids,data.ids);
    assert.ok(data.confirmation && payload.confirmation===data.confirmation);
  };
  const commit=async(data,status=200)=>{
    const n=writes.length;
    await consent();
    const [reply]=await Promise.all([response(pause),click('#mtPause')]);
    assert.equal(reply.status(),status);
    checkWrite(data,n);
    if(reply.ok())return reply.json();
  };
  const failed=async()=>{
    await wait('#mtError');await wait('#mtRetry');await hidden('#mtReport');
    assert.equal(await p.isVisible('#mtPause:enabled'),false);
    assert.equal(await p.isVisible(tracking(true)),false);
    await fit('recheck');
  };
  const legacyCall=async(selector,path,body)=>{
    const n=legacy.length;
    const [reply]=await Promise.all([response(path),click(selector)]);
    assert.equal(reply.status(),200);await reply.finished();await ready();
    assert.equal(legacy.length,n+1);
    assert.deepEqual(legacy.at(-1),{path,body});
  };

  for(const token of [employee,viewer]){
    await api(preview,{ids:selected},token,403);
    await api(pause,{ids:selected,confirmation:'fixture',confirm:true},token,403);
  }
  await p.goto(base+'/#nodes');await login(mobile?op:admin);await wait(pick(0));
  await select();
  const snapshot=await read(batch);
  assert.equal(snapshot.summary.total,3);
  assert.equal(snapshot.summary.paused,1);
  assert.equal(snapshot.summary.running,1);
  assert.equal(snapshot.summary.pending,2);
  assert.deepEqual(snapshot.impact.summary,{queued:4,pending:1,schedules:2,pinned:1,covered:3,busy:2,uncovered:1});
  if(mobile){
    assert.equal(snapshot.impact.restricted,1);
    assert.match(await text('#mtRestricted'),/1 项其他用户/);
    assert.equal(snapshot.impact.items.length,6);
    assert.ok(!JSON.stringify(snapshot).includes(plan.id));
    assert.ok(!JSON.stringify(snapshot).includes(String(plan.nextAt)));
    assert.ok(!(await p.innerHTML('#mtReport')).includes(plan.id));
    assert.ok(!(await text('#mtImpact')).includes('18:00'));
  }else{
    assert.equal(snapshot.impact.items.length,7);
    assert.equal(snapshot.impact.restricted,0);
    assert.equal(await count('#mtRestricted'),0);
    impacts.push([plan.id,'schedule','busy']);
  }
  assert.deepEqual(paused(),[ids[2]]);
  assert.equal(prompts.length,0);
  assert.equal(writes.length,0);
  assert.equal(legacy.length,0);
  if(process.argv.includes('--screenshots')){
    await p.evaluate(()=>document.activeElement?.blur());
    await p.mouse.move(1,1);await p.waitForTimeout(430);
    assert.ok(safe(await text('#maintenanceDialog')));
    await p.screenshot({path:join(import.meta.dirname,'../docs/images/maintenance'+(mobile?'-mobile':'')+'.png')});
  }
  if(mobile){
    for(const size of [small,{width:375,height:812},{width:390,height:844},{width:716,height:380},{width:820,height:935},small]){
      await p.setViewportSize(size);await fit(size.width+'px');
    }
  }
  await click('#mtJump');await wait('#mtImpact');
  assert.ok(await p.evaluate(()=>document.activeElement.id==='mtImpact'));
  for(const [id,kind,status] of impacts){
    await wait('#mtImpact [data-job="'+id+'"][data-kind='+kind+'][data-status='+status+']');
  }
  await close('#mtBack');
  assert.equal(await count('.pick:checked'),3);
  await p.fill('#search',ids[1]);
  assert.match(await text('#batchSize'),/已选 3 台.*隐藏的 2 台/);
  const operation=await api('commands',{nodes:[ids[1]],kind:'probe'});
  const blocked=await read(batch);
  assert.equal(blocked.confirmation,null);
  await wait(phase(1,'review'));await hidden('#mtPause');await hidden('#mtConsent');
  await api('commands/'+operation.ids[0]+'/cancel',{});
  const current=await read('#mtRefresh');
  assert.ok(current.confirmation);
  assert.match(await text('#mtReport'),/隐藏的 2 台/);
  await consent();
  await visibility(true);await visibility(false);
  assert.equal(await p.isDisabled('#mtPause'),true);
  assert.equal(await p.isChecked('#mtConsent'),false);
  assert.equal(writes.length,0);
  console.log('PASS '+(mobile?'phone':'desktop')+' read-only selection, hidden targets, running jobs, routing alternatives, pending requests and schedules');

  // A newly queued job changes the impact fingerprint. A stale consent may
  // neither pause part of the group nor silently carry over to the new report.
  enqueue('studio');
  await commit(current,409);await failed();
  assert.deepEqual(paused(),[ids[2]]);
  const next=await read('#mtRetry');
  assert.equal(next.impact.summary.queued,5);
  assert.ok(current.confirmation!==next.confirmation);
  const [change,latest]=await Promise.all([commit(next),response(preview)]);
  assert.deepEqual(change,{changed:2,unchanged:1});
  const trackingReport=await verify(latest,selected);
  assert.deepEqual(paused(),selected);
  assert.equal(trackingReport.confirmation,null);
  await wait(tracking(false));
  await wait(phase(0,'running'));await wait(phase(1,'waiting'));await wait(phase(2,'delivery'));
  assert.match(await text('#mtStatus'),/2 台已暂停/);
  assert.equal(trackingReport.nodes[1].workerRunning,null);
  assert.equal(pool.get(active.id).status,'running');
  assert.equal((await worker(1,'claim',{})).job,null);
  assert.equal(legacy.length,0);
  const countAfter=writes.length;
  // An active lease is independently visible to the controller and Worker.
  advance();await beat(0,[active]);await beat(1);
  const progress=mobile?await verify(await response(preview),selected):await read('#mtRefresh');
  assert.equal(progress.summary.drained,1);assert.equal(progress.nodes[0].workerRunning,1);
  await wait(phase(1,'drained'));await wait(tracking(false));

  // No longer running does not imply success. Keep the unknown outcome
  // separate from an old Worker that did not report its local delivery queue.
  await worker(0,'finish',{jobId:active.id,lease:active.lease,uncertain:true,output});
  advance();await beat(0);await beat(2,[],null);
  const inspect=await read('#mtRefresh');
  assert.equal(inspect.summary.review,1);
  assert.equal(inspect.nodes[2].pending,null);
  await wait(phase(0,'review'));await wait(phase(2,'unknown'));await wait(tracking(false));
  assert.match(await text('#mtReport'),/回传状态未知/);
  assert.equal(pool.get(active.id).status,'review');
  await api('jobs/'+active.id+'/resolve',{note:'合成记录已人工核对',expectedAttempt:1});
  advance(21_000);await beat(0);await beat(2);
  const stale=await read('#mtRefresh');
  assert.equal(stale.summary.drained,2);
  await wait(phase(1,'offline'));await wait(tracking(false));
  // A stale Worker lease is returned as invalid by heartbeat. Until that
  // Worker reports idle, the device must remain outside the drained count.
  advance();await beat(1,[{id:'stale-id',lease:'stale-lease'}]);
  const residual=await read('#mtRefresh');await wait(phase(1,'running'));await wait(tracking(false));
  assert.equal(residual.nodes[1].active,0);assert.equal(residual.nodes[1].workerRunning,1);
  advance();await beat(1);
  const complete=await read('#mtRefresh');await wait(tracking(true));
  assert.equal(complete.summary.drained,3);
  assert.equal(complete.nodes.every(n=>n.paused&&n.phase==='drained'),true);
  assert.equal(writes.length,countAfter);
  // No further maintenance polling is needed once drained. Later state reads
  // may invalidate that conclusion, but must never re-establish it themselves.
  const sync=()=>p.evaluate(()=>refresh(false));
  const stateUrl=base+'/api/state';
  const beforeSync=previews.length;
  advance(1);await sync();await wait(tracking(true));
  await api('nodes/'+ids[1]+'/resume',{});
  advance(1);await sync();await failed();
  assert.match(await text('#mtError'),/设备状态已变化/);
  await api('nodes/'+ids[1]+'/pause',{});
  advance(1);await beat(1);await sync();await failed();
  assert.equal(previews.length,beforeSync);
  await read('#mtRetry');await wait(tracking(true));
  // A failed request started before the latest all-clear cannot invalidate it.
  await ready();
  const started=Promise.withResolvers(),release=Promise.withResolvers();
  await p.route(stateUrl,async route=>{
    started.resolve();await release.promise;await route.abort();
  });
  const oldPoll=sync();
  try{
    await started.promise;
    await read('#mtRefresh');await wait(tracking(true));
  }finally{release.resolve();}
  await oldPoll;await wait(tracking(true));
  await sync();await failed();
  await p.unroute(stateUrl);
  assert.match(await text('#mtError'),/控制端连接异常/);
  await sync();await failed();
  await read('#mtRetry');await wait(tracking(true));
  assert.equal(writes.length,countAfter);
  console.log('PASS later state changes and connection failures invalidate all-clear, old poll ignored, explicit recheck only');
  // A disconnected reader must clear a previously positive report.
  fail='preview';await click('#mtRefresh');await failed();
  const disconnect=()=>p.evaluate(()=>window.dispatchEvent(new Event('offline')));
  await read('#mtRetry');await wait(tracking(true));
  await disconnect();await failed();
  if(mobile){
    // Discard even a successful read that was already on its way when the
    // browser reported a disconnect. It cannot restore an all-clear offline.
    await read('#mtRetry');await wait(tracking(true));
    await holdPreview(()=>click('#mtRefresh'),disconnect);
    await p.waitForTimeout(120);await failed();
  }
  assert.equal(writes.length,countAfter);
  await api('nodes/'+ids[1]+'/resume',{});
  await read('#mtRetry');await wait(phase(1,'needsPause'));await hidden('#mtTracking');
  assert.equal(writes.length,countAfter);
  await close();await p.fill('#search','');
  await select();
  console.log('PASS stale consent rejected, fresh Worker evidence, running/uncertain results, delivery, offline detection and invalidated all-clear');

  // Verify the original batch controls and the existing device page controls
  // continue to use their own endpoints, with the same confirmation behavior.
  await legacyCall('[data-action=batchResume]','nodes/intake',{ids:selected,paused:false});
  assert.deepEqual(paused(),[]);
  await select();
  await legacyCall('[data-action=batchPause]','nodes/intake',{ids:selected,paused:true});
  assert.deepEqual(paused(),selected);
  assert.equal(prompts.length,2);
  for(const prompt of prompts)assert.ok(selected.every(id=>prompt.includes(id)));
  await click(row(1));await wait(single(1));await fit('device detail');
  const old=(verb)=>'[data-action='+verb+'][data-id="'+ids[1]+'"]';
  await legacyCall(old('resume'),'nodes/'+ids[1]+'/resume',{});
  await wait(old('pause'));
  await legacyCall(old('pause'),'nodes/'+ids[1]+'/pause',{});
  await wait(old('resume'));
  await legacyCall(old('resume'),'nodes/'+ids[1]+'/resume',{});
  assert.deepEqual(paused(),[ids[0],ids[2]]);
  const individual=[ids[1]];
  const device=await read(single(1),individual);
  assert.equal(device.summary.total,1);
  const lost=async(data,point)=>{
    const n=writes.length;
    await consent();fail=point;await click('#mtPause');await failed();checkWrite(data,n);
    assert.match(await text('#mtError'),/暂停结果待核实/);
    const subsequent=await read('#mtRetry',individual);
    assert.equal(writes.length,n+1);
    return subsequent;
  };
  const retry=await lost(device,'before');
  assert.deepEqual(paused(),[ids[0],ids[2]]);
  assert.equal(retry.summary.paused,0);
  const known=await lost(retry,'after');
  assert.deepEqual(paused(),selected);
  assert.equal(known.summary.drained,0);await wait(phase(1,'waiting'));
  advance();await beat(1);await read('#mtRefresh',individual);await wait(tracking(true));
  if(mobile){
    // A second manager reopens intake while the phone is asleep. A positive
    // conclusion from the old session must disappear before the reply arrives.
    await visibility(true);
    await api('nodes/'+ids[1]+'/resume',{});
    await holdPreview(()=>visibility(false),async()=>assert.equal(await p.isVisible(tracking(true)),false));
    await wait(phase(1,'needsPause'));await hidden('#mtTracking');
    assert.equal(await p.isChecked('#mtConsent'),false);
  }
  await close();await wait(single(1));
  assert.equal(writes.length,countAfter+2);
  assert.equal(prompts.length,2);
  console.log('PASS legacy pause/resume, single device and interrupted requests before/after commit without re-submission');

  if(mobile){
    const operatorPreview=await read(single(1),individual);
    revoke=true;
    await commit(operatorPreview,401);
    await wait('#login');await hidden('#maintenanceDialog');
    assert.deepEqual(paused(),[ids[0],ids[2]]);
    assert.equal(await count('#mtTracking,#mtReport'),0);
    await login(admin);await wait(single(1));
    await holdPreview(()=>click(single(1)),async()=>{await p.evaluate(()=>signOut());await login(viewer);});
    await p.waitForTimeout(150);
    assert.equal(await count('#maintenanceDialog,#mtReport,[data-action=maintenance]'),0);
    await click(await navTarget(p,'nav a[href="#nodes"]'));await wait('.rack');
    assert.equal(await count('[data-action=maintenance]'),0);
    await click('#logout');await login(employee);
    assert.equal(await count('#maintenanceDialog,#mtReport,[data-action=maintenance]'),0);
    assert.deepEqual(paused(),[ids[0],ids[2]]);
    assert.equal(writes.length,countAfter+3);
    console.log('PASS operator offboarding before pause, delayed report after logout, viewer and employee access');
  }
  for(const payload of previews)assert.deepEqual(Object.keys(payload),['ids']);
  assert.deepEqual(errors,[]);
  await p.close();
}

try{
  browser=await launchPhone(tmp);
  await exercise(false);
  await exercise(true);
}finally{
  await browser?.close();
  for(const s of servers){
    s.closeAllConnections();
    await new Promise(resolve=>s.close(resolve));
  }
  rmSync(tmp,{recursive:true,force:true});
}
