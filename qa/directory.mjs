// Each engine gets a disposable loopback controller. Only a local agent-policy
// change is allowed from the browser. Neither the draft nor its preview dispatches work.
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
const tmp=mkdtempSync(join(root,'directory-'));
process.env.TMPDIR=tmp;
const key=()=>randomBytes(32).toString('base64url');
const desktop={width:1440,height:1090},phone={width:402,height:864},small={width:320,height:658};
const now=Date.parse('2027-04-16T02:36:00Z');
const path='agents/directory',preview='dispatch/preview',ids=['mini-01','mini-02','mini-03','rack-04'];
const names=['上海内容中心','杭州创意中心','北京审校室','批量导入设备'];
const department='内容运营部',group='内容生产池',skill='doc.report';
const busyPrompt='合成在途任务，目录不可读取这条指令。',draftPrompt='请依据本月公开资料撰写业务摘要。';
const manual={agent:'writer',pin:ids[1],byRole:false,tag:'',skill,desktop:true};
const defaultFilters={view:'agents',page:1,q:'',node:'',department:'',group:'',role:'',skill:'',desktop:false,status:''};
const roles={view:'roles'};
const original={limit:3,roles:['research','writer'],paused:false};
const partner={limit:2,roles:['research','writer','weekly'],paused:false};
const desired={limit:1,roles:['writer','editor'],paused:true};
const policyPath='nodes/'+ids[0]+'/agents/writer';
const otherPolicy='nodes/'+ids[1]+'/agents/writer';
const servers=[];
let browser;

async function fixture(){
  let at=now;
  const clock=()=>at,advance=ms=>{at+=ms;};
  const admin=key(),workers=Object.fromEntries(ids.slice(0,3).map(id=>[id,key()]));
  const {server,pool,fleet}=createPoolServer({admin,workers,file:':memory:',clock,recoveryEnv:{},accountingEnv:{}});
  servers.push(server);
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  const issue=(id,role,extra={})=>pool.access.issue({id,role,...extra},master).token;
  const colleague=issue('manager-b','admin'),operator=issue('duty','operator'),viewer=issue('observer','viewer');
  const employee=issue('desk-a','employee',{agents:['writer'],roles:['research'],department});
  const api=async(path,body,token=admin,status)=>{
    const r=await fetch(base+'/api/'+path,{method:body?'POST':'GET',redirect:'error',
      headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:body?JSON.stringify(body):undefined});
    const result=await r.json();
    assert.ok(status?r.status===status:r.ok,path+' HTTP '+r.status+' '+(result.error||''));
    return result;
  };
  const entry=(name,enabled=true,eligible=true)=>({name,enabled,eligible});
  const report=entry(skill);
  const register=(i,slots,agents,settings)=>{
    const id=ids[i];
    fleet.heartbeat({id,instance:id,mock:false,slots,running:[],cpu:16,memory:38,tags:['office'],
      agents:agents.map(a=>a.id),machine:{fingerprint:String(i+1).repeat(64),hostname:'private-host-'+i,
        checkedAt:now,gateway:true,managed:true,ready:true,skills:[report,entry('global-only')],
        agents:agents.map(({id,model,skills})=>({id,model,skills}))}});
    fleet.settings(id,{name:names[i],...settings});
    for(const a of agents)fleet.agentSettings(id,a.id,{limit:a.limit??null,roles:a.roles,paused:a.paused??false},master.id);
  };
  register(0,3,[
    {id:'analyst',model:'pool/insight-pro',roles:['research'],skills:[report,entry('market.scan')],limit:2},
    {id:'writer',model:'pool/writer-pro',...original,skills:[report,entry('copy.edit')]}
  ],{department,group});
  register(1,2,[
    {id:'translator',model:'pool/translate',roles:['translate'],limit:1,skills:[entry(skill,false),entry('zh.en')]},
    {id:'writer',model:'pool/writer-lite',roles:['writer'],limit:2,skills:[report,entry('market.scan',true,false)]}
  ],{department,group});
  // A machine-level skill list does not prove a single agent can use it.
  register(2,4,[{id:'reviewer',model:'pool/reviewer',roles:['review'],paused:true,skills:null}],{});
  pool.access.job(master,{agent:'translator',pin:ids[1],prompt:busyPrompt,desktop:true});
  const {job}=pool.claim(ids[1]);
  assert.equal(job.agent,'translator');
  const jobs=()=>pool.sql('SELECT id,status,attempts FROM jobs ORDER BY rowid').all();
  const getPolicy=(i,agent)=>pool.nodes().find(n=>n.id===ids[i]).machine.agents.find(a=>a.id===agent).policy;
  const addDevice=async()=>{
    const {invitations}=await api('invitations',{ids:[ids[3]]});
    await api('enroll',invitations[0]);
  };
  const grow=()=>{
    const many=Array.from({length:129},(_,i)=>{
      const n=String(i).padStart(3,'0');
      return {id:'batch-'+n+(i?'':'x'.repeat(55)),roles:['duty-'+n],model:i>1?'pool/standard':'p'.repeat(64)+'/'+'m'.repeat(126)+i,
        skills:[entry('team.'+n)]};
    });
    register(3,12,many,{department:'!临时组',group:'!'});
    return many;
  };
  const values=[admin,operator,employee,viewer,colleague,...Object.values(workers),job.lease,
    busyPrompt,draftPrompt,'private-host-'];
  const clean=s=>values.every(secret=>!s.includes(secret)&&!s.includes(encodeURIComponent(secret)));
  return {base,api,admin,operator,viewer,employee,colleague,clock,advance,addDevice,grow,getPolicy,clean,jobs};
}

async function exercise(mobile){
  const {base,api,admin,operator,viewer,employee,colleague,clock,advance,addDevice,grow,getPolicy,clean,jobs}=await fixture();
  const before=jobs();
  assert.deepEqual(getPolicy(0,'writer'),original);
  const otherInitial=getPolicy(1,'writer');
  for(const token of [employee,viewer])await api(path,{},token,403);
  await api(otherPolicy,desired,operator,403);
  const url=part=>base+'/api/'+part;
  const agent=(i,id)=>'.adAgent[data-node="'+ids[i]+'"][data-agent="'+id+'"]';
  const role=id=>'.adRole[data-role="'+id+'"]';
  const field=id=>'#jobForm [name='+id+']';
  const policyInput=id=>'#editor [name='+id+']';
  const p=await browser.newPage({viewport:mobile?phone:desktop,isMobile:mobile,hasTouch:mobile,timezoneId:'Asia/Shanghai'});
  p.setDefaultTimeout(9500);
  const errors=[],queries=[],changes=[],previews=[];
  let offline=false,concurrent=false,gate=null;
  p.on('pageerror',e=>errors.push(e.name));
  p.on('dialog',d=>d.accept());
  await p.route('**/*',async route=>{
    const req=route.request(),address=req.url();
    if(!address.startsWith(base+'/'))return route.abort();
    if(!clean(address+' '+(req.postData()||'')))errors.push('Unexpected private data');
    if(req.method()==='GET')return route.continue();
    if(req.method()!=='POST')errors.push('Unexpected method');
    if(address===url(path)){
      queries.push(req.postDataJSON());
      if(offline){offline=false;return route.abort();}
      if(gate){
        const hold=gate;gate=null;
        const reply=await route.fetch({maxRedirects:0});
        assert.ok(reply.ok());
        hold.received.resolve();await hold.release.promise;
        await route.fulfill({response:reply});hold.done.resolve();
        return;
      }
    }else if(address===url(preview))previews.push(req.postDataJSON());
    else if(address===url(policyPath)){
      changes.push(req.postDataJSON());
      if(concurrent){
        concurrent=false;
        await api(policyPath,{...partner,expected:original},colleague);
      }
    }else{
      errors.push('Unexpected POST '+new URL(address).pathname);return route.abort();
    }
    return route.continue();
  });
  const wait=s=>p.locator(s).first().waitFor({state:'visible'});
  const hidden=s=>p.locator(s).first().waitFor({state:'hidden'});
  const click=s=>p.locator(s).first()[mobile?'tap':'click']();
  const text=s=>p.locator(s).first().textContent();
  const ready=()=>p.waitForFunction(()=>!syncing&&!submitting);
  const login=async token=>{
    await p.fill('#login [name=token]',token);await click('#login [type=submit]');await wait('#shell');await ready();
  };
  const go=async route=>{
    await p.evaluate(route=>{location.hash=route;},route);
    await p.waitForFunction(route=>page===route.split('/')[0],route);await ready();
  };
  const fit=async label=>{
    const issues=await p.evaluate(()=>[document.documentElement,...document.querySelectorAll(
      '#workspace,#adDirectory,#adDirectory :is(div,article,section,p,button,a,form,fieldset,label,strong,small,span),dialog[open],dialog[open] :is(form,fieldset,label,article,button,section,ul,li)')]
      .filter(e=>e.clientWidth&&e.scrollWidth>e.clientWidth+2).map(e=>[e.id||e.className||e.tagName,e.scrollWidth,e.clientWidth]));
    assert.deepEqual(issues,[],label+' overflow');
  };
  const delayed=async(trigger,check)=>{
    const hold=gate={received:Promise.withResolvers(),release:Promise.withResolvers(),done:Promise.withResolvers()};
    const bounded=async promise=>{
      let timer;
      const timeout=new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Expected delayed directory response')),9000);});
      try{return await Promise.race([promise,timeout]);}finally{clearTimeout(timer);}
    };
    try{await trigger();await bounded(hold.received.promise);await check();}
    finally{hold.release.resolve();}
    await bounded(hold.done.promise);await p.waitForTimeout(160);
  };
  const response=async(part,trigger,status=200)=>{
    const [reply]=await Promise.all([p.waitForResponse(r=>r.url()===url(part)&&r.request().method()==='POST'),
      typeof trigger==='string'?click(trigger):trigger()]);
    assert.equal(reply.status(),status);
    return {body:await reply.json(),sent:reply.request().postDataJSON()};
  };
  const query=async(trigger,filter={})=>{
    const expected={...defaultFilters,...filter};
    const {body,sent}=await response(path,trigger);
    assert.deepEqual(sent,expected);
    assert.equal(body.now,clock());assert.equal(body.view,expected.view);assert.equal(body.page,expected.page);
    assert.equal(body.pageSize,25);assert.ok(clean(JSON.stringify(body)));
    await wait('#adDirectory');await wait('#adSummary');await ready();
    const ids=body.items.map(i=>i.role??i.node+'/'+i.agent);
    await p.waitForFunction(ids=>{
      const shown=Array.from(document.querySelectorAll('.adRole,.adAgent'),e=>e.dataset.role??e.dataset.node+'/'+e.dataset.agent);
      return shown.length===ids.length&&shown.every((id,i)=>id===ids[i]);
    },ids);
    const metrics=await p.locator('#adSummary strong').evaluateAll(rows=>rows.map(e=>Number(e.textContent)));
    const expectedMetrics=body.view==='roles'?['roles','none','single','multi']:['agents','ready','busy','unavailable'];
    assert.deepEqual(metrics,[...expectedMetrics,'nodes','freeSlots'].map(k=>body.summary[k]));
    assert.ok(clean(await text('#adDirectory')));
    await fit(body.view+' page '+body.page);
    return body;
  };
  const filters=async()=>{
    if(!(await p.isVisible('#adFilters')))await click('#adToggle');
    await wait('#adFilters');
  };
  const apply=async(values,expected=values)=>{
    if(Object.keys(values).some(k=>k!=='q'))await filters();
    for(const [key,value] of Object.entries(values)){
      const selector='#ad'+key[0].toUpperCase()+key.slice(1);
      if(key==='desktop'){
        if((await p.isChecked(selector))!==value)await click(selector);
      }else if(['q','role','skill'].includes(key))await p.fill(selector,value);
      else await p.selectOption(selector,value===null?'!':value.startsWith('!')?'!'+value:value);
    }
    await hidden('#adSummary');await hidden('.adAgent,.adRole');
    return query('#adSearch',expected);
  };
  const reset=async(view={})=>{
    if(!(await p.isVisible('#adReset')))await filters();
    return query('#adReset',view);
  };
  const screenshot=async()=>{
    if(!process.argv.includes('--screenshots'))return;
    await p.evaluate(()=>{document.activeElement?.blur();scrollTo(0,0);});
    await p.mouse.move(1,1);await p.waitForTimeout(450);
    assert.ok(clean(await p.innerText('body')));
    await p.screenshot({path:join(import.meta.dirname,'../docs/images/directory'+(mobile?'-mobile':'')+'.png')});
  };
  const compose=async(i,id,values,available)=>{
    await click(agent(i,id)+' [data-ad=compose]');
    await wait('#composer');await wait('#jobForm');
    for(const [key,value] of Object.entries({byRole:'agent',agent:id,pin:ids[i],skill:values.skill,tag:'',prompt:''}))
      assert.equal(await p.inputValue(field(key)),value,key);
    assert.equal(await p.isChecked(field('desktop')),values.desktop);
    await p.fill(field('prompt'),draftPrompt);await fit('draft');
    const {body,sent}=await response(preview,'#jobPreflight');
    assert.deepEqual(sent,values);assert.deepEqual(body.query,values);
    assert.equal(body.availability,available);assert.equal(body.options.length,1);
    assert.equal(body.options[0].id,ids[i]);assert.ok(clean(JSON.stringify(body)));
    await wait('#pfResult');await wait('.pfNode[data-node="'+ids[i]+'"]');await fit('preview');
    await click('#pfBack');await hidden('#preflightDialog');
    assert.equal(await p.inputValue(field('prompt')),draftPrompt);
    await click('#composer .dialogHead button');await wait('#draftDiscard');
    assert.equal(await p.inputValue(field('prompt')),draftPrompt);
    await click('#draftDiscard');await hidden('#composer');
    await wait('#adDirectory');await ready();assert.deepEqual(jobs(),before);
  };

  await p.goto(base+'/#nodes');await login(admin);
  const first=await query('#content a[href="#agents"]');
  assert.equal(first.total,5);assert.equal(first.unreportedNodes,0);
  assert.deepEqual(first.summary,{agents:5,nodes:3,ready:3,busy:1,unavailable:1,active:1,freeSlots:4,
    roles:4,none:1,single:2,multi:1});
  assert.deepEqual(first.items.map(a=>[a.node,a.agent,a.freeSlots]),[
    [ids[0],'analyst',2],[ids[0],'writer',3],[ids[1],'translator',0],[ids[1],'writer',1],[ids[2],'reviewer',0]
  ]);
  await wait(agent(1,'translator')+'[data-status=busy]');
  await wait(agent(2,'reviewer')+'[data-status=unavailable]');
  assert.ok(await p.isDisabled(agent(2,'reviewer')+' [data-ad=compose]'));
  assert.equal(await p.locator('[data-ad=policy]').count(),5);
  assert.equal(await p.locator('.adSharedId').count(),2);
  for(const index of [0,1])assert.match(await text(agent(index,'writer')+' .adSharedId'),/2 台 Mac/);
  if(!mobile)await screenshot();

  const coverage=await query('#adRoles',roles);
  assert.deepEqual(coverage.summary,first.summary);
  assert.deepEqual(coverage.items.map(r=>[r.role,r.coverage,r.agents,r.nodes,r.eligibleNodes,r.readyNodes,r.freeSlots]),[
    ['review','none',1,1,0,0,0],['research','single',2,1,1,1,3],
    ['translate','single',1,1,1,0,0],['writer','multi',2,2,2,2,4]
  ]);
  for(const r of coverage.items)await wait(role(r.role)+'[data-coverage='+r.coverage+']');
  if(mobile){
    await screenshot();
    for(const size of [small,{width:375,height:812},{width:390,height:844},{width:716,height:380},{width:820,height:940},small]){
      await p.setViewportSize(size);await fit(size.width+'px roles');
    }
  }
  assert.equal((await apply({status:'single'},{...roles,status:'single'})).total,2);
  const members=await query(role('research')+' [data-ad=members]',{role:'research'});
  assert.equal(members.summary.nodes,1);assert.equal(members.summary.agents,2);
  assert.equal(members.summary.freeSlots,3);
  await wait(agent(0,'analyst'));await wait(agent(0,'writer'));
  await reset();
  const byName=await apply({q:'上海'});assert.equal(byName.total,2);
  assert.equal((await apply({q:'INSIGHT'})).total,1);
  assert.equal((await apply({q:'copy.edit'})).total,1);
  assert.equal((await apply({q:'writer'})).total,2);
  const unassigned=await apply({q:'',department:null,group:null});
  assert.deepEqual(unassigned.items.map(a=>a.agent),['reviewer']);
  assert.equal(unassigned.items[0].skillCount,null);
  assert.equal((await apply({group:'',department:'',skill:'global-only'})).total,0);
  assert.equal((await apply({skill:'DOC.report'})).total,0);
  assert.equal((await apply({skill:'market.scan'})).total,1);
  assert.equal((await apply({skill})).total,3);
  assert.equal((await apply({skill:'',role:'Research'})).total,0);
  assert.equal((await apply({role:'',status:'busy'})).items[0].agent,'translator');
  assert.equal((await apply({status:'unavailable'})).items[0].agent,'reviewer');
  assert.equal((await apply({status:'ready'})).total,3);

  // A role spans two eligible machines, but the second desktop is occupied by
  // a different agent. Both directory and dispatch preview must reflect that.
  await query('#adRoles',roles);
  const scoped={department,group,skill,desktop:true};
  const matched=await apply({...scoped,q:'writ',status:'multi'},{...roles,...scoped,q:'writ',status:'multi'});
  assert.equal(matched.total,1);assert.equal(matched.items[0].eligibleNodes,2);
  assert.equal(matched.items[0].readyNodes,1);assert.equal(matched.summary.freeSlots,1);
  const exact={...scoped,role:'writer'};
  const pair=await query(role('writer')+' [data-ad=members]',exact);
  assert.deepEqual(pair.items.map(r=>[r.node,r.agent,r.availability]),[[ids[0],'writer','ready'],[ids[1],'writer','busy']]);
  assert.match(await text(agent(1,'writer')),/桌面/);
  await compose(1,'writer',manual,'busy');
  const pinned={...exact,node:ids[0]};
  assert.equal((await apply({node:ids[0]},pinned)).total,1);
  await compose(0,'writer',{...manual,pin:ids[0]},'ready');
  assert.equal(changes.length,0);
  assert.equal(previews.length,2);
  await reset();

  await click(agent(1,'writer')+' a[data-ad=detail]');await wait('.agentPanel');
  const location='#nodes/'+ids[1]+'/agents/writer';
  assert.equal(await p.evaluate(()=>window.location.hash),location);
  assert.equal(await p.getAttribute('.agentRoster [aria-current=page]','href'),location);
  await query(()=>go('agents'));

  const edit=async policy=>{
    await click(agent(0,'writer')+' [data-ad=policy]');
    await wait('#editor');await wait(policyInput('limit'));
    assert.equal(await p.inputValue(policyInput('limit')),String(policy.limit));
    assert.equal(await p.inputValue(policyInput('roles')),policy.roles.join(', '));
    assert.equal(await p.isChecked(policyInput('paused')),policy.paused);
    await p.fill(policyInput('limit'),String(desired.limit));
    await p.fill(policyInput('roles'),desired.roles.join(', '));
    await click(policyInput('paused'));await fit('policy');
  };
  // A second administrator commits after the initial read. The first save
  // may not overwrite this change or silently retry using the new version.
  await edit(original);concurrent=true;
  await response(policyPath,'#save',409);
  await wait('#editError:not(:empty)');await ready();
  assert.match(await text('#editError'),/已变化/);
  assert.ok(await p.isDisabled('#save'));await fit('conflict');
  assert.deepEqual(changes,[{...desired,expected:original,expectedDepartment:department}]);
  assert.deepEqual(getPolicy(0,'writer'),partner);
  await click('#editor .dialogHead button');await hidden('#editor');await wait('#adRetry');
  await query('#adRetry');
  await edit(partner);
  await query(()=>response(policyPath,'#save'));
  assert.deepEqual(changes.at(-1),{...desired,expected:partner,expectedDepartment:department});assert.equal(changes.length,2);
  assert.deepEqual(getPolicy(0,'writer'),desired);assert.deepEqual(getPolicy(1,'writer'),otherInitial);
  await wait(agent(0,'writer')+'[data-status=unavailable]');
  assert.ok(await p.isDisabled(agent(0,'writer')+' [data-ad=compose]'));

  // A failed refresh or an invalid draft cannot leave actionable stale cards.
  offline=true;await click('#adRefresh');await wait('#adError');await fit('offline');
  await hidden('.adAgent');await hidden('#adSummary');
  await query('#adRetry');
  const beforeErrors=queries.length;
  for(const [selector,value] of [['#adQ','cp_'+'x'.repeat(43)],['#adRole','bad role'],['#adSkill','bad..skill']]){
    if(selector!=='#adQ')await filters();
    await p.fill(selector,value);await hidden('#adSummary');await hidden('.adAgent');
    assert.ok(await p.isDisabled('#adRefresh'));
    await click('#adSearch');await wait('#adError');
    assert.equal(queries.length,beforeErrors);await p.fill(selector,'');
  }
  await reset();
  await delayed(()=>click('#adRefresh'),async()=>{
    assert.equal((await apply({q:'INSIGHT'})).total,1);
  });
  assert.equal(await p.locator('.adAgent').count(),1);await wait(agent(0,'analyst'));
  const visibility=hidden=>p.evaluate(hidden=>{
    if(hidden)Object.defineProperty(document,'hidden',{configurable:true,value:true});
    else delete document.hidden;
    document.dispatchEvent(new Event('visibilitychange'));
  },hidden);
  await visibility(true);await hidden('.adAgent');
  await query(()=>visibility(false),{q:'INSIGHT'});
  const reads=queries.length;
  await p.fill('#adQ','未提交筛选');await visibility(true);await visibility(false);
  await ready();
  assert.equal(queries.length,reads);
  assert.equal(await p.inputValue('#adQ'),'未提交筛选');
  await reset();

  // A new worker is registered before its first heartbeat. It should not
  // contribute a fictional agent. Later its 129 actual agents span six pages.
  await addDevice();
  assert.equal((await query('#adRefresh')).unreportedNodes,1);await wait('.adMissing');
  const many=grow();
  const all=await query('#adRefresh');
  assert.equal(all.total,134);assert.equal(all.unreportedNodes,0);
  assert.equal(all.summary.nodes,4);assert.equal(all.summary.freeSlots,15);
  const byModel=await apply({q:many[1].model});
  assert.equal(byModel.total,1);assert.equal(byModel.items[0].agent,many[1].id);
  await reset();
  const bulk={department:'!临时组',group:'!'};
  const firstPage=await apply(bulk);
  assert.equal(firstPage.total,many.length);assert.equal(firstPage.summary.freeSlots,12);
  assert.equal(firstPage.items[0].agent.length,64);
  assert.ok(await p.isDisabled('#adPrev'));
  const idsOnScreen=firstPage.items.map(r=>r.agent);
  for(let page=2;page<=6;page++){
    const next=await query('#adNext',{...bulk,page});
    idsOnScreen.push(...next.items.map(r=>r.agent));
  }
  assert.deepEqual(idsOnScreen,many.map(r=>r.id));
  assert.ok(await p.isDisabled('#adNext'));
  await query('#adPrev',{...bulk,page:5});
  await query('#adFirst',bulk);
  const roster=await query('#adRoles',{...roles,...bulk});
  assert.equal(roster.total,129);assert.equal(roster.summary.single,129);
  assert.equal(roster.summary.freeSlots,12);
  await query('#adNext',{...roles,...bulk,page:2});
  await query(role('duty-025')+' [data-ad=members]',{...bulk,role:'duty-025'});
  await wait(agent(3,many[25].id));
  await reset();
  assert.equal((await apply({group:null})).total,1);
  await wait(agent(2,'reviewer'));
  await reset();

  // Only the site administrator can change policies. An operator can prepare
  // and inspect a task but cannot inherit an older admin response.
  await delayed(()=>click('#adRefresh'),async()=>{
    await p.evaluate(()=>signOut());await query(()=>login(operator));
  });
  assert.equal(await p.locator('[data-ad=policy]').count(),0);
  assert.equal(await p.locator('.adAgent').count(),25);
  await compose(1,'writer',{...manual,desktop:false,skill:''},'ready');
  assert.deepEqual(jobs(),before);
  // Advancing the server clock past 60 s also makes the synthetic lease stale.
  // The background sweep may move it to review but never create a second job.
  advance(60_001);await p.evaluate(()=>refresh(false));await wait('#adError');
  assert.match(await text('#adError'),/60/);await hidden('.adAgent');
  const expired=await query('#adRetry');
  assert.equal(expired.summary.ready,0);
  const denied=async token=>{
    const n=queries.length;
    await p.evaluate(()=>signOut());await login(token);
    await p.evaluate(()=>{location.hash='agents';});
    await p.waitForTimeout(150);await ready();
    assert.equal(queries.length,n);
    assert.equal(await p.isVisible('a[href="#agents"]'),false);
    assert.equal(await p.locator('#adDirectory,.adAgent,.adRole,[data-ad=policy]').count(),0);
    assert.equal(await p.isVisible('#editor'),false);
  };
  await delayed(()=>click('#adRefresh'),()=>denied(viewer));
  assert.equal(await p.locator('#adDirectory,.adAgent,.adRole').count(),0);
  await denied(employee);
  assert.equal(changes.length,2);assert.equal(previews.length,3);
  const after=jobs();assert.equal(after.length,1);
  assert.equal(after[0].id,before[0].id);assert.equal(after[0].attempts,1);
  assert.ok(['running','review'].includes(after[0].status));
  assert.deepEqual(errors,[]);await p.close();
}
try{
  browser=await launchPhone(tmp);
  await exercise(false);await exercise(true);
  console.log('智能体目录通过。桌面、手机触屏、共用并发、岗位覆盖、精确派单、预检与编辑冲突、分页及账号隔离。');
}finally{
  await browser?.close();
  for(const server of servers){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
  rmSync(tmp,{recursive:true,force:true});
}
