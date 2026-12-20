// Isolated employee test. The real controller resolves the grants and leases.
// No OpenClaw process, external service, user account or Mac is involved.
import {launchPhone} from './phone-browser.mjs';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';
import {employeeScope} from '../lib/employee-scopes.mjs';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';

const root=join(import.meta.dirname,'../.local/tmp');
mkdirSync(root,{recursive:true,mode:0o700});
const tmp=mkdtempSync(join(root,'target-picker-'));
process.env.TMPDIR=tmp;
const key=()=>randomBytes(32).toString('base64url');
const node='private-machine',hidden='private-operator',department='运营组',owner='reporter';
const now=Date.parse('2027-04-12T00:35:00Z');
const {server,pool,fleet,targetGuides}=createPoolServer({admin:key(),workers:{[node]:key()},
  file:':memory:',clock:()=>now,recoveryEnv:{},accountingEnv:{}});
const phone={width:414,height:896},small={width:320,height:650},desktop={width:1360,height:960};
const ids=['writer','editor',hidden],longId='z'.repeat(64);
const agents=['writer','editor','archive',longId,...Array.from({length:252},(_,i)=>'staff-'+i)];
const roles=['brief','writer','report',...Array.from({length:253},(_,i)=>'role-'+i)];
const staff=pool.access.issue({id:owner,role:'employee',department,agents,roles},master).token;
const scope=list=>{
  const body={agents,roles:list,revision:pool.access.identity(owner).revision};
  const {confirmation}=employeeScope(pool.access,master,owner,body,true);
  employeeScope(pool.access,master,owner,{...body,confirmation},false);
};
const save=(agent,byRole,name,description,revision=0,dept=department)=>
  targetGuides.save(master,{department:dept,agent,byRole,name,description,revision});
function pause(id,paused){
  fleet.agentSettings(node,id,{roles:id===hidden?['writer','brief','report']:[],limit:1,paused},master.id);
}
const prompt='请对比门店客流数据，列出三条改进建议。',title='门店周报';
let browser;
try{
  fleet.heartbeat({id:node,instance:'fixture',mock:false,slots:2,agents:ids,tags:[],cpu:10,memory:30,running:[],
    machine:{fingerprint:'1'.repeat(64),managed:true,gateway:true,ready:true,checkedAt:now,skills:[],
      agents:ids.map(id=>({id,skills:[]}))}});
  fleet.settings(node,{department});
  pause(hidden,false);
  save('writer',false,'文案撰写','整理产品周会纪要，提取负责人和截止日期。');
  save('editor',false,'内容校对','检查错别字，统一产品名称和数字格式。');
  save('brief',true,'门店简报','对比本周和上周客流，列出缺货风险。');
  save('writer',true,'运营周报','汇总各门店销售额和回访建议。');
  save('report',true,'数据分析','按地区汇总订单，标出销售额变化最大的门店。');
  save('archive',false,'资料归档','整理商品目录，按季度分组。');
  save(longId,false,'长'.repeat(32),'测'.repeat(100));
  save(hidden,false,'内部执行机','未授权说明');
  pool.access.issue({id:'other',role:'employee',department:'财务组',agents:[],roles:['writer']},master);
  save('writer',true,'异部门专用','财务组说明',0,'财务组');
  const doc=pool.access.upload(master,{kind:'knowledge',name:'客流参考.txt',department,data:Buffer.from('合成资料').toString('base64')});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  browser=await launchPhone(tmp);
  const errors=[],posts=[],planned=[],external=[];
  async function page(viewport,mobile){
    const p=await browser.newPage({viewport,isMobile:mobile,hasTouch:mobile,timezoneId:'Asia/Shanghai'});
    p.setDefaultTimeout(8000);
    p.on('pageerror',e=>errors.push(e.message));
    await p.route('**/*',async route=>{
      const r=route.request(),url=r.url();
      if(!url.startsWith(base+'/')){external.push(new URL(url).origin);return route.abort();}
      if(r.method()==='POST'){
        if(url===base+'/api/jobs')posts.push(r.postDataJSON());
        if(url===base+'/api/schedules')planned.push(r.postDataJSON());
      }
      return route.continue();
    });
    await p.goto(base+'/#jobs');
    await p.fill('#login [name=token]',staff);
    await p.click('#login [type=submit]');
    await p.waitForSelector('#create');
    await p.waitForFunction(()=>!syncing);
    return p;
  }
  const form='#jobForm ',sc='#scForm ',agent=form+'[name=agent]',mode=form+'[name=byRole]';
  const task=form+'[name=prompt]',choose=form+'.epBrowse',picker='#targetPicker';
  const same='.tpRow[data-agent=writer]',direct=same+'[data-role=false]',role=same+'[data-role=true]';
  const quick='[data-quick-kind=target][data-quick-id=writer][data-quick-role=true]';
  const fits=async p=>{
    const problems=await p.evaluate(()=>[...document.querySelectorAll(
      'html,dialog[open],.epControls,.epBrowse,.epHint,.tpBody,.tpRow,.tpMeta,.tpRowTop,.tpFilters,.tpDescription,#tpPager,#targetPicker :is(button,input,select)')]
      .filter(e=>e.clientWidth&&((e.id==='tpQ'?e.clientWidth>e.parentElement.clientWidth:e.scrollWidth>e.clientWidth+2)||
        e.matches('#targetPicker :is(button,input,select)')&&e.getBoundingClientRect().height<43.9))
      .map(e=>[e.id||e.className||e.tagName,e.scrollWidth,e.clientWidth,e.clientHeight]));
    assert.deepEqual(problems,[]);
    assert.doesNotMatch(await p.content(),/private-machine|private-operator|内部执行机|未授权说明|异部门专用|财务组说明/);
  };
  async function screenshot(p,suffix){
    if(!process.argv.includes('--screenshots'))return;
    await p.evaluate(()=>document.activeElement.blur());
    await p.mouse.move(1,1);await p.waitForTimeout(400);
    await p.screenshot({path:join(import.meta.dirname,'../docs/images/target-picker'+suffix+'.png')});
  }
  const p=await page(phone,true);
  const click=sel=>p.locator(sel).first().click(),text=sel=>p.locator(sel).first().innerText();
  const wait=sel=>p.waitForSelector(sel),closed=sel=>p.waitForSelector(sel,{state:'hidden'});
  const refresh=()=>p.evaluate(()=>refresh(false));
  const select=async sel=>{await click(sel);await closed(picker);};
  const open=async()=>{await click('#create');await wait(choose);};
  await open();
  assert.equal(await p.inputValue(agent),'writer');
  await p.fill('#jobTitle',title);await p.fill(task,prompt);
  await click('#knowledgePicker summary');await p.check('#knowledgePicker [name=knowledge]');
  await click(choose);await wait(role);
  assert.equal(await text('#tpCount'),'共 512 项 · 5 项可接单');
  assert.equal(await p.locator('.tpRow').count(),10);
  assert.equal(await p.getAttribute(direct,'aria-current'),'true');
  await fits(p);await screenshot(p,'-mobile');
  await click('#tpNext');assert.equal(await text('#tpPage'),'2 / 52');
  await click('#tpPrev');await p.fill('#tpQ','WRITER');
  assert.equal(await p.locator('.tpRow').count(),2);
  await p.selectOption('#tpKind','role');assert.equal(await p.locator('.tpRow').count(),1);
  assert.match(await text(role),/运营周报/);
  await p.dispatchEvent('#tpQ','compositionstart');
  await p.fill('#tpQ','缺货');await refresh();assert.match(await text(role),/运营周报/);
  await p.dispatchEvent('#tpQ','compositionend');
  assert.match(await text('.tpRow'),/门店简报/);
  await p.press('#tpQ','Enter');await wait(picker);
  await p.selectOption('#tpStatus','busy');await wait('.tpEmpty');
  await click('#tpClear');
  await p.fill('#tpQ','销售额 writer');await select(role);
  assert.equal(await p.inputValue(mode),'role');
  assert.equal(await p.inputValue(agent),'writer');
  assert.match(await text('#availability'),/运营周报/);
  assert.equal(await p.inputValue('#jobTitle'),title);assert.equal(await p.inputValue(task),prompt);
  assert.ok(await p.isChecked('#knowledgePicker [name=knowledge]'));
  assert.deepEqual(posts,[]);
  console.log('PASS 512 targets, same-ID grants, local search, composition, paging, authorized labels and form contents');
  await p.setViewportSize(small);await click(choose);
  await p.fill('#tpQ',longId);await wait('.tpRow');
  const type='#targetPicker :is(strong,button,input,select,span,p)';
  await p.locator(type).evaluateAll(nodes=>{
    const sizes=nodes.map(e=>parseFloat(getComputedStyle(e).fontSize));
    nodes.forEach((e,i)=>e.style.fontSize=1.5*sizes[i]+'px');
  });
  await fits(p);await p.setViewportSize({width:667,height:320});await fits(p);
  await p.locator(type).evaluateAll(nodes=>nodes.forEach(e=>e.style.removeProperty('font-size')));
  await p.setViewportSize(phone);
  await click('#tpClear');await p.selectOption('#tpStatus','ready');
  pause(hidden,true);await refresh();await closed(role);
  assert.equal(await text('#tpCount'),'共 2 项 · 2 项可接单');
  await click('#tpClose');assert.equal(await p.inputValue(mode),'role');
  assert.equal(await p.inputValue(agent),'writer');await wait('#availability .missing');
  pause(hidden,false);await refresh();
  await click(choose);await p.fill('#tpQ','周报');await wait(role);
  pool.action(node,'pause');await refresh();
  await p.selectOption('#tpStatus','offline');await wait(role+' [data-state=offline]');
  pool.action(node,'resume');await refresh();await wait('.tpEmpty');
  await p.evaluate(()=>window.dispatchEvent(new Event('offline')));await closed(picker);
  assert.ok(await p.isDisabled(choose));
  assert.doesNotMatch(await text('#availability'),/运营周报/);
  await refresh();await click(choose);await wait(role);
  scope([]);await refresh();await closed(picker);
  assert.equal(await p.inputValue(agent),'');
  assert.match(await text('#availability'),/授权已变化/);
  assert.doesNotMatch(await p.content(),/运营周报/);
  scope(roles);await refresh();assert.equal(await p.inputValue(agent),'');
  await click(choose);await select(role);
  assert.equal(await p.inputValue(task),prompt);
  await click(form+'[type=submit]');await closed('#composer');
  await p.waitForFunction(()=>!submitting&&!syncing);
  assert.deepEqual(posts,[{agent:'writer',byRole:true,prompt,title,knowledge:[doc.id]}]);
  const job=pool.claim(node).job;
  assert.equal(job.agent,hidden);
  assert.match(job.prompt,/合成资料/);assert.doesNotMatch(job.prompt,/回访建议|运营周报/);
  await refresh();
  await open();await click(choose);
  await p.selectOption('#tpStatus','busy');await wait(role+' [data-state=busy]');
  pool.finish({id:node,jobId:job.id,lease:job.lease,ok:true,output:'合成输出'});
  await refresh();await wait('.tpEmpty');await click('#tpClose');
  await click('#composer .dialogHead button');await closed('#composer');
  console.log('PASS touch sizes, 150% text, rotated phone, live status, offline, grant removal and actual role assignment');

  pause('writer',true);pause('editor',true);await refresh();await open();
  assert.equal(await p.inputValue(agent),'');
  assert.match(await text(choose),/有 3 个岗位可接单/);
  await click(choose);assert.equal(await p.inputValue('#tpStatus'),'ready');
  assert.equal(await p.locator('.tpRow').count(),3);
  await select(role);assert.equal(await p.inputValue(mode),'role');
  pause('writer',false);pause('editor',false);await refresh();
  assert.equal(await p.inputValue(mode),'role');
  assert.equal(await p.inputValue(agent),'writer');
  await p.close();
  console.log('PASS free roles suggested only, explicit choice preserved after direct agents return');

  const desk=await page(desktop,false);
  const sync=()=>desk.evaluate(()=>refresh(false));
  await desk.click('#quickOpen');await desk.fill('#quickQ','回访建议');await desk.waitForSelector(quick);
  save('writer',true,'运营周报','整理销售数据和季度复盘建议。',1);await sync();
  await desk.waitForSelector(quick,{state:'hidden'});
  await desk.fill('#quickQ','季度复盘');await desk.click(quick);await desk.waitForSelector(choose);
  assert.equal(await desk.inputValue(mode),'role');assert.equal(await desk.inputValue(agent),'writer');
  await desk.click(choose);await desk.waitForSelector(role);await fits(desk);await screenshot(desk,'');
  await desk.fill('#tpQ','writer 智能体');await desk.press('#tpQ','ArrowDown');
  await desk.keyboard.press('Enter');await desk.waitForSelector(picker,{state:'hidden'});
  assert.equal(await desk.inputValue(mode),'agent');
  assert.equal(await desk.inputValue(agent),'writer');
  await desk.click(choose);await desk.keyboard.press('Escape');
  await desk.waitForSelector(picker,{state:'hidden'});
  await desk.waitForSelector(choose);
  save('writer',false,'','',1);await sync();
  assert.doesNotMatch(await desk.innerText('#availability'),/文案撰写/);
  assert.equal(await desk.inputValue(agent),'writer');
  await desk.close();
  console.log('PASS desktop keyboard, quick search by guide, guide refresh and clearing with stable IDs');

  const plan=await page(small,true);
  await plan.click('#openSchedules');await plan.click('#scNew');
  await plan.fill(sc+'[name=name]',title);await plan.fill(sc+'[name=prompt]',prompt);
  await plan.click(sc+'.epBrowse');await plan.fill('#tpQ','运营周报');
  await plan.click(role);
  assert.equal(await plan.inputValue(sc+'[name=mode]'),'role');
  assert.equal(await plan.inputValue(sc+'[name=agent]'),'writer');
  assert.equal(await plan.inputValue(sc+'[name=prompt]'),prompt);
  assert.equal(await plan.inputValue(sc+'[name=name]'),title);
  await plan.click('#scPreview');await plan.waitForSelector('#scConsent');
  assert.match(await plan.innerText('#scAccess'),/运营周报/);
  assert.deepEqual(planned,[]);
  await plan.check('#scConsent');await plan.click('#scConfirm');await plan.waitForSelector('.scSuccess');
  assert.equal(planned.length,1);
  assert.deepEqual([planned[0].byRole,planned[0].agent,planned[0].prompt],[true,'writer',prompt]);
  assert.doesNotMatch(JSON.stringify(planned),/运营周报|季度复盘/);
  assert.equal(posts.length,1);
  assert.deepEqual(errors,[]);assert.deepEqual(external,[]);
  console.log('PASS 320px schedule preview, explicit confirmation, no target metadata submitted');
}finally{
  await browser?.close();
  server.closeAllConnections();
  await new Promise(resolve=>server.close(resolve));
  rmSync(tmp,{recursive:true,force:true});
}
