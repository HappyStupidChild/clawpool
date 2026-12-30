// Drive the real editor and queue on a loopback, in-memory controller. Synthetic
// inventories only. No Worker, external network or package installation is used.
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';
import {releaseVersion} from '../lib/protocol.mjs';
import {launchPhone} from './phone-browser.mjs';

const root=join(import.meta.dirname,'../.local/tmp');
mkdirSync(root,{recursive:true,mode:0o700});
const tmp=mkdtempSync(join(root,'upgrade-versions-'));
process.env.TMPDIR=tmp;
const now=Date.UTC(2027,4,1),key=()=>randomBytes(32).toString('base64url');
const admin=key(),ids=['mac-a','mac-b','old','empty','equal','other','readonly','unknown'];
const large=Array.from({length:52},(_,i)=>'mini-'+String(i+1).padStart(2,'0'));
ids.push(...large);
const workers=Object.fromEntries(ids.map(id=>[id,key()]));
const {server,pool,fleet}=createPoolServer({admin,workers,file:':memory:',clock:()=>now,
  accountingEnv:{},recoveryEnv:{}});
const operator=pool.access.issue({id:'shift',role:'operator'},master).token;
const all=['2026.9.15','2026.9.28','2026.10.3-2','2026.10.3-10','2026.10.4'];
function beat(id,version,upgradeVersions,managed=true,upgradeCheck){
  fleet.heartbeat({id,instance:'fixture',mock:false,cpu:10,memory:15,slots:2,tags:[],agents:['main'],
    workerVersion:releaseVersion,running:[],machine:{fingerprint:(ids.indexOf(id)+1).toString(16).padStart(64,'0'),
      hostname:'Mac',transport:'worker-lan',checkedAt:now,ready:true,gateway:true,managed,version,upgradeVersions,upgradeCheck,
      ...(['other','equal'].includes(id)||large.includes(id)?{...(id!=='equal'?{managedStable:upgradeCheck?.latestVersion}:{}),
        fixedUpgradeVersions:id==='equal'?['2026.10.3']:[],delegation:{create:false,agents:false,slots:false,models:false,
        skills:false,upgrades:true,allowedAgents:[],allowedModels:[],availableModels:[],allowedSkills:[],removable:[]}}:{}),agents:[{id:'main'}],skills:[]}});
}
let browser;
try{
  beat('mac-a','2026.9.28',all);
  beat('mac-b','2026.10.3-1',['2026.10.3-1','2026.10.3-10','2026.10.3-2','2026.11.4']);
  beat('old','2026.9.15',undefined);
  beat('empty','2026.9.15',[],true,{cliVersion:'2026.9.15',gatewayVersion:'2026.9.15',
    latestVersion:'2026.10.4',checkedAt:now,healthy:true,pending:false,split:false});
  pool.sql(`INSERT INTO operations(id,node,kind,args,status,message,actor,createdAt,updatedAt,instance)
    VALUES('recheck-user','equal','upgrade',?,'failed','更新结果与指定版本不一致，请在本机核查','admin',?,?,'older')`)
    .run(JSON.stringify({version:'2026.10.4'}),now-200000,now-150000);
  beat('equal','2026.10.4',['2026.10.3'],true,{cliVersion:'2026.10.4',gatewayVersion:'2026.10.4',latestVersion:'2026.10.4',
    checkedAt:now,healthy:true,pending:false,split:false,
    lastRun:{before:'2026.10.3',after:'2026.10.4',createdAtMs:now-190000,finishedAtMs:now-8000}});
  beat('other','2026.10.4',['2027.1.2'],true,{cliVersion:'2026.10.4',gatewayVersion:'2026.10.4',latestVersion:'2027.1.2',
    checkedAt:now,healthy:true,pending:false,split:false});
  beat('readonly','2026.9.15',all,false);
  beat('unknown','',all);
  fleet.settings('mac-a',{name:'杭州编辑室'});
  fleet.settings('mac-b',{name:'杭州编辑室'});
  fleet.settings('equal',{name:'设计部 Mac mini'});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  const errors=[],writes=[],prompts=[];
  browser=await launchPhone(tmp);
  const p=await browser.newPage({viewport:{width:390,height:844},hasTouch:true,isMobile:true,serviceWorkers:'block'});
  p.setDefaultTimeout(8000);
  p.on('pageerror',e=>errors.push(e.message));
  let approve=false;
  p.on('dialog',dialog=>{
    prompts.push(dialog.message());
    return approve?dialog.accept():dialog.dismiss();
  });
  await p.route('**/*',route=>{
    const r=route.request();
    if(!r.url().startsWith(base+'/')){
      errors.push('Unexpected external request');
      return route.abort();
    }
    if(r.method()==='POST'&&r.url()===base+'/api/commands')writes.push(r.postDataJSON());
    return route.continue();
  });
  const wait=s=>p.waitForSelector(s,{state:'visible'});
  const login=async token=>{
    await p.fill('#login [name=token]',token);
    await p.tap('#login [type=submit]');
    await wait('#shell');
  };
  const go=hash=>p.evaluate(hash=>{location.hash=hash},hash);
  const close=async()=>{
    await p.keyboard.press('Escape');
    await p.waitForSelector('#editor',{state:'hidden'});
  };
  const kind='#editor select[name=kind]',target='#editor select[name=version]';
  const choose=id=>p.tap('#editor [name=nodes][value="'+id+'"]');
  const options=()=>p.locator(target+' option').evaluateAll(rows=>rows.map(o=>o.value));
  const check=async(values,reason)=>{
    await wait(target);
    assert.equal(await p.locator('#editor input[name=version]').count(),0);
    assert.deepEqual(await options(),['',...values]);
    assert.equal(await p.inputValue(target),'');
    assert.equal(await p.isDisabled(target),!values.length);
    if(!values.length)assert.ok(await p.isDisabled('#save'));
    if(reason)assert.match(await p.innerText('#arguments'),reason);
  };
  async function fit(){
    for(const width of [320,390,1360]){
      await p.setViewportSize({width,height:820});
      const overflow=await p.evaluate(()=>[document.documentElement,...document.querySelectorAll(
        '#editor,#fields,#arguments,#arguments *')].filter(el=>
          el.clientWidth&&el.scrollWidth>el.clientWidth+2).map(el=>el.id||el.className||el.tagName));
      assert.deepEqual(overflow,[],width+'px');
    }
  }
  // Commands page. Recheck the common choices after every target change.
  await p.goto(base+'/#commands');
  await login(admin);
  await p.tap('.opRow[data-id=recheck-user] [data-action=inspect]');
  await wait('#opProbe');
  assert.match(await p.innerText('.opUpgrade'),/已核验成功.*实际完成.*原回执.*更新结果与指定版本不一致/s);
  await p.tap('#opProbe');
  assert.equal(await p.inputValue(kind),'probe');
  assert.equal(writes.length,0);
  await close();
  await p.tap('#contextAction');
  await p.selectOption(kind,'upgrade');
  await check([],/先选择目标设备/);
  for(const [id,reason] of [['old',/未上报升级授权/],['empty',/WORKER_UPGRADES/],['readonly',/仅探测/],
    ['equal',/已是最新版本/],['unknown',/无法确认当前版本/]]){
    await choose(id);
    await check([],reason);
    await choose(id);
  }
  await choose('mac-a');
  await check(['2026.10.4','2026.10.3-10','2026.10.3-2']);
  await p.selectOption(target,'2026.10.4');
  await choose('mac-b');
  await check(['2026.10.3-10','2026.10.3-2']);
  assert.match(await p.innerText('.upInventory'),/杭州编辑室（mac-a）.*杭州编辑室（mac-b）/s);
  await wait('#arguments a[href="#management/versions"]');
  await choose('other');
  await check([],/没有共同/);
  await fit();
  await choose('other');
  await p.selectOption(target,'2026.10.3-2');
  beat('mac-b','2026.10.3-2',['2026.10.3-10']);
  await p.evaluate(()=>refresh(false));
  await p.tap('#save');
  await wait('#editError:not(:empty)');
  assert.equal(writes.length,0);
  assert.equal(prompts.length,0);
  await p.tap('#upRefresh');
  await check(['2026.10.3-10']);
  await p.tap('#arguments a[href="#management/versions"]');
  await wait('#managementPanel [data-upgrade-node="mac-a"]');
  await p.tap('[data-upgrade-node="empty"]');
  assert.match(await p.innerText('#editor'),/2026.10.4.*等待升级授权/s);
  await p.tap('#clawRecheck');
  assert.equal(await p.inputValue(kind),'probe');
  await close();
  await p.tap('[data-upgrade-node="equal"]');
  assert.match(await p.innerText('#editor'),/已是最新版本/);
  await close();
  await p.evaluate(()=>document.activeElement.blur());
  const row=p.locator('.mgRow:has([data-upgrade-node="equal"])');
  assert.deepEqual(await row.locator('dt').allTextContents(),['当前版本','最新版本','升级策略','升级状态']);
  assert.deepEqual(await row.locator('dd').allTextContents(),['2026.10.4','2026.10.4','官方稳定版托管','已是最新版本']);
  assert.ok(await row.locator('details small').first().isHidden());
  for(const width of [320,390,1360]){
    await p.setViewportSize({width,height:820});
    assert.ok(await row.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    if(process.argv.includes('--preview')&&width!==320){
      await row.screenshot({path:join(root,'upgrade-'+width+'.png')});
    }
  }
  await row.locator('summary').tap();
  assert.match(await row.locator('details').innerText(),/固定版本授权清单 · 2026\.10\.3/);
  await p.evaluate(()=>refresh(false));
  assert.ok(await row.locator('details small').first().isVisible());
  await row.locator('summary').tap();
  await p.locator('[data-claw-batch]').filter({hasText:'批量核验'}).first().tap();
  assert.equal(await p.inputValue(kind),'probe');
  await close();
  await p.tap('[data-claw-batch="upgrade"]');
  await wait('#mgBatchVersion');
  assert.equal(await p.inputValue('#mgBatchVersion'),'2027.1.2');
  await p.tap('#save');
  await wait(target);
  assert.equal(await p.inputValue(target),'2027.1.2');
  assert.equal(await p.innerText('#editor .targetList'),'other');
  await close();
  await p.tap('[data-probe-version="equal"]');
  assert.equal(await p.inputValue(kind),'probe');
  await close();
  await p.tap('[data-upgrade-node="mac-b"]');
  await check(['2026.10.3-10']);
  await p.tap('#arguments [data-action="close"]');
  await p.waitForSelector('#editor',{state:'hidden'});
  console.log('PASS legacy, empty, unmanaged, unknown, no upgrade, exact intersection, numeric ordering, refreshed inventory and mobile layout');

  // Device detail before a single request. Cancel the real confirmation.
  await go('nodes/mac-a');
  await p.tap('[data-action="command"][data-kind="upgrade"]');
  await check(['2026.10.4','2026.10.3-10','2026.10.3-2']);
  await p.selectOption(target,'2026.10.4');
  await p.tap('#save');
  assert.match(prompts.at(-1),/2026\.10\.4.*mac-a/s);
  assert.match(prompts.at(-1),/重启 Gateway.*短暂中断/);
  assert.equal(writes.length,0);
  await close();

  // Batch handoff uses the same editor and only queues the exact reviewed tag.
  await go('nodes');
  for(const id of ids.slice(0,2))await p.tap('[data-select-node="'+id+'"]');
  await p.tap('[data-action="batchCommand"]');
  await p.selectOption(kind,'upgrade');
  await check(['2026.10.3-10']);
  await fit();
  await p.selectOption(target,'2026.10.3-10');
  if(process.argv.includes('--screenshots')){
    for(const width of [390,1360]){
      await p.setViewportSize({width,height:900});
      await p.evaluate(()=>{document.activeElement?.blur();document.querySelector('#editor').scrollTop=0;});
      await p.screenshot({path:join(root,'upgrade-review-'+width+'.png'),animations:'disabled'});
    }
  }
  approve=true;
  const send=async()=>{
    const [r]=await Promise.all([p.waitForResponse(base+'/api/commands'),p.tap('#save')]);
    assert.ok(r.ok(),'HTTP '+r.status());
    await p.waitForSelector('#editor',{state:'hidden'});
    return r.json();
  };
  assert.equal((await send()).status,'queued');
  assert.equal(writes.length,1);
  assert.equal(writes[0].kind,'upgrade');
  assert.deepEqual([...writes[0].nodes].sort(),ids.slice(0,2));
  assert.deepEqual(writes[0].args,{version:'2026.10.3-10'});
  assert.equal(pool.sql("SELECT count(*) n FROM operations WHERE status='queued'").get().n,2);
  // More than one full page and two managed release groups must still
  // produce exactly two actions, never a button per version or per page.
  approve=false;
  const stable='2026.12.25',current='2026.12.17';
  const labels=['设计部资料室','研发中心','供应链支持','华东售后','财务中心','内容编辑室'];
  for(const [i,id] of large.entries()){
    const version=i%2?'2026.12.18':current;
    beat(id,version,[stable],true,{cliVersion:version,gatewayVersion:version,latestVersion:stable,
      checkedAt:now,healthy:true,pending:false,split:false});
    fleet.settings(id,{name:labels[i%labels.length]});
  }
  const upgradeButton='[data-claw-batch="upgrade"]',probeButton='[data-claw-batch="probe"]';
  const picks='#mgBatchRows input',filter='#mgBatchFind',version='#mgBatchVersion';
  await go('management/versions');
  await p.evaluate(()=>refresh(false));
  await wait(upgradeButton);
  assert.equal(await p.locator('[data-claw-batch]').count(),2);
  assert.match(await p.innerText(upgradeButton),/批量升级 · 53 台/);
  await p.tap(upgradeButton);
  assert.deepEqual(await p.locator(version+' option').allTextContents(),['2027.1.2 · 1 台',stable+' · 52 台']);
  await p.selectOption(version,stable);
  assert.equal(await p.locator(picks).count(),50);
  assert.equal(await p.isDisabled('#save'),true);
  await p.tap('#mgBatchAll');
  assert.equal(await p.locator(picks+':checked').count(),50);
  await p.tap('#mgBatchNext');
  assert.equal(await p.locator(picks+':disabled').count(),2);
  await p.tap('#mgBatchClear');
  const last=await p.locator(picks).first().getAttribute('value');
  await p.locator(picks).first().tap();
  await p.tap('#mgBatchPrev');
  await p.locator(picks).first().tap();
  assert.match(await p.innerText('#mgBatchStatus'),/已选 2 台/);
  await p.selectOption(version,'2027.1.2');
  assert.equal(await p.isDisabled('#save'),true);
  await p.selectOption(version,stable);
  await p.fill(filter,last.toUpperCase());
  assert.equal(await p.locator(picks).count(),1);
  await p.fill(filter,labels[0]);
  assert.equal(await p.locator(picks).count(),9);
  await p.fill(filter,'未匹配到的节点');
  assert.equal(await p.locator(picks).count(),0);
  assert.ok(await p.isDisabled('#mgBatchAll'));
  await p.fill(filter,'');
  const first=await p.locator(picks).first().getAttribute('value');
  const second=await p.locator(picks).nth(1).getAttribute('value');
  await p.locator(picks).first().tap();
  await p.locator(picks).nth(1).tap();
  assert.match(await p.innerText('#mgBatchRows'),/2026\.12\.1[78] → 2026\.12\.25/);
  await p.evaluate(()=>refresh(false));
  assert.equal(await p.locator(picks+':checked').count(),2);
  for(const width of [320,390,1360]){
    await p.setViewportSize({width,height:width<500?844:900});
    await p.evaluate(()=>{
      document.activeElement?.blur();document.querySelector('#editor').scrollTop=0;
      document.querySelector('#mgBatchRows').scrollTop=0;
    });
    const overflow=await p.evaluate(()=>[document.documentElement,...document.querySelectorAll(
      '#editor,#fields,.mgBatchPicker *')].filter(el=>el.clientWidth&&el.scrollWidth>el.clientWidth+2)
      .map(el=>el.id||el.className||el.tagName));
    assert.deepEqual(overflow,[],width+'px OpenClaw batch picker');
    if(width<500)assert.equal(await p.locator('#editor').evaluate(el=>el.offsetWidth),width);
    if(process.argv.includes('--screenshots')&&width>320){
      const out=join(root,releaseVersion.split('-').at(-1).replace('.',''));
      mkdirSync(out,{recursive:true,mode:0o700});
      await p.screenshot({path:join(out,'openclaw-batch'+(width<500?'-mobile':'')+'.png'),animations:'disabled'});
    }
  }
  await p.tap('#save');
  await wait(target);
  assert.equal(await p.inputValue(target),stable);
  assert.equal(await p.innerText('#editor .targetList'),first+'、'+second);
  for(let i=0;i<2;i++){
    await p.tap('#upRefresh');
    assert.equal(await p.inputValue(target),stable);
  }
  const promptsBefore=prompts.length;
  await p.tap('#save');
  await p.waitForFunction(()=>!document.querySelector('#editForm').hasAttribute('aria-busy'));
  assert.equal(prompts.length,promptsBefore+1,await p.innerText('#editError'));
  assert.match(prompts.at(-1),/2 台设备.*2026\.12\.25/);
  assert.equal(writes.length,1);
  await close();

  // Live permission changes invalidate the selected upgrade before handoff.
  await p.tap(upgradeButton);
  await p.selectOption(version,stable);
  await p.locator(picks+'[value="'+first+'"]').tap();
  beat(first,current,[]);
  await p.evaluate(()=>refresh(false));
  await p.tap('#save');
  await wait('#editError:not(:empty)');
  assert.match(await p.innerText('#editError'),/已变化/);
  assert.equal(writes.length,1);
  await close();

  // Probe across pages. Identity changes in the standard editor also stop
  // submission, even if the last scheduled UI refresh has not yet run.
  await p.tap(probeButton);
  await wait(picks);
  assert.equal(await p.locator(version).count(),0);
  await p.tap('#mgBatchNext');
  const probeId=await p.locator(picks).first().getAttribute('value');
  await p.locator(picks).first().tap();
  await p.tap('#save');
  await wait(kind);
  assert.equal(await p.inputValue(kind),'probe');
  assert.equal(await p.innerText('#editor .targetList'),probeId);
  fleet.settings(probeId,{name:'已更名'});
  await p.tap('#save');
  await wait('#editError:not(:empty)');
  assert.match(await p.innerText('#editError'),/已变化/);
  assert.equal(writes.length,1);
  await close();
  approve=true;
  console.log('PASS grouped OpenClaw upgrades, name and ID filters, page limits, selection reset, stale identity and version guards');
  await p.tap('#logout');
  await login(operator);
  await go('commands');
  await p.tap('#contextAction');
  await choose('other');
  await p.selectOption(kind,'upgrade');
  await check(['2027.1.2'],/联系设备管理员/);
  assert.equal(await p.locator('#arguments a[href="#management/versions"]').count(),0);
  await p.selectOption(target,'2027.1.2');
  assert.equal((await send()).status,'pending');
  assert.equal(writes.length,2);
  assert.deepEqual(errors,[]);
  console.log('PASS device confirmation, batch upgrade queue, administrator guide and operator approval');
}finally{
  await browser?.close();
  server.closeAllConnections();
  await new Promise(resolve=>server.close(resolve));
  rmSync(tmp,{recursive:true,force:true,maxRetries:3});
}
