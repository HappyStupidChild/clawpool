// Real management screens, API and operation queue on an isolated controller.
// No external release requests, Worker execution or contact with actual Macs.
import assert from 'node:assert/strict';
import {randomBytes,createHash} from 'node:crypto';
import {once} from 'node:events';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';
import {launchPhone,controllerOffline} from './phone-browser.mjs';

const root=join(import.meta.dirname,'../.local/tmp');
mkdirSync(root,{recursive:true,mode:0o700});
const tmp=mkdtempSync(join(root,'qa-updates-'));
process.env.TMPDIR=tmp;
const now=Date.UTC(2028,1,1),key=()=>randomBytes(32).toString('base64url');
const admin=key(),ids=['one','two','three','legacy','source','equal','newer','locked'];
const workers=Object.fromEntries(ids.map(id=>[id,key()]));
const target={version:'1.0.0-rc.100',sha256:'a'.repeat(64)};
let checks=0,checking=false,checkedAt=null,available=false;
const workerReleases={
  get:(v,h)=>available&&v===target.version&&h===target.sha256?target:undefined,
  current:()=>available?target:null,
  status:()=>({...(available?target:{}),checkedAt,checking,source:available?'local':null,
    error:available?'上游不可达':'暂无可用的已签名 Worker 发布。'}),
  check:()=>{checks++;checking=true;checkedAt=now;}
};
const {server,pool,fleet}=createPoolServer({admin,workers,workerReleases,file:':memory:',
  clock:()=>now,accountingEnv:{},recoveryEnv:{}});
const operator=pool.access.issue({id:'shift',role:'operator'},master).token;
function beat(id,reason){
  fleet.heartbeat({id,instance:'fixture',mock:false,cpu:10,memory:15,slots:2,tags:[],agents:['main'],
    delivery:{pending:0,expired:0,oldestAt:null,fault:false,blocked:false},
    workerVersion:id==='equal'?target.version:id==='newer'?'1.0.0':'1.0.0-rc.99',running:[],
    machine:{fingerprint:createHash('sha256').update(id).digest('hex'),hostname:'Mac',checkedAt:now,
      ready:true,gateway:true,managed:['locked','equal'].includes(id),version:'2026.10.3',agents:[{id:'main'}],skills:[],
      workerUpdate:id==='legacy'?undefined:{protocol:1,enabled:!reason,reason,delegated:id==='equal',repair:id==='equal'&&target.version.endsWith('.117')}}});
}
let browser;
try{
  for(const id of ids)beat(id,{source:'source',locked:'disabled'}[id]);
  fleet.settings('one',{name:'总部样机'});
  fleet.settings('two',{name:'总部样机'});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  browser=await launchPhone(tmp);
  const p=await browser.newPage({viewport:{width:390,height:844},hasTouch:true,isMobile:true,serviceWorkers:'block'});
  p.setDefaultTimeout(9500);
  const errors=[],writes=[];
  p.on('pageerror',e=>errors.push(e.message));
  await p.route('**/*',route=>{
    const r=route.request();
    if(!r.url().startsWith(base+'/')){
      errors.push('Unexpected external request');
      return route.abort();
    }
    if(r.method()==='POST'&&r.url()===base+'/api/commands')writes.push(r.postDataJSON());
    return route.continue();
  });
  const go=hash=>p.evaluate(hash=>{location.hash=hash},hash);
  const wait=s=>p.waitForSelector(s);
  const login=async token=>{
    await p.fill('#login [name=token]',token);
    await p.tap('#login [type=submit]');
    await wait('#shell');
  };
  const close=async()=>{
    await p.keyboard.press('Escape');
    await p.waitForSelector('#editor',{state:'hidden'});
  };
  async function fit(){
    for(const width of [1360,768,390,320]){
      await p.setViewportSize({width,height:844});
      const overflow=await p.evaluate(()=>[document.documentElement,...document.querySelectorAll(
        '#wuPanel,#wuPanel *,#editor,#fields,#fields *')].filter(el=>
          el.clientWidth&&el.scrollWidth>el.clientWidth+2).map(el=>el.id||el.className||el.tagName));
      assert.deepEqual(overflow,[],width+'px');
    }
  }
  await p.goto(base+'/#management/versions');
  await login(admin);
  await wait('.wuSource:has-text("暂无")');
  assert.equal(await p.locator('[data-wu-single]:enabled').count(),0);
  assert.equal(checks,0);
  await p.tap('#wuRefresh');
  await wait('.wuSource:has-text("正在检查更新")');
  assert.equal(checks,1);
  available=true;checking=false;
  await wait('[data-wu-single="one"]:enabled');
  assert.equal(await p.locator('[data-wu-single]:enabled').count(),3);
  assert.match(await p.innerText('.wuSource'),/已验签.*1\.0\.0-rc\.100.*上次验签/s);
  assert.match(await p.innerText('.wuSource'),/已验签包低于调度端/);
  assert.match(await p.innerText('[data-worker="equal"]'),/与已验签包一致.*低于调度端/);
  for(const [id,reason] of Object.entries({legacy:/首次启用/,source:/npm/,locked:/授权/,equal:/一致/,newer:/跳过降级/}))
    assert.match(await p.innerText('[data-worker="'+id+'"]'),reason);
  await p.tap('.wuGuide summary');
  assert.match(await p.innerText('.wuGuide'),/启用远程升级\.command/);
  await fit();
  await p.tap('[data-wu-single="one"]');
  await wait('#editor[open]');
  assert.match(await p.innerText('#fields'),/总部样机（one）/);
  await close();
  assert.equal(writes.length,0);
  await p.fill('#wuPanel input[type=search]','总部');
  await p.tap('#wuSelect');
  assert.equal(await p.locator('[data-wu-pick]:checked').count(),2);
  await controllerOffline(p,true);
  assert.ok(await p.isDisabled('#wuSubmit'));
  await controllerOffline(p,false);
  await p.evaluate(()=>refresh(false));
  await wait('#wuSubmit:enabled');
  await p.tap('#wuSubmit');
  await wait('#editor[open]');
  await fit();
  beat('two','disabled');
  await p.evaluate(()=>refresh(false));
  await p.tap('#save');
  await wait('#editError:has-text("重新选择")');
  assert.equal(writes.length,0);
  await close();
  beat('two');
  await go('nodes');
  await wait('#nfList');
  for(const id of ['two','one'])await p.tap('[data-select-node="'+id+'"]');
  await p.tap('[data-action=workerUpdates]');
  await wait('#wuSubmit:enabled');
  await p.tap('#wuSubmit');
  await wait('#editor[open]');
  assert.match(await p.innerText('#fields'),/总部样机（two）.*首台验证.*总部样机（one）/s);
  await p.tap('#save');
  await wait('.opRow[data-status=queued]');
  assert.equal(writes.length,1);
  assert.equal(writes[0].kind,'worker.update');
  assert.deepEqual(writes[0].args,target);
  assert.deepEqual(writes[0].nodes,['two','one']);
  assert.equal(await p.locator('.opRow').count(),2);
  assert.match(await p.innerText('.opRow:first-of-type'),/升级 Worker/);
  let warning='';
  p.once('dialog',dialog=>{warning=dialog.message();return dialog.dismiss()});
  await p.locator('.opRow [data-action=cancelCommand]').first().tap();
  await p.waitForFunction(()=>!document.querySelector('.opRow [data-action=cancelCommand]').disabled);
  assert.match(warning,/同批次尚未下发/);
  assert.equal(pool.sql("SELECT count(*) n FROM operations WHERE status='queued'").get().n,2);
  await p.locator('.opRow [data-action=inspect]').first().tap();
  await wait('#opWorkerUpdates');
  await p.tap('#opWorkerUpdates');
  await wait('#wuRows');
  await go('nodes/three');
  await wait('[data-action=workerUpdates]');
  await p.tap('[data-action=workerUpdates]');
  await wait('[data-wu-single=three]:enabled');
  assert.equal(await p.locator('[data-wu-pick=three]:checked').count(),1);
  await p.tap('[data-wu-single=three]');
  await wait('#editor[open]');
  await p.tap('#save');
  await wait('.opRow[data-status=queued]');
  assert.equal(writes.length,2);
  assert.deepEqual(writes[1].nodes,['three']);
  await go('operationBatches');
  await wait('.obTitle');
  assert.match(await p.innerText('#obPage'),/升级 Worker/);
  // A timed out operation may be retried only after an explicit review.
  // Same-version repair is separate from both the normal upgrade and bulk selection.
  Object.assign(target,{version:'1.0.0-rc.117',sha256:'f'.repeat(64)});
  beat('equal');beat('locked');
  fleet.settings('equal',{name:'运营部样机'});
  fleet.settings('locked',{name:'质检部样机'});
  const incident='22222222-0000-4000-9000-000000000001';
  pool.sql("UPDATE nodes SET paused=1 WHERE id='locked'").run();
  pool.sql("INSERT INTO operations(id,node,kind,args,status,actor,instance,message,createdAt,updatedAt) VALUES(?, 'locked','worker.update',?,'review','admin','prior',?,?,?)")
    .run(incident,JSON.stringify(target),'没有收到执行结果，请人工核查',now-960000,now-30000);
  await go('management/versions');
  await p.evaluate(()=>refresh(false));
  await wait('[data-wu-fix=equal]');
  await wait('[data-wu-fix=locked]');
  await fit();
  await p.tap('[data-wu-fix=locked]');
  await wait('#editor[open]');
  assert.match(await p.innerText('#fields'),/关闭该条超时记录/);
  const grant='#fields [name=requestFullAccess]';
  assert.equal(await p.isChecked(grant),false);
  assert.equal(await p.isDisabled(grant),false);
  await fit();
  await p.check(grant);
  if(process.argv.includes('--screenshots')){
    const folder=join(root,'rc117');mkdirSync(folder,{recursive:true});
    for(const width of [1360,390]){
      await p.setViewportSize({width,height:1000});
      await p.evaluate(()=>{const e=document.querySelector('#editor');e.scrollTop=0});
      await p.locator('#editor').screenshot({path:join(folder,'worker-retry'+(width===390?'-mobile':'')+'.png')});
    }
  }
  await p.tap('#save');
  await wait('.opRow[data-status=queued]');
  assert.deepEqual(writes.at(-1).args,{...target,requestFullAccess:true,applyDelegated:true,retryOf:incident});
  assert.equal(pool.sql("SELECT paused FROM nodes WHERE id='locked'").get().paused,1);
  await go('management/versions');
  await wait('[data-wu-fix=equal]');
  await p.tap('[data-wu-fix=equal]');
  await wait('#editor[open]');
  assert.equal(await p.isChecked(grant),false);
  assert.match(await p.innerText('#fields'),/只重建已生效的同版运行副本/);
  assert.match(await p.innerText('#fields'),/已报告委托 1 \/ 1 台/);
  await p.tap('#save');
  await wait('.opRow[data-status=queued]');
  assert.deepEqual(writes.at(-1).args,{...target,repair:true});
  console.log('PASS timeout retry, separate highest management proposal, scope reset and signed repair confirmation');
  await p.tap('#logout');
  await login(operator);
  await go('nodes/three');
  await wait('.machine');
  assert.equal(await p.locator('[data-action=workerUpdates]').count(),0);
  assert.deepEqual(errors,[]);
  console.log('PASS Worker version check, eligibility, opt-in, filters, confirmation, stale selection, single and rolling batch operations, role gates and responsive layout');
}finally{
  await browser?.close();
  server.closeAllConnections();
  server.close();
  rmSync(tmp,{recursive:true,force:true});
}
