// All app identities, Workers, prompts, clock and browser permissions are
// isolated fixtures. The CLI talks to this loopback controller only.
import {launchPhone} from './phone-browser.mjs';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';
import {randomBytes,randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {spawn} from 'node:child_process';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import assert from 'node:assert/strict';

const root=join(import.meta.dirname,'../.local/tmp');
mkdirSync(root,{recursive:true,mode:0o700});
const tmp=mkdtempSync(join(root,'rc46-guide-'));
process.env.TMPDIR=tmp;
const key=()=>randomBytes(32).toString('base64url');
const id='retail',node='mini-01',admin=key(),worker=key();
const phone={width:414,height:896},small={width:320,height:640},desktop={width:1366,height:920};
let now=Date.parse('2027-04-20T23:59:57Z'),browser;
const {server,pool,apps,fleet}=createPoolServer({admin,workers:{[node]:worker},file:':memory:',
  clock:()=>now,recoveryEnv:{},accountingEnv:{}});
const beat=()=>fleet.heartbeat({id:node,instance:'test',mock:false,agents:['writer'],tags:[],slots:2,
  cpu:16,memory:30,running:[],machine:{fingerprint:'3'.repeat(64),ready:true,managed:true,gateway:true,
    checkedAt:now,agents:[{id:'writer'}],skills:[]}});
const rules=[
  {id:'digest',description:'提取运营简报的行动项',agent:'writer',nodes:[node],approval:true},
  {id:'weekly',description:'整理每周门店客流和销售数据',agent:'writer',nodes:[node],approval:false}
];
const count=()=>pool.sql('SELECT COUNT(*) n FROM jobs').get().n;
async function cli(base,token,sample,command){
  // Assert the exact POSIX example. Never run browser-supplied shell text.
  const prefix="printf '%s' '"+sample.prompt+"' | ";
  const args=['integrations/agent-cli.mjs','submit','--app-id',id,'--capability',sample.capability,'--request-id',sample.requestId];
  assert.equal(command,prefix+'node '+args.join(' '));
  const child=spawn(process.execPath,args,{cwd:join(import.meta.dirname,'..'),timeout:8000,
    env:{PATH:process.env.PATH,HOME:tmp,TMPDIR:tmp,CLAWPOOL_URL:base,CLAWPOOL_APP_TOKEN:token},
    stdio:['pipe','pipe','ignore']});
  let output='';
  child.stdout.setEncoding('utf8').on('data',chunk=>output+=chunk);
  const done=once(child,'close');
  child.stdin.end(sample.prompt);
  assert.equal((await done)[0],0);
  return JSON.parse(output);
}
try{
  beat();
  const {token}=apps.issue({id,name:'门店运营平台',days:30,dailyLimit:2,maxActive:1,capabilities:rules});
  const expires=apps.issue({id:'monthly',name:'月报平台',days:1,dailyLimit:1,maxActive:1,capabilities:rules});
  const app=apps.authenticate('Bearer '+token);
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  browser=await launchPhone(tmp);
  const p=await browser.newPage({viewport:phone,isMobile:true,hasTouch:true,timezoneId:'Asia/Shanghai'});
  p.setDefaultTimeout(8000);
  const issues=[],writes=[];
  let responseMode='';
  p.on('pageerror',e=>issues.push(e.message));
  await p.route('**/*',async route=>{
    const req=route.request();
    if(!req.url().startsWith(base+'/')){issues.push('unexpected origin');return route.abort();}
    if(req.method()!=='GET')writes.push(req.method());
    if(responseMode&&req.url()===base+'/api/state'){
      const response=await route.fetch(),data=await response.json();
      const item=data.apps.find(a=>a.id===id);
      if(responseMode==='legacy')delete item.quota;
      if(responseMode==='unknown')item.quota={};
      if(responseMode==='revised')item.capabilities[1].description='已修改的用途';
      return route.fulfill({response,json:data});
    }
    return route.continue();
  });
  const wait=selector=>p.waitForSelector(selector),hide=selector=>p.waitForSelector(selector,{state:'hidden'});
  const click=selector=>p.locator(selector).first().click();
  const text=selector=>p.locator(selector).first().textContent();
  const guide='[data-action=appConnect][data-id=retail]',caption='#guideSummary';
  const profile='.appProfile .aqPanel',flag='.appList a[aria-current] .aqFlag';
  const sync=async()=>{await p.evaluate(()=>refresh(false));await p.waitForFunction(()=>!syncing);};
  const mode=value=>p.selectOption('#platformMode',value);
  const change=value=>p.selectOption('#guideCapability',value);
  const close=async()=>{await p.keyboard.press('Escape');await hide('#editor');};
  const fit=async()=>{
    const bad=await p.evaluate(()=>[...document.querySelectorAll(
      'html,.appProfile,.appList,.aqPanel,.aqFlag,.aqNumbers,#editor[open],#fields,#guideBody,.guideScope,.guideTrial,.guideCode,#guideHold')]
      .filter(el=>el.clientWidth&&el.scrollWidth>el.clientWidth+2).map(el=>el.id||el.className));
    assert.deepEqual(bad,[]);
    if(await p.isVisible('#guideBody')){
      const short=await p.locator('#guideBody :is(select,button):visible').evaluateAll(nodes=>
        nodes.filter(e=>e.getBoundingClientRect().height<43.9).map(e=>e.id||e.dataset.id));
      assert.deepEqual(short,[]);
    }
    const contents=await p.content();
    assert.ok(![token,expires.token,admin,worker].some(key=>contents.includes(key)));
  };
  const held=async(reason,number)=>{
    await wait('#guideHold');assert.match(await text('#guideHold'),reason);
    assert.equal(await text('#guideRequest'),number);
    assert.equal(await p.locator('#platformMode,#guideBody,#mcpPayload,#submitCli,#sampleBody').count(),0);
    assert.doesNotMatch(await text('#editor'),/整理每周|仅回复|clawpool_submit/);
    await fit();
  };
  await p.goto(base+'/#apps/'+id);
  await p.fill('#login [name=token]',admin);await click('#login [type=submit]');
  await wait(guide);await fit();
  assert.match(await text(flag),/新请求有额度/);
  assert.match(await text(profile),/2027-04-21 00:00 UTC/);
  assert.match(await text(profile),/08:00:00/);
  assert.match(await text(profile),/令牌到期（本地）/);
  await click(guide);await wait('#guideRequest');
  const first=await text('#guideRequest');
  await change('weekly');
  const sample=JSON.parse(await text('#mcpPayload')),number=sample.requestId;
  assert.notEqual(first,number);
  assert.deepEqual(sample,{capability:'weekly',requestId:number,prompt:'仅回复「应用联调成功」，不调用工具，不访问外部系统。'});
  await mode('http');assert.deepEqual(JSON.parse(await text('#sampleBody')),sample);
  await mode('cli');const command=await text('#submitCli');
  assert.equal(await text('#capacityCli'),'node integrations/agent-cli.mjs capacity --app-id retail --capability weekly');
  assert.equal(count(),0);
  const submitted=apps.submit(app,sample);
  assert.equal(submitted.status,'queued');
  const duplicate=await cli(base,token,sample,command);
  assert.equal(duplicate.id,submitted.id);assert.equal(duplicate.duplicate,true);assert.equal(count(),1);
  await sync();
  assert.match(await text(caption),/设备可接单/);
  assert.match(await text(flag),/未完成任务已满/);
  assert.match(await text('#guideQuota'),/今日剩余 1 次/);
  assert.ok(await p.isDisabled('#guideRenew'));
  for(const selector of ['#submitCli','#sampleBody','#mcpPayload','#submitUrl'])assert.equal(await text(selector),'');
  assert.match(await text('#receiptCli'),new RegExp(number));
  assert.ok(await p.isVisible('#capacityCli'));
  assert.equal(await p.inputValue('#guideCapability'),'weekly');
  assert.equal(await p.inputValue('#platformMode'),'cli');
  console.log('PASS application quota and Mac readiness separated, identical HTTP/MCP sample and CLI duplicate receipt');
  apps.cancel(app,submitted.id);await sync();
  assert.equal(await text('#submitCli'),command);
  await mode('mcp');
  const pending=apps.submit(app,{...sample,capability:'digest',requestId:first});
  await sync();
  for(const selector of [profile,flag,'#guideQuota'])assert.match(await text(selector),/今日额度已用完.*未完成任务已满/);
  assert.match(await text(caption),/设备可接单/);
  assert.equal(await text('#guideRequest'),number);
  await fit();
  if(process.argv.includes('--screenshots')){
    await p.mouse.move(0,0);
    await p.evaluate(()=>{document.activeElement.blur();document.querySelector('#editor').scrollTop=0;});
    await p.waitForTimeout(350);
    await p.screenshot({path:join(import.meta.dirname,'../docs/images/app-quota-mobile.png')});
  }
  await p.setViewportSize(small);await fit();
  await mode('http');await fit();assert.deepEqual(JSON.parse(await text('#receiptBody')),{requestIds:[number],includeOutputWarnings:true});
  await mode('cli');await fit();assert.equal(await p.isVisible('#submitCli'),false);
  await mode('stdio');await fit();await hide('#mcpPayload');await wait('#mcpReceipts');
  now+=3000;beat();await sync();
  assert.match(await text('#guideQuota'),/未完成任务已满/);
  assert.doesNotMatch(await text('#guideQuota'),/今日额度已用完/);
  assert.match(await text('#guideQuota'),/2027-04-22 00:00 UTC/);
  assert.equal(await text('#guideRequest'),number);
  apps.cancel(app,pending.id);await sync();await wait('#mcpPayload');
  assert.deepEqual(JSON.parse(await text('#mcpPayload')),sample);
  pool.action(node,'pause');await sync();assert.match(await text(caption),/设备暂不可用/);
  assert.match(await text(flag),/新请求有额度/);
  pool.action(node,'resume');await sync();assert.match(await text(caption),/设备可接单/);
  console.log('PASS both blockers, UTC reset leaves pending quota occupied, manual cancellation, independent device changes');
  responseMode='legacy';await sync();
  assert.deepEqual(JSON.parse(await text('#mcpPayload')),sample);
  responseMode='unknown';await sync();
  assert.match(await text('#guideQuota'),/额度待核对/);
  assert.equal(await text('#mcpPayload'),'');
  responseMode='';await sync();
  await p.evaluate(()=>window.dispatchEvent(new Event('offline')));
  await held(/重新同步/,number);
  assert.equal(await p.isVisible(flag),false);
  await sync();await wait('#mcpPayload');
  assert.equal(await p.inputValue('#platformMode'),'stdio');
  assert.deepEqual(JSON.parse(await text('#mcpPayload')),sample);
  await p.evaluate(()=>{
    Object.defineProperty(document,'hidden',{configurable:true,value:true});
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await held(/重新同步/,number);
  await p.evaluate(()=>{delete document.hidden;document.dispatchEvent(new Event('visibilitychange'));});
  await sync();await wait('#mcpPayload');
  responseMode='revised';await sync();await held(/授权或有效期已变化/,number);
  responseMode='';await sync();await held(/授权或有效期已变化/,number);
  await close();
  console.log('PASS legacy and inconsistent quota, offline and background receipt retention, same-ID capability change');
  await p.setViewportSize(desktop);
  await click(guide);await wait('#guideRequest');
  const previous=await text('#guideRequest');
  await change('weekly');const current=await text('#guideRequest');
  const body={revision:0,dailyLimit:2,maxActive:1,capabilities:[rules[0]]};
  const {confirmation}=apps.grants.change(master,id,body,false);
  apps.grants.change(master,id,{...body,confirmation,confirmId:id,confirm:true,changeId:randomUUID()},true);
  await sync();await held(/授权或有效期已变化/,current);
  assert.ok((await text('#guideHold')).includes(previous));await close();
  await click(guide);await wait('#guideRequest');await fit();
  assert.equal(await p.inputValue('#guideCapability'),'digest');
  const renewed=await text('#guideRequest');
  const rotated=apps.rotate(id,{days:3});await sync();await held(/令牌已轮换/,renewed);await close();
  await click(guide);const sameExpiry=await text('#guideRequest');
  assert.equal(apps.rotate(id,{days:3}).expiresAt,rotated.expiresAt);
  await sync();await held(/令牌已轮换/,sameExpiry);await close();
  await click(guide);const retired=await text('#guideRequest');
  apps.revoke(id);await sync();await held(/已撤销/,retired);
  assert.equal(await p.isVisible(guide),false);
  await close();
  await p.click('.appList a[href="#apps/monthly"]');
  const monthly='[data-action=appConnect][data-id=monthly]';
  await click(monthly);await wait('#guideRequest');
  const last=await text('#guideRequest');
  const monthApp=apps.authenticate('Bearer '+expires.token);
  apps.submit(monthApp,{...sample,requestId:'monthly-digest'});
  await sync();
  assert.match(await text('#guideQuota'),/今日额度已用完.*未完成任务已满/);
  assert.match(await text('#guideQuota'),/重置前或同时到期/);
  now=expires.expiresAt;beat();await sync();await held(/已过期/,last);
  assert.equal(await p.isVisible(monthly),false);
  await p.evaluate(()=>location.hash='nodes');await hide('#editor');
  assert.equal(await p.locator('#guideRequest').count(),0);
  assert.equal(count(),3);
  assert.deepEqual(issues,[]);assert.deepEqual(writes,[]);
  console.log('PASS desktop grant removal, token rotation, revocation and expiry, no browser writes or automatic fallback');
}finally{
  await browser?.close();
  server.closeAllConnections();
  await new Promise(done=>server.close(done));
  rmSync(tmp,{recursive:true,force:true});
}
