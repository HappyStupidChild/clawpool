// Isolated loopback UI. The sample flow only posts to its owner's local inbox.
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
const tmp=mkdtempSync(join(root,'automation-'));
const key=()=>randomBytes(32).toString('base64url'),admin=key(),node='mini-01';
let now=Date.parse('2027-04-12T00:58:00Z');
const {server,pool:p,fleet}=createPoolServer({file:':memory:',admin,workers:{[node]:key()},clock:()=>now,accountingEnv:{},recoveryEnv:{}});
const beat=cpu=>p.transaction(()=>fleet.heartbeat({id:node,instance:'sample',slots:4,agents:['main'],tags:[],running:[],cpu,
  memory:47,mock:false,machine:{managed:true,gateway:true,checkedAt:now,ready:true,hostname:node,skills:[],
    fingerprint:'a'.repeat(64),agents:[{id:'main',name:'资料助理',skills:[]}]}}));
const flow=p.studio.handle(master,'save',{name:'每日交接提醒',nodes:[{id:'n1',type:'notify',name:'提醒值班人员',x:60,y:90,from:[]}]},randomUUID());
const spec={name:'工作日早间交接',kind:'clock',calendar:{zone:'Asia/Shanghai',days:[1,2,3,4,5],time:'09:00'},source:'',
  threshold:0,hold:0,limit:30,cooldown:0,version:flow.id,body:'整理当天重点工作并确认值班安排。'};
const create=changes=>{
  const data={id:'',revision:0,config:{...spec,...changes}};
  const {confirmation}=p.automation.handle(master,'preview',data);
  return p.automation.handle(master,'save',{...data,confirmation,enable:true},randomUUID()).id;
};
let browser;
try{
  beat(42);
  create({});
  create({name:'交接流程完成后通知',kind:'flow.done',source:flow.flow,calendar:null,version:'',body:'早间交接流程已完成，请核对今日安排。'});
  now+=120000;beat(42);p.automation.tick();p.studio.tick();p.automation.tick();
  server.listen(0,'127.0.0.1');await once(server,'listening');
  browser=await launchPhone(tmp);
  const touch=process.argv.includes('--webkit');
  const page=await browser.newPage({hasTouch:touch,viewport:{width:1440,height:1080},timezoneId:'Asia/Shanghai',serviceWorkers:'block'});
  const origin='http://127.0.0.1:'+server.address().port;
  await page.route('**/*',r=>r.request().url().startsWith(origin+'/')?r.continue():r.abort());
  const errors=[];
  page.on('pageerror',e=>{console.error(e.message);errors.push(e.message);});
  page.on('dialog',d=>d.accept());
  page.setDefaultTimeout(6800);
  const press=s=>touch?page.locator(s).first().tap():page.locator(s).first().click();
  const wait=async s=>page.waitForSelector(s).catch(async e=>{throw Error(s+' '+(await page.locator('#auAlert,#auError').allTextContents()).join(' ')+e.message);});
  const closed=()=>page.waitForSelector('#auDialog',{state:'hidden'});
  const field=name=>'#auForm [name="'+name+'"]';
  const select=(name,v)=>page.selectOption(field(name),v);
  const fill=(name,v)=>page.fill(field(name),v);
  const row='.auRule:has-text("渲染机负载提醒")';
  const action=k=>press(row+' [data-au="'+k+'"]');
  const fit=async width=>{
    await page.setViewportSize({width,height:width<600?920:1110});
    await page.evaluate(()=>{document.activeElement?.blur();scrollTo(0,0);});
    await page.waitForTimeout(150);
    const bad=await page.evaluate(()=>[document.documentElement,...document.querySelectorAll('#auHome,.auPanel,.auRule,#auDialog,#auBody,#auHome button,.auLog,.auPair')].filter(el=>el.clientWidth&&el.scrollWidth>el.clientWidth+2).map(el=>el.id||el.className||el.tagName));
    assert.deepEqual(bad,[],String(width)+' '+bad.join(','));
  };
  await page.goto(origin+'/#automation');
  await page.fill('#login [name=token]',admin);await press('#login [type=submit]');
  await wait('#auNew');await wait('#auRecent a[href^="#studio/"]');
  await press('#auNew');
  await fill('name','渲染机负载提醒');await select('kind','cpu');await select('node',node);
  await fill('threshold','85');await fill('body','设备 {{subject}} 的 CPU 已达 {{value}}%，请核对执行队列。');
  await fit(320);
  await press('#auForm [type=submit]');await wait('#auPreview');
  assert.match(await page.innerText('#auPreview'),/42%/);
  await press('#auBack');await fill('limit','20');
  await press('#auForm [type=submit]');await press('#auEnable');await closed();await wait(row);
  const id=await page.locator(row).getAttribute('data-rule');
  now+=60000;beat(91);p.automation.tick();
  await press('#reload');await wait('#auRecent :text("91%")');
  if(process.argv.includes('--preview'))await page.waitForSelector('#toast',{state:'hidden'});
  for(const w of [320,768,1024,1440,390]){
    await fit(w);
    const cols=await page.locator('.auLayout').evaluate(el=>getComputedStyle(el).gridTemplateColumns.split(' ').length);
    assert.equal(cols,w>980?2:1);
    if(process.argv.includes('--preview')&&[1440,390].includes(w)){
      const dir=join(import.meta.dirname,'../docs/images/main');
      mkdirSync(dir,{recursive:true});
      await page.screenshot({animations:'disabled',path:join(dir,'automation'+(w===390?'-mobile':'')+'.png')});
    }
  }
  await action('history');await press('#auLogList [data-au=seen]');await page.waitForSelector('#auLogList [data-au=seen]',{state:'hidden'});
  await press('#auClose');await closed();
  await action('pause');await wait(row+' .paused');
  await action('edit');await select('kind','job.failed');await select('version',flow.id);
  await press('#auForm [type=submit]');await wait('#auPreview .auRisk');await fit(390);
  await press('#auSave');await closed();await wait(row+':has-text("我的任务失败")');
  assert.equal(p.automation.rule(master,id).used,1);
  await action('archive');await page.waitForSelector(row,{state:'hidden'});
  await press('#auPlans');await wait('#schedulesDialog[open]');await press('#scClose');
  await press('#auRecent a[href^="#studio/"]');await wait('#studio');
  assert.deepEqual(errors,[]);
  console.log('PASS calendar, linked flow, CPU condition, preview, notice, pause, edit, archive, schedule, canvas and five widths');
}finally{
  await browser?.close();
  server.closeAllConnections();await new Promise(r=>server.close(r));
  rmSync(tmp,{recursive:true,force:true});
}
