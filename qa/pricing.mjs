// Check administrative pricing on mobile without any real service or model.
import {launchPhone} from './phone-browser.mjs';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';
import {randomBytes} from 'node:crypto';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {once} from 'node:events';
import {join} from 'node:path';
import assert from 'node:assert/strict';

const root=join(import.meta.dirname,'../.local/tmp');
mkdirSync(root,{recursive:true,mode:0o700});
const tmp=mkdtempSync(join(root,'pricing-'));
process.env.TMPDIR=tmp;
const card={'example/assistant':{input:2,output:8,cacheRead:0.15}};
for(let i=0;i<20;i++)card['test/agent'+i]={input:i,output:i*2};
const admin=randomBytes(32).toString('base64url');
const {server,pool,pricing}=createPoolServer({workers:{},admin,recoveryEnv:{},accountingEnv:{MODEL_RATES:JSON.stringify(card)}});
let browser;
try{
  pool.sql(`INSERT INTO usage_runs(jobId,attempt,agent,ok,recordedAt,provider,model,input,output,cacheRead,cacheWrite,tokens)
    VALUES('example',1,'main',1,?,'example','assistant',1,2,0,3,6)`).run(Date.now());
  const ops=pool.access.issue({id:'Operator',role:'operator'},master).token;
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port;
  browser=await launchPhone(tmp);
  const p=await browser.newPage({viewport:{width:390,height:844},hasTouch:true,isMobile:true});
  p.setDefaultTimeout(8500);
  const wait=selector=>p.waitForSelector(selector);
  const tap=s=>p.locator(s).first().tap();
  const hidden=s=>p.waitForSelector(s,{state:'hidden'});
  const errors=[],writes=[];
  p.on('pageerror',e=>errors.push(e.message));
  p.on('request',req=>{if(req.url()===origin+'/api/pricing'&&req.method()==='POST')writes.push(req.postDataJSON());});
  await p.route('**/*',r=>r.request().url().startsWith(origin+'/')?r.continue():r.abort());
  async function fit(){
    for(const [width,height] of [[320,620],[390,844],[844,390],[1180,850]]){
      await p.setViewportSize({width,height});
      const issues=await p.evaluate(()=>[document.documentElement,...document.querySelectorAll('#pricingDialog,#pcBody,#pcFoot,.pcCard,.pcGrid,.pcCompare,.pcValues,.pcHistory')].filter(e=>e.clientWidth && e.scrollWidth>e.clientWidth+2).map(e=>e.id||e.className));
      assert.deepEqual(issues,[],String(width));
    }
    await p.setViewportSize({width:390,height:844});
  }
  const login=async key=>{
    await p.fill('#login input',key);
    await tap('#login button');await wait('#shell');
    await tap('#more');await tap('#moreLinks a[href="#usage"]');
    await wait('#openLedger');
  };
  const approve=async()=>{
    await wait('#pcCommit');
    assert.ok(await p.isDisabled('#pcCommit'));
    await p.check('#pcConsent');await tap('#pcCommit');
  };
  const input=k=>'#pcForm [name='+k+']';
  const state=model=>pricing.list(master,new URLSearchParams({model}));
  await p.goto(origin);
  await login(admin);
  await tap('#pricingOpen');await wait('#pcNext');
  await fit();
  assert.match(await p.innerText('.pcIntro'),/1 个缺缓存价/);
  assert.match(await p.locator('.pcCard').first().innerText(),/缺少缓存写入单价/);
  await tap('#pcNext');await wait('#pcNext:disabled');
  assert.equal(await p.locator('.pcCard').count(),1);
  await p.fill('#pcFind input','assistant');await tap('#pcFind button');await wait('#pcClear');
  assert.equal(await p.locator('.pcCard').count(),1);
  await tap('.pcCard');await wait('#pcReview');await fit();
  assert.equal(await p.inputValue(input('output')),'8');
  await p.fill(input('input'),'3.75');await p.fill(input('cacheWrite'),'0');
  await tap('#pcReview');await wait('#pcConsent');await fit();
  assert.equal(writes.length,0);
  if(process.argv.includes('--screenshots')){
    await p.evaluate(()=>document.activeElement?.blur());
    await p.waitForTimeout(280);
    await p.screenshot({path:join(import.meta.dirname,'../docs/images/pricing-mobile.png')});
  }
  await approve();await wait('#pcSaved');
  assert.deepEqual(state('example/assistant').missing,[]);
  assert.deepEqual(state('example/assistant').rate,{input:3.75,output:8,cacheRead:0.15,cacheWrite:0});
  await tap('.pcHistory summary');await tap('.pcBase summary');await fit();
  assert.match(await p.innerText('.pcHistory'),/admin/);
  await tap('#pcUndo');await approve();await wait('#pcSaved');
  assert.equal(state('example/assistant').origin,'config');
  assert.equal(writes.length,2);
  console.log('PASS mobile price list, pagination, search, effective rate preview, explicit zero, change history and rollback');

  await tap('#pcBack');await wait('#pcAdd');await tap('#pcAdd');
  await p.fill('#pcModel input','invalid key');
  await tap('#pcFoot [type=submit]');await wait('#pcError:not(:empty)');
  const long='fixture/'+'alpha'.repeat(39);
  await p.fill('#pcModel input',long);await tap('#pcFoot [type=submit]');await wait('#pcReview');
  await fit();
  await p.fill(input('input'),'1');await p.fill(input('output'),'2');
  await tap('#pcReview');
  pricing.change(master,{model:long,revision:state(long).revision,action:'set',rate:{input:5,output:6},confirm:true});
  await approve();await wait('#pcReload');assert.equal(state(long).rate.input,5);
  await tap('#pcReload');await wait('#pcForm');
  assert.equal(await p.inputValue(input('input')),'5');
  await p.fill(input('input'),'7');await tap('#pcReview');
  await p.route('**/api/pricing',async r=>{await r.fetch();await r.abort();},{times:1});
  await approve();await wait('#pcReload');
  assert.equal(state(long).rate.input,7);
  assert.equal(writes.length,4);
  await tap('#pcReload');await wait('#pcForm');
  assert.equal(await p.inputValue(input('input')),'7');
  assert.equal(writes.length,4);
  await tap('#pcClose');await hidden('#pricingDialog');
  console.log('PASS adding a model, invalid and long labels, stale confirmations and lost-response recovery by readback');

  let resume;
  const gate=new Promise(r=>{resume=r;});
  let reached;
  const arrived=new Promise(r=>{reached=r;});
  await p.route('**/api/pricing?*',async r=>{
    const response=await r.fetch();
    reached();
    await gate;
    await r.fulfill({response}).catch(()=>{});
  },{times:1});
  await tap('#pricingOpen');await arrived;
  await p.evaluate(()=>signOut());
  resume();await hidden('#pricingDialog');
  await login(ops);
  assert.ok(await p.isHidden('#pricingOpen'));
  assert.ok(await p.isVisible('#openLedger'));
  assert.ok(!await p.evaluate(()=>document.body.innerText.includes('fixture/alpha')||!!document.querySelector('#pcForm')));
  assert.deepEqual(errors,[]);
  console.log('PASS pricing reset across sign-out, response isolation, role-specific actions and 320–1180 px layouts');
}finally{
  await browser?.close();
  await new Promise(resolve=>server.close(resolve));
  rmSync(tmp,{recursive:true,force:true,maxRetries:3});
}
