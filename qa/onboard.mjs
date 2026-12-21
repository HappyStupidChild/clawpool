// Synthetic enrollment only. Two independent in-memory controllers on loopback,
// no real Worker, generated credentials never leave this process or the test page.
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
const tmp=mkdtempSync(join(root,'onboard-'));
process.env.TMPDIR=tmp;
const key=()=>randomBytes(32).toString('base64url');
const admin=key(),workerUrl='https://192.168.1.50:9443';
let now=Date.parse('2027-04-08T03:30:00Z');
const mobileUrl='https://192.168.1.50:19445',appUrl='https://agent.test.invalid:19444';
const settings={admin,appUrl,mobileUrl,clock:()=>now,file:':memory:',workers:{'mini-01':key()},workerUrl,recoveryEnv:{},accountingEnv:{}};
const {server,pool}=createPoolServer(settings);
const {server:demo}=createPoolServer({...settings,demo:true});
const listen=async s=>{
  s.listen(0,'127.0.0.1');
  await once(s,'listening');
  return 'http://127.0.0.1:'+s.address().port;
};
const phone={width:390,height:844},desktop={width:1360,height:980};
const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};};
let browser,gate;
try {
  const base=await listen(server),demoBase=await listen(demo);
  const operator=pool.access.issue({id:'shift',role:'operator'},master).token;
  const call=async(path,body,auth=admin)=>{
    const r=await fetch(base+'/api/'+path,{redirect:'error',method:body?'POST':'GET',
      headers:{authorization:'Bearer '+auth,'content-type':'application/json'},body:JSON.stringify(body)});
    assert.ok(r.ok,'Unexpected HTTP '+r.status+' for '+path);
    return r.json();
  };
  const preIssue=async ids=>(await call('invitations',{ids})).invitations;
  pool.sql('INSERT INTO retired(id) VALUES(?)').run('mini-02');
  const [registered]=await preIssue(['mini-03','mini-04']);
  await call('enroll',registered);
  now+=31*60_000;
  const [older]=await preIssue(['mini-05']);
  browser=await launchPhone(tmp);
  const p=await browser.newPage({viewport:phone,isMobile:true,hasTouch:true,timezoneId:'Asia/Shanghai'});
  p.setDefaultTimeout(8000);
  const errors=[],posts=[];
  let intercept=null,demoCalls=0,dropSync=false;
  p.on('pageerror',e=>errors.push(e.name));
  const prompts=[];
  let leave=false;
  p.on('dialog',d=>{
    prompts.push(d.message());
    return leave?d.accept():d.dismiss();
  });
  const confirmExit=async(action,expected,yes=false)=>{
    assert.equal(prompts.length,0);
    leave=yes;
    try{
      await action();
      assert.equal(prompts.length,1);
      assert.match(prompts.shift(),expected);
    }finally{leave=false;}
  };
  const escape=()=>p.keyboard.press('Escape');
  const dismiss=()=>click('#enroll [data-action=close]');
  // No system clipboard is used, even if the headless browser has permission.
  await p.addInitScript(()=>Object.defineProperty(navigator,'clipboard',{value:{
    writeText:async value=>{window.fixtureCopy=value;}
  }}));
  await p.route('**/*',async route=>{
    const r=route.request(),url=r.url();
    if(url.startsWith(demoBase+'/')){
      if(url.startsWith(demoBase+'/api/invitations'))++demoCalls;
      return route.continue();
    }
    if(!url.startsWith(base+'/'))return route.abort();
    if(dropSync&&url===base+'/api/state')return route.abort();
    if(r.method()==='POST'&&url.startsWith(base+'/api/invitations')){
      const preview=url.endsWith('/preview');
      posts.push({preview,data:r.postDataJSON()});
      if(intercept&&!preview){
        const action=intercept;
        intercept=null;
        const response=await route.fetch();
        if(!response.ok())throw Error('Synthetic issue rejected');
        if(action==='lose')return route.abort();
        action.enter.resolve();
        await action.release.promise;
        await route.fulfill({response});
        action.done.resolve();
        return;
      }
    }
    return route.continue();
  });
  const wait=s=>p.waitForSelector(s,{state:'visible'}),hidden=s=>p.waitForSelector(s,{state:'hidden'});
  const click=s=>p.locator(s).first()[process.argv.includes('--webkit')?'tap':'click'](),fill=(s,v)=>p.locator(s).fill(String(v));
  const text=s=>p.locator(s).first().innerText();
  const input=name=>'#enroll [name="'+name+'"]';
  const ticket=id=>'#invitations [data-ticket="'+id+'"]';
  const enrollButton='.welcome [data-action=firstConnect],#addDevice:visible';
  const login=async token=>{
    await fill('#login [name=token]',token);
    await click('#login [type=submit]');await wait('#shell');
  };
  const open=async id=>{
    await click(enrollButton);
    await wait('#enrollForm');
    if(id)await fill(input('ids'),id);
  };
  const preview=async()=>{await click('#previewInvitations');await wait('#obReview');};
  const close=async()=>{
    await click('#enroll [data-action=close]');
    await hidden('#enroll');
    await p.waitForFunction(()=>!document.querySelector('#invitations').childElementCount);
  };
  const refresh=async()=>{await p.evaluate(()=>refresh(false));};
  const fits=async stage=>{
    const bad=await p.evaluate(()=>[document.documentElement,...document.querySelectorAll(
      '#enroll,#enroll :is(form,div,p,ul,li,dl,dt,dd,article,button,details,pre,.ticketCode)')]
      .filter(el=>el.clientWidth&&el.scrollWidth>el.clientWidth+2).map(el=>el.id||el.className||el.tagName));
    assert.deepEqual([...new Set(bad)],[],stage+' horizontal layout');
  };
  const issueCount=()=>posts.filter(r=>!r.preview).length;
  await p.goto(base);
  await login(admin);
  await click('#quickOpen');await fill('#quickQ','接入地址');
  await click('[data-quick-id=endpoints]');await wait('#endpointList');
  await p.setViewportSize({width:320,height:568});
  for(const [id,value] of Object.entries({epWorker:workerUrl,epMobile:mobileUrl,epApp:appUrl})){
    assert.equal(await text('#'+id),value);
    await click('#endpointList [data-id="'+id+'"]');
    assert.equal(await p.evaluate(()=>window.fixtureCopy),value);
  }
  assert.ok(await p.evaluate(()=>[document.documentElement,...document.querySelectorAll('#endpointList,#endpointList *')]
    .every(el=>!el.clientWidth||el.scrollWidth<=el.clientWidth+2)));
  await click('#editor .dialogHead button');await hidden('#editor');
  await p.setViewportSize(phone);
  await p.evaluate(()=>{location.hash='overview';});
  await p.waitForFunction(()=>page==='overview');
  await open('Camera, camera');
  assert.ok(await p.isChecked('#obDiscover'));
  assert.ok(await p.isHidden('#obPresetFields'));
  for(const key of ['agents','slots','tags'])assert.ok(await p.isDisabled(input(key)));
  assert.equal(await p.isVisible('#obHistory'),true);
  const invalid=async()=>{
    const n=posts.length;await click('#previewInvitations');await wait('#enrollError:not(:empty)');
    assert.equal(posts.length,n);
  };
  await invalid();
  await fill(input('ids'),'mini-06');
  await p.selectOption(input('network'),'wan');
  await fill(input('endpoint'),'http://192.168.1.60:9443');
  await invalid();
  await fill(input('endpoint'),'https://workers.example.org/access');
  await invalid();
  await fill(input('endpoint'),'https://wrong$host.example.org');await invalid();
  for(const wrong of [appUrl.toUpperCase()+'/',mobileUrl+'/']){
    await fill(input('endpoint'),wrong);await invalid();
    assert.ok((await text('#enrollError')).includes(workerUrl));
    assert.equal(await p.getAttribute(input('endpoint'),'aria-invalid'),'true');
  }
  // The role of an address comes from the configured origin, not its port.
  await fill(input('endpoint'),'https://workers.example.org:19445');
  await preview();
  assert.deepEqual(posts.at(-1).data,{ids:['mini-06'],setup:{discover:true,names:['']}});
  await click('#obEdit');await click('#obPreset');
  await fill(input('endpoint'),'https://workers.example.org');
  await fill(input('agents'),'prototype');
  await invalid();
  await fill(input('agents'),'main, writer，research');
  await p.setViewportSize({width:320,height:568});
  for(const [name,value,corrected] of [['slots','65','4'],['tags','中文','web,report']]){
    await fill(input(name),value);await invalid();
    const field=p.locator(input(name));
    assert.equal(await field.getAttribute('aria-invalid'),'true');
    assert.equal(await field.getAttribute('aria-errormessage'),'enrollError');
    await p.waitForFunction(name=>{
      const field=document.querySelector('#enrollForm [name="'+name+'"]');
      const bounds=document.querySelector('#enroll').getBoundingClientRect();
      return field===document.activeElement&&[field,document.querySelector('#enrollError')].every(el=>{
        const box=el.getBoundingClientRect();
        return box.top>=bounds.top&&box.bottom<=bounds.bottom;
      });
    },name);
    await fits(name+' error');
    await fill(input(name),corrected);
    assert.equal(await field.getAttribute('aria-invalid'),null);
    await hidden('#enrollError');
  }
  await fill(input('ids'),'mini-06,mini-07');
  await p.selectOption(input('network'),'local');
  assert.equal(await p.inputValue(input('endpoint')),'http://127.0.0.1:4310');
  await preview();
  assert.match(await text('#obReview'),/127\.0\.0\.1:4310/);
  assert.match(await text('#obLocal'),/同机测试.*其他 Mac.*局域网或 VPN.*跨网 HTTPS/);
  await fits('local address warning');
  await click('#obEdit');
  await p.setViewportSize(phone);
  await p.selectOption(input('network'),'wan');
  assert.equal(await p.inputValue(input('endpoint')),'https://workers.example.org');
  await p.selectOption(input('network'),'lan');
  assert.equal(await p.isChecked(input('internal')),true);
  await click('#obGenerate');
  await fill(input('count'),'101');
  assert.equal(await p.isDisabled('#obFill'),true);
  await fill(input('prefix'),'lab-');await fill(input('start'),0);await fill(input('count'),100);await fill(input('padding'),3);
  assert.match(await text('#obSample'),/lab-000 至 lab-099/);
  await click('#obFill');
  await preview();
  assert.equal(await p.locator('#obReview li').count(),100);
  assert.equal(await p.locator('#obLocal').count(),0);
  await fits('100 ids');
  await click('#obEdit');await click('#obGenerate');
  await fill(input('prefix'),'mini-');await fill(input('start'),1);await fill(input('count'),9);await fill(input('padding'),2);
  await fits('generator');
  await click('#obFill');
  assert.equal(await p.inputValue(input('ids')),Array.from({length:9},(_,i)=>'mini-0'+(i+1)).join(', '));
  await preview();
  const states=['静态配置','已退役','已登记','旧码已过期','已有有效码','新节点'];
  for(const [i,state] of states.entries())assert.ok((await text('[data-check-id="mini-0'+(i+1)+'"]')).includes(state));
  assert.equal(await p.locator('#issue').count(),0);
  await fits('mixed states');
  await click('#obRemove');await wait('#obReplace');
  await fits('replace');
  assert.ok(await p.isDisabled('#issue'));
  assert.equal(issueCount(),0);
  assert.equal(await p.locator('#obReview li').count(),6);
  const expected={agents:['main','writer','research'],slots:4,tags:['web','report']};
  assert.deepEqual(posts.at(-1).data,{ids:['mini-04','mini-05','mini-06','mini-07','mini-08','mini-09'],expected});
  if(process.argv.includes('--screenshots')){
    // Only the pre-issue review. No invitation code has ever reached this page.
    for(const [suffix,size] of [['',desktop],['-mobile',phone]]){
      await p.setViewportSize(size);
      await p.evaluate(()=>{document.activeElement.blur();document.getElementById('enroll').scrollTop=0;});
      await p.mouse.move(1,1);
      await p.waitForTimeout(450);
      await fits('capture');
      assert.ok(!(await p.content()).includes(older.code));
      await p.screenshot({path:join(import.meta.dirname,'../docs/images/onboard'+suffix+'.png')});
    }
  }
  await click('#obReplace');
  await preIssue(['mini-05']); // Same expiry, different generation.
  await click('#issue');await wait('#obRetry');
  assert.match(await text('#obReview'),/变化/);
  assert.equal(issueCount(),1);
  await click('#obRetry');await wait('#obReplace');
  assert.ok(await p.isDisabled('#issue'));
  await click('#obReplace');
  const response=p.waitForResponse(r=>r.url()===base+'/api/invitations'&&r.status()===201);
  await click('#issue');
  const {invitations}=await (await response).json();
  await wait(ticket('mini-04')+' .obReveal:enabled');
  assert.equal(issueCount(),2);
  const {preview:isPreview,data}=posts.at(-1);
  assert.equal(isPreview,false);
  assert.deepEqual(data,{...posts.at(-2).data,revision:data.revision,replace:true,confirm:true});
  assert.match(data.revision,/^[a-f0-9]{64}$/);
  const noCodes=async()=>{
    const html=await p.content();
    assert.ok(invitations.every(t=>!html.includes(t.code)),'Visible code outside explicit reveal');
  };
  await noCodes();
  await click(ticket('mini-04')+' .obCopy');
  await wait(ticket('mini-04')+' .obCopied');
  const copied=await p.evaluate(()=>window.fixtureCopy);
  assert.equal(copied.includes('\n'),false);
  assert.deepEqual(JSON.parse(copied),{format:'clawpool-worker-v1',id:'mini-04',url:workerUrl,...expected,internal:true});
  await p.setViewportSize({width:320,height:670});
  await click(ticket('mini-04')+' .obPlain summary');await fits('320 config');
  await click(ticket('mini-04')+' .obReveal');
  await wait(ticket('mini-04')+' .obReveal[aria-expanded=true]');
  assert.ok((await text(ticket('mini-04')+' .ticketCode'))===invitations[0].code);
  await click(ticket('mini-05')+' .obReveal');await wait(ticket('mini-05')+' .obReveal[aria-expanded=true]');
  assert.ok(!(await p.content()).includes(invitations[0].code));
  await confirmExit(escape,/本批还有 6 个.*未确认兑换.*无法再次查看[\s\S]*关闭接入窗口/);
  await wait('#enroll');await noCodes();
  dropSync=true;
  await refresh();await noCodes();
  assert.ok(await p.isDisabled(ticket('mini-05')+' .obReveal'));
  assert.match(await text('#obSync'),/同步中断/);
  await confirmExit(dismiss,/本批还有 6 个/);
  await wait('#enroll');await noCodes();
  dropSync=false;await refresh();
  await wait(ticket('mini-05')+' .obReveal:enabled');
  await click(ticket('mini-05')+' .obReveal');await wait(ticket('mini-05')+' .obReveal[aria-expanded=true]');
  assert.ok((await text(ticket('mini-05')+' .ticketCode'))===invitations[1].code);
  await fill('#obSearch','mini-09');
  assert.equal(await p.locator('[data-ticket]:visible').count(),1);
  await confirmExit(dismiss,/本批还有 6 个/);
  assert.equal(await p.inputValue('#obSearch'),'mini-09');
  await noCodes();await fill('#obSearch','');
  const [replacement,replacedThenUsed]=await preIssue(['mini-04','mini-05']);
  assert.equal(replacement.expiresAt,invitations[0].expiresAt);
  await call('enroll',replacedThenUsed);
  const held=invitations[2];
  await call('nodes/'+held.id+'/revoke',{invitationOnly:true,inviteId:held.inviteId,expiresAt:held.expiresAt});
  await call('enroll',invitations[3]);
  const worker=(await call('enroll',invitations[4])).token;
  await call('worker/heartbeat',{id:'mini-08',instance:'mock',mock:false,cpu:9,memory:38,running:[],...expected,
    machine:{fingerprint:'c'.repeat(64),hostname:'mini-08',chip:'Apple M4',ready:true,gateway:true,managed:true,
      checkedAt:now,agents:expected.agents.map(id=>({id,skills:[]})),skills:[]}},worker);
  await refresh();await noCodes();
  await wait(ticket('mini-08')+' [data-action=firstJob]');
  assert.match(await text('#obTotal'),/1 \/ 6 台/);
  assert.match(await text(ticket('mini-07')),/已登记/);
  await p.selectOption('#obFilter','lost');
  assert.equal(await p.locator('[data-ticket]:visible').count(),3);
  await p.selectOption('#obFilter','seen');
  for(const [action,expected] of [['node',/本批还有 1 个[\s\S]*检查设备/],['firstJob',/本批还有 1 个[\s\S]*准备测试任务/]]){
    await confirmExit(()=>click(ticket('mini-08')+' [data-action='+action+']'),expected);
    await wait('#enroll');await hidden('#composer');
    assert.equal(await p.inputValue('#obFilter'),'seen');
    assert.equal(await p.locator('[data-ticket]:visible').count(),1);
    assert.equal(await p.evaluate(()=>location.hash),'#overview');
    assert.equal(issueCount(),2);
  }
  await p.selectOption('#obFilter','waiting');
  assert.equal(await p.locator('[data-ticket]:visible').count(),1);
  await click(ticket('mini-09')+' .obReveal');await wait(ticket('mini-09')+' .obReveal[aria-expanded=true]');
  now+=31*60_000;await refresh();await noCodes();
  await wait('#obEmpty');await p.selectOption('#obFilter','');
  assert.match(await text(ticket('mini-09')),/已过期/);
  await fits('320 all outcomes');await close();
  assert.equal(prompts.length,0);
  await noCodes();
  console.log('PASS onboarding generator, six preview states, explicit conflict handling, guarded replacement, per-device config and live progress');

  await p.setViewportSize(phone);
  await open('fresh');await preview();
  assert.equal(await p.locator('#obReplace').count(),0);
  intercept='lose';
  await click('#issue');
  await wait('#obRetry');
  await p.waitForFunction(()=>document.querySelector('#obReconcile').textContent.includes('1 个有效'));
  assert.equal(posts.at(-1).data.replace,false);
  assert.equal(issueCount(),3);
  await click('#obRetry');await wait('#obReplace');
  assert.equal(issueCount(),3);
  await close();

  const delayed=async id=>{
    await open(id);await preview();
    gate=intercept={enter:deferred(),release:deferred(),done:deferred()};
    await click('#issue');await gate.enter.promise;
  };
  await delayed('slow');
  await confirmExit(escape,/正在签发 1 个接入码/);
  await wait('#enroll');
  assert.equal(issueCount(),4);
  await confirmExit(close,/正在签发 1 个接入码/,true);
  await open('another');
  gate.release.resolve();await gate.done.promise;
  await p.waitForTimeout(120);
  assert.equal(await p.inputValue(input('ids')),'another');
  assert.equal(await p.locator('#invitations article').count(),0);
  await close();
  await delayed('late');
  await p.evaluate(()=>signOut());
  await login(operator);
  gate.release.resolve();await gate.done.promise;
  await p.waitForTimeout(120);
  assert.equal(await p.isVisible('#addDevice'),false);
  assert.equal(await p.locator('#invitations article').count(),0);
  assert.equal(issueCount(),5);
  assert.ok(await p.evaluate(()=>document.querySelector('#enrollForm').elements.ids.value===''));
  console.log('PASS lost confirmation reconciliation, late responses after reopen and account switch');

  await p.evaluate(()=>signOut());
  await login(admin);
  // Discovery is the default each time. Names follow IDs across edits and
  // conflict removal. No preset fields or names can leak into the v2 config.
  const machineName=id=>'#obNames input[data-node="'+id+'"]';
  const idA='lab-discover-a',idB='lab-discover-b',labelA='质检 <A>',labelB='资料室';
  await p.setViewportSize({width:320,height:640});
  await open([idA,idB,'mini-01'].join(','));
  assert.ok(await p.isChecked('#obDiscover'));await fits('discovery form');
  assert.equal(await p.getAttribute(machineName(idA),'maxlength'),'64');
  await fill(machineName(idA),'质\u200e检');await invalid();
  assert.equal(await p.getAttribute(machineName(idA),'aria-invalid'),'true');
  await fill(machineName(idA),labelA);await fill(machineName(idB),labelB);
  await fill(machineName('mini-01'),'冲突设备');
  await fill(input('ids'),['mini-01',idB,idA].join('，'));
  assert.equal(await p.inputValue(machineName(idA)),labelA);
  assert.equal(await p.inputValue(machineName(idB)),labelB);
  await click('#obPreset');await preview();
  assert.deepEqual(posts.at(-1).data.setup,{discover:false,names:['冲突设备',labelB,labelA]});
  assert.deepEqual(posts.at(-1).data.expected,{agents:['main'],slots:2,tags:[]});
  await click('#obEdit');await fill(input('slots'),'999');await click('#obDiscover');
  await preview();await click('#obRemove');await wait('#issue');
  const request={ids:[idB,idA],setup:{discover:true,names:[labelB,labelA]}};
  assert.deepEqual(posts.at(-1).data,request);
  assert.ok((await text('[data-check-id="'+idA+'"]')).includes(labelA));
  await fits('discovery preview');
  const issued=p.waitForResponse(r=>r.url()===base+'/api/invitations'&&r.status()===201);
  await click('#issue');
  const {invitations:pair}=await(await issued).json();
  const {revision,confirm,replace,...submitted}=posts.at(-1).data;
  assert.ok(revision&&confirm&&!replace);assert.deepEqual(submitted,request);
  await wait(ticket(idA));await click(ticket(idA)+' .obCopy');
  const config={format:'clawpool-worker-v2',id:idA,url:workerUrl,internal:true};
  assert.deepEqual(JSON.parse(await p.evaluate(()=>window.fixtureCopy)),config);
  assert.deepEqual(JSON.parse(await p.textContent(ticket(idA)+' .obPlain pre')),config);
  assert.doesNotMatch(await p.textContent('#invitations'),/--agents|--slots|\bmain\b/);
  await fill('#obSearch',labelB);await hidden(ticket(idA));await wait(ticket(idB));await fill('#obSearch','');
  const token=(await call('enroll',pair[1])).token;
  await call('worker/heartbeat',{id:idA,instance:'probe',mock:false,cpu:15,memory:31,running:[],agents:['qc'],slots:1,tags:[],
    machine:{fingerprint:'f'.repeat(64),ready:true,gateway:true,checkedAt:now,agents:[{id:'qc',name:'质检',skills:[]}],skills:[]}},token);
  await refresh();
  await wait(ticket(idA)+' .obBadge.pending');
  assert.match(await text(ticket(idA)+' .obBadge'),/待勾选/);
  assert.ok(await p.locator(ticket(idA)+' .obBadge').evaluate(b=>b.clientWidth>=b.scrollWidth&&b.clientHeight>=24));
  assert.equal(await p.locator(ticket(idA)+' [data-action=firstJob]').count(),0);
  assert.equal((await call('state')).nodes.find(n=>n.id===idA)?.name,labelA);
  await p.selectOption('#obFilter','pending');await hidden(ticket(idB));await wait(ticket(idA));
  await fits('pending discovery');await p.selectOption('#obFilter','');
  await click(ticket(idB)+' .obReveal');await wait(ticket(idB)+' [aria-expanded=true]');
  const choose=()=>click(ticket(idA)+' .obSelectSetup');
  await confirmExit(choose,/本批还有 1 个.*[\s\S]*勾选接单设置/);
  await wait('#enroll');assert.ok(!(await p.content()).includes(pair[0].code));
  await confirmExit(choose,/勾选接单设置/,true);await hidden('#enroll');
  await p.waitForFunction(id=>location.hash==='#nodes/'+id+'/enrollment',idA);
  await wait('#nodeEnrollment');
  await p.evaluate(()=>{location.hash='overview';});await p.waitForFunction(()=>page==='overview');
  console.log('PASS default discovery, names by ID, v2 configuration, masked pending batch and first heartbeat setup route');

  const originalIssues=issueCount();
  for(const [i,action] of ['firstJob','node','close','escape','route','signOut'].entries()){
    const id='arrival-'+i,pending='pending-'+i;
    await open(id+','+pending);await click('#obPreset');await preview();
    const ready=p.waitForResponse(r=>r.url()===base+'/api/invitations'&&r.status()===201);
    await click('#issue');
    const {invitations:pair}=await(await ready).json();
    const key=(await call('enroll',pair[0])).token;
    await call('worker/heartbeat',{id,instance:'probe',mock:false,cpu:15,memory:31,running:[],agents:['main'],slots:2,tags:[],
      machine:{fingerprint:String(i).repeat(64),ready:true,gateway:true,checkedAt:now,agents:[{id:'main',skills:[]}],skills:[]}},key);
    await refresh();
    await wait(ticket(id)+' [data-action=firstJob]');
    await click(ticket(pending)+' .obReveal');
    await wait(ticket(pending)+' [aria-expanded=true]');
    assert.ok((await text(ticket(pending)+' .ticketCode'))===pair[1].code);
    if(action==='route')await p.evaluate(()=>{location.hash='jobs';});
    else if(action==='signOut')await p.evaluate(()=>signOut());
    else{
      const trigger=action==='escape'?escape:action==='close'?dismiss:()=>click(ticket(id)+' [data-action='+action+']');
      await confirmExit(trigger,/本批还有 1 个.*不会自动撤销/,true);
    }
    await hidden('#enroll');
    await p.waitForFunction(()=>!onboardSession&&!document.getElementById('invitations').childElementCount);
    assert.equal(prompts.length,0);
    assert.ok(!(await p.content()).includes(pair[1].code),'No code after leaving the wizard');
    assert.equal(issueCount(),originalIssues+i+1);
    const state=await call('state');
    assert.ok(state.enrollments.some(t=>t.id===pending&&t.inviteId===pair[1].inviteId&&!t.claimed));
    assert.equal(state.jobs.length,0);
    if(action==='firstJob'){
      await wait('#composer');
      assert.equal(await p.inputValue('#jobForm [name=pin]'),id);
      await click('#composer [data-action=close]');await hidden('#composer');
    }
    if(action==='node'||action==='route'){
      await p.waitForFunction(hash=>location.hash===hash,action==='node'?'#nodes/'+id:'#jobs');
      await p.evaluate(()=>{location.hash='overview';});
      await p.waitForFunction(()=>page==='overview');
    }
    if(action==='signOut')await wait('#login');
  }
  console.log('PASS pending invitation guards for Esc, close, device and first task, stale filtering, forced sign-out and route cleanup');

  await p.goto(demoBase);
  await wait('#shell');
  await open('demo-01');
  assert.ok(await p.isHidden('#obMode'));
  assert.ok(await p.isHidden('#obNaming'));
  assert.ok(await p.isVisible('#obPresetFields'));await preview();
  assert.ok(!await p.isVisible('#obHistory'));
  await click('#issue');
  await wait(ticket('demo-01'));
  assert.match(await text('#invitations'),/演示/);
  assert.equal(await p.locator('.obReveal').count(),0);
  assert.equal(demoCalls,0);
  await fits('demo');await close();
  assert.equal(prompts.length,0);
  assert.deepEqual(errors,[]);
  console.log('PASS local demo, no invitation API calls or real codes');
}finally{
  gate?.release.resolve();
  await browser?.close();
  for(const s of [server,demo]){
    s.closeAllConnections();
    await new Promise(resolve=>s.close(resolve));
  }
  rmSync(tmp,{recursive:true,force:true});
}
