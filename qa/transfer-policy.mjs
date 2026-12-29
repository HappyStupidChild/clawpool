// Disposable scheduler and browser. No real account, Worker or file transfer.
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {master} from '../lib/access.mjs';
import {createPoolServer} from '../lib/http.mjs';
import {changeTransferPolicy,policyReport,transferPolicy} from '../lib/transfer-policy.mjs';
import {launchPhone,controllerOffline} from './phone-browser.mjs';

const root=join(import.meta.dirname,'../.local/tmp/rc113');
mkdirSync(root,{recursive:true,mode:0o700});
const tmp=mkdtempSync(join(root,'policy-browser-'));
process.env.TMPDIR=tmp;
const MiB=2**20,GiB=2**30;
const key=()=>randomBytes(32).toString('base64url'),admin=key();
const {server,pool}=createPoolServer({admin,workers:{fixture:key()},file:join(tmp,'qa.db'),accountingEnv:{},recoveryEnv:{}});
let browser;
try{
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  browser=await launchPhone(tmp);
  const page=await browser.newPage({viewport:{width:1320,height:920},serviceWorkers:'block',hasTouch:true});
  const errors=[],writes=[];
  const endpoint=base+'/api/drive/transfer-policy';
  page.on('pageerror',e=>errors.push(e.message));
  page.on('request',req=>{
    if(req.url()===endpoint&&req.postDataJSON()?.values)writes.push(req.postDataJSON());
  });
  page.setDefaultTimeout(7200);
  const wait=selector=>page.waitForSelector(selector);
  const tap=selector=>page.tap(selector);
  const loaded=()=>wait('#rpTxRead:enabled');
  const saved=()=>page.waitForFunction(()=>document.querySelector('#rpTxNote')?.textContent.includes('已保存'));
  const checkLayout=async()=>{
    const clipped=await page.evaluate(()=>[document.documentElement,...document.querySelectorAll(
      '#rpTransfer,#rpTransfer label,#rpTransfer fieldset,#rpTransfer .rpLine,#rpTransfer button,#rpTransfer summary,#rpTransfer .rpTxAmount'
    )].filter(e=>e.scrollWidth>e.clientWidth+2).map(e=>[e.id||e.className,e.scrollWidth,e.clientWidth]));
    assert.deepEqual(clipped,[]);
    const rects=await page.locator('#rpTxForm .rpLine button').evaluateAll(rows=>rows.map(r=>{
      const {height,width,top}=r.getBoundingClientRect();return {height,width,top};
    }));
    assert.ok(rects.every(r=>r.height>=44));
    assert.equal(rects[0].top,rects[1].top);
    assert.ok(Math.abs(rects[0].width-rects[1].width)<1);
  };
  await page.goto(base+'/#management/storage');
  await page.fill('#login [name=token]',admin);
  await tap('#login [type=submit]');
  await wait('#rpTx-maxBytes');
  await wait('#rp-documentsMiB');
  await loaded();
  assert.equal(await page.inputValue('#rpTx-maxBytes'),'10');
  assert.equal(await page.inputValue('#rpTxUnit-maxBytes'),String(GiB));
  assert.equal(await page.inputValue('#rpTx-attachmentBytes'),'5');
  assert.equal(await page.inputValue('#rpTx-uploadKiB'),'0');
  assert.ok(await page.isDisabled('#rpTxSave'));
  assert.match(await page.innerText('#rpTxRate'),/4 MiB/);
  const snap=async name=>{
    if(process.argv.includes('--screenshots'))await page.locator('#rpTransfer').screenshot({
      path:join(root,'transfer-policy-'+name+'.png'),animations:'disabled'});
  };
  await snap('desktop');
  await page.setViewportSize({width:390,height:1350});
  await page.locator('#rpTransfer').evaluate(e=>e.scrollIntoView({block:'start',behavior:'instant'}));
  await snap('mobile');
  if(process.argv.includes('--screenshots')){
    // Align the real fixed navigation with the bottom of the full-height capture.
    const height=await page.evaluate(()=>document.documentElement.scrollHeight);
    await page.setViewportSize({width:390,height});
    await page.evaluate(()=>scrollTo({top:0,behavior:'instant'}));
    await page.screenshot({path:join(root,'storage-policy-mobile-clean.png'),animations:'disabled'});
  }
  await tap('#rpTxKinds summary');
  assert.equal(await page.locator('#rpTxGroups input').count(),policyReport(pool).availableExtensions.length);
  for(const width of [1320,870,768,480,390,320]){
    await page.setViewportSize({width,height:860});await checkLayout();
  }
  await page.setViewportSize({width:390,height:860});
  await tap('#rpTxKinds summary');
  await page.fill('#rp-documentsMiB','256');
  await page.fill('#rpTx-attachmentBytes','6');
  assert.ok(await page.isDisabled('#rpTxSave'));
  await page.fill('#rpTx-attachmentBytes','4');
  await page.fill('#rpTx-uploadKiB','63');
  assert.ok(await page.isDisabled('#rpTxSave'));
  await page.fill('#rpTx-uploadKiB','1536');
  await page.fill('#rpTx-maxBytes','1.5');
  assert.equal(await page.inputValue('#rpTxUnit-uploadKiB'),'1024');
  assert.equal(await page.inputValue('#rpTx-uploadKiB'),'1.5');
  await page.selectOption('#rpTxUnit-maxBytes',String(MiB));
  assert.equal(await page.inputValue('#rpTx-maxBytes'),'1536');
  await page.selectOption('#rpTx-concurrency','3');
  await tap('#rpTxKinds summary');
  await tap('#rpTxGroups [value=zip]');
  await tap('#rpTxKinds summary');
  await wait('#rpTxSave:enabled');
  await controllerOffline(page,true);
  await wait('#rpTxSave:disabled');
  assert.ok(await page.isDisabled('#rpTxRead'));
  await controllerOffline(page,false);
  await wait('#rpTxSave:enabled');
  await page.evaluate(()=>{
    document.querySelector('#rpTxSave').click();
    document.querySelector('#rpTxForm').requestSubmit();
  });
  await saved();
  assert.equal(writes.length,1);
  const active=transferPolicy(pool);
  assert.equal(active.maxBytes,1.5*GiB);
  assert.equal(active.uploadKiB,1536);
  assert.equal(active.attachmentBytes,4*MiB);
  assert.equal(active.concurrency,3);
  assert.ok(active.extensions.includes('zip'));
  assert.equal(await page.inputValue('#rp-documentsMiB'),'256');
  assert.equal(pool.resourcePolicy.read('storage').revision,0);
  await tap('#rpTxDefault');
  assert.equal(await page.inputValue('#rpTx-uploadKiB'),'0');
  await tap('#rpTxUndo');
  assert.equal(await page.inputValue('#rpTx-uploadKiB'),'1.5');
  await page.fill('#rpTx-storageBytes','3');
  changeTransferPolicy(pool,master,{revision:active.revision,values:{...writes[0].values,downloadKiB:512,
    extensions:active.extensions.filter(x=>x!=='jpg')}});
  await tap('#rpTxSave');
  await wait('#rpTxNote.rpError');
  assert.ok(await page.isDisabled('#rpTxSave'));
  await tap('#rpTxRead');
  await wait('#rpTxSave:enabled');
  assert.equal(await page.inputValue('#rpTx-storageBytes'),'3');
  assert.equal(await page.inputValue('#rpTx-downloadKiB'),'512');
  assert.ok(!await page.isChecked('#rpTxGroups [value=jpg]'));
  await tap('#rpTxSave');
  await saved();
  assert.equal(transferPolicy(pool).storageBytes,3*GiB);
  assert.equal(transferPolicy(pool).downloadKiB,512);
  assert.equal(transferPolicy(pool).revision,3);
  await page.fill('#rpTx-uploadKiB','2');
  await page.route(endpoint,async route=>{
    if(!route.request().postDataJSON()?.values)return route.continue();
    await route.fetch();
    await route.abort();
  });
  await tap('#rpTxSave');
  await wait('#rpTxNote.rpError');
  assert.ok(await page.isDisabled('#rpTxSave'));
  assert.equal(transferPolicy(pool).revision,4);
  await page.unroute(endpoint);
  await tap('#rpTxRead');
  await loaded();
  assert.ok(await page.isDisabled('#rpTxSave'));
  assert.equal(transferPolicy(pool).uploadKiB,2048);
  assert.equal(writes.length,4);
  assert.deepEqual(errors,[]);
  console.log('PASS independent transfer controls, desktop/mobile widths, unit conversion, limits, duplicate save, stale, offline and lost receipts');
}finally{
  await browser?.close();
  if(server.listening)await new Promise(resolve=>server.close(resolve));
  rmSync(tmp,{recursive:true,force:true});
}
