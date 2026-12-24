// Isolated loopback employee market and synthetic fleet only.
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';
import {launchPhone} from './phone-browser.mjs';

const root=join(import.meta.dirname,'../.local/tmp');
mkdirSync(root,{recursive:true,mode:0o700});
const tmp=mkdtempSync(join(root,'marketplace-'));
const key=()=>randomBytes(32).toString('base64url'),admin=key(),node='mini-01';
let now=Date.parse('2027-04-12T00:58:00Z');
const {server,pool:p,fleet}=createPoolServer({file:':memory:',admin,workers:{[node]:key()},clock:()=>now,accountingEnv:{},recoveryEnv:{}});
const beat=cpu=>p.transaction(()=>fleet.heartbeat({id:node,instance:'sample',slots:4,agents:['main'],tags:[],running:[],cpu,
  memory:47,mock:false,machine:{managed:true,gateway:true,checkedAt:now,ready:true,hostname:node,skills:[],
    fingerprint:'a'.repeat(64),agents:[{id:'main',name:'资料助理',skills:[]}]}}));
const {token}=p.access.issue({id:'lina',role:'employee',department:'市场部',agents:['main'],roles:[]},master);
let browser;
try{
  beat(43);fleet.settings(node,{department:'市场部'});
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
  const wait=async s=>page.waitForSelector(s).catch(async e=>{throw Error(s+' '+(await page.locator('#mpAlert').allTextContents()).join(' ')+e.message);});
  const fit=async width=>{
    await page.setViewportSize({width,height:width<600?920:1110});
    await page.evaluate(()=>{document.activeElement?.blur();scrollTo(0,0);});
    await page.waitForTimeout(150);
    const bad=await page.evaluate(()=>[document.documentElement,...document.querySelectorAll('#mpHome,.mpCard,.mpPanel,#mpBody,#mpHome button,.mpPair,.mpField,.mpHero,.mpRow')].filter(el=>el.clientWidth&&el.scrollWidth>el.clientWidth+2).map(el=>el.id||el.className||el.tagName));
    assert.deepEqual(bad,[],String(width)+' '+bad.join(','));
  };
  const shot=async name=>{
    if(!process.argv.includes('--preview'))return;
    const dir=join(import.meta.dirname,'../docs/images/main');
    mkdirSync(dir,{recursive:true});
    await page.screenshot({animations:'disabled',path:join(dir,name+'.png')});
  };
  const button=op=>'[data-mp="'+op+'"]';
  await page.goto(origin+'/#marketplace');
  await page.fill('#login [name=token]',admin);await press('#login [type=submit]');await wait('#mpGrid');
  const seed=async i=>{
    await press(button('new'));await wait('#mpPreset');
    await page.selectOption('#mpPreset',String(i));
    await page.selectOption('#mpTarget','device:'+node+'/main');
    if(i===0){
      await press(button('add'));await press(button('up')+':not(:disabled)');await press(button('remove'));
      for(const w of [320,768,1024,1440,390])await fit(w);
      await press(button('draft'));await wait(button('edit'));await press(button('edit'));
    }
    await press(button('preview'));await wait(button('publish'));await press(button('publish'));
    await page.waitForFunction(count=>document.querySelectorAll('[data-mp=versions]').length===count,i+1);
  };
  for(let i=0;i<8;i++)await seed(i);
  await press(button('versions'));await wait('#mpVersion');await press(button('back'));
  const staff=await browser.newPage({hasTouch:touch,viewport:{width:1440,height:1080},timezoneId:'Asia/Shanghai',serviceWorkers:'block'});
  await staff.route('**/*',r=>r.request().url().startsWith(origin+'/')?r.continue():r.abort());
  staff.on('pageerror',e=>errors.push(e.message));
  await staff.goto(origin+'/#marketplace');
  await staff.fill('#login [name=token]',token);await staff.click('#login [type=submit]');await staff.waitForSelector('.mpCard',{timeout:7000});
  assert.equal(await staff.locator(button('new')).count(),0);
  await staff.fill('#mpQuery','合同审核');await staff.click('[data-mp=open]');
  await staff.setInputFiles('#mpFile',{name:'合同.txt',mimeType:'text/plain',buffer:Buffer.from('样例条款')});
  await staff.check('#mpConsent');await staff.click('[data-mp=launch]');
  await staff.waitForSelector('.mpStage',{timeout:5000});
  const first=p.claim(node).job;
  assert.match(first.prompt,/样例条款/);
  assert.equal(p.sql('SELECT owner FROM grants WHERE job=?').get(first.id).owner,'user:lina');
  p.finish({id:node,jobId:first.id,lease:first.lease,ok:true,output:'仅供测试'});p.businessApps.tick();
  await staff.close();
  await press('[data-mp=tab][data-key=catalog]');await wait('.mpCard');
  await press('[aria-label="收藏市场调研"]');await wait('[aria-label="取消收藏市场调研"]');
  for(const w of [320,768,1024,1440,390]){
    await fit(w);
    if([1440,390].includes(w))await shot('marketplace'+(w===390?'-mobile':''));
  }
  await page.fill('#mpQuery','市场调研');await press(button('open'));await wait('#mpA0');
  await page.fill('#mpA0','无线降噪耳机');await page.fill('#mpA1','国内通勤人群');
  await page.fill('#mpA2','对比不同价位产品的续航、佩戴舒适度和主要购买动机。');
  for(const w of [320,768,1024,1440,390]){
    await fit(w);
    if([1440,390].includes(w))await shot('marketplace-form'+(w===390?'-mobile':''));
  }
  await press('#mpConsent');await press(button('launch'));await wait('.mpStage');
  const job=p.claim(node).job;
  assert.match(job.prompt,/国内通勤人群/);
  p.finish({id:node,jobId:job.id,lease:job.lease,ok:true,output:'样例交付'});p.businessApps.tick();
  await press('#mpBody '+button('refresh'));await wait('.mpStage .mp-done');assert.equal(await page.textContent('#mpBody pre'),'样例交付');
  await press(button('back'));await wait('a.mpRow');
  await press('[data-mp=tab][data-key=manage]');await wait(button('withdraw'));
  await press(button('withdraw'));await wait('.mp-offline');
  assert.deepEqual(errors,[]);
  console.log('PASS internal marketplace, eight starters, draft, publication, employee visibility, five widths, form, dispatch, result and withdrawal');
}finally{
  await browser?.close();
  server.closeAllConnections();await new Promise(r=>server.close(r));
  rmSync(tmp,{recursive:true,force:true});
}
