// Exercise the real controller and browser against a local, in-memory pool.
// A Worker fixture changes its authorization only at the heartbeat boundary.
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';
import {releaseVersion} from '../lib/protocol.mjs';
import {launchPhone} from './phone-browser.mjs';

const root=join(import.meta.dirname,'../.local/tmp');
mkdirSync(root,{recursive:true,mode:0o700});
const tmp=mkdtempSync(join(root,'dispatch-settings-'));
process.env.TMPDIR=tmp;
const key=()=>randomBytes(32).toString('base64url');
const admin=key(),mini=key(),now=Date.UTC(2027,3,15,10);
const {server,pool}=createPoolServer({admin,workers:{mini},file:':memory:',
  clock:()=>now,accountingEnv:{},recoveryEnv:{}});
let browser;
try{
  const operator=pool.access.issue({id:'shift',role:'operator'},master).token;
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  async function post(path,data,token=admin){
    const r=await fetch(base+'/api/'+path,{method:'POST',redirect:'error',
      headers:{'content-type':'application/json',authorization:'Bearer '+token},
      body:JSON.stringify(data),signal:AbortSignal.timeout(5000)});
    assert.ok(r.ok,path+' failed, HTTP '+r.status);
    return r.json();
  }
  const beat=(slotCeiling,followAgents=false)=>post('worker/heartbeat',{
    id:'mini',instance:'test',mock:false,workerVersion:slotCeiling?releaseVersion:'1.0.0-rc.59',
    running:[],cpu:20,memory:35,agents:followAgents?['main','qc']:['main'],tags:[],slots:2,
    machine:{hostname:'Test Mac',fingerprint:'a'.repeat(64),chip:'Apple M4',
      checkedAt:now,gateway:true,ready:true,managed:false,skills:[],
      ...(slotCeiling?{slotCeiling,followAgents}:{}),
      agents:[{id:'main',name:'总助',skills:[]},{id:'qc',name:'质检',skills:[]}]}
  },mini);
  await beat();

  browser=await launchPhone(tmp);
  const p=await browser.newPage({viewport:{width:320,height:795},isMobile:true,hasTouch:true,serviceWorkers:'block'});
  p.setDefaultTimeout(8000);
  const errors=[];
  p.on('pageerror',e=>errors.push(e.message));
  await p.route('**/*',r=>r.request().url().startsWith(base+'/')?r.continue():r.abort());
  const qc='.roster a[data-id=qc]',joinScope='.roProfile [data-action=joinDispatch]';
  const cap='[data-action=capacity]',limit='#fields [name=limit]',consent='#capacityConsent [name=defer]';
  const login=async token=>{
    await p.fill('#login [name=token]',token);await p.tap('#login [type=submit]');
    await p.waitForSelector(qc);
  };
  const fits=async()=>assert.deepEqual(await p.evaluate(()=>[document.documentElement,...document.querySelectorAll(
    '.dispatchPending,.roGrant,.roGrant .tools,.roster a,.agentPanel,dialog[open],#fields,#memberScope,#capacityConsent')]
    .filter(e=>e.clientWidth&&e.scrollWidth>e.clientWidth+2).map(e=>e.id||e.className)),[]);
  const sync=async()=>{
    await p.waitForFunction(()=>!submitting&&!syncing);
    await p.evaluate(()=>refresh(false));
  };
  async function save(path){
    const [r]=await Promise.all([p.waitForResponse(base+'/api/nodes/mini/'+path),p.tap('#save')]);
    assert.equal(r.status(),200,path);
    await p.waitForSelector('#editor[open]',{state:'hidden'});
    await p.waitForFunction(()=>!submitting&&!syncing);
    return r.request().postDataJSON();
  }
  const current=()=>pool.nodes().find(n=>n.id==='mini');
  await p.goto(base+'/#nodes/mini/agents/qc');await login(admin);
  assert.match(await p.innerText(qc),/本机未授权/);
  assert.doesNotMatch(await p.innerText(qc),/0 \/ 2/);
  assert.match(await p.innerText('.roster a[data-id=main]'),/本成员 0 \/ 整机共享 2/);
  assert.equal(await p.locator('.roProfile [data-action=agentTask]').count(),0);
  assert.ok(await p.locator(joinScope).evaluate(b=>b.getBoundingClientRect().height>=44));
  await fits();

  // Above the old Worker's ceiling an explicit confirmation is required.
  await p.tap(cap);assert.equal(await p.getAttribute(limit,'max'),'64');
  await p.fill(limit,'7');
  assert.match(await p.innerText('#capacityConsent'),/旧版 Worker/);
  assert.equal(await p.locator(consent).evaluate(c=>c.validity.valueMissing),true);
  await p.tap(consent);await p.fill(limit,'6');
  assert.equal(await p.isChecked(consent),false);
  await p.tap(consent);await fits();
  assert.deepEqual(await save('capacity'),{limit:6,expected:null,defer:true});
  assert.equal(current().slots,2);assert.equal(current().cap,6);
  assert.match(await p.innerText('.machineReadings + .dispatchPending'),/并发目标 6/);

  // Preserve existing members on conversion from inherited to explicit scope.
  await p.tap(joinScope);
  for(const id of ['main','qc'])assert.ok(await p.isChecked('.neChoices [value='+id+']'));
  assert.match(await p.innerText('#memberScope'),/待本机放行 · 质检（qc）/);
  await fits();
  assert.deepEqual((await save('settings')).allowedAgents,['main','qc']);
  assert.deepEqual(current().agents,['main']);
  assert.match(await p.innerText(qc),/待本机放行/);
  assert.equal(await p.locator(joinScope).count(),0);
  assert.match(await p.innerText('.roGrant'),/执行机控制台.command/);
  for(const width of [320,390,768,1280,320]){
    await p.setViewportSize({width,height:795});await fits();
  }
  const request=await beat(2);
  assert.deepEqual(request.dispatchRequest,{slots:6,agents:['qc']});
  await sync();
  assert.doesNotMatch(await p.innerText('.roGrant'),/旧版 Worker|重载后/);
  assert.match(await p.innerText('.roGrant'),/无需重启。下一轮探测和心跳/);
  await p.tap('.roGrant a');
  assert.match(await p.innerText('#nodeEnrollment'),/待本机放行\s*质检（qc）/);
  const applied=await beat(8,true);
  assert.equal(applied.dispatchRequest,undefined);assert.equal(applied.dispatchLimit,6);
  await sync();
  assert.match(await p.innerText('#nodeEnrollment'),/自动跟随 OpenClaw/);
  assert.match(await p.innerText('#nodeEnrollment'),/生效上限\s*6/);
  await p.evaluate(()=>{location.hash='nodes/mini/agents/qc'});
  await p.waitForSelector('.roProfile [data-action=agentTask]');
  assert.match(await p.innerText(qc),/可接单/);
  assert.equal(await p.locator('.machineReadings + .dispatchPending').count(),0);
  await p.tap(cap);await p.fill(limit,'5');
  assert.ok(await p.isHidden('#capacityConsent'));
  assert.deepEqual(await save('capacity'),{limit:5,expected:6});
  assert.equal(current().slots,5);
  await p.tap(cap);await p.fill(limit,'');
  assert.deepEqual(await save('capacity'),{limit:null,expected:5});
  assert.equal(current().slots,2);

  // Do not lose offline IDs. Adding this member cannot lift group, cluster or pause restrictions.
  await post('nodes/mini/settings',{allowedAgents:['future','main'],group:'Ops'});
  await post('policies',{name:'Ops',allowedAgents:['main']});
  await sync();
  assert.match(await p.innerText(qc),/设备未选中/);
  await p.tap(joinScope);
  assert.deepEqual((await save('settings')).allowedAgents,['future','main','qc']);
  assert.match(await p.innerText(qc),/分组策略/);
  assert.equal(await p.locator(joinScope).count(),0);
  await post('policies',{name:'*',allowedAgents:['main']});await sync();
  assert.match(await p.innerText(qc),/集群策略/);
  await post('nodes/mini/agents/qc',{paused:true,limit:null,roles:[]});await sync();
  assert.match(await p.innerText(qc),/已暂停/);
  await beat(8);await sync();
  await p.evaluate(()=>document.querySelector('#logout').click());
  await p.evaluate(()=>{location.hash='nodes/mini/agents/qc'});
  await login(operator);
  assert.equal(await p.locator(joinScope).count(),0);
  await p.tap(cap);assert.equal(await p.getAttribute(limit,'max'),'8');
  await p.fill(limit,'9');
  assert.ok(await p.locator(limit).evaluate(c=>c.validity.rangeOverflow));
  assert.ok(await p.isHidden('#capacityConsent'));
  assert.deepEqual(errors,[]);
  console.log('PASS shared concurrency, staged targets, Worker authorization, member scope, policies and mobile access controls');
}finally{
  await browser?.close();
  if(server.listening)await new Promise(resolve=>server.close(resolve));
  rmSync(tmp,{recursive:true,force:true,maxRetries:3});
}
