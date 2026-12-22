// Exercise real enrollment, heartbeat, policy writes and role filtering on an
// isolated loopback controller. No production invitations or workers are used.
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';
import {releaseVersion} from '../lib/protocol.mjs';
import {launchPhone,controllerOffline} from './phone-browser.mjs';

const root=join(import.meta.dirname,'../.local/tmp');
mkdirSync(root,{recursive:true,mode:0o700});
const tmp=mkdtempSync(join(root,'node-enrollment-'));
process.env.TMPDIR=tmp;
const key=()=>randomBytes(32).toString('base64url');
const admin=key(),fixed=key(),id='mini',workerUrl='https://pool.example.invalid';
let now=Date.UTC(2027,3,15,10);
const {server,pool}=createPoolServer({admin,workers:{fixed},workerUrl,file:':memory:',
  clock:()=>now,accountingEnv:{},recoveryEnv:{}});
let browser;
try{
  const operator=pool.access.issue({id:'shift',role:'operator'},master).token;
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  async function post(path,data,token=admin){
    const r=await fetch(base+'/api/'+path,{method:'POST',redirect:'error',
      headers:{'content-type':'application/json',...(token?{authorization:'Bearer '+token}:{})},
      body:JSON.stringify(data),signal:AbortSignal.timeout(5000)});
    assert.ok(r.ok,path+' failed, HTTP '+r.status);
    return r.json();
  }
  const expected={agents:['main','writer'],tags:['reports','web'],slots:8};
  const issue={ids:[id],expected};
  const {revision}=await post('invitations/preview',issue);
  const {invitations}=await post('invitations',{...issue,revision,confirm:true,replace:false});
  const {token}=await post('enroll',{id,code:invitations[0].code},null);
  const beat=(id,token,extra={})=>post('worker/heartbeat',{id,instance:'test',mock:false,workerVersion:releaseVersion,
    running:[],cpu:20,memory:35,...expected,...extra,
    machine:{hostname:'Test Mac',fingerprint:(id==='mini'?'a':'b').repeat(64),chip:'Apple M4',
      checkedAt:now,gateway:true,ready:true,managed:true,skills:[],agents:[
        {id:'main',name:'总助',skills:[]},{id:'writer',name:'文案',skills:[]},{id:'extra',name:'质检',skills:[]}
      ]}},token);
  await beat('fixed',fixed);
  await beat(id,token,{slots:6,tags:['reports']});

  browser=await launchPhone(tmp);
  const p=await browser.newPage({viewport:{width:320,height:795},isMobile:true,hasTouch:true,serviceWorkers:'block'});
  p.setDefaultTimeout(8000);
  const errors=[],receipt=base+'/api/nodes/mini/enrollment';
  let reads=0,stale=false;
  p.on('pageerror',e=>errors.push(e.message));
  p.on('dialog',d=>d.accept());
  await p.route('**/*',async route=>{
    const r=route.request();
    if(!r.url().startsWith(base+'/'))return route.abort();
    if(r.url()===receipt){
      reads++;
      if(stale){
        const response=await route.fetch();
        return route.fulfill({json:{...await response.json(),generation:'older'}});
      }
    }
    return route.continue();
  });
  const login=async token=>{
    await p.fill('#login [name=token]',token);await p.tap('#login [type=submit]');
    await p.waitForSelector('#shell');
  };
  const ready=()=>p.waitForFunction(()=>!submitting&&!syncing);
  const fits=()=>p.evaluate(()=>[document.documentElement,...document.querySelectorAll('dialog[open],#fields,.neStage,#nodeEnrollment')]
    .every(el=>!el.clientWidth||el.scrollWidth<=el.clientWidth+2));
  const act=name=>p.tap('#nodeEnrollment [data-action='+name+']');
  async function save(path){
    const [r]=await Promise.all([p.waitForResponse(r=>r.url()===base+'/api/'+path),p.tap('#save')]);
    assert.equal(r.status(),200,path);
    await ready();
    return r.request().postDataJSON();
  }
  const current=()=>pool.nodes().find(n=>n.id===id);
  const panel=()=>p.innerText('#nodeEnrollment');
  const stages=()=>p.locator('.neStage').allInnerTexts();
  const tab='.deviceTabs [href$="/enrollment"]';
  await p.goto(base+'/#nodes/mini');await login(admin);await p.tap(tab);
  await p.waitForSelector('.neCompare.neDiff');
  const [issued,local,effective]=await stages();
  assert.match(issued,/main、writer/);assert.match(issued,/reports、web/);assert.match(issued,/8/);
  for(const card of [local,effective]){
    assert.match(card,/总助（main）/);assert.match(card,/文案（writer）/);assert.match(card,/6/);
  }
  assert.ok((await panel()).includes(workerUrl));
  assert.match(await panel(),/质检（extra）/);
  assert.ok(![admin,token,invitations[0].code].some(s=>(issued+local+effective).includes(s)));
  for(const width of [320,390,768,1024,1280,320]){
    await p.setViewportSize({width,height:795});assert.ok(await fits(),width+'px');
    if(width===1280)assert.equal(await p.locator('.neStage').evaluateAll(cards=>
      new Set(cards.map(c=>c.getBoundingClientRect().top)).size),1);
  }
  await act('settings');
  await p.selectOption('#editor [name=scope]','some');
  const agents='#agentsField [name=allowedAgents]';
  const writer='.neChoices [value=writer]',main='.neChoices [value=main]';
  await p.fill(agents,'future，writer');
  assert.ok(await p.isChecked(writer));assert.ok(!(await p.isChecked(main)));
  assert.match(await p.innerText('.neChoices'),/总助（main）/);assert.ok(await fits());
  await p.tap(writer);await p.tap(main);
  const body=await save('nodes/mini/settings');
  assert.deepEqual(body.allowedAgents,['future','main']);
  assert.deepEqual(current().allowedAgents,body.allowedAgents);
  assert.deepEqual(current().agents,['main']);
  assert.match((await stages())[2],/策略排除\s*文案（writer）/);
  await act('capacity');await p.fill('#editor [name=limit]','4');
  await save('nodes/mini/capacity');assert.equal(current().slots,4);
  await act('policy');await p.fill('#editor [name=limit]','3');
  await save('policies');assert.equal(current().slots,3);
  assert.equal(reads,1);

  // The Mac now offers a different roster. Its local default (6), node cap (4)
  // and effective limit (3) deliberately differ to catch a policy copied by mistake.
  const report={agents:['main','extra'],slots:6,tags:['reports']};
  const heartbeat=async extra=>{
    now+=1000;
    await beat(id,token,{...report,...extra});
    await p.evaluate(()=>refresh(false));
  };
  const alignPath='nodes/mini/enrollment/expectation';
  const fields='#editor input[name=fields]';
  const selectedFields=()=>p.locator(fields+':checked').evaluateAll(inputs=>inputs.map(i=>i.value).sort());
  await heartbeat();
  await act('enrollmentAlign');
  assert.deepEqual(await selectedFields(),['agents','slots','tags']);
  assert.ok(await fits(),'select changes at 320px');
  await p.tap(fields+'[value=agents]');
  await save(alignPath);
  await p.waitForFunction(()=>{
    const warning=document.querySelector('.neCompare.neDiff')?.textContent;
    return warning?.includes('智能体')&&!/标签|并发/.test(warning);
  });

  await act('enrollmentAlign');
  assert.deepEqual(await selectedFields(),['agents']);
  assert.ok(await fits(),'compare rosters at 320px');
  await save(alignPath);
  const aligned=()=>p.waitForSelector('.neCompare:not(.neDiff):has-text("与当前预期一致")');
  await aligned();
  assert.ok(await fits(),'confirmed settings at 320px');
  const original=await fetch(receipt,{headers:{authorization:'Bearer '+admin}});
  assert.equal(original.status,200);
  assert.deepEqual((await original.json()).expected,expected);
  assert.deepEqual(current().reportedAgents,report.agents);
  assert.deepEqual(current().allowedAgents,['future','main']);
  assert.deepEqual(current().agents,['main']);
  assert.equal(current().localSlots,6);assert.equal(current().cap,4);assert.equal(current().slots,3);

  // A reorder is harmless, a membership change must reopen the warning.
  await heartbeat({agents:['extra','main']});await aligned();
  await heartbeat({agents:['main']});
  assert.match(await p.innerText('.neCompare.neDiff'),/智能体/);
  await act('enrollmentReset');
  assert.ok(await fits(),'reset at 320px');
  await save(alignPath);
  await p.waitForSelector('.neCompare.neDiff:has-text("标签")');
  const readsAfterReset=reads;
  await beat(id,token);await p.evaluate(()=>refresh(false));
  assert.equal((await stages())[0],issued);assert.match((await stages())[2],/生效上限\s*3/);
  assert.match(await panel(),/三项上报与签发预期一致/);
  await controllerOffline(p,true);assert.match(await panel(),/同步中断/);
  await controllerOffline(p,false);await p.waitForSelector('#warning',{state:'hidden'});
  assert.doesNotMatch(await panel(),/同步中断/);
  now+=30000;await p.evaluate(()=>refresh(false));assert.match(await panel(),/设备离线/);
  assert.equal(reads,readsAfterReset);
  await act('nodeBatch');await p.waitForSelector('#enrollmentHistory[open]');await p.tap('#ehClose');
  await p.evaluate(()=>{location.hash='nodes/fixed/enrollment'});
  await p.waitForFunction(()=>document.querySelector('.neHistory')?.innerText.includes('静态登记'));
  assert.equal(reads,readsAfterReset);
  stale=true;
  await p.evaluate(()=>{location.hash='nodes/mini/enrollment'});
  await p.waitForSelector('[data-action=enrollmentRetry]');
  assert.doesNotMatch((await stages())[0],/reports/);
  stale=false;await act('enrollmentRetry');await p.waitForSelector('.neCompare');
  assert.equal((await stages())[0],issued);assert.equal(reads,readsAfterReset+2);
  await p.evaluate(()=>{location.hash='nodes/mini/agents/main'});
  await p.waitForSelector('.roProfile');
  assert.match(await p.innerText('.roProfile h2'),/总助（main）/);
  await p.tap('.roProfile [data-action=profile]');
  assert.match(await p.innerText('#fields'),/总助（main）/);
  await p.tap('#editor .dialogHead button');
  await p.evaluate(()=>{location.hash='nodes'});
  await p.waitForSelector('#nfList');
  assert.match(await p.textContent('#nfAgent'),/总助（main）/);
  assert.ok(await p.evaluate(()=>nodeFilter.query(pool.nodes,{q:'总助'}).length===2));
  assert.ok(await p.evaluate(()=>nodeFilter.query(pool.nodes,{q:'文案'}).length===1));
  await p.evaluate(()=>document.querySelector('#addDevice').click());
  await p.tap('#obPreset');
  await p.tap('#obKnownAgents summary');
  const enrollmentIds='#enroll [name=agents]';
  assert.equal(await p.inputValue(enrollmentIds),'main');
  assert.match(await p.innerText('#obKnownAgents'),/文案（writer）/);assert.ok(await fits());
  await p.fill(enrollmentIds,'main, future');
  await p.tap('#obKnownAgents [value=writer]');
  assert.equal(await p.inputValue(enrollmentIds),'main, future, writer');
  await p.fill('#enroll [name=ids]','preview');
  const [preview]=await Promise.all([
    p.waitForResponse(base+'/api/invitations/preview'),p.tap('#previewInvitations')
  ]);
  assert.equal(preview.status(),200);
  assert.deepEqual(preview.request().postDataJSON().expected.agents,['main','future','writer']);
  await p.waitForSelector('#obReview');
  await p.tap('#enroll .dialogHead [data-action=close]');
  await p.waitForSelector('#enroll[open]',{state:'hidden'});
  assert.deepEqual(current().allowedAgents,['future','main']);
  await p.evaluate(()=>document.querySelector('#logout').click());
  await p.evaluate(()=>{location.hash='nodes/mini/enrollment'});
  await login(operator);await p.waitForSelector('.deviceTabs');
  assert.equal(await p.locator(tab).count(),0);assert.equal(await p.locator('#nodeEnrollment').count(),0);
  assert.equal(reads,readsAfterReset+2);assert.deepEqual(errors,[]);
  console.log('PASS real enrollment, policy writes by ID, partial and full expectation updates, drift, reset, mobile, stale generation and role checks');
}finally{
  await browser?.close();
  if(server.listening)await new Promise(resolve=>server.close(resolve));
  rmSync(tmp,{recursive:true,force:true,maxRetries:3});
}
