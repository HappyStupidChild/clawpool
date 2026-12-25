// Real in-memory scheduler, two synthetic Macs sharing one agent ID.
// Never submits a task to a real worker or connects to external services.
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {master} from '../lib/access.mjs';
import {createPoolServer} from '../lib/http.mjs';
import {launchPhone} from './phone-browser.mjs';

const root=join(import.meta.dirname,'../.local/tmp');
mkdirSync(root,{recursive:true,mode:0o700});
const tmp=mkdtempSync(join(root,'wf-targets-'));
process.env.TMPDIR=tmp;
const key=()=>randomBytes(32).toString('base64url'),admin=key();
const now=Date.now(),nodes=['mini-01','mini-02'];
const workers=Object.fromEntries(nodes.map(n=>[n,key()]));
const {server,pool,fleet}=createPoolServer({admin,workers,file:':memory:',clock:()=>now,accountingEnv:{},recoveryEnv:{}});
let browser;
try{
  const policy=(id,paused=false)=>fleet.agentSettings(id,'main',{paused,limit:2,roles:['editor']},master.id);
  nodes.forEach((id,i)=>{
    fleet.heartbeat({id,instance:id,mock:false,agents:['main'],tags:[i?'qc':'lab'],slots:2,running:[],cpu:12,memory:30,
      machine:{fingerprint:String(i+1).repeat(64),hostname:'test-'+i,ready:true,gateway:true,managed:true,
        checkedAt:now,skills:[],agents:[{id:'main',name:i?'校对助手':'研发助手'},{id:'not-granted',name:'未授权名字'}]}});
    fleet.settings(id,{name:'研发组'});
    policy(id);
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  const errors=[],starts=[],preview=[];
  browser=await launchPhone(tmp);
  const p=await browser.newPage({viewport:{width:1366,height:900},hasTouch:true,serviceWorkers:'block'});
  p.on('pageerror',err=>errors.push(err.message));
  p.setDefaultTimeout(7500);
  await p.route('**/*',route=>{
    const req=route.request();
    if(!req.url().startsWith(base+'/'))return route.abort();
    if(req.method()==='POST'&&req.url()===base+'/api/workflows')starts.push(req.postDataJSON());
    if(req.method()==='POST'&&req.url()===base+'/api/dispatch/preview')preview.push(req.postDataJSON());
    return route.continue();
  });
  const tap=s=>p.tap(s),wait=s=>p.waitForSelector(s),hide=s=>p.waitForSelector(s,{state:'hidden'});
  const row=i=>'#steps .flowStep:nth-child('+i+') ';
  const field=(i,name)=>row(i)+'[name="'+name+'"]';
  const choices=i=>row(i)+'.wfTarget ';
  const pick=(i,pin,id='main')=>choices(i)+'[data-wf-node="'+pin+'"][data-wf-target="'+id+'"]';
  const verify=async(i,agent,pin)=>{
    assert.equal(await p.inputValue(field(i,'pin')),pin);
    assert.equal(await p.inputValue(field(i,'agent')),agent);
  };
  await p.goto(base+'/#workflows');
  await p.fill('#login [name=token]',admin);
  await tap('#login [type=submit]');
  await tap('#contextAction');
  await p.fill('#wfEditor [name=name]','跨设备同名智能体');
  await tap(choices(1)+'summary');
  await wait(pick(1,'mini-02'));
  assert.equal(await p.locator(choices(1)+'[data-wf-target]').count(),2);
  assert.doesNotMatch(await p.innerText(choices(1)+'.wfPickRows'),/未授权名字|not-granted/);
  assert.match(await p.innerText(pick(1,'mini-01')),/研发助手（main）[\s\S]*研发组（mini-01）/);
  assert.match(await p.innerText(pick(1,'mini-02')),/校对助手（main）[\s\S]*研发组（mini-02）/);
  for(const width of [1366,390,320]){
    await p.setViewportSize({width,height:900});
    if(process.argv.includes('--screenshots')&&width!==320){
      await p.locator(choices(1)+'summary').scrollIntoViewIfNeeded();
      await p.locator(choices(1)+'summary').evaluate(el=>el.scrollIntoView({block:'start'}));
      await p.waitForTimeout(250);
      await p.screenshot({path:join(import.meta.dirname,'../docs/images/flow-targets'+(width===390?'-mobile':'')+'.png')});
    }
    assert.deepEqual(await p.evaluate(()=>[...document.querySelectorAll('#fcInspector,.wfTarget,.wfPickBody,.wfPickRows,[data-wf-target]')]
      .filter(el=>el.clientWidth&&el.scrollWidth>el.clientWidth+1).map(el=>el.className)),[],String(width));
  }
  await p.fill(choices(1)+'input','研发组 校对');
  await hide(pick(1,'mini-01'));
  await tap(pick(1,'mini-02'));
  await verify(1,'main','mini-02');
  await p.fill(field(1,'prompt'),'检查数据');
  assert.match(await p.getAttribute('[data-fc-node="0"]','aria-label'),/校对助手（main）.*研发组（mini-02）/);
  await tap(row(1)+'[data-action=stepPreflight]');
  await wait('#pfResult .pfNode');
  assert.equal(preview[0].pin,'mini-02');
  assert.equal(preview[0].agent,'main');
  assert.match(await p.innerText('#pfResult'),/校对助手（main）/);
  await tap('#pfBack');
  // A stale choice must not silently broaden to all devices or switch machines.
  policy('mini-02',true);
  await p.evaluate(()=>refresh());
  await verify(1,'main','mini-02');
  await wait(row(1)+'.wfScope:has-text("未匹配")');
  await tap(choices(1)+'summary');
  await wait(pick(1,'mini-01'));
  await hide(pick(1,'mini-02'));
  policy('mini-02');
  await p.evaluate(()=>refresh());
  await wait(pick(1,'mini-02'));
  await tap(pick(1,'mini-02'));
  await p.selectOption(field(2,'route'),'role');
  await tap(choices(2)+'summary');
  await tap(pick(2,'mini-02','editor'));
  await verify(2,'editor','mini-02');
  await tap(choices(2)+'summary');
  await tap(choices(2)+'[data-wf-mode=auto]');
  await tap(pick(2,'','editor'));
  await verify(2,'editor','');
  await p.selectOption(field(2,'route'),'agent');
  await p.fill(field(2,'tag'),'lab');
  await tap(choices(2)+'summary');
  await wait(pick(2,'mini-01'));
  await hide(pick(2,'mini-02'));
  await tap(pick(2,'mini-01'));
  await verify(2,'main','mini-01');
  await p.fill(field(2,'tag'),'');
  await p.fill(field(2,'prompt'),'整理报告');
  await tap('#wfSaveTemplate');
  await wait('.wfTemplateSave small:has-text("已保存第 1 版")');
  await p.keyboard.press('Escape');
  await hide('#editor');
  await tap('#wfTemplatesToggle');
  await tap('[data-wft-open]');
  await wait('#wfEditor');
  await verify(1,'main','mini-02');
  await verify(2,'main','mini-01');
  await tap(row(1)+'[data-fc-move="1"]');
  await verify(1,'main','mini-01');
  await tap(row(1)+'[data-fc-move="1"]');
  await verify(1,'main','mini-02');
  const [reply]=await Promise.all([p.waitForResponse(r=>r.url()===base+'/api/workflows'),tap('#save')]);
  assert.ok(reply.ok());
  assert.deepEqual(starts[0].steps.map(s=>[s.agent,s.pin]),[['main','mini-02'],['main','mini-01']]);
  assert.ok(!pool.claim('mini-01').job);
  const job=pool.claim('mini-02').job;
  assert.equal(job.agent,'main');
  pool.finish({id:'mini-02',jobId:job.id,lease:job.lease,ok:true,output:'核对完毕'});
  pool.workflows.tick();
  assert.ok(!pool.claim('mini-02').job);
  const next=pool.claim('mini-01').job;
  assert.equal(next.agent,'main');
  assert.match(next.prompt,/核对完毕/);
  assert.deepEqual(errors,[]);
  console.log('PASS same-ID route, per-device names, preview, policy refresh, role, automatic mode, template, reorder and two actual claims');
}finally{
  await browser?.close();
  server.closeAllConnections();
  server.close();
  rmSync(tmp,{recursive:true,force:true});
}
