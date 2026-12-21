// Loopback-only grants and capacity. Read-only assertions and intentional
// maintenance writes use separate in-memory controllers.
import {launchPhone} from './phone-browser.mjs';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';
import {releaseVersion} from '../lib/protocol.mjs';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import assert from 'node:assert/strict';

const root=join(import.meta.dirname,'../.local/tmp');
mkdirSync(root,{recursive:true,mode:0o700});
const tmp=mkdtempSync(join(root,'coverage-'));
process.env.TMPDIR=tmp;
const key=()=>randomBytes(32).toString('base64url');
const desktop={width:1440,height:1217},phone={width:440,height:992},small={width:320,height:658};
const nodes=['mini-01','mini-02','mini-03','mini-04'];
const names=['上海编辑室','杭州创意中心','深圳数据中心','北京数字工坊'];
const content='内容运营部',data='数据分析部';
const employeeId='lin-xia',appId='team-hub',target='brief',skill='doc.report';
const long='field-'.padEnd(64,'x'),longSkill='docs.'.padEnd(100,'q');
const endpoint='dispatch/coverage',preview='dispatch/preview';
const description='仅应用设置显示的能力描述',prompt='仅任务详情显示的模拟任务';
const servers=[];
let browser;

async function fixture(){
  const now=Date.parse('2027-04-22T10:35:40+08:00');
  const admin=key(),workers=Object.fromEntries(nodes.map(id=>[id,key()]));
  const {server,pool,fleet,apps}=createPoolServer({admin,workers,file:':memory:',clock:()=>now,
    accountingEnv:{},recoveryEnv:{}});
  servers.push(server);
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  const secrets=[admin,...Object.values(workers),description,prompt,'private-host-','private-request'];
  const clean=value=>secrets.every(secret=>!value.includes(secret)&&!value.includes(encodeURIComponent(secret)));
  const api=async(path,body,token=admin,status=200)=>{
    const r=await fetch(base+'/api/'+path,{method:'POST',headers:{authorization:'Bearer '+token,
      'content-type':'application/json'},body:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(6000)});
    assert.equal(r.status,status,path);
    const json=await r.json();
    assert.ok(clean(JSON.stringify(json)),path+' private data');
    return json;
  };
  const issue=(id,role,extra={})=>{
    const {token}=pool.access.issue({id,role,...extra},master);
    secrets.push(token);
    return token;
  };
  const operator=issue('operations','operator'),viewer=issue('observer','viewer');
  const employee=issue(employeeId,'employee',{department:content,agents:[target,'translator','archivist'],roles:[target]});
  issue('zhou-wei','employee',{department:data,roles:['analysis']});
  const rosters=[['writer','proofreader','translator'],['editor',target],['analyst',target],['reviewer','reader']];
  for(const [i,id] of nodes.entries()){
    const agents=rosters[i];
    await api('worker/heartbeat',{id,instance:'fixture-'+id,workerVersion:releaseVersion,mock:false,
      agents,slots:3,tags:['office'],memory:29,cpu:14,running:[],machine:{
        fingerprint:String(i+1).repeat(64),hostname:'private-host-'+i,ready:true,gateway:true,managed:true,
        checkedAt:now,skills:[],agents:agents.map(id=>({id,skills:[{name:skill,enabled:true,eligible:i!==1}]}))
      }},workers[id]);
    fleet.settings(id,{name:names[i],department:i===2?data:content});
    // Two members on mini-01 are a single eligible Mac. A third in another
    // department and a fourth paused member must not count as fallbacks.
    const count=i===0?2:1;
    for(const agent of agents.slice(0,count)){
      fleet.agentSettings(id,agent,{roles:i===2?['analysis',target]:[target],limit:2,paused:i===3},master.id);
    }
  }
  pool.access.job(master,{agent:'editor',pin:nodes[1],desktop:true,prompt});
  assert.equal(pool.claim(nodes[1]).job?.agent,'editor');
  const app=(id,name,capabilities,extra={})=>{
    const {token}=apps.issue({id,name,capabilities:capabilities.map(rule=>({description,...rule})),...extra});
    secrets.push(token);
    return token;
  };
  const workflow=app(appId,'内容工作流',[
    {id:'weekly',nodes:[nodes[0],nodes[1],nodes[3]],agent:target,byRole:true,approval:false,skill,tag:'office'},
    {id:'layout',nodes:[nodes[1]],agent:target,approval:true,desktop:true}
  ]);
  const crm=app('crm','客户工作台',[{id:'summary',nodes:[nodes[2]],agent:'analyst',approval:true}],{dailyLimit:1});
  apps.submit(apps.authenticate('Bearer '+crm),{requestId:'private-request',capability:'summary',prompt});
  const extend=()=>{
    issue('sales-desk','employee',{department:content,agents:Array.from({length:16},(_,i)=>'agent-'+(i+1))});
    issue(long,'employee',{department:'企'.repeat(64),roles:[long]});
    app(long,'报表平台',[{id:long,nodes:[nodes[3]],agent:long,skill:longSkill,tag:long}]);
  };
  const marker=()=>({
    jobs:pool.sql('SELECT id,status,attempts,node FROM jobs ORDER BY id').all(),
    apps:pool.sql('SELECT id,lastUsedAt,dailyLimit,maxActive FROM apps ORDER BY id').all(),
    nodes:pool.nodes().map(n=>[n.id,n.paused,n.maintenance,n.active]),
    audit:pool.sql('SELECT count(*) n FROM audits').get().n
  });
  for(const token of [employee,operator,viewer])await api(endpoint,{},token,403);
  for(const token of [workflow,workers[nodes[0]]])await api(endpoint,{},token,401);
  return {base,admin,operator,viewer,employee,clean,marker,extend};
}

const baseCounts={all:8,unavailable:1,single:6,multiple:1,ready:6,busy:1,quota:1,approval:2};
const simulated={...baseCounts,lost:2,affected:3,unavailable:3,single:5,multiple:0,ready:4};
const row=(owner,agent,role=false,capability='')=>'.cvRow[data-owner="'+owner+'"][data-agent="'+agent+
  '"][data-role="'+role+'"][data-capability="'+capability+'"]';
const personal=row(employeeId,target,true),direct=row(employeeId,target);
const translation=row(employeeId,'translator'),workflow=row(appId,target,true,'weekly');
const busy=row(appId,target,false,'layout'),quota=row('crm','analyst',false,'summary');
const badge=state=>'#cvSummary [data-state="'+state+'"]';
async function timed(promise){
  let timer;
  try{
    return await Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Coverage response timeout')),8000);})]);
  }finally{clearTimeout(timer);}
}

async function exercise(mobile){
  const {base,admin,operator,viewer,employee,clean,marker,extend}=await fixture();
  const before=marker();
  const p=await browser.newPage({viewport:mobile?phone:desktop,hasTouch:mobile,isMobile:mobile,
    timezoneId:'Asia/Shanghai',serviceWorkers:'block'});
  p.setDefaultTimeout(9000);
  const url=part=>base+'/api/'+part,errors=[],reads=[];
  let fail=false,delayed=null,offline=false;
  p.on('pageerror',e=>errors.push(e.message));
  await p.route('**/*',async route=>{
    const req=route.request(),address=req.url();
    if(!address.startsWith(base+'/')){errors.push('Unexpected network request');return route.abort();}
    if(!clean(address+' '+(req.postData()||'')))errors.push('Private field in a request');
    if(offline&&address===url('state'))return route.abort();
    // Simulate an administrator receiving new grants before the phone's next
    // roster sync. The fresh coverage response must be sufficient to preview.
    if(mobile&&address===url('state')){
      const reply=await route.fetch({maxRedirects:0});
      const json=await reply.json();
      if(json.users)json.users=json.users.filter(user=>user.id!==employeeId);
      return route.fulfill({response:reply,json});
    }
    if(req.method()==='POST'&&address===url(endpoint)){
      reads.push(req.postDataJSON());
      if(fail){fail=false;return route.abort();}
      if(delayed){
        const hold=delayed;delayed=null;
        const reply=await route.fetch({maxRedirects:0});
        hold.arrived.resolve(reply.ok());await hold.release.promise;
        await route.fulfill({response:reply});hold.done.resolve();return;
      }
    }else if(req.method()!=='GET'&&!(req.method()==='POST'&&address===url(preview))){
      errors.push('Unexpected write '+new URL(address).pathname);return route.abort();
    }
    return route.continue();
  });
  const click=selector=>p.locator(selector).first()[mobile?'tap':'click']();
  const wait=selector=>p.locator(selector).first().waitFor({state:'visible'});
  const hidden=selector=>p.locator(selector).first().waitFor({state:'hidden'});
  const ready=()=>p.waitForFunction(()=>!syncing&&!submitting);
  const navigate=hash=>p.evaluate(hash=>{location.hash=hash;},hash);
  const event=type=>p.evaluate(type=>window.dispatchEvent(new Event(type)),type);
  const login=async token=>{
    await p.fill('#login [name=token]',token);await click('#login [type=submit]');await wait('#shell');await ready();
  };
  const delay=async inspect=>{
    const hold=delayed={arrived:Promise.withResolvers(),release:Promise.withResolvers(),done:Promise.withResolvers()};
    try{await click('#cvSearch');assert.ok(await timed(hold.arrived.promise));await inspect();}
    finally{hold.release.resolve();}
    await timed(hold.done.promise);await p.waitForTimeout(120);
  };
  const fit=async label=>{
    const issues=await p.evaluate(()=>[document.documentElement,...document.querySelectorAll(
      '#workspace,#cvPage,#cvPage :is(form,label,article,div,p,section,button,a,small,span,b,strong,details,summary),dialog[open],dialog[open] :is(form,article,details,summary,div,button,p,small,strong,label,section,ul,li)')]
      .filter(e=>e.clientWidth&&e.scrollWidth>e.clientWidth+2).map(e=>[e.id||e.className||e.tagName,e.scrollWidth,e.clientWidth]));
    assert.deepEqual(issues,[],label+' overflow');
  };
  const shot=async()=>{
    if(!process.argv.includes('--screenshots'))return;
    await p.evaluate(()=>{document.activeElement?.blur();scrollTo(0,0);});
    await p.mouse.move(1,1);await p.waitForTimeout(450);
    assert.ok(clean(await p.innerText('body')));
    await p.screenshot({path:join(import.meta.dirname,'../docs/images/coverage'+(mobile?'-mobile':'')+'.png')});
  };
  const response=async(part,trigger,sent)=>{
    const [reply]=await Promise.all([p.waitForResponse(r=>r.url()===url(part)),
      typeof trigger==='string'?click(trigger):trigger()]);
    assert.equal(reply.status(),200,part);
    assert.deepEqual(reply.request().postDataJSON(),sent);
    const body=await reply.json();
    assert.ok(clean(JSON.stringify(body)));
    return body;
  };
  const query=async(trigger,criteria={},counts={})=>{
    const expected={q:'',kind:'',owner:'',target:'',filter:'',exclude:[],page:1,...criteria};
    const body=await response(endpoint,trigger,expected);
    assert.equal(body.page,expected.page);assert.equal(body.pageSize,20);
    assert.deepEqual(body.exclude,expected.exclude);
    assert.equal(body.total,body.counts[expected.filter||'all']);
    for(const [key,value] of Object.entries(counts))assert.equal(body.counts[key],value,key);
    await wait('#cvSummary');await ready();
    await p.waitForFunction(items=>{
      const rows=Array.from(document.querySelectorAll('#cvRows .cvRow'),el=>el.dataset);
      return rows.length===items.length&&rows.every((r,i)=>{
        const a=items[i];
        return r.role===String(a.byRole)&&+r.eligible===a.after.eligible&&r.availability===a.after.availability&&
          ['kind','owner','capability','agent','lost','affected','quota','approval'].every(k=>r[k]===String(a[k]));
      });
    },body.items);
    const actual=await p.evaluate(()=>Object.fromEntries(Array.from(
      document.querySelectorAll('#cvSummary [data-state]'),e=>[e.dataset.state,e.querySelector('strong').textContent])));
    for(const state of Object.keys(expected.exclude.length?simulated:baseCounts))
      assert.equal(actual[state],String(body.counts[state]),state);
    assert.equal(await p.getAttribute(badge(expected.filter||'all'),'aria-pressed'),'true');
    assert.equal(await p.isVisible('#cvSimulation'),!!expected.exclude.length);
    assert.ok(clean(await p.textContent('#cvPage')));
    assert.equal(p.url(),base+'/#coverage');
    return body;
  };
  const search=async criteria=>{
    if(!await p.isVisible('#cvKind'))await click('#cvToggle');
    await p.fill('#cvQ',criteria.q||'');await p.fill('#cvOwner',criteria.owner||'');
    await p.selectOption('#cvKind',criteria.kind||'');await p.selectOption('#cvTarget',criteria.target||'');
    await hidden('.cvRow');
    return query('#cvSearch',criteria);
  };
  const inspect=async(selector,sent,status,check)=>{
    const control=p.locator(selector+' .cvCheck');
    assert.equal(await control.getAttribute('aria-haspopup'),'dialog');
    const label=await control.getAttribute('aria-label');
    for(const part of ['实际预检',sent.employeeId||sent.appId,sent.agent||sent.capability])assert.ok(label.includes(part));
    await response(preview,selector+' .cvCheck',sent);
    await wait('#pfResult[data-status="'+status+'"]');
    assert.ok(clean(await p.textContent('#preflightDialog')));
    if(sent.employeeId){
      assert.equal(await p.innerText('#pfResult .pfRoute h3'),(sent.byRole?'岗位':'智能体')+' · '+sent.agent);
      assert.ok((await p.innerText('#pfResult .pfNote')).includes(sent.employeeId));
      assert.ok(await p.isHidden('#pfChoose'));
    }
    if(check)await check();
    await fit('live preview');
    await click('#pfBack');await hidden('#preflightDialog');await wait(selector);
  };

  await p.goto(base+'/#nodes');await login(admin);
  await query('#cvNodes',{},baseCounts);
  await hidden(badge('lost'));await hidden(badge('affected'));
  await wait(personal+'[data-eligible="2"]');await wait(direct+'[data-eligible="1"]');
  await wait(busy+'[data-availability=busy]');await wait(quota+'[data-quota=true][data-availability=ready]');
  assert.match(await p.textContent(workflow),/doc\.report/);
  assert.match(await p.textContent(busy),/独占桌面/);
  await fit('initial');
  const remove={exclude:[nodes[0]]};
  const pick=id=>'[data-cv-node="'+id+'"]';
  await click('#cvChoose');await wait('#cvPicker');assert.ok(await p.isDisabled('#cvApply'));
  await p.fill('#cvFind',names[0]);await click(pick(nodes[0]));await hidden(pick(nodes[1]));
  await p.fill('#cvFind',data);await hidden(pick(nodes[0]));await wait(pick(nodes[2]));
  assert.match(await p.textContent('#cvCount'),/隐藏.*1/);
  await fit('Mac selection');await query('#cvApply',remove,simulated);
  await wait(translation+'[data-lost=true]');await wait(workflow+'[data-lost=true]');
  await wait(personal+'[data-affected=true][data-eligible="1"]');
  await wait(row(employeeId,'archivist')+'[data-lost=false][data-availability=unavailable]');
  assert.match(await p.textContent(workflow),/mini-01/);
  await fit('simulation');await shot();
  if(mobile)await p.setViewportSize(small);
  await click('#cvGuide summary');await fit('explanation');await click('#cvGuide summary');
  await click('#cvChoose');await wait('#cvPicker');await fit('Mac selection');
  assert.ok(await p.isChecked(pick(nodes[0])));
  await click('#cvNone');assert.ok(await p.isDisabled('#cvApply'));
  await click('#cvCancel');await hidden('#cvPicker');
  await wait(workflow+'[data-lost=true]');
  for(const filter of ['busy','quota','approval','single','ready','unavailable','affected','lost']){
    const body=await query(badge(filter),{...remove,filter},simulated);
    assert.equal(body.items.length,simulated[filter]);
  }
  await inspect(workflow,{appId,capability:'weekly'},'ready',async()=>{
    await wait('.pfNode[data-node=mini-01][data-status=ready]');
    assert.equal(await p.locator('.pfNode[data-node=mini-01] .pfAgent').count(),2);
    assert.equal(await p.locator('.pfNode[data-node=mini-03]').count(),0);
  });
  await wait(workflow+'[data-lost=true]');await query('#cvClear',{},baseCounts);
  await query(badge('multiple'),{filter:'multiple'},baseCounts);
  await inspect(personal,{employeeId,agent:target,byRole:true},'ready');
  await query(badge('all'),{},baseCounts);
  await inspect(direct,{employeeId,agent:target,byRole:false},'ready');
  await inspect(quota,{appId:'crm',capability:'summary'},'ready',()=>wait('#pfQuota[data-blocked=true]'));
  await inspect(busy,{appId,capability:'layout'},'busy');
  assert.equal((await search({q:skill,owner:appId,kind:'application',target:'role'})).total,1);
  await wait(workflow);await fit('search');
  assert.equal((await search({owner:employeeId,q:content,target:'agent',kind:'employee'})).total,3);
  assert.equal((await search({q:'weekly',kind:'employee'})).total,0);
  await fit('empty search');await query('#cvAll',{},baseCounts);
  const readCount=reads.length;
  await p.fill('#cvQ','cp_'+'x'.repeat(43));await click('#cvSearch');await wait('#cvError');
  await hidden('.cvRow');assert.equal(reads.length,readCount);
  await query('#cvReset',{},baseCounts);

  await click('#cvBack');await wait('#cvNodes');
  for(const id of nodes.slice(0,2))await click('[data-select-node="'+id+'"]');
  const pair={exclude:nodes.slice(0,2)};
  await query('#cvBatch',pair,{...simulated,lost:5,affected:5,ready:2,busy:0,single:2,unavailable:6});
  await fit('two Macs');
  await navigate('apps');await wait('#cvApps');
  const contrast=await p.locator('#cvApps').evaluate(link=>{
    const light=color=>color.match(/\d+/g).slice(0,3).map(Number).reduce((sum,c,i)=>{
      const s=c/255;
      return sum+[.2126,.7152,.0722][i]*(s<=.04045?s/12.92:((s+.055)/1.055)**2.4);
    },0);
    const {backgroundColor,color}=getComputedStyle(link);
    const a=light(backgroundColor),b=light(color);
    return (Math.max(a,b)+.05)/(Math.min(a,b)+.05);
  });
  assert.ok(contrast>=4.5,'application coverage link is readable');
  await query('#cvApps',{},baseCounts);
  await click('#cvBack');await wait('#cvApps');await navigate('users');await wait('#cvUsers');
  await query('#cvUsers',{},baseCounts);
  assert.deepEqual(marker(),before);
  extend();
  const after=marker(),all={all:26,unavailable:19};
  const first=await query('#cvRefresh',{},all);
  assert.equal(first.items.length,20);assert.ok(await p.isDisabled('#cvPrev'));
  await fit('long scope and first page');
  if(!mobile){
    for(const width of [401,620,621,740,768,880,881,1024,1180]){
      await p.setViewportSize({width,height:820});
      await fit(width+'px');
    }
    await p.setViewportSize(desktop);
  }
  const second=await query('#cvNext',{page:2},all);
  assert.equal(second.items.length,6);assert.ok(await p.isDisabled('#cvNext'));
  const ids=[...first.items,...second.items].map(i=>[i.kind,i.owner,i.capability,i.agent,i.byRole].join(':'));
  assert.equal(new Set(ids).size,26);
  await query('#cvPrev',{},all);
  fail=true;
  await click('#cvRefresh');await wait('#cvError');await hidden('.cvRow');
  await query('#cvRetry',{},all);
  const scoped={q:skill};
  await delay(()=>search(scoped));
  assert.equal(await p.locator('.cvRow').count(),1);await wait(workflow);
  await delay(async()=>{
    offline=true;await event('offline');await hidden('.cvRow');await hidden('#cvResults');
    assert.ok(await p.isDisabled('#cvChoose'));
  });
  assert.equal(await p.locator('.cvRow').count(),0);
  await ready();offline=false;await query(()=>event('online'),scoped);await wait(workflow);
  await click('#cvChoose');await wait('#cvPicker');await event('pagehide');
  await hidden('#cvPicker');await hidden('#cvResults');
  await query(()=>p.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true}))),scoped);

  const restricted=async token=>{
    const start=reads.length;
    await p.evaluate(()=>signOut());await login(token);
    await p.waitForFunction(()=>page!=='coverage');
    const adminOnly='#cvPage,#cvNodes,#cvUsers,#cvApps,#cvBatch,#preflightDialog,.cvRow,#cvPicker';
    assert.equal(await p.locator(adminOnly).count(),0);
    await navigate('nodes');await p.waitForFunction(()=>location.hash==='#nodes'&&['nodes','jobs'].includes(page));
    assert.equal(await p.locator(adminOnly).count(),0);
    await navigate('coverage');await p.waitForFunction(()=>['overview','jobs'].includes(page));
    assert.equal(await p.locator(adminOnly).count(),0);
    assert.equal(reads.length,start);
  };
  await delay(()=>restricted(operator));
  assert.equal(await p.locator('#cvPage,.cvRow').count(),0);
  await restricted(viewer);await restricted(employee);
  assert.deepEqual(marker(),after);assert.deepEqual(errors,[]);
  await p.close();
}

// Deliberate writes in a separate in-memory controller. The report can
// navigate to maintenance, but cannot submit its own intake changes.
async function maintain(){
  const {base,admin,marker}=await fixture(),before=marker();
  const p=await browser.newPage({viewport:small,isMobile:true,hasTouch:true,serviceWorkers:'block'});
  const errors=[],calls=[],selected=nodes.slice(0,2);
  const mtPreview='nodes/maintenance/preview',pause='nodes/maintenance/confirm-pause',resume='nodes/intake';
  const tap=sel=>p.locator(sel).first().tap();
  const wait=sel=>p.waitForSelector(sel,{state:'visible'});
  const checkSelection=async()=>{
    const list=await p.locator('[data-select-node]:checked').evaluateAll(rows=>rows.map(el=>el.dataset.selectNode));
    assert.deepEqual(list.sort(),selected);
  };
  p.setDefaultTimeout(12000);
  p.on('pageerror',e=>errors.push(e.message));
  await p.route('**/*',async route=>{
    const req=route.request(),address=req.url();
    if(!address.startsWith(base+'/')){errors.push('External request');return route.abort();}
    if(req.method()==='GET')return route.continue();
    const path=address.slice((base+'/api/').length);
    if(req.method()!=='POST'||![endpoint,mtPreview,pause,resume].includes(path)){
      errors.push('Unexpected request '+path);return route.abort();
    }
    const body=req.postDataJSON();
    calls.push({path,body});
    return route.continue();
  });
  await p.goto(base+'/#nodes');
  await p.fill('#login [name=token]',admin);await tap('#login [type=submit]');await wait('#nfList');
  for(const id of selected)await tap('[data-select-node="'+id+'"]');
  const assess=async()=>{
    assert.equal(await p.innerText('#cvBatch'),'移出影响评估');
    await tap('#cvBatch');await wait('#cvResults');
    await p.waitForFunction(()=>!document.querySelector('#cvMaintain').disabled);
    assert.match(await p.innerText('#cvScenario'),/移出影响评估.*2 台/);
    assert.doesNotMatch(await p.innerText('#cvPage'),/模拟移出|退出模拟/);
  };
  await assess();
  // A stale report cannot even transfer the selection for a new check.
  assert.equal(await p.evaluate(()=>{
    pool.now+=60001;coverageSession.sync();
    return document.querySelector('#cvMaintain').disabled;
  }),true);
  assert.match(await p.textContent('#cvNextStep'),/过期/);
  await tap('#cvRefresh');
  await p.waitForFunction(()=>!document.querySelector('#cvMaintain').disabled);
  await p.fill('#cvQ','team-hub');assert.ok(await p.isDisabled('#cvMaintain'));
  await tap('#cvSearch');
  await p.waitForFunction(()=>!document.querySelector('#cvMaintain').disabled);
  await tap('#cvMaintain');await wait('#mtReport');await checkSelection();
  assert.equal(new URL(p.url()).hash,'#nodes');
  assert.equal(await p.locator('#mtNodes .mtNode').count(),2);
  assert.ok(await p.isDisabled('#mtPause'));
  await tap('#mtBack');await wait('#nfList');await checkSelection();
  assert.deepEqual(marker(),before);
  await assess();
  await tap('#cvMaintain');await wait('#mtReport');
  await tap('#mtConsent');assert.deepEqual(marker(),before);
  await tap('#mtPause');await wait('#mtTracking');
  const paused=marker();
  assert.deepEqual(paused.nodes.filter(n=>n[1]).map(n=>n[0]).sort(),selected);
  assert.deepEqual(paused.jobs,before.jobs);
  assert.equal(paused.audit,before.audit+selected.length);
  await tap('#mtBack');await wait('#nfList');await checkSelection();
  await assess();assert.equal(await p.innerText('#cvMaintain'),'查看排空状态');
  assert.match(await p.innerText('#cvNextStep'),/已暂停接单.*恢复接单/);
  await tap('#cvMaintain');await wait('#mtTracking');await tap('#mtBack');
  p.once('dialog',dialog=>dialog.accept());
  const reply=p.waitForResponse(base+'/api/'+resume);
  await tap('[data-action=batchResume]');assert.ok((await reply).ok());
  await p.waitForFunction(()=>!submitting);
  const restored=marker();
  assert.deepEqual(restored.nodes,before.nodes);
  assert.deepEqual(restored.jobs,before.jobs);
  assert.equal(restored.audit,before.audit+2*selected.length);
  assert.deepEqual(calls.filter(c=>[pause,resume].includes(c.path)).map(c=>c.path),[pause,resume]);
  for(const {path,body} of calls.filter(c=>c.path!==endpoint)){
    assert.deepEqual(body.ids.sort(),selected);
    if(path===pause)assert.equal(body.confirm,true);
    if(path===resume)assert.equal(body.paused,false);
  }
  assert.deepEqual(errors,[]);
  await p.close();
  console.log('PASS 320px coverage review, stale guard, fresh maintenance preview, consent, audited pause and resume');
}

try{
  browser=await launchPhone(tmp);
  await maintain();
  await exercise(false);await exercise(true);
  console.log('授权覆盖通过。桌面与 320px 手机、26 项授权、移出影响评估、同名岗位与智能体、实际预检、只读隔离、断网和换号。');
}finally{
  await browser?.close();
  for(const server of servers){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
  rmSync(tmp,{recursive:true,force:true});
}
