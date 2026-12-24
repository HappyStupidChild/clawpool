// Isolated UI + real server + in-memory SQLite. No external network or macOS
// management operations. Optional screenshots use generated test records only.
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {join} from 'node:path';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {master} from '../lib/access.mjs';
import {createPoolServer} from '../lib/http.mjs';
import {releaseVersion} from '../lib/protocol.mjs';
import {launchPhone} from './phone-browser.mjs';

const baseDir=join(import.meta.dirname,'../.local/tmp');
mkdirSync(baseDir,{recursive:true,mode:0o700});
const tmp=mkdtempSync(join(baseDir,'organization-'));
process.env.TMPDIR=tmp;
const secret=()=>randomBytes(32).toString('base64url');
const admin=secret(),now=Date.UTC(2027,4,1);
const workers={'mac-a':secret(),'mac-b':secret(),'mac-c':secret(),'mac-d':secret()};
const {server,pool,fleet}=createPoolServer({admin,file:':memory:',accountingEnv:{},recoveryEnv:{},workers,clock:()=>now});
const issue=data=>pool.access.issue(data,master).token;
const market='市场部',finance='财务部';
const policy=(roles,paused=false,limit=2)=>({paused,limit,roles});
function beat(id,removed=false){
  const agents=[{id:'main',name:'资料整理'},{id:'qc',name:'质量检查'}];
  if(!removed)agents.push({id:'old',name:'文件归档'});
  fleet.heartbeat({id,instance:'fixture',mock:false,cpu:10,memory:15,slots:2,tags:[],agents:agents.map(a=>a.id),
    workerVersion:releaseVersion,running:[],machine:{fingerprint:id.at(-1).repeat(64),hostname:'Mac',checkedAt:now,
      ready:true,gateway:true,agents,skills:[]}});
}
let browser;
try{
  for(const [i,id] of Object.keys(workers).entries()){
    beat(id);
    fleet.settings(id,{name:'共享工作站',department:i===3?'':i===2?finance:market});
  }
  fleet.agentSettings('mac-a','main',policy(['writer','research']),master.id);
  fleet.agentSettings('mac-a','old',policy(['writer']),master.id);
  fleet.agentSettings('mac-b','qc',policy(['research'],true,1),master.id);
  fleet.agentSettings('mac-c','main',policy(['writer']),master.id);
  beat('mac-a',true);
  const employee=issue({id:'lin',department:market,role:'employee',agents:['main'],roles:['writer','review']});
  const operator=issue({id:'ops',role:'operator'});
  issue({id:'retired',role:'viewer',displayName:'王小雨'});
  pool.access.revoke('retired',master);
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  const errors=[],writes=[];
  browser=await launchPhone(tmp);
  const p=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true,serviceWorkers:'block'});
  p.setDefaultTimeout(6000);
  p.on('pageerror',err=>errors.push(err.message));
  await p.route('**/*',route=>{
    const r=route.request();
    if(!r.url().startsWith(base+'/')){errors.push('external request');return route.abort();}
    if(r.method()==='POST'&&r.url().startsWith(base+'/api/organization/'))writes.push(r.postDataJSON());
    return route.continue();
  });
  const wait=selector=>p.waitForSelector(selector,{state:'visible'});
  const hidden=selector=>p.waitForSelector(selector,{state:'hidden'});
  const login=async token=>{
    await p.fill('#login [name=token]',token);
    await p.tap('#login [type=submit]');
    await wait('#shell');
  };
  const close=async()=>{await p.keyboard.press('Escape');await hidden('#editor');};
  const tab=async name=>{
    await p.tap('#orgTabs a[href="#users/'+name+'"]');
    await wait('#orgPage[data-section="'+name+'"]');
    assert.ok(await p.isHidden('#contextAction'));
  };
  const row=(id,department)=>'#orgRows [data-org-id="'+id+'"]'+(department===undefined?'':'[data-org-department="'+department+'"]');
  const click=(s,verb)=>p.tap(s+' [data-org="'+verb+'"]');
  const field=(name,v)=>p.fill('#orgForm [name='+name+']',v);
  const save=async(path,status=200)=>{
    const [r]=await Promise.all([p.waitForResponse(r=>r.url()===base+'/api/organization/'+path&&r.request().method()==='POST'),p.tap('#save')]);
    assert.equal(r.status(),status,r.status()===status?'':(await r.json()).error);
    if(status===200){
      await hidden('#editor');
      await p.waitForFunction(()=>!syncing&&!submitting);
    }
  };
  async function fit(name){
    for(const width of [1360,320,390]){
      await p.setViewportSize({width,height:844});
      const overflow=await p.evaluate(()=>[document.documentElement,...document.querySelectorAll(
        '#orgTabs,#orgPage,#orgPage *,#editor[open],#editor[open] .orgDialog,#editor[open] .orgDialog *')].filter(el=>
        !el.matches('input,textarea,select')&&el.clientWidth&&el.scrollWidth>el.clientWidth+2).map(el=>el.id||el.className||el.tagName));
      assert.deepEqual(overflow,[],name+' at '+width+'px '+overflow.join(','));
      if(process.argv.includes('--screenshots'))await p.screenshot({path:join(baseDir,'organization-'+name+'-'+width+'.png')});
    }
  }
  await p.goto(base+'/#users');
  await login(admin);
  await wait('#orgTabs a[href="#users"][aria-current]');
  await wait('.users [data-action="memberScope"]');
  assert.ok(await p.isVisible('#contextAction'));
  for(const width of [1360,768,390,320]){
    await p.setViewportSize({width,height:900});
    const buttons=await p.locator('.orgActions .adLink').evaluateAll(els=>els.map(el=>{
      const {width,height,top,right}=el.getBoundingClientRect();
      return {width,height,top,right};
    }));
    assert.equal(buttons.length,3);
    for(const b of buttons){
      assert.ok(Math.abs(b.width-buttons[0].width)<1&&b.height===buttons[0].height&&b.height>=44&&b.top===buttons[0].top&&b.right<=width,JSON.stringify(buttons));
    }
    if(process.argv.includes('--screenshots')&&[1360,390].includes(width))
      await p.screenshot({path:join(baseDir,'user-actions-'+width+'.png')});
  }
  await p.setViewportSize({width:1280,height:900});
  await p.tap('[data-action="inactiveUsers"]');
  await wait('#inactiveRows li');
  assert.match(await p.innerText('#inactiveRows li'),/王小雨（retired）/);
  await p.fill('#orgInactive input','not-on-file');
  await p.tap('#orgInactive .orgSearch button');
  await p.getByText('暂无匹配的停用记录。').waitFor();
  await close();
  await tab('departments');
  await fit('departments');
  await click(row(market),'users');
  assert.match(await p.innerText('#orgLinks'),/lin/);
  await click('#orgLinks','scope');
  await wait('#memberForm');
  await close();
  await click(row(market),'nodes');
  await wait('#orgLinks a[href="#nodes/mac-a"]');
  assert.match(await p.innerText('#orgLinks'),/mac-b/);
  await close();
  await click(row(market),'archive');
  assert.ok(await p.isHidden('#save'));
  await close();
  await click(row(market),'edit');
  assert.equal(await p.locator('#orgForm [name=id]').count(),0);
  await field('name','市场运营');
  await save('departments');
  await click('#orgPage','new');
  await field('id',market);
  await field('name','重复部门');
  await p.tap('#save');
  await wait('#editError');
  assert.equal(writes.length,1);
  const unit='运营中心';
  await field('id',unit);
  await field('name','市场运营');
  await field('description','支持销售团队的资料整理');
  await save('departments');
  await p.fill('#search','销售团队');
  assert.equal(await p.locator('#orgRows article').count(),1);
  await p.fill('#search','');
  await click(row(unit),'edit');
  await field('name','运营支持');
  await save('departments');
  await click(row(unit),'archive');
  await save('departments');
  await p.selectOption('#orgState','archived');
  assert.equal(await p.locator('#orgRows article').count(),1);
  await click(row(unit),'archive');
  await save('departments');
  await p.selectOption('#orgState','');
  assert.match(await p.innerText(row(unit)),/运营支持/);
  await click(row(''),'newPosition');
  assert.equal(await p.inputValue('#orgForm [name=department]'),JSON.stringify(''));
  await field('id','writer');
  await field('name','资料编写');
  assert.match(await p.innerText('#orgForm'),/单独填写的派单说明优先/);
  await save('positions');
  await tab('positions');
  await click(row('writer',''),'assign');
  await wait('#orgPick');
  assert.deepEqual(await p.locator('#orgCandidates input').evaluateAll(inputs=>[...new Set(inputs.map(i=>i.dataset.node))]),['mac-d']);
  await close();
  await wait(row('writer',finance));
  assert.match(await p.innerText(row('review',market)),/尚未分配/);
  await p.selectOption('#orgDepartment',JSON.stringify(market));
  assert.equal(await p.locator(row('writer',finance)).count(),0);
  await p.fill('#search','资料整理');
  assert.equal(await p.locator('#orgRows article').count(),2);
  await p.fill('#search','');
  await fit('positions');
  await click('#orgPage','blueprints');
  await wait('#blueprintDialog');
  await p.tap('#bpClose');
  await click('#orgPage','new');
  assert.equal(await p.inputValue('#orgForm [name=department]'),JSON.stringify(market));
  await field('id','writer');
  await field('name','周报编辑');
  await p.tap('#save');
  await wait('#editError');
  await field('id','editor');
  await save('positions');
  await click(row('editor',market),'edit');
  await field('name','周报审校');
  await save('positions');
  await click(row('editor',market),'archive');
  await save('positions');
  await click(row('editor',market),'archive');
  await save('positions');
  const writer=row('writer',market);
  await click(writer,'edit');
  await field('name','周报编写');
  await field('description','整理市场周报');
  await save('positions');
  await click(row('review',market),'edit');
  await field('name','市场初审');
  await save('positions');
  await p.evaluate(department=>request('users/target-guides/save',{department,byRole:true,agent:'review',
    revision:0,name:'复核周报',description:'专用派单说明'}),market);
  await click(writer,'targets');
  await wait('#orgLinks a[href="#nodes/mac-a/agents/main"]');
  await click('#orgLinks','assign');
  await wait('#orgPick');
  const target=(mac,id)=>'#orgCandidates [data-node="'+mac+'"][data-agent="'+id+'"]';
  assert.ok(await p.isChecked(target('mac-a','old')));
  assert.equal(await p.locator('#orgCandidates [data-node="mac-c"]').count(),0);
  assert.match(await p.innerText('#orgCandidates'),/已移除/);
  await p.tap(target('mac-a','old'));
  await p.fill('#orgQuery','资料整理');
  assert.equal(await p.locator('#orgCandidates input').count(),2);
  await p.tap('#orgSelect');
  await p.fill('#orgQuery','mac-b');
  await p.tap(target('mac-b','qc'));
  await p.fill('#orgQuery','');
  await p.tap('#orgOnly');
  assert.equal(await p.locator('#orgCandidates input').count(),3);
  await fit('assignment');
  await p.tap('#save');
  await wait('#orgReview');
  assert.ok(await p.isDisabled('#save'));
  assert.match(await p.innerText('#orgReview'),/lin/);
  await p.tap('#orgBack');
  assert.ok(await p.isChecked(target('mac-b','qc')));
  await p.tap('#save');
  await p.tap('#orgConsent');
  await save('positions/targets');
  const current=(node,id)=>JSON.parse(pool.sql('SELECT policy FROM agent_policies WHERE node=? AND agent=?').get(node,id).policy);
  assert.deepEqual(current('mac-a','main'),policy(['writer','research']));
  assert.deepEqual(current('mac-a','old'),policy([]));
  assert.deepEqual(current('mac-b','main'),policy(['writer'],false,null));
  assert.deepEqual(current('mac-b','qc'),policy(['research','writer'],true,1));
  assert.deepEqual(current('mac-c','main'),policy(['writer']));
  await click(writer,'assign');
  await p.tap(target('mac-b','main'));
  await p.tap('#save');
  await p.tap('#orgConsent');
  fleet.agentSettings('mac-b','main',policy(['writer'],false,1),master.id);
  await save('positions/targets',409);
  await wait('[data-org="reload"]');
  assert.deepEqual(current('mac-b','main'),policy(['writer'],false,1));
  await click('#editor','reload');
  await hidden('#editor');
  // The newly assigned main Agent can claim an employee's real role request.
  // A namesake in finance cannot receive this market department task.
  const pending=pool.access.job(pool.access.identity('lin'),{agent:'writer',byRole:true,prompt:'测试岗位'});
  assert.equal(pool.claim('mac-c').job,null);
  const claimed=pool.claim('mac-b').job;
  assert.equal(claimed.id,pending.id);
  assert.equal(claimed.agent,'main');
  await p.setViewportSize({width:1360,height:900});
  await p.tap('#logout');
  for(const token of [operator,employee]){
    await login(token);
    await p.evaluate(()=>{location.hash='#users/positions';});
    await p.waitForFunction(()=>page!=='users');
    assert.ok(await p.isHidden('#orgTabs'));
    assert.ok(await p.evaluate(()=>!pool.organization));
    if(token===employee){
      const grants=await p.evaluate(()=>pool.employeeTargets.filter(t=>t.byRole).map(t=>[t.agent,t.name,t.description]));
      assert.deepEqual(grants,[['writer','周报编写','整理市场周报'],['review','复核周报','专用派单说明']]);
    }
    await p.tap('#logout');
  }
  assert.deepEqual(errors,[]);
  console.log('PASS organization directory, scoped roles, assignments, stale selection, mobile and restricted roles');
}finally{
  await browser?.close();
  server.closeAllConnections();
  await new Promise(resolve=>server.close(resolve));
  rmSync(tmp,{recursive:true,force:true,maxRetries:3});
}
