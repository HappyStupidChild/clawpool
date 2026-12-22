// Disposable loopback cluster with synthetic job locks, role grants and usage.
// Browser POSTs are limited to read-only previews and catalog lookups.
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
const tmp=mkdtempSync(join(root,'preflight-'));
process.env.TMPDIR=tmp;
const key=()=>randomBytes(32).toString('base64url');
const admin=key(),now=Date.parse('2027-04-16T02:36:00Z');
const ids=['mini-01','mini-02','mini-03','mini-04','mini-05'];
const names=['上海内容中心','杭州创意中心','深圳运营中心','北京编辑室','广州工作室'];
const workers=Object.fromEntries(ids.map(id=>[id,key()]));
const {server,pool,fleet}=createPoolServer({admin,workers,file:':memory:',clock:()=>now,accountingEnv:{},recoveryEnv:{}});
const phone={width:414,height:896},small={width:320,height:658},desktop={width:1360,height:994};
const department='内容运营部',employeeId='editor',tag='office',skill='doc.report';
const manual={agent:'writer',byRole:true,tag,pin:'',skill,desktop:true};
const draft={agent:'writer',byRole:true,nodes:[ids[0],ids[3]],tag,skill,desktop:true};
const published={appId:'office-hub',capability:'weekly'};
const personal={employeeId,agent:'writer',byRole:true};
const prompt='请汇总本周资料，按渠道整理三条反馈。',knowledge='合成调研材料',docName='渠道调研.txt';
const description='依据审核后的公开材料生成简报。';
async function timed(promise){
  let timer;
  const failed=new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Preview response timeout')),8000);});
  try{return await Promise.race([promise,failed]);}finally{clearTimeout(timer);}
}
let browser,delay;
try{
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port,endpoint=base+'/api/dispatch/preview';
  const op=pool.access.issue({role:'operator',id:'operations'},master).token;
  const viewer=pool.access.issue({role:'viewer',id:'reader'},master).token;
  const staff=pool.access.issue({role:'employee',id:employeeId,department,agents:['main'],roles:['writer']},master).token;
  const doc=pool.access.upload(master,{kind:'knowledge',name:docName,department,data:Buffer.from(knowledge).toString('base64')});
  const api=async(path,body,token=admin,status)=>{
    const r=await fetch(base+'/api/'+path,{method:body?'POST':'GET',redirect:'error',body:JSON.stringify(body),
      headers:{authorization:'Bearer '+token,'content-type':'application/json'}});
    const result=await r.json();
    assert.ok(status?r.status===status:r.ok,path+' HTTP '+r.status+' '+(result.error||''));
    return result;
  };
  const roleAgents=[['writer-cn','writer-en'],['editor'],['content'],['report'],['translation']];
  for(const [i,id] of ids.entries()){
    const agents=[...roleAgents[i],'main'];
    fleet.heartbeat({id,instance:id,mock:false,agents,tags:[tag],slots:4,running:[],cpu:14,memory:36,acceptsAttachments:i===0,
      machine:{fingerprint:String(i+1).repeat(64),managed:true,hostname:'private-host-'+i,ready:true,gateway:true,
        checkedAt:now,skills:[],agents:agents.map(id=>({id,skills:[{name:skill,enabled:true,eligible:i!==3}]}))}});
    fleet.settings(id,{name:names[i],department:[0,2,3].includes(i)?department:'产品研发部'});
    for(const a of roleAgents[i])fleet.agentSettings(id,a,{roles:['writer'],limit:a==='writer-en'?1:4,paused:false},master.id);
  }
  const publish='最终汇总.xlsx',inputName='表格原件.xlsx',context='使用最新审核口径';
  const input=pool.access.upload(master,{kind:'file',name:inputName,department,data:'YQ=='});
  const source=await api('jobs',{agent:'main',pin:ids[0],prompt:'准备汇总附件',handoff:{publish}});
  const {job}=pool.claim(ids[0],[],true);
  assert.equal(job.id,source.id);
  pool.finish({id:ids[0],jobId:job.id,lease:job.lease,ok:true,output:'统计完成',artifact:{name:publish,data:'YQ=='}});
  const occupy=(i,agent,desktop=false)=>{
    pool.access.job(master,{agent,pin:ids[i],prompt:'模拟在途任务',desktop});
    const {job}=pool.claim(ids[i]);assert.equal(job?.agent,agent);
  };
  occupy(0,'writer-en');occupy(1,'main');occupy(2,'main',true);pool.action(ids[4],'pause');
  const app=await api('apps',{id:published.appId,name:'内容协作平台',days:30,dailyLimit:5,maxActive:1,
    capabilities:[{...draft,nodes:[ids[1],ids[2]],id:published.capability,description,approval:true,timeoutSec:300}]});
  const secrets=[admin,op,staff,viewer,app.token,...Object.values(workers)];
  const marker=()=>pool.sql('SELECT id,status,attempts FROM jobs ORDER BY rowid').all();
  const before=marker();
  assert.equal(before.length,4);
  for(const token of [viewer,staff])await api('dispatch/preview',manual,token,403);
  for(const body of [draft,published,personal])await api('dispatch/preview',body,op,403);
  await api('dispatch/preview',{...personal,agent:'unauthorized'},admin,403);
  await api('dispatch/preview',{...published,agent:'main'},admin,400);
  await api('dispatch/preview',{...draft,pin:ids[2]},admin,400);
  await api('dispatch/preview',{...manual,priority:9},admin,400);
  assert.deepEqual(marker(),before);

  browser=await launchPhone(tmp);
  for(const mobile of [false,true]){
    const viewport=mobile?phone:desktop;
    const p=await browser.newPage({viewport,isMobile:mobile,hasTouch:mobile,timezoneId:'Asia/Shanghai'});
    p.setDefaultTimeout(8000);
    const errors=[],posts=[],unexpected=[],leaks=[];
    const privateFields=[...secrets,prompt,doc.id,docName,knowledge,description,'模拟在途任务','private-host-',
      publish,inputName,input.id,source.id,context];
    const clean=text=>privateFields.every(s=>!text.includes(s)&&!text.includes(encodeURIComponent(s)));
    let offline=false;
    p.on('pageerror',e=>errors.push(e.message));
    await p.route('**/*',async route=>{
      const r=route.request();
      if(!r.url().startsWith(base+'/'))return route.abort();
      if(r.method()==='POST'&&r.url()===base+'/api/jobs/knowledge'){
        assert.deepEqual(r.postDataJSON(),{knowledge:[doc.id]});
        return route.continue();
      }
      if(!clean(r.url()+' '+(r.postData()||'')))leaks.push('unexpected private data');
      if(r.method()==='POST'&&r.url()===base+'/api/handoff/catalog'){
        assert.deepEqual(r.postDataJSON(),{kind:r.postDataJSON().kind,q:'',page:1});
        return route.continue();
      }
      if(r.method()==='GET')return route.continue();
      if(r.method()!=='POST'||r.url()!==endpoint){
        unexpected.push(r.method()+' '+new URL(r.url()).pathname);return route.abort();
      }
      posts.push(r.postDataJSON());
      if(offline){offline=false;return route.abort();}
      if(delay){
        const pending=delay;
        delay=null;
        const response=await route.fetch({maxRedirects:0});
        pending.received.resolve();
        await pending.release.promise;
        await route.fulfill({response});
        pending.done.resolve();
        return;
      }
      return route.continue();
    });
    const wait=s=>p.locator(s).first().waitFor({state:'visible'});
    const hidden=s=>p.locator(s).first().waitFor({state:'hidden'});
    const click=s=>p.locator(s).first()[mobile?'tap':'click']();
    const text=s=>p.locator(s).first().innerText();
    const count=s=>p.locator(s).count();
    const whileDelayed=async(button,change)=>{
      const pending=delay={received:Promise.withResolvers(),release:Promise.withResolvers(),done:Promise.withResolvers()};
      try{
        await click(button);await timed(pending.received.promise);
        await change();
      }finally{pending.release.resolve();}
      await timed(pending.done.promise);await p.waitForTimeout(120);
    };
    const login=async token=>{
      await p.fill('#login [name=token]',token);await click('#login [type=submit]');await wait('#shell');
      await p.waitForFunction(()=>!syncing&&!submitting);
    };
    const go=async name=>{
      const link='a[href="#'+name+'"]';
      if(await p.isVisible('nav '+link))await click('nav '+link);
      else {await click('#more');await click('#moreLinks '+link);}
      await p.waitForFunction(name=>page===name,name);
    };
    const fit=async label=>{
      const bad=await p.evaluate(()=>[document.documentElement,...document.querySelectorAll(
        '#preflightDialog[open],#preflightDialog[open] :is(div,section,article,button,p,ul,li,details,summary,h3,span,b,small),#composer[open],#editor[open],.grantEntry,.appProfile,.users,.memberAccount')]
        .filter(e=>e.clientWidth&&e.scrollWidth>e.clientWidth+2).map(e=>[e.id||e.className||e.tagName,e.scrollWidth,e.clientWidth]));
      assert.deepEqual(bad,[],label+' overflow');
    };
    const form=async selector=>p.locator(selector).evaluate(e=>({
      fields:[...new FormData(e)],requestId:e.dataset.requestId
    }));
    const field=name=>'#jobForm [name='+name+']';
    const grant=name=>'.grantEntry [name='+name+']';
    const node=id=>'.pfNode[data-node="'+id+'"]';
    const close=async(s='#pfClose')=>{await click(s);await hidden('#preflightDialog');};
    const preview=async(button,expected,scope,permitted)=>{
      const baseCount=posts.length,signature=marker();
      const [reply]=await Promise.all([p.waitForResponse(r=>r.url()===endpoint),click(button)]);
      assert.equal(reply.status(),200,'Preview for '+scope);
      const data=await reply.json();
      await wait('#pfResult');await wait('#pfNodes .pfNode');
      assert.equal(data.scope.kind,scope);
      assert.equal(posts.length,baseCount+1);
      assert.deepEqual(leaks,[]);
      assert.deepEqual(unexpected,[]);
      assert.deepEqual(posts.at(-1),expected);
      assert.ok(clean(JSON.stringify(data)) && clean(await text('#preflightDialog')));
      assert.deepEqual(marker(),signature);
      const displayed=await p.locator('#pfNodes .pfNode').evaluateAll(nodes=>nodes.map(e=>e.dataset.node));
      assert.deepEqual([...displayed].sort(),[...permitted].sort());
      assert.deepEqual(data.options.map(e=>e.id).sort(),[...permitted].sort());
      for(const item of data.options){
        await wait(node(item.id)+'[data-status='+item.availability+'][data-preferred='+item.preferred+']');
      }
      await fit(scope);
      return data;
    };
    const composer=async()=>{
      await click('#create');await wait('#jobForm');
      await p.fill(field('prompt'),prompt);
      await p.selectOption(field('byRole'),'role');
      await p.fill(field('agent'),manual.agent);await p.fill(field('tag'),tag);
      await click('#knowledgePicker summary');await click('#knowledgePicker [name=knowledge]');
      await click('#scheduling summary');await p.fill(field('skill'),skill);await click(field('desktop'));
      await p.fill(field('priority'),'7');await p.fill(field('timeoutSec'),'130');
      await p.selectOption(field('maxAttempts'),'2');await click(field('safeToReplay'));
      assert.equal(await p.isChecked('#knowledgePicker [value="'+doc.id+'"]'),true);
      await fit('composer');
    };
    await p.goto(base+'/#jobs');await login(admin);await composer();
    const original=await form('#jobForm');
    assert.equal(posts.length,0);
    const data=await preview('#jobPreflight',manual,'manual',ids);
    assert.equal(data.availability,'ready');
    assert.deepEqual(data.query,manual);
    assert.deepEqual(data.summary,{total:5,ready:2,busy:1,unavailable:2,freeSlots:2,preferred:2});
    assert.match(await text('#pfSummary'),/空闲并发/);
    const primary=data.options[0];
    assert.equal(primary.id,ids[0]);assert.equal(primary.candidate,'writer-cn');
    assert.equal(primary.agents.find(a=>a.id==='writer-en').availability,'busy');
    assert.equal(primary.agents.find(a=>a.id==='writer-cn').availability,'ready');
    assert.equal(await count(node(ids[0])+' .pfAgent'),2);
    for(const agent of roleAgents[0])await wait(node(ids[0])+' .pfAgent[data-agent='+agent+']');
    assert.match(await text(node(ids[0])+' .pfAgent[data-agent=writer-en]'),/并发已满/);
    assert.equal(await count('.pfNode[data-preferred=true]'),2);
    if(process.argv.includes('--screenshots')){
      await p.evaluate(()=>document.activeElement?.blur());await p.mouse.move(1,1);await p.waitForTimeout(420);
      const visible=await p.innerText('body');
      assert.ok(secrets.every(secret=>!visible.includes(secret)));
      await p.screenshot({path:join(import.meta.dirname,'../docs/images/preflight'+(mobile?'-mobile':'')+'.png')});
    }
    if(mobile){
      for(const size of [small,{width:375,height:812},{width:390,height:844},{width:402,height:874},{width:716,height:380},{width:820,height:935},small]){
        await p.setViewportSize(size);await fit(size.width+'px result');
      }
    }
    for(const [i,expected] of [[2,/桌面/],[3,/技能/],[4,/暂停/]]){
      if(!(await count(node(ids[i])+'[open]')))await click(node(ids[i])+' summary');
      await wait(node(ids[i])+'[open]');assert.match(await text(node(ids[i])),expected);
      await fit('expanded details');
    }
    pool.action(ids[0],'pause');
    const updated=await preview('#pfRefresh',manual,'manual',ids);
    assert.equal(updated.summary.ready,1);assert.equal(updated.summary.freeSlots,1);
    pool.action(ids[0],'resume');
    offline=true;await click('#pfRefresh');await wait('#pfRetry');await wait('#pfError');await fit('offline');
    assert.deepEqual(posts.at(-1),manual);
    const retried=await preview('#pfRetry',manual,'manual',ids);
    assert.deepEqual(retried.summary,data.summary);
    await close('#pfBack');await wait('#composer[open]');
    assert.deepEqual(await form('#jobForm'),original);
    assert.deepEqual(marker(),before);
    console.log('PASS '+(mobile?'touch':'desktop')+' role routing, equal preference, per-Agent skill/limits, exclusive desktop, refresh, retry and full draft');

    await click('#jobHandoff .handoffToggle');
    await p.fill('#jobHandoff .handoffContext',context);
    const withFile=async()=>{
      const result=await preview('#jobPreflight',{...manual,needsFiles:true},'manual',ids);
      assert.deepEqual(result.options.filter(n=>n.availability==='ready').map(n=>n.id),[ids[0]]);
      assert.match(await text('#pfResult'),/文件交接/);
      await close();
    };
    await p.fill('#jobHandoff .handoffPublish',publish);
    await withFile();
    await p.fill('#jobHandoff .handoffPublish','');
    await click('[data-handoff-id="'+source.id+'"]');
    await withFile();
    await click('[data-handoff-remove="'+source.id+'"]');
    await click('[data-handoff-kind=documents]');
    await click('[data-handoff-id="'+input.id+'"]');
    await withFile();
    await click('[data-handoff-remove="'+input.id+'"]');
    await click('#jobHandoff .handoffToggle');
    await p.selectOption(field('pin'),ids[2]);
    await fit('pinned');
    const locked=await preview('#jobPreflight',{...manual,pin:ids[2]},'manual',[ids[2]]);
    assert.equal(locked.availability,'busy');await close();
    await click(field('desktop'));
    const parallel=await preview('#jobPreflight',{...manual,pin:ids[2],desktop:false},'manual',[ids[2]]);
    assert.equal(parallel.summary.freeSlots,3);
    await close();
    await p.selectOption(field('byRole'),'agent');
    await p.fill(field('agent'),'main');
    const missingSkill='uninstalled.'+'x'.repeat(88);
    await p.fill(field('skill'),missingSkill);
    const unavailable=await preview('#jobPreflight',{agent:'main',byRole:false,tag,pin:ids[2],skill:missingSkill,desktop:false},
      'manual',[ids[2]]);
    assert.equal(unavailable.availability,'unavailable');
    assert.match(await text('#pfResult'),/技能/);
    await close();await click('#composer .dialogHead button');await click('#draftDiscard');await hidden('#composer');

    await go('apps');await wait('.appProfile');
    await click('#contextAction');await wait('#grantEditor');
    await p.fill('#editor [name=id]','weekly-draft');
    await p.fill('#editor [name=name]','简报工具');
    await p.fill(grant('capId'),'weekly-draft');
    await p.fill(grant('description'),description);
    for(const id of draft.nodes)await click(grant('node')+'[value="'+id+'"]');
    await p.selectOption(grant('routeType'),'role');
    await p.fill(grant('routeTarget'),'writer');
    await p.fill(grant('tag'),tag);await p.fill(grant('skill'),skill);
    await click(grant('desktop'));
    await p.fill(grant('timeoutSec'),'225');
    await click('#editor [data-action=capAdd]');
    await p.fill('.grantEntry:last-child [name=description]','其他能力的草稿');
    const application=await form('#editForm');
    await fit('draft');
    const draftResult=await preview('.grantEntry:first-child [data-action=capPreflight]',draft,'draft',draft.nodes);
    assert.equal(draftResult.summary.ready,1);
    assert.equal(draftResult.summary.unavailable,1);
    await close('#pfBack');
    assert.deepEqual(await form('#editForm'),application);
    assert.equal(await count('.grantEntry'),2);
    await click('#editor .dialogHead button');await hidden('#editor');

    const active='[data-action=appPreflight][data-id="'+published.appId+'"][data-capability="'+published.capability+'"]';
    const granted=[ids[1],ids[2]];
    const appUse=()=>pool.sql('SELECT lastUsedAt FROM apps WHERE id=?').get(published.appId).lastUsedAt;
    assert.equal(appUse(),null);
    const appResult=await preview(active,published,'application',granted);
    assert.equal(appUse(),null);
    assert.deepEqual(appResult.scope.limits,{dailyLimit:5,maxActive:1,today:0,active:0});
    assert.equal(appResult.scope.approval,true);
    await wait('#pfQuota[data-blocked=false]');
    assert.deepEqual(marker(),before);
    if(mobile){
      // Change availability of the grant independently of this console. A Mac
      // can be ready while the only permitted outstanding request is occupied.
      const pending=await api('v1/jobs',{capability:published.capability,prompt:'模拟申请',requestId:'fixture'},app.token);
      assert.equal(pending.status,'pending');
      const full=await preview('#pfRefresh',published,'application',granted);
      assert.equal(full.scope.limits.active,1);
      assert.equal(full.summary.ready,1);
      await wait('#pfQuota[data-blocked=true]');
      await fit('quota reached');
    }
    await close();
    const stable=marker();
    assert.equal(stable.length,before.length+(mobile?1:0));
    console.log('PASS pinned target, independent desktop lock, unavailable skill, scoped draft and published grants');

    await go('users');await wait('.users');
    const member='[data-action=memberPreflight][data-id='+employeeId+']';
    const n=posts.length;
    await click(member);await wait('#pfTarget');
    assert.equal(posts.length,n);
    assert.deepEqual(await p.locator('#pfTarget option').evaluateAll(a=>a.map(x=>x.value).filter(Boolean).sort()),
      ['agent:main','role:writer']);
    const sameDepartment=[ids[0],ids[2],ids[3]];
    await p.selectOption('#pfTarget','role:writer');
    const employee=await preview('#pfCheck',personal,'employee',sameDepartment);
    assert.equal(employee.scope.department,department);
    assert.ok((await text('#preflightDialog')).includes(department));
    assert.equal(employee.summary.freeSlots,10);
    const submitted=posts.length;
    await p.selectOption('#pfTarget','agent:main');
    await hidden('#pfResult');await hidden('#pfRefresh');
    assert.equal(posts.length,submitted);
    const direct=await preview('#pfCheck',{employeeId,agent:'main',byRole:false},'employee',sameDepartment);
    assert.ok(direct.options.every(item=>item.candidate==='main'));
    await whileDelayed('#pfRefresh',()=>p.selectOption('#pfTarget','role:writer'));
    await hidden('#pfResult');await wait('#pfCheck:enabled');
    assert.equal(await p.inputValue('#pfTarget'),'role:writer');
    await close();
    assert.deepEqual(marker(),stable);
    if(mobile){
      // The late administrator response must not surface in an employee session.
      await click(member);await wait('#pfTarget');await p.selectOption('#pfTarget','role:writer');
      await whileDelayed('#pfCheck',async()=>{await p.evaluate(()=>signOut());await login(staff);});
      assert.equal(await p.isVisible('#preflightDialog'),false);
      assert.ok(!(await p.content()).includes('writer-cn'));
      await click('#create');await wait('#composer');
      assert.equal(await p.isVisible('#jobPreflight'),false);
      await click('#composer .dialogHead button');
      await click('#logout');await login(viewer);
      assert.equal(await p.isVisible('#create'),false);
      assert.equal(await p.isVisible('#jobPreflight'),false);
      await click('#logout');await login(op);await click('#create');await wait('#jobForm');
      assert.equal(await p.inputValue(field('prompt')),'');
      await p.fill(field('agent'),'main');
      const simple={agent:'main',byRole:false,tag:'',pin:'',skill:'',desktop:false};
      await preview('#jobPreflight',simple,'manual',ids);
      // Simulate a larger fleet whose registrations are awaiting heartbeat.
      const longId='stage-'+'x'.repeat(58);
      const newNodes=[longId,...Array.from({length:16},(_,i)=>'stage-'+String(i+1).padStart(2,'0'))];
      const {invitations}=await api('invitations',{ids:newNodes});
      for(const {id,code} of invitations){
        const {token}=await api('enroll',{id,code});
        privateFields.push(token,code);
      }
      await p.setViewportSize(small);
      await click('#pfRefresh');await wait('#pfFilter');await wait('#pfMore');
      assert.equal(await count('.pfNode'),20);
      await click('#pfMore');await hidden('#pfMore');
      assert.equal(await count('.pfNode'),22);
      const sent=posts.length;
      await p.selectOption('#pfFilter','preferred');
      assert.equal(await count('.pfNode'),1);
      await p.selectOption('#pfFilter','unavailable');
      await p.fill('#pfSearch','STAGE-');
      assert.equal(await count('.pfNode'),17);
      await p.fill('#pfSearch',longId);await wait(node(longId));
      assert.match(await text(node(longId)),/心跳/);await fit('unreported long device name');
      await p.fill('#pfSearch','unknown');
      assert.equal(await count('.pfNode'),0);
      assert.equal(posts.length,sent);
      assert.deepEqual(posts.at(-1),simple);
      assert.ok(clean(await text('#preflightDialog')));
      await close();
      assert.equal(await count('[data-action=appPreflight],[data-action=memberPreflight]'),0);
      assert.deepEqual(marker(),stable);
      console.log('PASS authorized employee scope, delayed admin response on logout, employee/viewer isolation, operator preview and large fleet filters');
    }
    assert.deepEqual(leaks,[]);
    assert.deepEqual(unexpected,[]);
    assert.deepEqual(errors,[]);
    await p.close();
  }
}finally{
  delay?.release.resolve();
  await browser?.close();
  server.closeAllConnections();
  await new Promise(resolve=>server.close(resolve));
  rmSync(tmp,{recursive:true,force:true});
}
