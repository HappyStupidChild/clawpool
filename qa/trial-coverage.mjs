// Standard trial coverage. Both roles use a real loopback controller. No
// production configuration, actual model, Worker process or network recipient.
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {master} from '../lib/access.mjs';
import {createPoolServer} from '../lib/http.mjs';
import {releaseVersion,trialPrompt} from '../lib/protocol.mjs';
import {launchPhone} from './phone-browser.mjs';

const root=join(import.meta.dirname,'../.local/tmp');
mkdirSync(root,{recursive:true,mode:0o700});
const tmp=mkdtempSync(join(root,'coverage-'));
process.env.TMPDIR=tmp;
const key=()=>randomBytes(32).toString('base64url');
const nodes=['mini-01','mini-02','mini-03'];
const [east,west,lab]=nodes;
const longId='regional-sales-'+'a'.repeat(49);
const longModel='f'.repeat(64)+'/'+'r'.repeat(126)+'9';
const office=['brief','writer','research','translate','audit','archive','reviewer','support','search','news'];
const hidden=['paused','local','restricted'];
const desks=Array.from({length:13},(_,i)=>'desk-'+String(i+1).padStart(2,'0'));
const rosters=[[...office,...hidden],['writer','summary',...desks],['writer',longId]];
const names=['华东运营中心','西南内容中心','数据实验室'];
const output='测试用内部回复';
const controllers=[];
let browser;

async function fixture(){
  let now=Date.parse('2027-04-20T08:25:00+08:00');
  const admin=key(),workers=Object.fromEntries(nodes.map(id=>[id,key()]));
  const {pool,fleet,server}=createPoolServer({admin,workers,file:':memory:',clock:()=>now,
    accountingEnv:{},recoveryEnv:{}});
  controllers.push(server);
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  const token=(id,role,scope={})=>pool.access.issue({id,role,...scope},master).token;
  const operator=token('ops','operator'),viewer=token('observer','viewer');
  const employee=token('staff','employee',{department:'运营部',agents:['writer']});
  const secrets=[...Object.values(workers),admin,operator,viewer,employee,output];
  const beat=(i,changed=false)=>{
    const members=rosters[i].map(id=>({id,skills:[],model:id===longId?longModel:
      id==='research'?(changed?'team/research-v2':'team/research-v1'):
      id==='summary'?'team/digest-lite':nodes[i]===lab?longModel.slice(0,-1)+'8':
      id==='writer'?'team/writer':'team/standard'}));
    fleet.heartbeat({id:nodes[i],instance:'office'+i,workerVersion:releaseVersion,slots:4,
      agents:rosters[i].filter(id=>id!=='local'),tags:[],memory:27,cpu:15,running:[],mock:false,
      delivery:{pending:0,expired:0,blocked:false,oldestAt:null,fault:false},
      machine:{fingerprint:String(i+1).repeat(64),version:'2026.12.14',checkedAt:now,model:'team/standard',
        ready:true,managed:true,gateway:true,agents:members,skills:[],ramGB:24,chip:'Apple M4',cores:10}});
  };
  for(const [i,node] of nodes.entries()){
    beat(i);
    fleet.settings(node,{name:names[i],department:'运营部',allowedAgents:rosters[i].filter(id=>id!=='restricted')});
    for(const agent of rosters[i]){
      const roles=agent==='summary'?['editorial']:agent==='writer'?['content']:
        agent.startsWith('desk-')?['service']:agent==='brief'?['weekly']:[];
      if(roles.length||agent==='paused')fleet.agentSettings(node,agent,{paused:agent==='paused',limit:null,roles},master.id);
    }
  }
  const count=()=>pool.sql('SELECT count(*) n FROM trial_items').get().n;
  const getReport=async(credentials=operator,code=200)=>{
    const response=await fetch(base+'/api/readiness?trialDetails=1',{headers:{authorization:'Bearer '+credentials},
      redirect:'error',signal:AbortSignal.timeout(5000)});
    assert.equal(response.status,code);
    return response.json();
  };
  // Only the other operator creates the initial history. The administrator
  // sees evidence for this Mac + member, never the operator's receipt fields.
  const trial=async(node,agent)=>{
    const report=await getReport();
    const version=report.nodes.find(n=>n.id===node).agents.find(a=>a.id===agent).version;
    const response=await fetch(base+'/api/trials',{method:'POST',redirect:'error',signal:AbortSignal.timeout(5000),
      headers:{authorization:'Bearer '+operator,'content-type':'application/json','idempotency-key':randomUUID()},
      body:JSON.stringify({confirm:true,targets:[{node,agent,version}]})});
    assert.equal(response.status,201);
    const record=await response.json();
    secrets.push(record.id,record.items[0].jobId);
    return record.items[0].jobId;
  };
  const claim=(id,jobId)=>{
    const {job}=pool.claim(id);
    assert.equal(job?.id,jobId);
    assert.equal(job.prompt,trialPrompt);
    return job;
  };
  const finish=(id,jobId,reply={ok:true,output:'CLAWPOOL_OK'})=>{
    const job=claim(id,jobId);
    now+=50;
    pool.finish({id,jobId,lease:job.lease,...reply});
  };
  finish(east,await trial(east,'archive'));
  now+=25*3600000;
  for(const i of rosters.keys())beat(i);
  finish(east,await trial(east,'research'));
  beat(0,true);
  finish(east,await trial(east,'brief'));
  finish(east,await trial(east,'translate'),{ok:true,output});
  finish(east,await trial(east,'audit'),{ok:false,output});
  finish(east,await trial(east,'reviewer'),{uncertain:true,output});
  pool.action(await trial(east,'support'),'cancel');
  claim(east,await trial(east,'search'));
  const queued=await trial(east,'news');
  pool.action(lab,'pause');
  pool.event('备份完成','测试备份');
  return {base,pool,admin,operator,viewer,employee,secrets,count,getReport,trial,finish,queued};
}

async function exercise(touch){
  const f=await fixture();
  const phone={width:320,height:640},desktop={width:1440,height:1024};
  const p=await browser.newPage({viewport:touch?phone:desktop,hasTouch:touch,isMobile:touch,
    timezoneId:'Asia/Shanghai',serviceWorkers:'block'});
  p.setDefaultTimeout(11000);
  const errors=[],posts=[],reads=[];
  let submitting=false;
  p.on('pageerror',e=>errors.push(e.message));
  p.on('dialog',async d=>{errors.push('unexpected dialog');await d.dismiss();});
  await p.route('**/*',route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==f.base||f.secrets.some(x=>decodeURIComponent(url.href).includes(x))){
      errors.push('unexpected URL');return route.abort();
    }
    if(req.method()==='GET'){
      if(url.pathname==='/api/readiness')reads.push(url.searchParams);
      return route.continue();
    }
    if(!submitting||req.method()!=='POST'||url.pathname!=='/api/trials'){
      errors.push('unexpected mutation '+url.pathname);return route.abort();
    }
    submitting=false;
    posts.push({id:req.headers()['idempotency-key'],...req.postDataJSON()});
    return route.continue();
  });
  const wait=s=>p.locator(s).first().waitFor({state:'visible'});
  const gone=s=>p.locator(s).first().waitFor({state:'hidden'});
  const click=s=>p.locator(s).first()[touch?'tap':'click']();
  const idle=()=>p.waitForFunction(()=>!syncing&&!submitting);
  const login=async token=>{
    await p.fill('#login [name=token]',token);
    await click('#login [type=submit]');await wait('#shell');await idle();
  };
  const nodesPage=async()=>{
    await p.evaluate(()=>{location.hash='nodes';});
    await p.waitForFunction(()=>page==='nodes'&&!deviceId);
    await idle();
  };
  const opener='[data-action=readiness]';
  const report=async()=>{
    await click(opener);await wait('#rdNodes');assert.equal(reads.at(-1).get('trialDetails'),'1');
  };
  const coverage=async()=>{await click('#rdCoverage');await wait('#tcView');await wait('#tcSummary');};
  const close=async()=>{await click('#rdClose');await gone('#readinessDialog');};
  const search=q=>p.fill('#tcSearch',q);
  const filter=value=>p.selectOption('#tcFilter',value);
  const target=(node,agent)=>'[data-node="'+node+'"][data-agent="'+agent+'"]';
  const row=(node,agent)=>'#tcList .tcItem'+target(node,agent);
  const box=(node,agent)=>row(node,agent)+' input';
  const pairs=()=>p.locator('#tcList .tcItem').evaluateAll(rows=>rows.map(r=>r.dataset.node+'/'+r.dataset.agent));
  const expectPairs=async(...expected)=>assert.deepEqual((await pairs()).sort(),expected.sort());
  const checked=()=>p.locator('#tcList .tcItem input:checked').count();
  const fit=async()=>{
    const problems=await p.evaluate(async touch=>{
      const d=document.querySelector('#readinessDialog'),errors=[];
      await Promise.allSettled(d.getAnimations().map(a=>a.finished));
      for(const e of [document.documentElement,d,...d.querySelectorAll('.rdBody,.rdTabs,.rdSwitch,.rdFoot,.rdTargets,.rdTargets li,#tcView,#tcView *')]){
        if(!e.clientWidth||!e.clientHeight||e.matches('input,select'))continue;
        if(e.scrollWidth>e.clientWidth+2)errors.push([e.id||e.className||e.tagName,'overflow',e.scrollWidth,e.clientWidth]);
      }
      if(touch)for(const e of d.querySelectorAll('#tcSearch,#tcFilter,#tcPick,#tcPrev,#tcNext,.tcLink,#rdCoverage')){
        if(e.clientHeight&&e.getBoundingClientRect().height<43.99)errors.push([e.id||e.className,'touch height',e.getBoundingClientRect().height]);
      }
      return errors;
    },touch);
    assert.deepEqual(problems,[],JSON.stringify(p.viewportSize()));
  };
  const screenshot=async()=>{
    if(!process.argv.includes('--screenshots')||process.argv.includes('--webkit'))return;
    await p.setViewportSize(touch?{width:414,height:896}:desktop);
    await gone('#toast');
    await p.evaluate(async()=>{
      await document.fonts.ready;
      document.activeElement?.blur();
      document.querySelector('.rdBody').scrollTop=0;
    });
    await p.mouse.move(0,0);await fit();
    const visible=await p.innerText('#readinessDialog');
    assert.ok(f.secrets.every(secret=>!visible.includes(secret)));
    await p.screenshot({path:join(import.meta.dirname,'../docs/images/trial-coverage'+(touch?'-mobile':'')+'.png'),
      animations:'disabled'});
    if(touch)await p.setViewportSize(phone);
  };
  const submit=async status=>{
    assert.ok(await p.isDisabled('#rdSend'));
    await click('#rdConsent');
    const response=p.waitForResponse(r=>r.url()===f.base+'/api/trials'&&r.request().method()==='POST');
    submitting=true;
    await click('#rdSend');
    const result=await response;
    assert.equal(result.status(),status);
    return result.json();
  };

  const label=touch?'touch':'desktop';
  const before=f.count();
  const data=await f.getReport(f.admin);
  assert.ok(f.secrets.every(value=>!JSON.stringify(data).includes(value)));
  const states={brief:'passed',writer:'missing',research:'changed',archive:'expired',reviewer:'review',
    translate:'mismatch',audit:'failed',support:'cancelled',news:'queued',search:'running'};
  for(const agent of data.nodes.find(n=>n.id===east).coverage){
    if(agent.eligible)assert.equal(agent.state,states[agent.id],agent.id);
  }
  await p.goto(f.base+'/#nodes');await login(f.admin);
  await report();
  for(const agent of ['reviewer','search','news']){
    assert.ok(await p.isDisabled('#rdNodes input'+target(east,agent)));
  }
  await coverage();
  assert.equal(await p.inputValue('#tcFilter'),'all');
  assert.match(await p.innerText('#tcRange'),/共 30 项/);
  assert.deepEqual(await p.locator('#tcSummary strong').allTextContents(),['30','27','3','1/27']);
  assert.equal(await checked(),0);assert.ok(await p.isDisabled('#rdReview'));
  await fit();await screenshot();
  if(touch){
    await p.evaluate(()=>document.documentElement.style.setProperty('-webkit-text-size-adjust','150%'));
    await fit();
    await p.evaluate(()=>document.documentElement.style.removeProperty('-webkit-text-size-adjust'));
  }
  for(const [agent,state] of Object.entries(states)){
    await filter(state==='passed'?'passed':'state-'+state);
    if(state==='missing')await search(east);
    await expectPairs(east+'/'+agent);
    assert.equal(await p.getAttribute(row(east,agent),'data-state'),state);
    assert.equal(await p.isDisabled(box(east,agent)),['review','running','queued'].includes(state));
    if(state==='missing')await search('');
  }
  await filter('excluded');
  await expectPairs(...hidden.map(id=>east+'/'+id));
  for(const [id,reason] of [['paused',/已暂停/],['local',/Worker 未授权/],['restricted',/设备授权/]]){
    const item=row(east,id);
    assert.equal(await p.getAttribute(item,'data-eligible'),'false');
    assert.match(await p.innerText(item),reason);
    assert.ok(await p.isDisabled(box(east,id)));
    assert.equal(await p.getAttribute(item+' .tcLink','href'),'#nodes/'+east+'/agents/'+id);
  }
  assert.ok(await p.isDisabled('#tcPick'));
  await filter('issue');await expectPairs(...['reviewer','audit','translate','support'].map(id=>east+'/'+id));
  assert.ok(await p.isDisabled('#tcPick'));
  await filter('active');await expectPairs(east+'/search',east+'/news');
  assert.ok(await p.isDisabled('#tcPick'));
  await filter('all');
  for(const q of ['team/digest-lite','EDITORIAL','summary']){
    await search(q);await expectPairs(west+'/summary');
  }
  await search('数据实验室');await expectPairs(lab+'/writer',lab+'/'+longId);
  assert.ok(await p.isDisabled('#tcPick'));assert.ok(await p.isDisabled(box(lab,longId)));
  assert.match(await p.innerText(row(lab,longId)),/已暂停/);
  assert.ok((await p.innerText(row(lab,longId))).includes(longModel));
  await fit();
  // A pair of valid 192-character model IDs differs only in the final character.
  await search(longModel);assert.equal(await p.inputValue('#tcSearch'),longModel);
  await expectPairs(lab+'/'+longId);
  if(touch){
    for(const [width,height] of [[390,844],[667,320],[768,1024]]){
      await p.setViewportSize({width,height});await fit();
    }
    await p.setViewportSize(phone);
  }
  await search('not-in-report');await expectPairs();
  for(const control of ['#tcPick','#tcNext','#tcPrev'])assert.ok(await p.isDisabled(control));
  await search('writer');await expectPairs(...nodes.map(n=>n+'/writer'));
  assert.equal(f.count(),before);assert.equal(posts.length,0);
  console.log('PASS '+label+' trial coverage, ten evidence states, three exclusions, same Agent on three Macs, model and role search');

  // A single action may add only selectable gaps on that page, never an
  // exception to recheck by hand, an existing match or a hidden selection.
  await search(east);
  await click('#tcPick');
  await filter('selected');
  await expectPairs(east+'/writer',east+'/research',east+'/archive');
  assert.equal(await checked(),3);
  await click('#rdClear');await expectPairs();
  await search('service');await filter('missing');
  assert.match(await p.innerText('#tcRange'),/共 13 项/);
  const first=await pairs();assert.equal(first.length,10);
  await click('#tcPick');assert.equal(await checked(),10);
  await click('#tcNext');
  const last=await pairs();assert.equal(last.length,3);
  assert.deepEqual([...first,...last].sort(),desks.map(d=>west+'/'+d));
  await click('#tcPick');await wait('#rdError');
  assert.match(await p.innerText('#rdError'),/10/);
  assert.equal(await checked(),0);
  await click('#tcPrev');assert.equal(await checked(),10);
  await click('#rdClear');
  await click(box(west,first[0].split('/')[1]));
  await click('#tcNext');await click('#tcPick');
  await filter('selected');await expectPairs(first[0],...last);
  await click('#rdReview');await wait('#rdConsent');
  assert.equal(await p.locator('.rdTargets li').count(),4);
  assert.match(await p.innerText('.rdWarn'),/费用/);
  await fit();await click('#rdBack');await wait('#tcView');
  await expectPairs(first[0],...last);assert.equal(await checked(),4);
  assert.equal(await p.inputValue('#tcSearch'),'service');
  await click('#rdRefresh');await wait('#tcView');await gone('.tcItem');
  assert.equal(await p.inputValue('#tcFilter'),'selected');assert.equal(await p.inputValue('#tcSearch'),'service');
  assert.ok(await p.isDisabled('#rdReview'));assert.equal(posts.length,0);
  await filter('all');await search('restricted');
  await click(row(east,'restricted')+' .tcLink');await gone('#readinessDialog');
  await wait('.roster a[data-id="restricted"][aria-current]');
  assert.equal(new URL(p.url()).hash,'#nodes/'+east+'/agents/restricted');
  assert.equal(f.count(),before);
  console.log('PASS '+label+' trial page limit, selected-only review, explicit return, refresh clears choices and excluded member deep link');

  // Both staff members observe the same pair. A competing operator can
  // complete a trial between our review and confirmation. Reject *both*
  // targets rather than billing the remaining one or repeating a success.
  await nodesPage();await report();await coverage();
  const selectWriters=async()=>{
    await search('writer');await click('#tcPick');
    assert.equal(await checked(),2);
    assert.ok(await p.isDisabled(box(lab,'writer')));
    await click('#rdReview');await wait('#rdConsent');
  };
  await selectWriters();
  f.finish(west,await f.trial(west,'writer'));
  await submit(409);await wait('#rdReport');
  assert.match(await p.innerText('#rdError'),/已变化/);
  assert.equal(posts.length,1);
  assert.equal(f.count(),before+1);
  await click('#rdReport');await wait('#rdNodes');await coverage();
  await filter('all');await search('writer');
  assert.equal(await p.getAttribute(row(west,'writer'),'data-state'),'passed');
  await click('#tcPick');
  assert.equal(await checked(),1);assert.ok(await p.isChecked(box(east,'writer')));
  await search('summary');await click(box(west,'summary'));
  await click('#rdReview');await wait('#rdConsent');
  assert.deepEqual((await p.locator('.rdTargets li .rdTargetId').allTextContents()).sort(),[east+' / writer',west+' / summary']);
  const batch=await submit(201);await wait('#rdProgress');
  assert.equal(posts.length,2);assert.ok(posts[1].confirm);
  assert.notEqual(posts[0].id,posts[1].id);
  assert.deepEqual(posts[1].targets.map(t=>t.node+'/'+t.agent).sort(),[east+'/writer',west+'/summary']);
  for(const t of posts[1].targets)assert.match(t.version,/^[a-f0-9]{64}$/);
  assert.equal(f.count(),before+3);
  assert.equal(batch.id,posts[1].id);assert.equal(batch.items.length,2);
  for(const {node,agent,jobId} of batch.items){
    // A prior queued trial for a different member stays untouched.
    const {job}=f.pool.claim(node,node===east?[f.queued]:[]);
    assert.equal(job?.id,jobId);assert.equal(job.agent,agent);assert.equal(job.prompt,trialPrompt);
    f.pool.finish({id:node,jobId,lease:job.lease,ok:true,output:'CLAWPOOL_OK'});
  }
  assert.equal(f.pool.get(f.queued).status,'queued');
  await click('#rdRefresh');await wait('#rdState0 .rdGreen');await wait('#rdState1 .rdGreen');
  // Enter history from an unrelated, single-member scope. Rechecking this
  // batch must replace both filters with the Macs in the original receipt.
  await close();
  await p.evaluate(id=>openReadiness([id],'writer'),lab);
  await wait('#rdNodes');
  assert.equal(reads.at(-1).get('nodes'),lab);
  assert.equal(reads.at(-1).get('agent'),'writer');
  await click('#rdTrials');await click('[data-batch="'+batch.id+'"]');
  await wait('#rdProgress');
  await click('#rdVerify');await wait('#rdNodes');
  assert.equal(reads.at(-1).get('agent'),null);
  assert.equal(reads.at(-1).get('allAgents'),'1');
  assert.equal(reads.at(-1).get('requireTrials'),'1');
  assert.ok(await p.isChecked('#rdQuick'));
  assert.match(await p.innerText('#rdBatchScope summary'),/当前匹配 2\/2/);
  assert.equal(reads.at(-1).get('nodes').split(',').sort().join(','),[east,west].join(','));
  await coverage();await filter('passed');await search('');
  await expectPairs(east+'/writer',east+'/brief',west+'/summary',west+'/writer');
  assert.equal(posts.length,2);
  assert.equal(f.count(),before+3);
  console.log('PASS '+label+' stale completed trial 409, atomic two-Mac confirmation, pinned claims and strict read-only recheck');

  f.pool.fleet.agentSettings(west,'summary',{paused:true,limit:null,roles:['editorial']},master.id);
  await click('#rdRefresh');await wait('#tcView');
  assert.match(await p.innerText('#rdBatchScope summary'),/当前匹配 1\/2.*未纳入 1/);
  assert.match(await p.innerText('#rdBatchScope'),/summary · 未纳入 · 智能体已暂停/);
  assert.equal(f.count(),before+3);assert.equal(posts.length,2);
  f.pool.fleet.agentSettings(west,'summary',{paused:false,limit:null,roles:['editorial']},master.id);
  console.log('PASS '+label+' batch recheck replaces unrelated scope and explains a newly paused member');
  await filter('all');await search('service');await click('#tcPick');
  await click('#rdReview');await wait('#rdConsent');await click('#rdConsent');await wait('#rdSend:enabled');
  await p.evaluate(()=>window.dispatchEvent(new Event('offline')));
  await gone('#readinessDialog');
  await p.evaluate(()=>window.dispatchEvent(new Event('online')));
  await idle();await gone('#warning');
  await report();await coverage();assert.ok(await p.isDisabled('#rdReview'));
  await p.evaluate(()=>{Object.defineProperty(document,'hidden',{value:true,configurable:true});
    document.dispatchEvent(new Event('visibilitychange'));});
  await gone('#readinessDialog');
  await p.evaluate(()=>{delete document.hidden;document.dispatchEvent(new Event('visibilitychange'));});
  await idle();await report();await coverage();
  await p.evaluate(()=>signOut());await gone('#readinessDialog');
  await login(f.operator);await nodesPage();await report();await coverage();
  await filter('passed');assert.equal((await pairs()).length,4);
  // An incomplete report cannot retain a checked member or a send button.
  await filter('missing');await click('#tcPick');await wait('#rdReview:enabled');
  await p.route('**/api/readiness?*',async route=>{
    const response=await route.fetch({maxRedirects:0});
    const payload=await response.json();
    payload.nodes[0].coverage.shift();
    await route.fulfill({response,json:payload});
  },{times:1});
  await click('#rdRefresh');await wait('#rdRetry');
  assert.equal(await p.locator('#rdReview').count(),0);
  assert.equal(await p.locator('.tcItem').count(),0);
  await click('#rdRetry');await wait('#tcView');
  assert.equal(await checked(),0);assert.ok(await p.isDisabled('#rdReview'));
  await close();
  for(const token of [f.viewer,f.employee]){
    await p.evaluate(()=>signOut());await login(token);
    if(token===f.viewer)await nodesPage();
    assert.equal(await p.locator(opener).count(),0);
    await p.evaluate(()=>openReadiness());
    assert.equal(await p.locator('#readinessDialog').count(),0);
    await f.getReport(token,403);
  }
  assert.equal(posts.length,2);assert.equal(f.count(),before+3);
  assert.deepEqual(errors,[]);
  await p.close();
  console.log('PASS '+label+' trial coverage reconnect, background clearing, incomplete report, operator switch and restricted roles');
}

// Exercise two Agents on the same Mac. A truncated response may still be
// valid JSON and carry the right request number. Never release the lock on
// that evidence or replace a previously verified view while polling.
async function receiptIntegrity(touch){
  const f=await fixture(),before=f.count();
  const p=await browser.newPage({viewport:touch?{width:320,height:640}:{width:1440,height:960},
    isMobile:touch,hasTouch:touch,serviceWorkers:'block'});
  p.setDefaultTimeout(10000);
  const errors=[],posts=[];
  p.on('pageerror',e=>errors.push(e.message));
  const truncate=batch=>batch.items.pop();
  let change=truncate,original;
  await p.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==f.base){errors.push('unexpected origin');return route.abort();}
    if(req.method()!=='GET'){
      if(req.method()!=='POST'||url.pathname!=='/api/trials'){errors.push('unexpected write');return route.abort();}
      posts.push(req.headers()['idempotency-key']);
    }
    if(change&&(url.pathname==='/api/trials'||url.pathname.startsWith('/api/trials/'))){
      const modify=change;change=null;
      const response=await route.fetch({maxRedirects:0}),json=await response.json();
      if(req.method()==='POST')original=structuredClone(json);
      modify(json);
      return route.fulfill({response,json});
    }
    return route.continue();
  });
  const wait=s=>p.locator(s).first().waitFor({state:'visible'});
  const click=s=>p.locator(s).first()[touch?'tap':'click']();
  const report=async()=>{
    await p.waitForFunction(()=>page==='nodes'&&!syncing&&pool);
    await p.evaluate(node=>openReadiness([node]),west);
    await wait('#rdNodes');
  };
  const lock=()=>p.evaluate(()=>sessionStorage.getItem('clawpoolTrial.'+pool.user.id));
  const absent=async()=>assert.equal(await p.locator('.rdTrial,#rdProgress,[data-batch]').count(),0);
  await p.goto(f.base+'/#nodes');await p.fill('#login [name=token]',f.admin);
  await click('#login [type=submit]');await wait('#shell');await report();
  for(const id of ['writer','summary'])await click('#rdNodes input[data-agent="'+id+'"]');
  await click('#rdReview');await click('#rdConsent');await click('#rdSend');
  await wait('#rdReceipt');await absent();
  assert.deepEqual(posts,[original.id]);
  assert.deepEqual(original.items.map(m=>[m.node,m.agent]),[[west,'writer'],[west,'summary']]);
  assert.equal(f.count(),before+2);
  assert.equal(await lock(),original.id);
  const proof=await p.evaluate(()=>sessionStorage.getItem('clawpoolTrialScope.'+pool.user.id));
  assert.ok(proof?.startsWith(original.id+'/2/'));
  for(const field of [west,'writer','summary',...original.items.map(m=>m.jobId)])assert.ok(!proof.includes(field));
  await p.evaluate(()=>window.dispatchEvent(new Event('offline')));
  await wait('#warning');assert.equal(await p.locator('#readinessDialog').count(),0);
  await p.reload();await wait('#shell');await report();
  assert.ok(await p.isDisabled('input[data-agent=writer]'));
  change=data=>truncate(data.items[0]);
  await click('#rdTrials');await wait('#rdRetry');await absent();assert.equal(await lock(),original.id);
  for(const mutate of [truncate,b=>b.items.reverse(),b=>b.items[0].node=east,
    b=>b.items[0].agent='different',b=>b.items[0].jobId=b.items[1].jobId,
    b=>b.items[1].status='unknown',b=>b.items[0].matched=true,b=>b.items[0].status='succeeded']){
    change=mutate;
    await click('#rdReceipt');await wait('#rdError');await wait('#rdReceipt');await absent();
    assert.equal(change,null);assert.equal(await lock(),original.id);
  }
  await click('#rdReceipt');await wait('#rdProgress');
  assert.equal(await lock(),null);
  assert.equal(await p.evaluate(()=>sessionStorage.getItem('clawpoolTrialScope.'+pool.user.id)),null);
  assert.equal(await p.locator('.rdTrial').count(),2);
  await click('#rdTrials');await wait('.rdHistory');
  change=truncate;
  await click('[data-batch]');await wait('#rdReceipt');await absent();
  change=b=>b.items.reverse();
  await click('#rdReceipt');await wait('#rdError');await wait('#rdReceipt');await absent();
  await click('#rdReceipt');await wait('#rdProgress');
  const summary=await p.innerText('#rdProgress');
  f.finish(west,original.items[0].jobId);
  f.finish(west,original.items[1].jobId,{uncertain:true,output});
  change=b=>{b.items[1].status='failed';b.items[1].matched=true;};
  await click('#rdRefresh');await wait('#rdError');
  assert.equal(await p.innerText('#rdProgress'),summary);
  assert.equal(await p.locator('.rdTrial .queued').count(),2);
  await click('#rdRefresh');await wait('#rdState0 .rdGreen');
  assert.match(await p.innerText('#rdProgress'),/1 匹配.*1 待核查/);
  assert.match(await p.innerText('#rdTracking'),/待核查/);
  change=truncate;
  await click('#rdRefresh');await wait('#rdError');
  assert.equal(await p.locator('.rdTrial').count(),2);
  assert.match(await p.innerText('#rdProgress'),/1 匹配.*1 待核查/);
  assert.deepEqual(posts,[original.id]);assert.equal(f.count(),before+2);
  assert.deepEqual(errors,[]);
  await p.close();
  console.log('PASS',touch?'touch':'desktop','same-Mac trial receipt, truncated POST, history and polling, offline reload, malformed states and one submission');
}

try{
  browser=await launchPhone(tmp);
  await exercise(false);
  await exercise(true);
  await receiptIntegrity(false);
  await receiptIntegrity(true);
}finally{
  await browser?.close();
  for(const server of controllers){
    server.closeAllConnections();
    await new Promise(resolve=>server.close(resolve));
  }
  rmSync(tmp,{recursive:true,force:true,maxRetries:3});
}
