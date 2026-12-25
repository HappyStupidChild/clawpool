// End-to-end operations checks, using real controller routes, isolated synthetic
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
const tmp=mkdtempSync(join(root,'operations-'));
process.env.TMPDIR=tmp;
const key=()=>randomBytes(32).toString('base64url');
const desktop={width:1440,height:1090},phone={width:414,height:896},small={width:320,height:658};
const start='commands',history=start+'/history',receipt=start+'/receipt';
const path=id=>start+'/'+id;
const row=id=>'.opRow[data-id="'+id+'"]';
const action=(id,verb)=>row(id)+' [data-action='+verb+']';
const nodes=Array.from({length:7},(_,i)=>'mini-0'+(i+1));
const names=['上海内容中心','杭州创意中心','苏州研究组','武汉数据中心','重庆零售组','深圳测试组','成都研发中心'];
const servers=[];
let browser;

async function fixture(){
  let now=Date.parse('2027-04-16T01:50:00Z');
  const admin=key(),workers=Object.fromEntries(nodes.map(id=>[id,key()]));
  const {server,pool,fleet}=createPoolServer({admin,workers,file:':memory:',clock:()=>now,recoveryEnv:{},accountingEnv:{}});
  servers.push(server);
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  const issue=(id,role,extra={})=>pool.access.issue({id,role,...extra},master).token;
  const operator=issue('operations','operator'),peer=issue('manager','admin'),viewer=issue('observer','viewer');
  const employee=issue('desk-a','employee',{agents:['writer'],department:'市场部'});
  const secrets=[admin,operator,peer,viewer,employee,...Object.values(workers),'private-host-'];
  const clean=s=>secrets.every(secret=>!s.includes(secret));
  const api=async(path,body,token=admin,status)=>{
    const headers={authorization:'Bearer '+token,'content-type':'application/json'};
    if(path===start&&body.requestId)headers['idempotency-key']=body.requestId;
    const r=await fetch(base+'/api/'+path,{method:body?'POST':'GET',redirect:'error',headers,
      body:body?JSON.stringify(body):undefined});
    const result=await r.json();
    assert.ok(status?r.status===status:r.ok,path+' HTTP '+r.status+' '+(result.error||''));
    return result;
  };
  const advance=(seconds=1)=>{now+=seconds*1000;fleet.expire();};
  let cpu=15;
  const beat=(i,receipt)=>{
    const id=nodes[i],agents=['main','writer'];
    return fleet.heartbeat({id,instance:id,mock:false,agents,tags:['office'],slots:4,running:[],cpu,memory:33,
      machine:{fingerprint:String(i+1).repeat(64),hostname:'private-host-'+i,ready:true,gateway:true,managed:true,
        checkedAt:now,skills:[],agents:agents.map(id=>({id}))},receipt});
  };
  const staff={id:'operations',role:'operator'};
  const send=(indices,kind,user=master,args={})=>fleet.submit({nodes:indices.map(i=>nodes[i]),kind,args},user);
  const take=(i,id)=>assert.equal(beat(i).command?.id,id);
  const finish=(i,id,ok,message)=>assert.equal(beat(i,{id,ok,message}).ack,id);
  const stats=()=>pool.sql('SELECT count(*) n FROM operations').get().n;
  for(const [i,id] of nodes.entries()){
    beat(i);fleet.settings(id,{name:names[i],department:'运营中心'});
  }
  const [review]=send([0],'model.set',staff,{agent:'writer',model:'gateway/writer-pro'}).ids;
  advance(70);fleet.decide(review,'approve',master);
  advance(5);take(0,review);advance(901);
  nodes.forEach((_,i)=>beat(i));
  const batch=send([1,2],'backup',staff);
  const [pending,queued]=batch.ids;
  advance(2);fleet.decide(queued,'approve',master);
  const [running]=send([3],'gateway.start').ids;
  advance();take(3,running);
  const [done]=send([4],'probe').ids;
  take(4,done);advance();finish(4,done,true,'已刷新智能体和可用技能');
  const initial=[review,pending,queued,running,done];
  const legacy='legacy-ticket';
  function bulk(){
    advance();
    const [failed]=send([5],'backup').ids;
    take(5,failed);finish(5,failed,false,'配置文件暂时不可用');
    advance();
    const [rejected]=send([6],'agent.add',staff,{agent:'checker'}).ids;
    fleet.decide(rejected,'reject',master);
    advance();
    const [cancelled]=send([6],'backup',staff).ids;
    fleet.decide(cancelled,'cancel',staff);
    // A pre-upgrade operation has no batch identifier. The current snapshot excludes it.
    pool.sql('INSERT INTO operations(id,node,kind,args,status,actor,createdAt,updatedAt,message) VALUES(?,?,?,?,?,?,?,?,?)')
      .run(legacy,nodes[6],'probe','{}','done','legacy',now-86400000,now-86400000,'旧版批注 %_样本');
    advance();
    const entries=[];
    for(let i=0;i<503;i++){
      const [id]=send([5],'probe').ids;
      fleet.decide(id,'cancel',master);
      entries.unshift(id); // Equal timestamps must still yield stable, disjoint pages.
    }
    return [review,pending,queued,running,...entries,cancelled,rejected,failed,done,legacy];
  }
  return {base,admin,operator,peer,viewer,employee,clean,api,advance,stats,bulk,initial,batch,legacy,
    changeReading:()=>{cpu++;beat(1);},review,pending,queued,running,
    completeRunning:()=>{advance();finish(3,running,true,'隔离执行机已完成');}};
}

async function exercise(mobile){
  const {base,admin,operator,peer,viewer,employee,clean,api,advance,stats,bulk,initial,batch,legacy,
    changeReading,review,pending,queued,running,completeRunning}=await fixture();
  const url=part=>base+'/api/'+part;
  const targets=[nodes[4],nodes[6]];
  const valid={nodes:targets,kind:'backup',args:{}};
  for(const token of [viewer,employee]){
    await api(history,{},token,403);await api(path(review),undefined,token,403);
    await api(receipt,{requestId:'weekly'},token,403);
    await api(path(pending)+'/approve',{expectedStatus:'pending'},token,403);
    await api(start,valid,token,403);
  }
  await api(path(pending)+'/approve',{expectedStatus:'pending'},operator,403);
  await api(path(review)+'/resolve',{expectedStatus:'review'},operator,403);
  const p=await browser.newPage({viewport:mobile?phone:desktop,hasTouch:mobile,isMobile:mobile,timezoneId:'Asia/Shanghai'});
  p.setDefaultTimeout(9700);
  const errors=[],starts=[],reads=[],decisions=[],checks=[],dialogs=[];
  let fail='',delayed=null,intervene=null,dismiss=false,alterReceipt=null;
  p.on('pageerror',e=>errors.push(e.message));
  p.on('dialog',async d=>{
    dialogs.push(d.type());
    const change=intervene;intervene=null;
    if(change)await change();
    if(dismiss){dismiss=false;return d.dismiss();}
    return d.accept();
  });
  await p.route('**/*',async route=>{
    const req=route.request(),address=req.url();
    if(!address.startsWith(base+'/'))return route.abort();
    const endpoint=address.slice((base+'/api/').length),write=req.method()==='POST';
    if(!clean(address)||!clean(req.postData()||''))errors.push('Unexpected private field');
    if(!address.startsWith(base+'/api/'))return route.continue();
    if(!write&&!endpoint.startsWith(start+'/'))return route.continue();
    const body=write?req.postDataJSON():null;
    if(endpoint===history)reads.push(body);
    else if(endpoint===receipt)checks.push(body);
    else if(endpoint===start)starts.push({body,key:req.headers()['idempotency-key']});
    else if(write&&endpoint.startsWith(start+'/')&&['approve','cancel','reject','resolve'].includes(endpoint.split('/').at(-1)))
      decisions.push({endpoint,body});
    else if(write){errors.push('Unexpected POST '+endpoint);return route.abort();}
    if(fail===endpoint){fail='';return route.abort();}
    if(fail==='lost:'+endpoint){
      fail='';
      const reply=await route.fetch({maxRedirects:0});assert.ok(reply.ok());
      return route.abort();
    }
    if(alterReceipt&&(endpoint===receipt||endpoint===start)){
      const alter=alterReceipt;alterReceipt=null;
      const reply=await route.fetch({maxRedirects:0});assert.ok(reply.ok());
      return route.fulfill({response:reply,json:alter(await reply.json())});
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
  const click=s=>p.locator(s).first()[mobile?'tap':'click']();
  const text=s=>p.locator(s).first().textContent();
  const ready=()=>p.waitForFunction(()=>!syncing&&!submitting);
  const login=async token=>{
    await p.fill('#login [name=token]',token);await click('#login [type=submit]');await wait('#shell');await ready();
  };
  const close=async()=>{await click('#opClose');await hidden('#opDialog');await ready();};
  const fit=async label=>{
    const issues=await p.evaluate(()=>[document.documentElement,...document.querySelectorAll(
      '#workspace,#opPage,#opPage :is(form,fieldset,label,article,div,p,section,button,a,small,span,b,strong),dialog[open],dialog[open] :is(form,fieldset,article,div,button,p,small,strong,label,section,ul,li,dl,dd)')]
      .filter(e=>e.clientWidth&&e.scrollWidth>e.clientWidth+2).map(e=>[e.id||e.className||e.tagName,e.scrollWidth,e.clientWidth]));
    assert.deepEqual(issues,[],label+' overflow');
    // A global two-column definition list can squeeze values to one
    // character per line without ever exceeding its scroll width.
    const narrow=await p.locator('#opDetail dd').evaluateAll(items=>
      items.filter(el=>el.clientWidth<150).map(el=>[el.previousElementSibling.textContent,el.clientWidth]));
    assert.deepEqual(narrow,[],label+' detail values too narrow');
  };
  const screenshot=async()=>{
    if(!process.argv.includes('--screenshots'))return;
    await p.evaluate(()=>{
      document.activeElement?.blur();scrollTo(0,0);
      const dialog=document.querySelector('#opDialog[open]');
      if(dialog)dialog.scrollTop=0;
    });
    await p.mouse.move(1,1);await p.waitForTimeout(450);
    assert.ok(clean(await p.innerText('body')));
    if(!mobile)assert.ok(await p.locator('.opPaging').evaluate(e=>e.getBoundingClientRect().bottom<=innerHeight));
    await p.screenshot({path:join(import.meta.dirname,'../docs/images/operations'+(mobile?'-mobile':'')+'.png')});
  };
  const response=async(part,trigger,status=200,match=()=>true)=>{
    const [reply]=await Promise.all([p.waitForResponse(r=>r.url()===url(part)&&match(r.request().postDataJSON())),
      typeof trigger==='string'?click(trigger):trigger()]);
    assert.equal(reply.status(),status,part);
    return {body:await reply.json(),sent:reply.request().postDataJSON()};
  };
  const query=async(trigger,filter={})=>{
    const expected={page:1,q:'',status:'',node:'',kind:'',batchId:'',mine:false,...filter};
    // A background refresh of the preceding batch can finish during Reset.
    const {body,sent}=await response(history,trigger,200,request=>
      Object.entries(expected).every(([k,v])=>request[k]===v));
    assert.deepEqual(sent,expected);assert.equal(body.page,expected.page);assert.equal(body.pageSize,25);
    assert.ok(clean(JSON.stringify(body)));
    assert.ok(body.items.every(r=>!('requestId' in r)&&!('instance' in r)));
    await wait('#opPage');await wait('#opSummary');await ready();
    const ids=body.items.map(w=>w.id);
    await p.waitForFunction(ids=>{
      const shown=Array.from(document.querySelectorAll('.opRow'),row=>row.dataset.id);
      return shown.length===ids.length&&shown.every((id,i)=>id===ids[i]);
    },ids);
    for(const [status,n] of Object.entries(body.counts))
      assert.equal(await text('#opSummary [data-state='+status+'] strong'),String(n));
    assert.ok(clean(await text('#opPage')));
    if(expected.page===1)await fit('operation history');
    return body;
  };
  const detail=async(id,trigger=action(id,'inspect'))=>{
    const {body}=await response(path(id),trigger);
    assert.equal(body.id,id);assert.ok(clean(JSON.stringify(body)));
    await wait('#opDialog');await wait('#opDetail');await ready();
    assert.ok((await text('#opDetail')).includes(id));assert.ok(clean(await text('#opDialog')));
    assert.equal(await p.locator('#opDetail .opDecision').count(),body.decisions.length);
    await fit('operation details');
    return body;
  };
  const advanced=async()=>{
    if(!await p.isVisible('#opNode'))await click('#opToggle');
    await wait('#opNode');
  };
  const search=async(filters={})=>{
    await p.fill('#opQ',filters.q||'');
    await advanced();
    await p.fill('#opNode',filters.node||'');
    await p.fill('#opBatch',filters.batchId||'');
    await p.selectOption('#opKind',filters.kind||'');
    await p.selectOption('#opStatus',filters.status||'');
    if(await p.isChecked('#opMine')!==!!filters.mine)await click('#opMine');
    await hidden('.opRow');await fit('advanced search');
    return query('#opSearch',filters);
  };
  const decide=async(id,verb,expectedStatus,status=200,fromDetail=false)=>{
    const endpoint=path(id)+'/'+verb,n=decisions.length;
    const key=verb==='cancel'?'cancelCommand':verb;
    const trigger=fromDetail?'#opDetail [data-action='+key+']':action(id,key);
    const {sent}=await response(endpoint,trigger,status);
    assert.deepEqual(sent,{expectedStatus});
    assert.equal(decisions.length,n+1);assert.equal(dialogs.at(-1),'confirm');
    if(status===409)await wait('#opError');
    await ready();
  };
  const create=async()=>{
    await click('#contextAction');await wait('#editor');
    for(const target of targets)await click('#editor [name=nodes][value="'+target+'"]');
    await p.selectOption('#editor [name=kind]','backup');await wait('#save:enabled');
    await fit('start batch');
  };
  const requestId=index=>{
    const {body,key}=starts[index];
    assert.deepEqual(body,{...valid,requestId:key});assert.match(key,/^[a-zA-Z0-9_-]{1,64}$/);
    return key;
  };
  const stored=()=>p.evaluate(()=>sessionStorage.getItem('clawpoolCommand.operations'));
  const visibility=hidden=>p.evaluate(hidden=>{
    if(hidden)Object.defineProperty(document,'hidden',{configurable:true,value:true});
    else delete document.hidden;
    document.dispatchEvent(new Event('visibilitychange'));
  },hidden);
  const navigate=hash=>p.evaluate(hash=>{location.hash=hash;},hash);
  const switchTo=async token=>{await p.evaluate(()=>signOut());await login(token);};

  await p.goto(base+'/#commands');
  const page=await query(()=>login(admin));
  assert.equal(page.total,5);assert.deepEqual(page.items.map(c=>c.id),initial);
  assert.deepEqual(page.items.map(c=>c.status),['review','pending','queued','running','done']);
  assert.deepEqual(page.items.map(c=>c.deadlineAt===null?null:(c.deadlineAt-c.updatedAt)/60000),[null,30,30,15,null]);
  if(!mobile)await screenshot();
  const uncertain=await detail(review);
  assert.deepEqual(uncertain.args,{agent:'writer',model:'gateway/writer-pro'});
  assert.equal(uncertain.message,'没有收到执行结果，请人工核查');
  assert.deepEqual(uncertain.decisions.map(d=>[d.verb,d.actor]),[['approve','admin']]);
  if(mobile){
    await screenshot();
    for(const size of [small,{width:375,height:812},{width:390,height:844},{width:716,height:380},{width:820,height:940},small]){
      await p.setViewportSize(size);await fit(size.width+'px details');
    }
  }
  fail=path(review);await click('#opReload');await wait('#opError');await fit('detail offline');
  await detail(review,'#opRetry');
  await visibility(true);await wait('#opError');await hidden('#opDetail');
  await detail(review,()=>visibility(false));assert.equal(decisions.length,0);await close();

  // A successful state poll after a disconnect must restore applied filters,
  // never submit an unfinished search or replay a write.
  // With a controller-only outage there is no OS "online" event.
  const loseController=async()=>{
    const url=base+'/api/state',block=r=>r.abort();
    await p.route(url,block);
    try{await p.evaluate(()=>refresh(false));await wait('#warning');}
    finally{await p.unroute(url,block);}
  };
  const poll=()=>p.evaluate(()=>refresh(false));
  await loseController();await wait('#opListError');
  await query(poll);
  await p.fill('#opQ','草稿');
  const previousReads=reads.length;
  await loseController();await poll();
  await hidden('#warning');await ready();
  assert.equal(await p.inputValue('#opQ'),'草稿');assert.equal(reads.length,previousReads);
  await query('#opReset');
  assert.equal(starts.length+decisions.length,0);
  // The original 500-item snapshot no longer includes the legacy operation.
  // Verify every page, punctuation as a literal and a batch spanning two Macs.
  const sorted=bulk();
  const recent=(await api('state')).commands;
  assert.equal(recent.length,500);assert.equal(recent.some(c=>c.id===legacy),false);
  fail=history;await click('#opRefresh');await wait('#opListError');await fit('history offline');
  const all=await query('#opListRetry');
  assert.equal(all.total,512);
  assert.deepEqual(all.counts,{pending:1,queued:1,running:1,review:1,done:2,failed:1,rejected:1,cancelled:504});
  const seen=all.items.map(c=>c.id);
  for(let i=2;i<=21;i++){
    const next=await query('#opNext',{page:i});
    seen.push(...next.items.map(c=>c.id));
  }
  assert.deepEqual(seen,sorted);assert.ok(await p.isDisabled('#opNext'));
  await query('#opPrev',{page:20});await query('#opFirst');assert.ok(await p.isDisabled('#opPrev'));
  const n=reads.length;
  await p.fill('#opQ','cp_'+'x'.repeat(43));await click('#opSearch');
  await wait('#opListError');assert.equal(reads.length,n);
  const old=await search({q:'%_'});
  assert.equal(old.total,1);assert.equal(old.items[0].id,legacy);
  assert.equal((await detail(legacy)).batchId,null);
  assert.equal(await p.isVisible('#opDetail [data-op=batch]'),false);await close();
  assert.equal((await search({q:'OPERATIONS'})).total,5);
  assert.equal((await search({q:'备份主配置'})).total,4);
  await p.fill('#opQ',pending);
  // Also exercise activation without a focus transfer. The field can
  // commit its change after the results have already arrived.
  const submitQuery=mobile?()=>p.locator('#opSearch').evaluate(b=>b.click()):()=>p.press('#opQ','Enter');
  const request=await query(submitQuery,{q:pending});
  assert.deepEqual(request.items.map(c=>c.id),[pending]);
  await p.locator('#opQ').blur();
  assert.ok(await p.isVisible(action(pending,'inspect')),'operation result survives keyboard dismissal');
  await detail(pending);await close();
  const scoped=await search({node:nodes[5],kind:'probe',status:'cancelled',mine:true});
  assert.equal(scoped.total,503);
  const done=await search({status:'done'});
  assert.equal(done.total,2);assert.deepEqual(done.counts,all.counts);
  const one=await query('#opSummary [data-state=running]',{status:'running'});
  assert.deepEqual(one.items.map(c=>c.id),[running]);
  await detail(running);
  completeRunning();
  await p.evaluate(()=>refresh(false));
  await wait('#opDetail[data-status=done]');
  assert.ok((await text('#opDetail')).includes('隔离执行机已完成'));
  await close();
  const byBatch=await search({batchId:batch.batchId});
  assert.deepEqual(byBatch.items.map(c=>c.id),batch.ids);
  await query('#opReset');
  const single=await query(()=>navigate('nodes/'+nodes[1]+'/commands'),{node:nodes[1]});
  assert.deepEqual(single.items.map(c=>c.id),[pending]);
  await loseController();await wait('#opListError');
  await query(poll,{node:nodes[1]});
  await advanced();assert.ok(await p.isDisabled('#opNode'));
  const sameBatch=row(pending)+' [data-op=batch]';
  // On the device view a fresh heartbeat changes the header and sparkline.
  // A state poll and an in-flight history read must not detach the pressed
  // button before the browser dispatches its native click.
  if(!mobile){
    const target=p.locator(sameBatch);
    await target.hover();
    await p.mouse.down();
    changeReading();
    await p.evaluate(()=>refresh(false));
    await p.evaluate(()=>operationsSession.refresh());
    assert.ok(await p.evaluate(()=>pressingNavigation(document.querySelector('#opResults'))));
  }
  const group=await query(mobile?sameBatch:()=>p.mouse.up(),{batchId:batch.batchId});
  assert.equal(starts.length+decisions.length,0);
  console.log('PASS',mobile?'touch':'desktop','same batch from device, exact scope through a state and history refresh');
  assert.equal(new URL(p.url()).hash,'#commands');assert.deepEqual(group.items.map(c=>c.id),batch.ids);
  await advanced();assert.equal(await p.inputValue('#opBatch'),batch.batchId);
  assert.equal(await p.inputValue('#opNode'),'');assert.equal(await p.isDisabled('#opNode'),false);
  await query('#opReset');

  // A dismissed confirmation must never write. A completed review retains
  // both the original approval and the explicit manual resolution.
  await detail(review);dismiss=true;
  await click('#opDetail [data-action=resolve]');await ready();
  await wait('#opDetail [data-action=resolve]:enabled');assert.equal(dismiss,false);
  assert.equal(decisions.length,0);assert.equal((await api(path(review))).status,'review');
  await decide(review,'resolve','review',200,true);
  await wait('#opDetail .opDecision:nth-of-type(2)');
  const resolved=await detail(review,'#opReload');
  assert.equal(resolved.status,'failed');
  assert.deepEqual(resolved.decisions.map(d=>d.verb),['approve','resolve']);
  await close();
  await decide(pending,'approve','pending');
  await wait(row(pending)+'[data-status=queued]');
  await decide(queued,'cancel','queued');
  assert.equal((await api(path(queued))).status,'cancelled');
  const extra=await api(start,{...valid,nodes:[nodes[2]]},operator,201);
  const [id]=extra.ids;
  await query('#opRefresh');
  await decide(id,'reject','pending');
  assert.equal((await api(path(id))).status,'rejected');
  assert.equal(decisions.length,4);

  // A submission can be lost either before or after the server commits.
  // Never recreate a batch automatically. Receipts are private to its owner.
  await query(()=>switchTo(operator));
  assert.equal(await p.isVisible(action(pending,'approve')),false);
  const before=stats();
  await create();
  fail=start;await click('#save');await wait('#opReceipt');await hidden('#editor');await ready();
  assert.ok(await p.isDisabled('#contextAction'));
  const noCommit=requestId(0);
  assert.ok((await stored()).includes(noCommit));
  assert.equal(stats(),before);await fit('unconfirmed submission');
  const missing=await response(receipt,'#opCheck',404);
  assert.deepEqual(missing.sent,{requestId:noCommit,includeNodes:true});await ready();
  await p.waitForFunction(()=>document.querySelector('#opReceiptNote')?.textContent.includes('暂未查到'));
  assert.equal(starts.length,1);assert.equal(await p.isVisible('#opInspect'),false);
  await click('#opClear');await hidden('#opReceipt');assert.equal(await stored(),null);

  await create();fail='lost:'+start;
  await click('#save');await wait('#opReceipt');await hidden('#editor');await ready();
  const lost=requestId(1);assert.notEqual(noCommit,lost);assert.equal(stats(),before+2);
  assert.ok((await stored()).includes(lost)&&clean(await stored())&&!(await stored()).includes(nodes[4]));
  assert.equal(starts.length,2);assert.equal(checks.length,1);
  await p.reload();await wait('#opReceipt');await wait('#opPage');await ready();
  assert.equal(starts.length,2);assert.equal(checks.length,1);
  assert.ok((await stored()).includes(lost));await fit('restored receipt');
  await api(receipt,{requestId:lost,includeNodes:true},admin,404);
  await delay(receipt,()=>click('#opCheck'),()=>query(()=>switchTo(admin)));
  assert.equal(await p.isVisible('#opReceipt'),false);
  assert.ok(!(await text('#opPage')).includes(lost));assert.ok(await p.isEnabled('#contextAction'));
  await query(()=>switchTo(operator));await wait('#opReceipt');
  assert.ok((await text('#opReceipt')).includes(lost));
  assert.equal(starts.length,2);assert.equal(checks.length,2);

  // Even a valid response from before the outage must not release the lock.
  const locked=async()=>{
    await wait('#opCheck:enabled');
    assert.equal(await stored(),lost);
    assert.ok(await p.isDisabled('#contextAction'));
    assert.equal(await p.isVisible('#opInspect'),false);
  };
  await delay(receipt,()=>click('#opCheck'),async()=>{
    await controllerOffline(p,true);
    await wait('#warning');
    const count=dialogs.length;
    await click('#opClear');assert.equal(dialogs.length,count);
    await controllerOffline(p,false);
    await hidden('#warning');await ready();
  });
  await locked();
  await delay(receipt,()=>click('#opCheck'),()=>visibility(true));
  await visibility(false);await ready();await locked();
  // Never acknowledge a mismatched request, malformed membership or a
  // current operation state substituted for the original submission state.
  for(const alter of [
    r=>({...r,requestId:noCommit}),r=>({...r,status:'done'}),r=>({...r,ids:[]}),
    r=>({...r,ids:[r.ids[0],r.ids[0]]}),r=>({...r,nodes:[nodes[4]]}),
    r=>({...r,nodes:[nodes[4],nodes[4]]}),r=>({...r,nodes:undefined})
  ]){
    alterReceipt=alter;
    await response(receipt,'#opCheck');await locked();
    assert.match(await text('#opReceiptNote'),/完整回执/);
  }
  fail=receipt;
  await Promise.all([p.waitForEvent('requestfailed',r=>r.url()===url(receipt)),click('#opCheck')]);
  await wait('#opCheck:enabled');
  const found=await response(receipt,'#opCheck');
  assert.deepEqual(found.sent,{requestId:lost,includeNodes:true});
  assert.equal(found.body.requestId,lost);assert.deepEqual(found.body.nodes,targets);
  await wait('#opInspect');assert.equal(await stored(),null);
  const {ids,batchId,status}=found.body;
  assert.equal(status,'pending');assert.equal(ids.length,2);
  const scopedBatch=await query('#opInspect',{batchId});
  assert.deepEqual(scopedBatch.items.map(c=>c.id),ids.toReversed());
  await wait('#opReceipt');
  const repeat=await api(start,{...valid,requestId:lost},operator,200);
  assert.equal(repeat.batchId,batchId);assert.deepEqual(repeat.ids,ids);
  assert.equal(repeat.duplicate,true);assert.equal(stats(),before+2);
  await api(start,{...valid,kind:'probe',requestId:lost},operator,409);

  // Only actual members may restore this receipt on navigation. A deliberate
  // lookup on a different Mac must explain the mismatch and link to the batch.
  const onNode=node=>query(()=>navigate('nodes/'+node+'/commands'),{node});
  for(const node of targets){
    await onNode(node);await wait('#opInspect');
    assert.ok((await text('#opReceipt')).includes(batchId));
  }
  await onNode(nodes[0]);await hidden('#opReceipt');
  await click('#opLookup');await wait('#opRequest');
  const lookups=checks.length;
  await p.fill('#opRequest','cp_'+'x'.repeat(43));await click('#opLookupCheck');
  await wait('#opLookupNote:not(:empty)');assert.equal(checks.length,lookups);
  await p.fill('#opRequest',noCommit);
  await response(receipt,'#opLookupCheck',404);await wait('#opLookupNote:not(:empty)');
  assert.equal(await stored(),null);assert.equal(starts.length,2);
  await p.fill('#opRequest',lost);
  await delay(receipt,()=>click('#opLookupCheck'),()=>p.fill('#opRequest',noCommit));
  await wait('#opLookupCheck:enabled');await hidden('#opReceipt');
  assert.equal(await p.inputValue('#opRequest'),noCommit);
  assert.equal(await text('#opLookupNote'),'');
  await p.fill('#opRequest',lost);
  const manual=await response(receipt,'#opLookupCheck');
  assert.deepEqual(manual.sent,{requestId:lost,includeNodes:true});assert.equal(manual.body.batchId,batchId);
  await wait('#opInspect');await hidden('#opFind');assert.equal(await stored(),null);
  assert.match(await text('#opReceipt'),/不包含当前设备 mini-01/);await fit('receipt for other devices');
  const actual=await query('#opInspect',{batchId});
  assert.equal(new URL(p.url()).hash,'#commands');
  assert.deepEqual(actual.items.map(c=>c.id),ids.toReversed());
  await onNode(nodes[0]);await hidden('#opReceipt');
  await click('#opLookup');await p.fill('#opRequest',lost);
  await delay(receipt,()=>click('#opLookupCheck'),()=>onNode(nodes[1]));
  assert.equal(await p.isVisible('#opReceipt'),false);
  await onNode(targets[0]);await wait('#opInspect');
  await query('#opInspect',{batchId});
  assert.equal(starts.length,2);
  for(const id of ids){
    assert.equal(await p.isVisible(action(id,'approve')),false);
    assert.equal(await p.isVisible(action(id,'reject')),false);
    assert.ok(await p.isVisible(action(id,'cancelCommand')));
  }

  // Both pending and queued can be withdrawn. If another admin approves
  // while the confirmation is open, stale consent must never withdraw it.
  const [race,expired]=ids;
  intervene=()=>api(path(race)+'/approve',{expectedStatus:'pending'},peer);
  await decide(race,'cancel','pending',409);await fit('stale confirmation');
  const fresh=await detail(race,'#opRetry');
  assert.equal(fresh.status,'queued');
  assert.deepEqual(fresh.decisions.map(d=>[d.actor,d.verb]),[['manager','approve']]);
  assert.equal(decisions.length,5);
  fail='lost:'+path(race)+'/cancel';
  await click('#opDetail [data-action=cancelCommand]');await wait('#opError');
  assert.deepEqual(decisions.at(-1),{endpoint:path(race)+'/cancel',body:{expectedStatus:'queued'}});
  const cancelled=await detail(race,'#opRetry');
  assert.equal(cancelled.status,'cancelled');
  assert.deepEqual(cancelled.decisions.map(d=>d.verb),['approve','cancel']);
  assert.equal(decisions.length,6);await close();
  intervene=()=>advance(1801);
  await decide(expired,'cancel','pending',409);
  const timedOut=await detail(expired,'#opRetry');
  assert.equal(timedOut.status,'cancelled');assert.equal(timedOut.message,'超过等待期限');
  assert.deepEqual(timedOut.decisions,[]);assert.equal(decisions.length,7);await close();
  assert.equal(starts.length,2);assert.equal(stats(),before+2);

  // A truncated first response is also unconfirmed. Recover the same two
  // records before freeing the fixtures for a normal submission.
  await wait(row(expired)+'[data-status=cancelled]');
  await create();
  alterReceipt=r=>({...r,ids:r.ids.slice(0,1)});
  const partial=await response(start,'#save',201);
  await hidden('#editor');await wait('#opCheck:enabled');await ready();
  assert.equal(await stored(),requestId(2));assert.ok(await p.isDisabled('#contextAction'));
  const recovered=await response(receipt,'#opCheck');
  await wait('#opInspect');assert.equal(await stored(),null);
  assert.equal(recovered.body.batchId,partial.body.batchId);
  assert.equal(recovered.body.ids.length,2);assert.deepEqual(recovered.body.nodes,targets);
  for(const id of recovered.body.ids)await api(path(id)+'/cancel',{expectedStatus:'pending'},operator);
  await p.evaluate(()=>refresh());await ready();

  // Even after a successful submission, inspecting its new receipt must
  // show only that batch. A later sign-out cannot restore its details.
  await create();
  const success=await response(start,()=>delay(start,()=>click('#save'),async()=>{
    assert.equal(await p.getAttribute('#editForm','aria-busy'),'true');
    assert.ok(await p.locator('#fields').evaluate(fields=>fields.inert));
    assert.ok(await p.isDisabled('#save'));
  }),201);
  await hidden('#editor');await wait('#opInspect');await ready();
  assert.equal(success.body.status,'pending');
  assert.equal(await stored(),null);assert.equal(stats(),before+6);
  assert.equal(new Set(starts.map((_,i)=>requestId(i))).size,4);
  const accepted=await query('#opInspect',{batchId:success.body.batchId});
  assert.deepEqual(accepted.items.map(c=>c.id),success.body.ids.toReversed());
  const restricted=async token=>{
    const n=reads.length;
    await switchTo(token);await navigate('commands');await p.waitForTimeout(150);await ready();
    assert.equal(await p.isVisible('a[href="#commands"]'),false);
    assert.equal(await p.locator('#opPage,.opRow,#opDetail,#opReceipt').count(),0);
    await navigate('nodes/'+nodes[0]+'/commands');await p.waitForTimeout(150);await ready();
    assert.equal(await p.locator('#opPage,.opRow,#opDetail,#opReceipt').count(),0);
    assert.equal(reads.length,n);
  };
  const first=success.body.ids[0];
  await delay(path(first),()=>click(action(first,'inspect')),()=>restricted(viewer));
  assert.equal(await p.isVisible('#opDialog'),false);assert.equal(await p.locator('.opRow').count(),0);
  await restricted(employee);
  assert.equal(starts.length,4);assert.equal(decisions.length,7);
  assert.deepEqual(errors,[]);await p.close();
}

try{
  browser=await launchPhone(tmp);
  await exercise(false);await exercise(true);
  console.log('运维中心通过。桌面、手机 320px、512 条历史全库筛选、单机与批次、确认过期、断线查回和账号隔离。');
}finally{
  await browser?.close();
  for(const server of servers){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
  rmSync(tmp,{recursive:true,force:true});
}
