// Synthetic scheduler and accounts, isolated Playwright and no real operations.
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';
import {launchPhone,controllerOffline} from './phone-browser.mjs';

const root=join(import.meta.dirname,'../.local/tmp');
mkdirSync(root,{recursive:true,mode:0o700});
const tmp=mkdtempSync(join(root,'policy-browser-'));
process.env.TMPDIR=tmp;
const key=()=>randomBytes(32).toString('base64url');
const now=Date.now(),admin=key(),workers={alpha:key()};
const {server,pool,fleet}=createPoolServer({admin,workers,file:join(tmp,'qa.db'),clock:()=>now,accountingEnv:{},recoveryEnv:{}});
let browser;
try{
  fleet.heartbeat({id:'alpha',instance:'test',mock:false,cpu:70,memory:60,slots:10,tags:[],agents:['main'],
    running:[],machine:{fingerprint:'a'.repeat(64),diskFreeGB:18,checkedAt:now,ready:true,gateway:true,
      agents:[{id:'main'}],skills:[]}});
  fleet.settings('alpha',{autoThrottle:true});
  pool.access.upload(master,{name:'sample.txt',kind:'file',data:'YQ=='});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  browser=await launchPhone(tmp);
  const p=await browser.newPage({viewport:{width:1320,height:980},serviceWorkers:'block',hasTouch:true});
  const errors=[];
  p.on('pageerror',e=>errors.push(e.message));
  p.setDefaultTimeout(6500);
  const wait=selector=>p.waitForSelector(selector);
  const tap=selector=>p.tap(selector);
  const saved=()=>p.waitForFunction(()=>document.querySelector('#rpNote').textContent.includes('已保存'));
  const widths=async()=>{
    for(const width of [1320,768,390,320]){
      await p.setViewportSize({width,height:840});
      const clipped=await p.evaluate(()=>[document.documentElement,...document.querySelectorAll(
        '.mgTabs,#rpPage,#rpFields,#rpPage label,.rpLine,.rpStats,.rpRow,#rpPage button')].filter(
        e=>e.scrollWidth>e.clientWidth+2).map(e=>[e.id||e.className,e.scrollWidth,e.clientWidth]));
      assert.deepEqual(clipped,[],width+'px '+JSON.stringify(clipped));
      const groups=await p.locator('#rpForm .rpLine>div').evaluateAll(groups=>groups.map(g=>
        [...g.children].map(b=>{const {top,width,height}=b.getBoundingClientRect();return {top,width,height};})));
      for(const [a,b] of groups)assert.ok(a.top===b.top&&a.height===b.height&&a.height>=44&&Math.abs(a.width-b.width)<1);
    }
  };
  await p.goto(base+'/#management');
  await p.fill('#login [name=token]',admin);
  await tap('#login [type=submit]');
  await tap('[data-manage="mgDispatch"]');
  await wait('#rp-cpu');
  assert.equal(await p.inputValue('#rp-cpu'),'92');
  await p.fill('#rp-cpu','70');
  await p.fill('#rp-retain','30');
  await p.fill('#rp-diskGB','20');
  await p.fill('#rp-cpuWeight','30');
  assert.ok(await p.isDisabled('#rpPreview'));
  assert.match(await p.innerText('#rpWeights'),/110%/);
  await p.fill('#rp-slotWeight','50');
  await p.fill('#rp-preferenceMs','7500');
  await tap('#rpPreview');
  await wait('#rpSave:enabled');
  assert.match(await p.innerText('#rpRows'),/10 → 3/);
  assert.equal(pool.nodes()[0].slots,10);
  if(process.argv.includes('--screenshots'))await p.screenshot({path:join(root,'dispatch-policy.png'),fullPage:true,animations:'disabled'});
  await widths();
  await p.fill('#rp-retain','40');
  assert.ok(await p.isDisabled('#rpSave'));
  await tap('#rpPreview');
  await tap('#rpSave:enabled');
  await saved();
  assert.equal(pool.nodes()[0].slots,4);
  assert.equal(pool.resourcePolicy.read('dispatch').values.preferenceMs,7500);
  await tap('#rpDefault');
  assert.equal(await p.inputValue('#rp-cpu'),'92');
  await tap('#rpUndo');
  assert.equal(await p.inputValue('#rp-cpu'),'70');
  await tap('#rpPage [data-action=policy]');
  await wait('#editor[open]');
  await p.keyboard.press('Escape');
  await tap('.mgTabs a[href="#management/storage"]');
  await wait('#rp-documentsMiB');
  await wait('#rpDisk strong');
  assert.match(await p.innerText('#rpDisk'),/当前最大可分配空间/);
  assert.equal(await p.locator('#rpDisk strong').count(),4);
  assert.deepEqual(await p.evaluate(()=>[0,512*2**20,2**30,1.5*2**30,2**40].map(formatSize)),
    ['0 B','512 MiB','1 GiB','1.5 GiB','1 TiB']);
  await tap('[data-limit=documentsMiB]');
  assert.ok(await p.isEnabled('#rpPreview'));
  assert.ok(await p.isDisabled('#rpSave'));
  assert.ok(await p.isDisabled('[data-limit=documentsMiB]'));
  await tap('#rpUndo');
  await p.fill('#rp-documentsMiB','1024');
  await p.locator('#rp-artifactsMiB').focus();
  assert.equal(await p.inputValue('#rp-documentsMiB'),'1');
  assert.equal(await p.inputValue('#rpUnit-documentsMiB'),'1024');
  await p.fill('#rp-documentsMiB','1.5');
  await p.selectOption('#rpUnit-documentsMiB','1');
  assert.equal(await p.inputValue('#rp-documentsMiB'),'1536');
  await p.fill('#rp-documentsMiB','2048.5');
  assert.ok(await p.isDisabled('#rpPreview'));
  await p.fill('#rp-documentsMiB','256');
  assert.equal(await p.inputValue('#rp-artifactsMiB'),'512');
  const nextDisk=p.waitForResponse(r=>r.url().endsWith('/api/resource-policy')&&r.request().method()==='GET');
  await p.evaluate(()=>{
    const actual=Date.now;
    try{Date.now=()=>actual()+16000;renderManagement();}
    finally{Date.now=actual;}
  });
  await nextDisk;
  assert.equal(await p.inputValue('#rp-documentsMiB'),'256');
  await tap('#rpPreview');
  await wait('#rpSave:enabled');
  assert.match(await p.innerText('#rpRows'),/admin/);
  await widths();
  pool.resourcePolicy.change(master,{section:'storage',revision:0,values:{documentsMiB:128,artifactsMiB:32}},false);
  await tap('#rpSave');
  await wait('#rpNote.rpError');
  assert.ok(await p.isDisabled('#rpSave'));
  await tap('#rpRead');
  await wait('#rpPreview:enabled');
  assert.equal(await p.inputValue('#rp-documentsMiB'),'256');
  assert.equal(await p.inputValue('#rp-artifactsMiB'),'32');
  await tap('#rpPreview');
  await wait('#rpSave:enabled');
  await controllerOffline(p,true);
  await wait('#rpSave:disabled');
  await controllerOffline(p,false);
  await p.waitForSelector('#warning',{state:'hidden'});
  await tap('#rpSave:enabled');
  await saved();
  assert.equal(pool.resourcePolicy.read('storage').values.documentsMiB,256);
  await p.fill('#rp-documentsMiB','1024');
  await p.fill('#rp-artifactsMiB','1536');
  await tap('#rpPreview');
  await wait('#rpSave:enabled');
  await tap('#rpSave');
  await saved();
  assert.equal(pool.resourcePolicy.read('storage').values.artifactsMiB,1536);
  assert.equal(await p.inputValue('#rp-artifactsMiB'),'1.5');
  assert.match(await p.innerText('#rpHint-documentsMiB'),/当前 1 GiB · 默认 512 MiB/);
  if(process.argv.includes('--screenshots')){
    await p.setViewportSize({width:390,height:860});
    await p.screenshot({path:join(root,'storage-policy-mobile.png'),fullPage:true,animations:'disabled'});
  }
  await tap('#rpDefault');
  assert.equal(await p.inputValue('#rp-documentsMiB'),'512');
  assert.equal(await p.inputValue('#rpUnit-documentsMiB'),'1');
  await tap('#rpUndo');
  assert.equal(await p.inputValue('#rp-documentsMiB'),'1');
  await p.evaluate(()=>{location.hash='nodes';});
  await wait('#nfList');
  assert.match(await p.textContent('#nfLimits'),/70%.*20 GiB/);
  await p.evaluate(()=>{location.hash='files';});
  await wait('#libUsage progress');
  assert.equal(await p.getAttribute('#libUsage progress','max'),String(1024*1048576));
  assert.deepEqual(errors,[]);
  console.log('PASS management pages, live resource policy preview, quotas, concurrent edits, offline handling and mobile layouts');
}finally{
  await browser?.close();
  if(server.listening)await new Promise(r=>server.close(r));
  rmSync(tmp,{recursive:true,force:true});
}
