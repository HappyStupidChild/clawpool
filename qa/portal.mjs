// Fully isolated on loopback. Every Mac, prompt, credential and response is synthetic.
import {chromium} from 'playwright-core';
import {createPoolServer} from '../lib/http.mjs';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,rmSync} from 'node:fs';
import {join} from 'node:path';

const key=()=>randomBytes(32).toString('base64url');
const root=join(import.meta.dirname,'../.local/tmp');
mkdirSync(root,{recursive:true,mode:0o700});
const tmp=mkdtempSync(join(root,'ui-portal-'));
process.env.TMPDIR=tmp;
process.env.AGENT_DEPARTMENTS='{}';
process.env.MODEL_RATES=JSON.stringify({'sample/fixture':{input:2,output:4}});
const admin=key(), id='mini-01', instance='heartbeat';
let offset=0;
const {server,pool}=createPoolServer({clock:()=>Date.now()+offset,workers:{},admin,file:':memory:',appUrl:'https://apps.example.com',workerUrl:'https://192.0.2.20:9443',recoveryEnv:{}});
server.listen(0,'127.0.0.1');await once(server,'listening');
const base='http://127.0.0.1:'+server.address().port;
const request=async(path,body,auth=admin,status)=>{
  const res=await fetch(base+'/api/'+path,{method:body?'POST':'GET',headers:{
    Authorization:'Bearer '+auth,'Content-Type':'application/json'},body:JSON.stringify(body),redirect:'error'});
  assert.ok(status?res.status===status:res.ok,'HTTP '+res.status+' for '+path);
  return res.json();
};
let worker,browser;
const machine=(verb,body)=>request('worker/'+verb,{id,instance,...body},worker);
const heartbeat=()=>machine('heartbeat',{
  agents:['main','writer'],slots:3,tags:['report'],cpu:17,memory:42,mock:false,running:[],
  machine:{fingerprint:'c'.repeat(64),hostname:'mini-showcase',chip:'Apple M4',os:'macOS',version:'2026.12.14',
    model:'sample/fixture',cores:10,ramGB:24,diskFreeGB:120,ready:true,managed:true,gateway:true,checkedAt:Date.now()+offset,
    agents:[{id:'main',isDefault:true,skills:[]},{id:'writer',skills:[{name:'doc.report',eligible:true,enabled:true}]}],skills:[]}
});
async function done(agent,output) {
  const {job}=await machine('claim',{});
  assert.ok(job && job.agent===agent,'Unexpected routing target');
  await machine('finish',{jobId:job.id,lease:job.lease,ok:true,output,usage:{provider:'sample',model:'fixture',input:1000,output:500,total:1500}});
  return job;
}

try {
  browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    env:{PATH:process.env.PATH,HOME:tmp,TMPDIR:tmp,XDG_CACHE_HOME:tmp,XDG_CONFIG_HOME:tmp},
    args:['--disk-cache-dir='+tmp,'--disable-background-networking','--no-first-run','--disable-sync','--no-default-browser-check']});
  const page=await browser.newPage({viewport:{width:390,height:844},hasTouch:true,isMobile:true});
  page.setDefaultTimeout(7000);
  const errors=[];
  page.on('pageerror',err=>errors.push(err.name));
  page.on('dialog',d=>d.accept());
  await page.route('**/*',r=>r.request().url().startsWith(base+'/')?r.continue():r.abort());
  const click=sel=>page.locator(sel).first().click();
  const fill=(sel,text)=>page.locator(sel).fill(text);
  const wait=sel=>page.waitForSelector(sel,{state:'visible'});
  const close=async()=>{await page.keyboard.press('Escape');await page.waitForSelector('dialog[open]',{state:'hidden'})};
  const go=async hash=>{await page.evaluate(value=>{location.hash=value},hash);await wait(`nav a[aria-current][href="#${hash.split('/')[0]}"]`)};
  const post=async (path,selector='#save',stay=false)=>{
    const response=page.waitForResponse(r=>r.url()===base+'/api/'+path && r.request().method()==='POST');
    await click(selector);
    const result=await response;
    assert.ok(result.ok(),'HTTP '+result.status+' for '+path);
    if (!stay) await page.waitForSelector('dialog[open]',{state:'hidden'});
    await page.waitForFunction(()=>!document.getElementById('reload').disabled);
    return result.json();
  };
  const refresh=async()=>{
    await page.waitForFunction(()=>!document.getElementById('reload').disabled);
    await page.evaluate(()=>refresh());
  };
  async function fits(description) {
    const bad=await page.evaluate(()=>[document.documentElement,...document.querySelectorAll('dialog[open],dialog[open] > *,#fields,#grantEditor,.grantEntry,.appProfile,.appIdentity,.appList,.integrationIntro,#invitations,#appSecret,.guideCode,.approvalText,.controlText,.jobPaging,#detailBody,.firstSteps,.ticketList')].filter(el=>el.clientWidth && el.scrollWidth>el.clientWidth+2).map(el=>el.id||el.className||el.tagName));
    assert.deepEqual(bad,[],description+' horizontal layout');
  }
  const login=async auth=>{await wait('#login');await fill('#login [name=token]',auth);await click('#login [type=submit]');await wait('#shell')};
  await page.goto(base);
  await wait('#login .loginNote');await click('#login summary');await fits('login');
  await login(admin);
  await wait('.welcome');
  await fits('zero state');
  await click('.welcome [data-action=firstConnect]');
  await wait('#enrollForm');
  await fill('#enroll [name=ids]',id+', mini-02');
  await click('#obPreset');
  await fill('#enroll [name=agents]','main,writer');
  await fits('enrollment form');
  await post('invitations/preview','#previewInvitations',true);
  await wait('#issue');
  await fits('enrollment preview');
  const {invitations}=await post('invitations','#issue',true);
  await wait('#invitations [data-ticket=mini-01]');
  await fits('enrollment result');
  worker=(await request('enroll',invitations[0])).token;
  await refresh();
  await page.waitForFunction(()=>document.querySelector('[data-ticket=mini-01] .ticketCode').textContent==='已使用');
  await heartbeat();await refresh();
  await wait('[data-ticket=mini-01] [data-action=firstJob]');
  await close();
  await fits('first connection');
  await post('nodes/mini-02/revoke','[data-action=clearTicket]');
  const stalled=(await request('invitations',{ids:['never-started']})).invitations[0];
  const staleKey=(await request('enroll',stalled)).token;
  await refresh();
  await click('[data-registration][data-id="never-started"]');
  await wait('input[name=checkedNode]');
  await fits('withdraw before first heartbeat');
  await fill('[name=checkedNode]','wrong-id');
  await click('#save');
  await wait('#editError:not(:empty)');
  await fill('[name=checkedNode]','never-started');
  await post('nodes/never-started/withdraw');
  await request('worker/claim',{id:'never-started'},staleKey,401);
  assert.ok(!pool.enabled.has('never-started'));
  await wait('[data-action=firstJob]');
  await click('[data-action=firstJob]');
  await wait('#testNote');
  assert.equal(await page.inputValue('#firstAgent'),'');
  assert.equal(await page.inputValue('#jobForm [name=agent]'),'');
  assert.equal(await page.inputValue('#jobForm [name=pin]'),id);
  await page.selectOption('#firstAgent','main');
  assert.equal(await page.inputValue('#jobForm [name=agent]'),'main');
  await post('jobs','#jobForm [type=submit]',true);
  await wait('#detail[open]');
  await done('main','ClawPool 联调成功');
  await refresh();
  await page.waitForFunction(()=>document.querySelector('#detailBody')?.innerText.includes('ClawPool 联调成功'));
  await close();
  console.log('PASS mobile first sign-in, ticket issue, first heartbeat, guarded withdrawal and first task');

  await request('nodes/'+id+'/agents/writer',{limit:1,paused:false,roles:['brief']});
  await refresh();
  await go('apps');
  await wait('.authorizeIntro');
  await fits('application guide');
  await click('#contextAction');
  await wait('#grantEditor');
  await fill('#editor [name=name]','市场调研平台（模拟）');
  await fill('#editor [name=id]','reports');
  await fill('#editor [name=capId]','summarize');
  await fill('#editor [name=description]','将已公开的调研资料整理为中文简报。');
  await page.selectOption('#editor [name=routeType]','role');
  await fill('#editor [name=routeTarget]','brief');
  await fill('#editor [name=skill]','doc.report');
  await fill('#editor [name=tag]','report');
  assert.ok(await page.isChecked('#editor [name=approval]'));
  await click('#editor [name=desktop]');
  assert.ok(await page.isDisabled('#editor [name=approval]'));
  await click('#editor [name=desktop]');
  await click('#editor [data-action=capAdd]');
  await page.locator('.grantEntry:last-child [name=capId]').fill('compose');
  await page.locator('.grantEntry:last-child [name=description]').fill('根据已确认的简报，草拟内部会议提纲。');
  await page.locator('.grantEntry:last-child [name=routeTarget]').fill('writer');
  await fits('application creation');
  const app=await post('apps','#save',true);
  await wait('#appSecret');
  assert.ok(await page.textContent('#appSecret')===app.token && app.token.startsWith('cp_'));
  await fits('application token');
  await close();
  await wait('.appProfile');
  await page.waitForFunction(()=>document.querySelector('#appSecret')===null);
  assert.ok(!JSON.stringify(await request('state')).includes(app.token));
  assert.ok(!(await page.content()).includes(app.token));
  await click('[data-action=appConnect]');
  for (const mode of ['mcp','stdio','http','cli']){
    await page.selectOption('#platformMode',mode);
    await fits('guide '+mode);
  }
  assert.ok(!(await page.content()).includes(app.token));
  assert.equal(await page.textContent('#mcpUrl'),'https://apps.example.com/api/v1/apps/'+app.id+'/mcp');
  await close();
  console.log('PASS application grants, multiple scopes, masked secrets and four platform guides');
  const catalog=await request('v1/capabilities',undefined,app.token);
  assert.equal(catalog.capabilities[0].availability,'ready');
  const prompt='\n公开资料摘要\r\n\u2066文档\u2069\u200b'+'长文本'.repeat(5300)+' <strong>末尾核验</strong>';
  const submit=(requestId,prompt)=>request('v1/jobs',{requestId,capability:'summarize',prompt},app.token);
  const j=await submit('demo-one',prompt);
  assert.equal(j.status,'pending');
  await refresh();
  await click('.approvalQueue [data-action=appReview]');
  await wait('.approvalText');
  assert.equal(await page.textContent('.approvalText'),prompt);
  assert.match(await page.textContent('.controlText'),/⟦U\+2066⟧文档⟦U\+2069⟧⟦U\+200B⟧/);
  assert.equal(await page.locator('.approvalText strong').count(),0);
  assert.equal(await page.evaluate(()=>document.querySelector('#editForm').checkValidity()),false);
  await fits('approval');
  await click('[name=checked]');
  await post('apps/reports/jobs/'+j.id+'/approve');
  await go('jobs');
  await wait('.jobNote');
  await click('[data-action=job][data-id="'+j.id+'"]');
  await wait('#detail');
  assert.match(await page.textContent('#detailBody'),/等待原因/);
  await close();
  await done('writer','模拟简报');
  assert.equal((await request('v1/jobs/'+j.id,undefined,app.token)).output,'模拟简报');
  const denied=await submit('demo-two','不在授权范围内的示例请求');
  await go('apps'); await refresh();
  await click('.approvalQueue [data-action=appReview]');
  await post('apps/reports/jobs/'+denied.id+'/reject','[data-action=appReject]');
  assert.equal((await request('v1/jobs/'+denied.id,undefined,app.token)).status,'cancelled');
  console.log('PASS external prompt escaped in full, approval, queue reason, agent dispatch, result and rejection');


  await heartbeat();
  for (const [name,id,agent,capability] of [
    ['业务自动化工作流（模拟）','service-flow','writer','draft'],
    ['运营助手（模拟）','ops-helper','main','research']]){
    await request('apps',{name,id,capabilities:[{id:capability,description:'根据输入起草文案。',agent,nodes:['mini-01']}]});
  }
  const uncertain=await submit('demo-review','请根据公开信息整理本周的行业简报，列出来源与待核实的问题。');
  await refresh();
  await go('apps/reports');
  await wait('.approvalQueue');
  await page.waitForFunction(()=>document.querySelector('.appIdentity h2')?.innerText.includes('市场调研'));
  await page.setViewportSize({width:375,height:812});
  await fits('iPhone application list');
  await page.setViewportSize({width:1440,height:1000});
  await fits('desktop application list');
  if(process.argv.includes('--screenshots')){
    await page.locator('#toast').waitFor({state:'hidden'});
    await page.evaluate(()=>window.scrollTo(0,0));
    await page.mouse.move(5,5);
    await page.screenshot({path:join(import.meta.dirname,'../docs/images/apps.png'),fullPage:true});
  }
  await page.setViewportSize({width:375,height:812});
  await click('[data-action=appClone]');
  await wait('.grantEntry:nth-child(2)');
  await fits('grant clone');
  await close();
  const expireClaim=async jobId=>{
    await heartbeat();
    assert.equal((await machine('claim',{})).job.id,jobId);
    offset+=50000;
    await heartbeat();
    assert.equal((await request('jobs/'+jobId)).status,'review');
  };
  await request('apps/reports/jobs/'+uncertain.id+'/approve',{});
  await expireClaim(uncertain.id);
  const local=pool.create({agent:'main',prompt:'本机测试任务，核查执行记录。'});
  await expireClaim(local.id);
  pool.transaction(()=>{
    for(let i=0;i<307;i++){
      const fixture=pool.create({agent:'main',prompt:'历史分页测试 '+i});
      pool.action(fixture.id,'cancel');
    }
  });
  await go('jobs'); await refresh();
  const history=direction=>'[data-action=jobHistory][data-id='+direction+']';
  const row=(job,act='job')=>'#content [data-action='+act+'][data-id="'+job.id+'"]';
  await click(history('older'));
  await wait(history('latest'));
  await fits('history');
  await click(history('older'));
  await wait(history('newer'));
  await wait(row(uncertain,'resolveJob'));
  await click(history('newer'));
  await page.waitForSelector(history('newer'),{state:'hidden'});
  await click(history('latest'));
  await click(history('review'));
  assert.equal(await page.locator('tbody tr').count(),2);
  assert.equal(await page.locator(row(uncertain,'retry')).count(),0);
  await click(row(uncertain));
  await wait('#detail [data-action=resolveJob]');
  await fits('review detail');
  await click('#detail [data-action=resolveJob]');
  const note='已确认外部系统的记录，未重复提交。';
  await wait('#editor [name=note]');
  await fill('#editor [name=note]','过短');
  await click('#editor [name=verified]');
  assert.equal(await page.evaluate(()=>document.querySelector('#editForm').checkValidity()),false);
  await fill('#editor [name=note]',note);
  await fits('mobile resolution');
  await post('jobs/'+uncertain.id+'/resolve');
  const outcome=await request('v1/jobs/'+uncertain.id,undefined,app.token);
  assert.ok(outcome.status==='cancelled'&&!JSON.stringify(outcome).includes(note));
  assert.equal((await request('jobs/'+uncertain.id)).resolution.note,note);
  await click(row(local,'resolveJob'));
  await wait('#editor [name=note]');
  await request('jobs/'+local.id+'/retry',{});
  await expireClaim(local.id);
  await fill('#editor [name=note]',note);
  await click('#editor [name=verified]');
  await click('#save');
  await wait('#editError:not(:empty)');
  assert.match(await page.textContent('#editError'),/记录已变化/);
  await close();
  await page.selectOption('#status','cancelled');
  await click(history('older'));
  await wait(history('latest'));
  await click(history('older'));
  await wait(history('newer'));
  await click(row(uncertain));
  await wait('#detail[open]');
  assert.ok((await page.textContent('#detailBody')).includes(note));
  await close();
  console.log('PASS historical pages and filters, mandatory resolution, stale attempts and external privacy');
  await go('apps/reports');
  // A colleague can rotate while this administrator reviews an old sheet.
  for(const action of ['appRotate','appRevoke']){
    await refresh();
    await click('[data-action='+action+']');await wait('#editor[open]');
    if(action==='appRevoke')await fill('#editor [name=confirm]','reports');
    const latest=await request('apps/reports/rotate',{days:2});
    await click('#save');await wait('#editError:not(:empty)');
    assert.match(await page.textContent('#editError'),/版本已变化/);
    await request('v1/capabilities',undefined,latest.token,200);
    assert.ok(!(await page.content()).includes(latest.token));
    await close();
  }
  console.log('PASS stale rotation and revocation cannot overwrite a newer application token');
  await refresh();
  await click('[data-action=appRotate]');
  await fits('application renewal');
  const rotated=await post('apps/reports/rotate','#save',true);
  await wait('#appSecret');
  assert.ok(rotated.token!==app.token);
  await request('v1/capabilities',undefined,app.token,401);
  await close();
  await click('[data-action=appRevoke]');
  await fill('#editor [name=confirm]','reports');
  await post('apps/reports/revoke');
  await request('v1/capabilities',undefined,rotated.token,401);
  assert.ok(!(await page.content()).includes(rotated.token));
  console.log('PASS mobile and desktop layout, grant duplication, rotation and revocation');
  const operator=(await request('users',{id:'operations',role:'operator'})).token;
  await click('#logout');
  await login(operator);await go('overview');
  assert.equal(await page.isVisible('nav [href="#apps"]'),false);
  assert.equal(await page.isVisible('.appProfile'),false);
  await go('jobs'); await click(history('review'));
  await wait(row(local));
  assert.equal(await page.locator('[data-action=resolveJob]').count(),0);
  await click(row(local));
  await wait('#detail[open]');
  assert.equal(await page.locator('[data-action=resolveJob]').count(),0);
  await request('jobs/'+local.id+'/resolve',{note,expectedAttempt:2},operator,403);
  assert.deepEqual(errors,[]);
  console.log('PASS non-admin cannot enter app management');
} finally {
  await browser?.close();
  server.closeAllConnections();
  await new Promise(resolve=>server.close(resolve));
  rmSync(tmp,{recursive:true,force:true});
}
