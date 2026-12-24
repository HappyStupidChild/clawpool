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
const tmp=mkdtempSync(join(root,'messages-'));
const key=()=>randomBytes(32).toString('base64url'),admin=key(),node='mini-01';
let now=Date.parse('2027-04-12T00:58:00Z');
const testBound=process.argv.includes('--webkit');
const noticeTransport=testBound?{binding:()=>'a'.repeat(64),publish:async()=>{throw Error('No outbound delivery');}}:null;
const {server,pool:p,fleet}=createPoolServer({noticeTransport,file:':memory:',admin,workers:{[node]:key()},clock:()=>now,accountingEnv:{},recoveryEnv:{}});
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
  const note=(title,ms)=>p.messages.handle(master,'remind',{title,at:now+ms},randomUUID());
  note('核对华南区域的周报数据',2000);note('下午三点与产品组复盘',21600000);
  now+=5000;
  const approval=p.studio.handle(master,'save',{name:'新品调研报告发布',nodes:[{id:'n2',type:'approval',name:'复核',from:[],x:60,y:90}]},randomUUID());
  p.studio.handle(master,'start',{version:approval.id,input:'调研组提交',confirmed:true},randomUUID());
  p.studio.tick();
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
  const wait=async s=>page.waitForSelector(s).catch(async e=>{throw Error(s+' '+(await page.locator('#msgAlert,#msgError').allTextContents()).join(' ')+e.message);});
  const closed=()=>page.waitForSelector('#msgDialog',{state:'hidden'});
  const fit=async width=>{
    await page.setViewportSize({width,height:width<600?920:1110});
    await page.evaluate(()=>{document.activeElement?.blur();scrollTo(0,0);});
    await page.waitForTimeout(150);
    const bad=await page.evaluate(()=>[document.documentElement,...document.querySelectorAll('#msgHome,.msgPanel,.msgRow,#msgDialog,#msgBody,#msgHome button,.msgCopy,#msgFilters')].filter(el=>el.clientWidth&&el.scrollWidth>el.clientWidth+2).map(el=>el.id||el.className||el.tagName));
    assert.deepEqual(bad,[],String(width)+' '+bad.join(','));
  };
  await page.goto(origin+'/#messages');
  await page.fill('#login [name=token]',admin);await press('#login [type=submit]');
  await wait('[data-source=approval]');
  await wait('[data-source=automation]');
  await wait('[data-source=studio]');
  for(const w of [320,768,1024,1440,390]){
    await fit(w);
    if(process.argv.includes('--preview')&&[1440,390].includes(w)){
      const dir=join(import.meta.dirname,'../docs/images/main');
      mkdirSync(dir,{recursive:true});
      await page.screenshot({animations:'disabled',path:join(dir,'messages'+(w===390?'-mobile':'')+'.png')});
    }
  }
  await press('#msgSettings');await wait('#msgDialog[open]');await fit(320);
  if(testBound){
    await press('#msgBody [value=reminder]');await press('#msgFoot [type=submit]');await closed();
    await wait('#msgChannel:has-text("已选择 1 类")');
    await press('#msgSettings');await wait('#msgBody [value=reminder]:checked');
    await press('#msgBody [value=reminder]');await press('#msgFoot [type=submit]');await closed();
    await wait('#msgChannel:has-text("未开启")');
  }else{
    assert.match(await page.innerText('#msgBody'),/未绑定/);await press('#msgClose');await closed();
  }
  await press('#msgNew');await wait('#msgText');await fit(320);
  await page.fill('#msgText','核对下周计划');
  await press('[data-min="10"]');await press('#msgForm button[type=submit]');await closed();
  const mine='.msgRow:has-text("核对下周计划")';
  await wait(mine);
  await press(mine+' [data-msg=finish]');await page.waitForSelector(mine,{state:'hidden'});
  await press('[data-tab=all]');await wait('[data-source=approval]');
  await press('[data-source=approval] [data-msg=later]');await press('#msgForm button[type=submit]');await closed();
  await page.waitForSelector('[data-source=approval]',{state:'hidden'});
  await press('[data-tab=future]');await press('[data-msg=wake]');
  await page.waitForSelector('[data-msg=wake]',{state:'hidden'});
  await press('[data-tab=action]');await wait('[data-source=approval]');
  await press('#msgRead');
  await page.waitForSelector('#msgRead:disabled');await wait('[data-source=approval]');
  await press('[data-tab=all]');await wait('[data-source=automation]');
  await page.fill('#msgSearch','新品');
  await press('#msgFilters [type=submit]');
  await page.waitForSelector('[data-source=automation]',{state:'hidden'});
  assert.equal(await page.locator('.msgRow').count(),1);
  await page.fill('#msgSearch','');await press('#msgFilters [type=submit]');
  await press('[data-source=automation] a');await wait('#auDialog[open]');
  assert.match(await page.innerText('#auLogList'),/早间交接流程已完成/);
  await press('#auClose');
  await page.goto(origin+'/#messages');
  await press('[data-source=approval] a');await wait('#studio');
  assert.deepEqual(errors,[]);
  console.log('PASS reminders, filters, settings, snooze, wake, read, approval and automation navigation across five widths');
}finally{
  await browser?.close();
  server.closeAllConnections();await new Promise(r=>server.close(r));
  rmSync(tmp,{recursive:true,force:true});
}
