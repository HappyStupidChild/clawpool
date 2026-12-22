// A disposable in-memory controller and local snapshots, never live Docker.
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {master} from '../lib/access.mjs';
import {createPoolServer} from '../lib/http.mjs';
import {components,containerRoster} from '../lib/local-status.mjs';
import {releaseVersion} from '../lib/protocol.mjs';
import {controllerOffline,launchPhone} from './phone-browser.mjs';

const parent=join(import.meta.dirname,'../.local/tmp');
mkdirSync(parent,{recursive:true,mode:0o700});
const tmp=mkdtempSync(join(parent,'managed-services-'));
process.env.TMPDIR=tmp;
const admin=randomBytes(32).toString('base64url'),localStatusFile=join(tmp,'report.json');
const now=Date.now(),secret='private-payload-must-not-appear';
const {server,pool}=createPoolServer({admin,file:':memory:',workers:{},clock:()=>now,
  localStatusFile,workerUrl:'https://192.168.7.46:9443',accountingEnv:{},recoveryEnv:{}});
const operator=pool.access.issue({id:'support',role:'operator'},master).token;
function report(checkedAt=now,engine=true){
  const active=['pool','edge','redis','grafana','prometheus'];
  const inventory={
    engine,edgeConfigured:true,hosts:['worker','openclaw'],note:secret,
    queues:[{id:'redis',state:'ok'},{id:'temporal',state:'error'}],
    containers:containerRoster.map(({id})=>({id,status:active.includes(id)?'running':'missing',name:secret,
      health:['pool','redis'].includes(id)?'healthy':active.includes(id)?'none':'unknown',
      restart:active.includes(id)?'unless-stopped':'unknown'}))
  };
  const checks=components.map(id=>{
    const good=['pool','edge','startup','monitor','worker','openclaw'].includes(id);
    return {id,state:good?'ok':'error',detail:good?'检查正常':'未找到部署'};
  });
  writeFileSync(localStatusFile,JSON.stringify({version:releaseVersion,checkedAt,inventory,checks}),{mode:0o600});
}
let browser;
try{
  report();
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port,url=base+'/api/services';
  async function api(token,status,body,target=url){
    const res=await fetch(target,{method:body?'POST':'GET',headers:{authorization:'Bearer '+token,
      'content-type':'application/json'},body:body?JSON.stringify(body):undefined});
    assert.equal(res.status,status);
    const raw=await res.text();
    assert.ok(!raw.includes(secret));
    return JSON.parse(raw);
  }
  const initial=await api(admin,200);
  assert.equal(initial.revision,0);
  assert.deepEqual(initial.locked,['pool','edge']);
  await api(operator,403);
  await api(operator,403,{required:['pool','edge'],revision:0});
  await api(admin,400,undefined,url+'?extra=true');
  await api(admin,409,{required:['pool'],revision:0});
  await api(admin,400,{required:['pool','edge'],revision:0,command:'restart'});
  browser=await launchPhone(tmp);
  const p=await browser.newPage({viewport:{width:390,height:844},hasTouch:true,isMobile:true,serviceWorkers:'block'});
  p.setDefaultTimeout(7000);
  const errors=[],posts=[];
  p.on('pageerror',err=>errors.push(err.message));
  await p.route('**/*',route=>{
    const req=route.request();
    if(req.url()===url&&req.method()==='POST'){
      posts.push(req.postDataJSON());return route.continue();
    }
    if(!req.url().startsWith(base+'/')||req.method()!=='GET'){
      errors.push('Unexpected external request or write');return route.abort();
    }
    return route.continue();
  });
  const wait=selector=>p.waitForSelector(selector,{state:'visible'});
  const login=async token=>{
    await p.fill('#login [name=token]',token);
    await p.tap('#login [type=submit]');
    await wait('#shell');
  };
  const content=(selector,text)=>p.waitForFunction(([selector,text])=>document.querySelector(selector)?.textContent.includes(text),[selector,text]);
  const input=id=>p.locator('#msGroups input[value="'+id+'"]');
  const save=async status=>{
    const [res]=await Promise.all([p.waitForResponse(r=>r.url()===url&&r.request().method()==='POST'),p.tap('#msSave')]);
    assert.equal(res.status(),status);
  };
  async function fit(width){
    await p.setViewportSize({width,height:844});
    await p.evaluate(()=>document.fonts.ready);
    const overflow=await p.evaluate(()=>[document.documentElement,...document.querySelectorAll(
      '#nfHealth,#nfHealth .nfButtons,#msServices,#msServices *')].filter(el=>
        el.clientWidth&&el.scrollWidth>el.clientWidth+2).map(el=>[el.id||el.className||el.tagName,el.scrollWidth,el.clientWidth]));
    assert.deepEqual(overflow,[],width+'px');
  }
  await p.goto(base+'/#nodes');await login(admin);
  await content('#nfVerdict','8 项正常');
  await p.tap('#nfToggle');
  assert.equal(await p.locator('.nfCheck').count(),8);
  assert.ok(!(await p.innerText('#nfReport')).includes('模型网关'));
  await fit(320);
  await p.tap('#nfServices');
  await content('#msOrigin','自动识别');
  assert.equal(await p.locator('#msContainers article').count(),6);
  assert.equal(await p.locator('.msUnit').count(),10);
  assert.ok(await input('pool').isDisabled());
  assert.ok(await input('edge').isDisabled());
  assert.ok(!(await p.innerText('#msServices')).includes(secret));
  for(const width of [1440,768,390,320])await fit(width);
  await input('gateway').check();
  await p.evaluate(()=>refresh(false));
  await p.tap('#msRead');
  await wait('#msSave:enabled');
  assert.ok(await input('gateway').isChecked());
  assert.equal(posts.length,0);
  await save(200);
  await content('#msOrigin','第 1 版');
  await content('#msSummary','项待处理');
  assert.equal(posts[0].revision,0);
  assert.ok(posts[0].required.includes('gateway'));
  await input('gateway').uncheck();
  const prior=await api(admin,200);
  await api(admin,200,{revision:1,required:[...prior.required,'remote']});
  await save(409);
  await wait('#msConflict');
  await fit(320);
  assert.ok(!(await input('gateway').isChecked()));
  assert.ok(await p.isDisabled('#msSave'));
  await p.tap('#msMerge');
  assert.ok(await input('remote').isChecked());
  assert.ok(!(await input('gateway').isChecked()));
  await save(200);
  await content('#msOrigin','第 3 版');
  assert.equal(posts[2].revision,2);
  assert.ok(posts[2].required.includes('remote')&&!posts[2].required.includes('gateway'));
  await input('remote').uncheck();
  report(now,false);
  await p.tap('#msRead');
  await content('#msHost','无法连接本机 Docker 引擎');
  assert.equal(await p.getAttribute('#msSummary .msBadge','data-state'),'error');
  assert.equal(await p.getAttribute('#msHost > div:first-child .msBadge','data-state'),'ok');
  assert.equal(await p.getAttribute('#msHost > div:last-child .msBadge','data-state'),'error');
  assert.equal(await p.locator('#msContainers .msBadge:not([data-state="unknown"])').count(),0);
  assert.ok(await p.isDisabled('#msSave'));
  assert.ok(await p.isDisabled('#msFilter'));
  assert.ok(!(await input('remote').isChecked()));
  await fit(320);
  report(now-180000);
  await p.tap('#msRead');
  await content('#msSummary','已过期');
  assert.equal(await p.getAttribute('#msSummary .msBadge','data-state'),'unknown');
  assert.equal(await p.locator('#msHost .msBadge:not([data-state="unknown"])').count(),0);
  assert.ok(await p.isDisabled('#msSave'));
  assert.ok(!(await input('remote').isChecked()));
  report();
  await p.tap('#msRead');await wait('#msSave:enabled');
  await controllerOffline(p,true);
  await content('#msSummary','中断');
  assert.ok(await p.isDisabled('#msSave'));
  await controllerOffline(p,false);
  await wait('#msSave:enabled');
  await p.tap('#msDiscard');
  assert.ok(await input('remote').isChecked());
  assert.equal(posts.length,3);
  await p.evaluate(()=>{location.hash='nodes'});
  await content('#nfVerdict','2 项待处理');
  await p.tap('#logout');
  await login(operator);
  await p.evaluate(()=>{location.hash='management/services'});
  await wait('nav a[href="#overview"][aria-current]');
  assert.equal(await p.locator('#msServices,#nfServices').count(),0);
  assert.deepEqual(errors,[]);
  console.log('PASS managed services, admin-only scope, real SQLite revisions, queue filtering, drafts, stale and mobile views');
}finally{
  await browser?.close();
  server.closeAllConnections();
  await new Promise(resolve=>server.close(resolve));
  rmSync(tmp,{force:true,recursive:true});
}
