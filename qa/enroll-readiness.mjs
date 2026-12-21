// Real browser and controller with synthetic registrations. Browser actions
// only read reports. The harness alone issues codes and drives the Workers.
import {launchPhone,controllerOffline} from './phone-browser.mjs';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';
import {releaseVersion} from '../lib/protocol.mjs';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';

const root=join(import.meta.dirname,'../.local/tmp');
mkdirSync(root,{recursive:true,mode:0o700});
const tmp=mkdtempSync(join(root,'enroll-readiness-'));
process.env.TMPDIR=tmp;
const key=()=>randomBytes(32).toString('base64url');
const admin=key(),now=Date.parse('2027-04-12T01:20:00Z');
const {server,pool}=createPoolServer({admin,workers:{},file:':memory:',clock:()=>now,recoveryEnv:{},accountingEnv:{}});
const gate=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};};
const phone={width:390,height:844};
let browser,held;
try{
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  const call=async(path,body,token=admin)=>{
    const r=await fetch(base+'/api/'+path,{redirect:'error',method:'POST',
      headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify(body)});
    assert.ok(r.ok,'Unexpected HTTP '+r.status+' for '+path);
    return r.json();
  };
  const operator=pool.access.issue({id:'operator',role:'operator'},master).token;
  const expected={agents:['main','writer'],tags:['report'],slots:4};
  const credentials=[admin,operator],units=new Map();
  async function issue(ids){
    const {revision,items}=await call('invitations/preview',{ids,expected});
    const {invitations,batchId}=await call('invitations',{ids,expected,revision,confirm:true,
      replace:items.some(i=>i.state==='active')});
    for(const row of invitations){
      credentials.push(row.code,row.inviteId);
      units.set(row.id,{code:row.code,fingerprint:randomBytes(32).toString('hex')});
    }
    return batchId;
  }
  async function beat(id,slots=4){
    const unit=units.get(id);
    if(!unit.token){
      unit.token=(await call('enroll',{id,code:unit.code})).token;
      credentials.push(unit.token);
    }
    await call('worker/heartbeat',{id,instance:'test',workerVersion:releaseVersion,mock:false,...expected,slots,
      cpu:15,memory:45,running:[],delivery:{pending:0,expired:0,fault:false,oldestAt:null,blocked:false},
      machine:{fingerprint:unit.fingerprint,version:'2026.12.14',ready:true,gateway:true,
        checkedAt:now,agents:expected.agents.map(id=>({id,skills:[]})),skills:[]}},unit.token);
  }
  const [east,peer,drift,west,renewed,pending]=['east-01','east-02','east-03','west-01','east-04','west-02'];
  const ids=[east,peer,drift,west,renewed,pending];
  const batch=await issue(ids);
  for(const id of [east,peer,west])await beat(id);
  await beat(drift,2);
  const replacement=await issue([renewed]);
  await beat(renewed);
  const checkScope=async(query,status,token=admin)=>{
    const response=await fetch(base+'/api/readiness?'+new URLSearchParams({sourceBatch:batch,...query}),
      {headers:{authorization:'Bearer '+token},redirect:'error'});
    assert.equal(response.status,status);
    return response.json();
  };
  await checkScope({},400);
  await checkScope({nodes:east+','+east},400);
  await checkScope({nodes:east},403,operator);
  await checkScope({nodes:east+','+renewed},409);
  await checkScope({nodes:drift},409);
  await checkScope({nodes:pending},409);
  const current=await checkScope({nodes:renewed,sourceBatch:replacement},200);
  assert.equal(current.sourceBatch,replacement);
  assert.deepEqual(current.nodes.map(item=>item.id),[renewed]);
  browser=await launchPhone(tmp);
  const p=await browser.newPage({viewport:phone,isMobile:true,hasTouch:true,timezoneId:'Asia/Shanghai'});
  p.setDefaultTimeout(10000);
  const writes=[],errors=[],reports=[];
  let nextBatch,nextReport;
  p.on('pageerror',e=>errors.push(e.message));
  p.on('dialog',async d=>{errors.push('unexpected confirmation');await d.dismiss();});
  await p.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==base){errors.push('external request');return route.abort();}
    if(req.method()!=='GET'){writes.push(url.pathname);return route.abort();}
    if(url.pathname==='/api/readiness'){
      reports.push(url.searchParams);
      if(nextReport){const handler=nextReport;nextReport=null;return handler(route);}
    }
    if(url.pathname==='/api/invitations/batches/'+batch&&nextBatch){
      const handler=nextBatch;nextBatch=null;return handler(route);
    }
    return route.continue();
  });
  const wait=s=>p.waitForSelector(s),absent=s=>p.waitForSelector(s,{state:'detached'});
  const text=s=>p.locator(s).first().innerText(),tap=s=>p.locator(s).first().tap();
  const login=async token=>{
    await p.fill('#login [name=token]',token);
    await tap('#login [type=submit]');
    await wait('#shell');
  };
  const history=async id=>{
    await p.evaluate(node=>openEnrollmentHistory(node),id);
    await wait('#ehSearch');
    assert.equal(await p.inputValue('#ehSearch input'),id);
  };
  const detail=async id=>{
    await history(id);
    assert.equal(await p.locator('.ehLink').count(),1);
    await tap('[data-batch="0"]');await wait('#ehFilters');
  };
  const members=()=>p.locator('#ehScope li').allTextContents();
  const fits=async()=>{
    const bad=await p.evaluate(()=>[document.documentElement,...document.querySelectorAll(
      '#enrollmentHistory,#enrollmentHistory :is(div,form,article,small,button,details,summary,p,strong,li,ul,section)')]
      .filter(e=>e.clientWidth&&e.scrollWidth>e.clientWidth+2).map(e=>e.id||e.className||e.tagName));
    assert.deepEqual([...new Set(bad)],[],'horizontal layout');
    const scope=await p.locator('#ehScope summary').boundingBox(),action=await p.locator('#ehCoverage').boundingBox();
    assert.ok(scope.height>=44&&action.height>=44&&scope.x+scope.width<=action.x);
  };
  const inspect=async(nodes,source=batch)=>{
    const before=reports.length;
    await tap('#ehCoverage');await wait('#tcList');
    await absent('#enrollmentHistory');
    assert.equal(reports.length,before+1);
    const params=reports.at(-1);
    assert.equal(params.get('sourceBatch'),source);
    assert.equal(params.get('trialDetails'),'1');
    assert.deepEqual(params.getAll('nodes'),[nodes.join(',')]);
    assert.match(await text('#tcSummary'),new RegExp(nodes.length+' 台 Mac'));
    assert.equal(await p.locator('#tcList :checked').count(),0);
    assert.ok(p.url().endsWith('#nodes'));
    assert.deepEqual(writes,[]);
  };
  const closeReport=async()=>{await tap('#rdClose');await absent('#readinessDialog');};
  const failClosed=async pattern=>{
    const before=reports.length;
    await tap('#ehCoverage');await wait('#ehRefresh');await wait('#ehBody [role=alert]');
    assert.match(await text('#ehBody'),pattern);
    assert.equal(reports.length,before);
    assert.equal(await p.locator('#readinessDialog').count(),0);
    await tap('#ehRefresh');await wait('#ehFilters');
  };
  await p.goto(base+'/#overview');assert.deepEqual(errors,[]);await login(admin);
  await p.evaluate(()=>openEnrollmentHistory(new Event('click')));
  await wait('#ehSearch');assert.equal(await p.inputValue('#ehSearch input'),'');
  await tap('#ehClose');await absent('#enrollmentHistory');
  await history(renewed);
  assert.equal(await p.locator('.ehLink').count(),2);
  await tap('#ehClose');await absent('#enrollmentHistory');
  await detail(east);
  assert.deepEqual(await members(),[east,peer,west]);
  await p.selectOption('#ehFilters select','inactive');
  assert.match(await text('.ehCard'),/east-04/);
  assert.ok(await p.isDisabled('#ehCoverage'));
  await p.selectOption('#ehFilters select','review');
  assert.ok(await p.isDisabled('#ehCoverage'));
  await p.selectOption('#ehFilters select','');
  await p.fill('#ehFilters input','east');
  assert.deepEqual(await members(),[east,peer]);
  await tap('#ehScope summary');
  for(const [width,height] of [[320,640],[360,720],[390,844],[420,810],[421,810],[640,360],[768,1024],[1360,920]]){
    await p.setViewportSize({width,height});await fits();
  }
  await p.setViewportSize(phone);
  const html=await p.innerHTML('#enrollmentHistory');
  assert.ok(credentials.every(secret=>!html.includes(secret)));
  if(process.argv.includes('--screenshots')&&!process.argv.includes('--webkit')){
    await p.evaluate(()=>{document.activeElement.blur();getSelection()?.removeAllRanges();document.querySelector('#ehBody').scrollTop=0;});
    await p.mouse.move(1,1);await p.waitForTimeout(450);
    await p.screenshot({path:join(import.meta.dirname,'../docs/images/enroll-readiness-mobile.png'),animations:'disabled'});
  }
  await inspect([east,peer]);
  assert.deepEqual(await p.locator('#tcList article').evaluateAll(rows=>rows.map(r=>r.dataset.node).sort()),
    [east,east,peer,peer]);
  await closeReport();
  console.log('PASS enrollment to scoped coverage, 8 viewports, renewal omitted, empty scope blocked, exact ID history and no automatic trials');

  await detail(east);
  await p.fill('#ehFilters input','east');await p.selectOption('#ehFilters select','ready');
  await beat(drift);
  await failClosed(/就绪范围已变化/);
  assert.equal(await p.inputValue('#ehFilters input'),'east');
  assert.equal(await p.inputValue('#ehFilters select'),'ready');
  assert.deepEqual(await members(),[east,peer,drift]);
  await beat(drift,2);await failClosed(/就绪范围已变化/);
  assert.deepEqual(await members(),[east,peer]);
  nextBatch=r=>r.abort();
  await failClosed(/网络恢复/);
  for(const corrupt of [body=>body.id=key(),body=>body.items[0].id=peer,body=>body.counts.ready++]){
    nextBatch=async r=>{
      const response=await r.fetch(),json=await response.json();corrupt(json);
      await r.fulfill({response,json});
    };
    await failClosed(/无法核对/);
  }
  // A change between the final batch check and the readiness request must
  // fail server-side even if the client just received a healthy report.
  nextReport=async r=>{await beat(peer,2);await r.continue();};
  await tap('#ehCoverage');await wait('#rdRetry');
  assert.match(await text('#rdError'),/接入批次.*变化/);
  assert.equal(await p.locator('#tcView').count(),0);
  await closeReport();await beat(peer);
  for(const change of [body=>body.sourceBatch=replacement,body=>body.nodes[1]=body.nodes[0]]){
    await detail(east);
    nextReport=async r=>{
      const response=await r.fetch(),json=await response.json();change(json);
      await r.fulfill({response,json});
    };
    await tap('#ehCoverage');await wait('#rdRetry');
    assert.equal(await p.locator('#tcView').count(),0);
    await closeReport();
  }
  console.log('PASS enrollment scope grows and shrinks, confirmation after refresh, failed reads, malformed details and server-side drift conflict');

  const hold=async()=>{
    const gateSet=held={started:gate(),release:gate(),done:gate()};
    nextBatch=async r=>{
      const response=await r.fetch();
      gateSet.started.resolve();
      await gateSet.release.promise;
      await r.fulfill({response});
      gateSet.done.resolve();
    };
    await tap('#ehCoverage');await gateSet.started.promise;
  };
  const release=async()=>{
    held.release.resolve();await held.done.promise;await p.waitForTimeout(100);
    assert.equal(await p.locator('#readinessDialog').count(),0);
  };
  const before=reports.length;
  await detail(east);await hold();await tap('#ehClose');await absent('#enrollmentHistory');
  await history(east);await release();await wait('#ehSearch');
  await tap('[data-batch="0"]');await wait('#ehFilters');await hold();
  await controllerOffline(p,true);await absent('#enrollmentHistory');await release();
  await controllerOffline(p,false);await p.evaluate(()=>refresh(false));
  await detail(east);await hold();await p.evaluate(()=>signOut());await absent('#enrollmentHistory');
  await login(operator);await release();
  await p.evaluate(node=>openEnrollmentHistory(node),east);
  assert.equal(await p.locator('#enrollmentHistory').count(),0);
  assert.equal(reports.length,before);
  await tap('#logout');await login(admin);
  console.log('PASS stale batch response after close, disconnect or sign-out cannot open coverage for a new session');

  const long=Array.from({length:100},(_,i)=>'department-'+String(i).padStart(3,'0')+'-'.repeat(50));
  const maxBatch=await issue(long);
  for(const id of long)await beat(id);
  await p.evaluate(()=>refresh(false));
  await p.setViewportSize({width:320,height:640});
  await detail(long[0]);
  assert.match(await text('#ehAdvice'),/缩小范围/);
  await tap('#ehScope summary');await fits();await tap('#ehScope summary');
  assert.deepEqual(await members(),long);
  await inspect(long,maxBatch);
  assert.match(await text('#tcSummary'),/200/);
  await closeReport();
  await detail(long[0]);
  nextReport=r=>r.fulfill({status:414,json:{error:'long query'}});
  await tap('#ehCoverage');await wait('#rdRetry');
  assert.match(await text('#rdError'),/缩小/);
  await closeReport();
  assert.equal(pool.sql('SELECT count(*) n FROM jobs').get().n,0);
  assert.deepEqual(errors,[]);assert.deepEqual(writes,[]);
  console.log('PASS 100 ready Macs × 64-character IDs, 200 agents, 320px, proxy length warning and zero writes');
} finally {
  held?.release.resolve();
  await browser?.close();server.closeAllConnections();
  await new Promise(done=>server.close(done));
  rmSync(tmp,{recursive:true,force:true});
}
