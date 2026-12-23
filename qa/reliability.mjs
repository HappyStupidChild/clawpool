// Browser-driven job creation and operator decisions against an isolated real scheduler.
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';
import {launchPhone} from './phone-browser.mjs';

const root=join(import.meta.dirname,'../.local/tmp');
mkdirSync(root,{recursive:true,mode:0o700});
const tmp=mkdtempSync(join(root,'case-check-'));
process.env.TMPDIR=tmp;
const key=()=>randomBytes(32).toString('base64url');
const now=Date.now(),admin=key(),id='mini-qa';
const {pool,server,fleet,jobInputs}=createPoolServer({clock:()=>now,admin,workers:{[id]:key()},file:':memory:',
  accountingEnv:{},recoveryEnv:{}});
let browser;
try{
  fleet.heartbeat({id,instance:'fixture',mock:false,cpu:10,memory:15,slots:2,tags:[],agents:['main'],
    running:[],machine:{fingerprint:'a'.repeat(64),checkedAt:now,ready:true,gateway:true,managed:true,
      version:'2026.10.3',agents:[{id:'main'}],skills:[]}});
  const fail=()=>{
    const {job}=pool.claim(id);
    assert.ok(job);
    pool.finish({id,jobId:job.id,lease:job.lease,uncertain:true,output:'未取得外部系统回执'});
  };
  for(const [kind,businessId] of [['file','REPORT-1202'],['email','MAIL-827'],['inventory','STOCK-369']]){
    jobInputs.submit(master,{agent:'main',prompt:'核对业务结果',reliability:{kind,businessId}},randomUUID());
    fail();
  }
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  browser=await launchPhone(tmp);
  const touch=process.argv.includes('--webkit');
  const p=await browser.newPage({hasTouch:touch,viewport:{width:1360,height:936},serviceWorkers:'block'});
  const errors=[];
  p.on('pageerror',e=>errors.push(e.message));
  p.setDefaultTimeout(7500);
  const press=selector=>touch?p.tap(selector):p.click(selector);
  await p.goto(base+'/#jobs');await p.fill('#login [name=token]',admin);
  await press('#login [type=submit]');
  await press('#create');await p.fill('#jobForm textarea[name=prompt]','创建一笔采购单');
  await press('#jobReliability summary');
  await p.selectOption('#reliabilityKind','order');
  assert.ok(await p.isDisabled('#jobForm [name=maxAttempts]'));
  await p.fill('#businessId','ERP-2026-810');
  await press('#jobForm [type=submit]');
  await p.waitForSelector('#composer',{state:'hidden'});
  await press('#clearReceipt');
  const record=pool.reliability.byRef.get('erp-2026-810');
  assert.ok(record);fail();
  await p.evaluate(()=>{location.hash='management/reliability';});
  await p.waitForSelector('[data-rel-review]');
  const resize=width=>p.setViewportSize({width,height:950});
  const shot=async name=>{
    if(!process.argv.includes('--screenshots'))return;
    await p.waitForSelector('#toast',{state:'hidden'});
    await p.screenshot({path:join(import.meta.dirname,'../docs/images/'+name+'.png')});
  };
  await shot('reliability');
  for(const width of [1360,768,390,320]){
    await resize(width);
    assert.ok(await p.locator('#relView').evaluate(el=>el.scrollWidth<=el.clientWidth+1),'overflow '+width);
  }
  await resize(390);
  await p.fill('#relQuery','erp-2026-810');
  await press('#relSearch button');
  await p.waitForFunction(()=>document.querySelectorAll('[data-rel-review]').length===1);
  await press('[data-rel-open]');
  await p.waitForFunction(()=>document.querySelector('#detail[open] #detailBody')?.textContent.includes('ERP-2026-810'));
  assert.match(await p.innerText('#detailBody'),/ERP-2026-810/);
  await p.keyboard.press('Escape');
  p.on('dialog',dlg=>dlg.accept());
  for(const action of ['take','retry']){
    await press('[data-rel-review]');
    await p.selectOption('#editForm [name=decision]',action);
    await p.fill('#editForm [name=note]','已核对采购系统未生成订单');
    await p.fill('#editForm [name=businessId]','ERP-2026-810');
    if(action==='retry'){
      await p.evaluate(()=>{document.activeElement.blur();document.querySelector('#editor').scrollTop=0;});
      await shot('reliability-mobile');
    }
    await press('#save');
    await p.waitForSelector('#editor',{state:'hidden'});
  }
  assert.equal(pool.get(record.job).status,'queued');
  assert.equal(pool.claim(id).job.id,record.job);
  pool.workflows.start({name:'分析断点',steps:[{agent:'main',prompt:'调研'},{agent:'main',prompt:'报告'}]},'admin');
  fail();pool.workflows.tick();
  await p.selectOption('#relScope','checkpoints');
  await p.fill('#relQuery','分析断点');
  await press('#relSearch button');
  await p.waitForFunction(()=>document.querySelector('#relItems')?.textContent.includes('分析断点'));
  await press('[data-rel-review]');
  await p.fill('#editForm [name=note]','确认只读任务无业务影响');
  await press('#editForm [name=verified]');
  await press('#save');
  await p.waitForSelector('#editor',{state:'hidden'});
  assert.equal(pool.workflows.list()[0].status,'running');
  assert.deepEqual(errors,[]);
  console.log('PASS business reference, intake safeguards, failure isolation, mobile takeover and verified retry');
}finally{
  await browser?.close();
  server.closeAllConnections();server.close();
  rmSync(tmp,{recursive:true,force:true});
}
