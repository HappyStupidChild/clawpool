import assert from 'node:assert/strict';
import {join} from 'node:path';
import {appendFileSync,mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {launchPhone} from './phone-browser.mjs';
import {workerFixture} from './worker-fixture.mjs';
import {randomUUID} from 'node:crypto';
import {releaseVersion} from '../lib/protocol.mjs';
import {writeDispatchNotice,writeAccessRequest} from '../lib/dispatch-settings.mjs';
import {loadDelegation} from '../lib/worker-delegation.mjs';

const grantHome=mkdtempSync(join(import.meta.dirname,'../.local/tmp/pick-'));
const business=join(grantHome,'季度资料');
mkdirSync(business,{mode:0o700});
const startupRoot=join(grantHome,'只读起点');
mkdirSync(startupRoot,{mode:0o700});
const {panel,config,code,home,file,read,close}=await workerFixture({
  withPolicy:true,picker:()=>business,volumeSource:()=>[
    {label:'启动磁盘 · 当前用户',path:grantHome,home:true},
    {label:'启动磁盘 · 根目录',path:startupRoot,systemRoot:true,readOnly:true},
    {label:'项目资料盘',path:business,readOnly:true}
  ]
});
let browser;
try{
  browser=await launchPhone(home);
  const p=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  // Use synthetic inputs only. No access to this Mac's location or network inventory.
  await p.addInitScript(()=>{Object.defineProperty(navigator,'geolocation',{get(){throw Error('浏览器不应获取位置')}})});
  await p.route('**/api/status',async route=>{
    const response=await route.fetch(),data=await response.json();
    if(data.network)data.network.addresses=['192.168.50.27'];
    data.system.hostname='Mac mini';
    await route.fulfill({response,json:data});
  });
  const errors=[];
  p.on('pageerror',()=>errors.push('pageerror'));
  p.setDefaultTimeout(10000);
  const ready=async()=>{
    await p.waitForSelector('#workspace:not([aria-busy])');
    if(await p.isVisible('#error'))throw Error(await p.textContent('#error'));
    assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  };
  const tab=async name=>{
    const button=p.locator('#'+name+'Tab');
    await button.tap();
    assert.equal(await button.getAttribute('aria-selected'),'true');
    assert.equal(await p.locator('[role=tab][aria-selected=true]').count(),1);
    assert.equal(await p.locator('[role=tabpanel]:visible').count(),1);
    assert.ok(await p.isVisible('#'+name+'Panel'));
    assert.equal(p.url(),panel.origin+'/');
  };
  await p.goto(panel.url);
  await ready();
  assert.equal(p.url(),panel.origin+'/');
  assert.ok(await p.isHidden('#panelTabs'));
  assert.ok(await p.isChecked('#agents input[value=main]'));
  const suggested=await p.inputValue('#slots');
  const invitation={format:'clawpool-worker-v2',id:config.id,url:config.url,internal:false};
  const raw=JSON.stringify(invitation);
  for (const invalid of [JSON.stringify({...invitation,slots:4}),raw.replace('{','{"id":"other",')]){
    await p.fill('#json',invalid);
    await p.tap('#applyJson');
    await p.waitForSelector('#error');
    assert.match(await p.textContent('#error'),/额外字段或重复字段/);
    assert.equal(await p.inputValue('#nodeId'),'');
  }
  await p.fill('#agentSearch','质量');
  assert.equal(await p.locator('#agents input').count(),1);
  assert.match(await p.textContent('#agents'),/质量检查qc/);
  await p.fill('#agentSearch','example/quality');
  assert.equal(await p.locator('#agents input').count(),1);
  await p.tap('#followAgents');
  await p.fill('#slotCeiling','9');
  await p.fill('#json',JSON.stringify({...config,agents:['main','qc'],slots:8}));
  await p.tap('#applyJson');
  await ready();
  assert.equal(await p.inputValue('#nodeId'),config.id);
  assert.equal(await p.isChecked('#followAgents'),false);
  assert.equal(await p.inputValue('#slotCeiling'),'');
  assert.equal(await p.isChecked('#agents input[value=qc]'),true);
  assert.equal(await p.inputValue('#slots'),'8');
  assert.equal(await p.isVisible('#registrationHint'),false);
  await p.setInputFiles('#configFile',{name:'registration.json',mimeType:'application/json',buffer:Buffer.from(raw+'\n')});
  await p.waitForSelector('#registrationHint');
  await ready();
  assert.match(await p.textContent('#registrationHint'),/仅用于登记/);
  assert.equal(await p.inputValue('#slots'),suggested);
  assert.equal(await p.inputValue('#tags'),'');
  assert.equal(await p.isChecked('#agents input[value=main]'),true);
  assert.equal(await p.isChecked('#agents input[value=qc]'),false);
  await p.tap('#agents input[value=qc]');
  await p.fill('#slots','5');
  await p.fill('#json',raw);
  await p.tap('#applyJson');
  await ready();
  assert.equal(await p.isChecked('#agents input[value=qc]'),true);
  assert.equal(await p.inputValue('#slots'),'5');
  assert.equal(await p.isChecked('#followAgents'),false);
  await p.tap('#agents input[value=qc]');
  await p.fill('#slots','2');
  await p.fill('#tags','office');
  const checked=p.waitForRequest(request=>request.url()===panel.origin+'/api/check');
  await p.tap('#check');
  await ready();
  const request=(await checked).postDataJSON();
  assert.deepEqual(request.config,invitation);
  assert.deepEqual(request.scope,{agents:['main'],tags:['office'],slots:2});
  assert.match(await p.textContent('#summary'),/前台|登录项/);
  assert.match(await p.textContent('#summary'),/调度端勾选智能体并开启接单/);
  assert.equal(await p.inputValue('#initialAddressHours'),'1');
  assert.match(await p.innerText('#initialAddressHelp'),/Apple 地图/);
  await p.fill('#code',code);
  await p.tap('#enroll');
  await p.waitForSelector('#save');
  await ready();
  assert.equal(await p.isVisible('#registrationHint'),false);
  assert.equal(await p.inputValue('#code'),'');
  assert.equal(await p.isChecked('#agents input[value=qc]'),false);
  await p.focus('#configTab');
  await p.keyboard.press('ArrowLeft');
  assert.ok(await p.isVisible('#upgradeCard'));
  assert.ok(await p.locator('#accessTab').evaluate(el=>el===document.activeElement));
  assert.ok(await p.isHidden('#upgradeEdit'));
  assert.ok(await p.isHidden('#delegationEdit'));
  await p.keyboard.press('Home');
  assert.ok(await p.isVisible('#configPanel'));
  await tab('files');
  const token=read().WORKER_TOKEN;
  assert.match(await p.textContent('#locationInfo'),/设备 IP/);
  assert.equal(await p.inputValue('#addressHours'),'1');
  await p.selectOption('#addressHours','6');
  p.once('dialog',d=>d.dismiss());
  await p.tap('#saveAddress');
  assert.equal(await p.inputValue('#addressHours'),'6');
  assert.match(await p.textContent('#locationInfo'),/每 1 小时/);
  p.once('dialog',d=>d.accept());
  await p.tap('#saveAddress');
  await ready();
  await p.tap('#refresh');
  await ready();
  assert.ok(await p.isVisible('#filesPanel'));
  assert.equal(await p.inputValue('#addressHours'),'6');
  assert.match(await p.textContent('#locationInfo'),/每 6 小时/);
  await p.tap('#clearFix');
  await ready();
  assert.match(await p.textContent('#locationBadge'),/已关闭/);
  await p.tap('#refresh');
  await ready();
  assert.match(await p.textContent('#locationBadge'),/已关闭/);
  await p.tap('#shareFix');
  await ready();
  assert.match(await p.textContent('#locationBadge'),/自动定位开启/);
  assert.equal(await p.inputValue('#addressHours'),'0');
  await tab('config');
  writeDispatchNotice(join(home,'ops'),config.id,{slots:6,agents:['qc']});
  await p.tap('#refresh');
  await ready();
  assert.match(await p.textContent('#noticeScope'),/质量检查（qc）/);
  assert.match(await p.textContent('#noticeScope'),/2 → 6/);
  await p.tap('#applyDispatch');
  assert.equal(await p.isChecked('#agents input[value=qc]'),true);
  assert.equal(await p.isChecked('#agents input[value=main]'),true);
  assert.equal(await p.isChecked('#followAgents'),false);
  assert.equal(await p.inputValue('#slotCeiling'),'6');
  assert.equal(await p.inputValue('#slots'),'2');
  assert.equal(read().AGENTS,'main');
  await p.tap('#reset');
  assert.equal(await p.inputValue('#slotCeiling'),'');
  await p.tap('#applyDispatch');
  await p.fill('#slots','4');
  await p.fill('#tags','office，review');
  await p.tap('#save');
  await ready();
  const saved=read();
  assert.ok(token&&token===saved.WORKER_TOKEN);
  assert.equal(saved.AGENTS,'main,qc');
  assert.equal(saved.TAGS,'office,review');
  assert.equal(saved.SLOTS,'4');
  assert.equal(saved.WORKER_SLOT_CEILING,'6');
  assert.equal(saved.WORKER_FOLLOW_AGENTS,'0');
  assert.equal(await p.isVisible('#dispatchNotice'),false);
  await p.tap('#followAgents');
  await p.tap('#save');
  await ready();
  assert.equal(read().AGENTS,'main,qc');
  assert.equal(read().WORKER_FOLLOW_AGENTS,'1');
  await p.reload();
  await ready();
  assert.equal(await p.inputValue('#slots'),'4');
  assert.equal(await p.inputValue('#slotCeiling'),'6');
  assert.equal(await p.isChecked('#followAgents'),true);
  assert.match(await p.textContent('#agentTitle'),/回退/);
  assert.ok(await p.isChecked('#agents input[value=qc]'));
  assert.ok(await p.isVisible('#probe'));
  await p.tap('#probe');
  await ready();
  assert.match(await p.textContent('#probeResult'),/握手通过/);
  if(await p.isVisible('#install')){
    await p.tap('#install');
    await p.tap('#serviceCancel');
  }
  appendFileSync(file,'WORKER_MANAGED=1\nWORKER_UPGRADES=2026.12.16\n');
  await p.tap('#refresh');await ready();
  await p.fill('#tags','local-change');
  await tab('access');
  assert.match(await p.innerText('#upgradeList'),/2026\.12\.16/);
  await p.tap('#upgradeEdit');
  await p.waitForSelector('#error');
  assert.ok(await p.isHidden('#upgradeDialog'));
  assert.ok(await p.isVisible('#configPanel'));
  assert.equal(await p.inputValue('#tags'),'local-change');
  await p.tap('#reset');
  await tab('access');
  await p.tap('#upgradeEdit');
  assert.equal(await p.inputValue('#upgradeVersions'),'2026.12.16');
  await p.fill('#upgradeVersions','latest');
  assert.ok(await p.isDisabled('#upgradeApply'));
  await p.fill('#upgradeVersions','2026.12.17，2026.12.17-1');
  await p.fill('#upgradeConfirm','other');
  await p.tap('#upgradeApply');
  await p.waitForSelector('#upgradeError');
  assert.equal(read().WORKER_UPGRADES,'2026.12.16');
  await p.fill('#upgradeConfirm',config.id);
  assert.ok(await p.evaluate(()=>{const d=document.getElementById('upgradeDialog');return d.scrollWidth<=d.clientWidth+1;}));
  await p.tap('#upgradeApply');await ready();
  assert.equal(read().WORKER_UPGRADES,'2026.12.17,2026.12.17-1');
  assert.equal(read().WORKER_MANAGED,'1');
  assert.ok(read().WORKER_TOKEN===token);
  assert.match(await p.innerText('#notice'),/下一次心跳自动同步/);
  assert.match(await p.innerText('#upgradeList'),/2026\.12\.17-1/);
  await p.tap('#upgradeEdit');await p.fill('#upgradeVersions','');
  assert.match(await p.innerText('#upgradeApply'),/撤销/);
  await p.tap('#upgradeCancel');
  assert.equal(read().WORKER_UPGRADES,'2026.12.17,2026.12.17-1');
  // Real local permission storage and panel. No actual Mac or fleet changes.
  const delegated=()=>loadDelegation(join(home,'ops'),config.id);
  await p.setViewportSize({width:320,height:710});
  const rcScope=k=>'#localRemoteOptions input[value='+k+']';
  assert.equal(await p.locator('#localRemoteOptions input:checked').count(),0);
  for(const enabled of [true,false]){
    for(const k of enabled?['mac','claw','agents']:['mac','claw'])await p.tap(rcScope(k));
    await p.fill('#localRemoteConfirm',config.id);
    await p.tap('#localRemoteSave');await ready();
    assert.equal(await p.isChecked(rcScope('agents')),enabled);
    if(enabled&&process.argv.includes('--preview')){
      await p.setViewportSize({width:1040,height:1024});
      await p.locator('#localRemoteCard').screenshot({path:join(import.meta.dirname,'../docs/images/main/remote-permissions.png')});
      await p.setViewportSize({width:320,height:710});
    }
  }
  // The market can be delegated by itself. Never require wider inventory access.
  for(const enabled of [true,false]){
    assert(await p.isEnabled(rcScope('market')));
    await p.tap(rcScope('market'));
    await p.fill('#localRemoteConfirm',config.id);
    await p.tap('#localRemoteSave');await ready();
    assert.equal(await p.isChecked(rcScope('market')),enabled);
    assert.equal(await p.locator('#localRemoteOptions input:checked').count(),Number(enabled));
  }
  await tab('files');
  assert.ok(await p.isHidden('#addDiskGrant'));
  assert.equal(await p.inputValue('#volumeMode'),'off');
  assert.match(await p.innerText('#volumeList'),/启动磁盘/);
  assert.ok(!(await p.innerText('#volumeList')).includes(grantHome));
  await p.selectOption('#volumeMode','read');
  await tab('access');
  const alert=p.waitForEvent('dialog');
  p.once('dialog',d=>d.dismiss());
  await p.tap('#refresh');
  assert.match((await alert).message(),/设备文件共享/);
  await tab('files');
  assert.equal(await p.inputValue('#volumeMode'),'read');
  await p.fill('#fileShareConfirm',config.id);
  await p.tap('#fileShareApply');await ready();
  assert.equal(await p.inputValue('#volumeMode'),'read');
  assert.equal(await p.inputValue('#fileShareMode'),'off');
  await p.selectOption('#volumeMode','write');
  await p.fill('#fileShareConfirm',config.id);
  await p.tap('#fileShareApply');await ready();
  assert.equal(await p.inputValue('#volumeMode'),'write');
  assert.deepEqual(await p.locator('#volumeList .badge').allTextContents(),['允许读取和新增','允许读取','允许读取']);
  await p.tap('#shareExtras summary');
  await p.tap('#addDiskGrant');await ready();
  await p.fill('#diskGrants input','部门季报');
  await p.selectOption('#workspaceShareMode','write');
  await p.tap('#workspaceShares input[value=main]');
  await p.selectOption('#fileShareMode','read');
  await p.fill('#fileShareConfirm',config.id);
  await p.tap('#fileShareApply');await ready();
  assert.equal(await p.inputValue('#fileShareMode'),'read');
  assert.equal(await p.inputValue('#workspaceShareMode'),'write');
  assert(await p.isChecked('#workspaceShares input[value=main]'));
  if(process.argv.includes('--preview'))await p.locator('#fileShareCard').screenshot({path:join(import.meta.dirname,'../docs/images/main/workspace-share.png')});
  assert.equal(await p.inputValue('#diskGrants input'),'部门季报');
  await p.tap('#diskGrants button');
  await p.selectOption('#workspaceShareMode','off');
  await p.selectOption('#fileShareMode','off');
  await p.fill('#fileShareConfirm',config.id);
  await p.tap('#fileShareApply');await ready();
  assert.equal(await p.inputValue('#fileShareMode'),'off');
  await p.tap('#shareExtras summary');
  await tab('access');
  await p.tap('#policyEdit');
  assert.ok(await p.isVisible('#policyDialog'));
  await p.tap('#policyCancel');
  await p.tap('#stableAccess');
  assert.equal(await p.locator('#delegationOptions input:checked').count(),1);
  assert.equal(await p.isChecked('#delegation-upgrades'),true);
  await p.fill('#delegationConfirm',config.id);
  await p.tap('#delegationApply');await ready();
  assert.equal(await p.isVisible('#upgradeSummary'),true);
  assert.ok(await p.isHidden('#upgradeHint'));
  assert.ok(await p.isHidden('#upgradeState'));
  assert.equal(await p.innerText('#clawLatest'),'2026.12.14');
  assert.equal(await p.innerText('#clawStatus'),'已是最新版本');
  assert.ok(await p.isHidden('#upgradeEdit'));
  assert.ok(await p.locator('#upgradeCard').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  if(process.argv.includes('--preview'))
    await p.locator('#upgradeCard').screenshot({path:join(import.meta.dirname,'../.local/tmp/panel-advanced.png')});
  await p.tap('#upgradeAdvanced summary');
  assert.ok(await p.isVisible('#upgradeEdit'));
  assert.match(await p.innerText('#upgradeList'),/2026\.12\.17-1/);
  await p.tap('#delegationEdit');
  await p.tap('#delegationClear');
  await p.fill('#delegationConfirm',config.id);
  await p.tap('#delegationApply');await ready();
  await p.tap('#delegationEdit');
  assert.equal(await p.locator('#delegationOptions input:checked').count(),0);
  assert.ok(await p.isDisabled('#delegationApply'));
  for(const k of ['create','agents','slots'])await p.tap('#delegation-'+k);
  assert.ok(await p.evaluate(()=>{const d=document.getElementById('delegationDialog');return d.scrollWidth<=d.clientWidth+1;}));
  await p.fill('#delegationConfirm','other');
  await p.tap('#delegationApply');
  await p.waitForSelector('#delegationError');
  assert.ok(!Object.values(delegated()).some(Boolean));
  await p.fill('#delegationConfirm',config.id);
  await p.tap('#delegationApply');await ready();
  assert.deepEqual(delegated(),{create:true,agents:true,slots:true,models:false,skills:false,upgrades:false});
  await p.tap('#delegationEdit');
  assert.equal(await p.locator('#delegationOptions input:checked').count(),3);
  await p.tap('#delegationClear');
  await p.fill('#delegationConfirm',config.id);
  assert.match(await p.innerText('#delegationApply'),/撤销全部托管/);
  await p.tap('#delegationApply');await ready();
  assert.ok(!Object.values(delegated()).some(Boolean));
  assert.ok(read().WORKER_TOKEN===token);
  assert.equal(read().WORKER_UPGRADES,'2026.12.17,2026.12.17-1');
  await p.reload();await ready();
  assert.equal(await p.inputValue('#volumeMode'),'write');
  const html=await p.content();
  assert.ok(!html.includes(token)&&!html.includes(code)&&!html.includes('private-path'));
  for(const width of [320,390,570,768,851,1040,1220,1512]){
    await p.setViewportSize({width,height:920});
    for(const [name,shot] of [['files','worker-files'],['access','worker-access'],['config','worker-panel']]){
      await tab(name);await ready();
      const issues=await p.locator('#workspace .card:visible,#panelTabs,#profileRow').evaluateAll(items=>
        items.filter(el=>el.scrollWidth>el.clientWidth+1).map(el=>el.id||el.className));
      assert.deepEqual(issues,[],name+' '+width);
      if(width>=851){
        const heights=await p.locator('#'+name+'Panel > :visible').evaluateAll(cols=>cols.map(c=>c.offsetHeight));
        assert.equal(heights.length,2);
        assert.ok(Math.min(...heights)>Math.max(...heights)*0.55,name+' '+width+' '+heights);
      }
      if(process.argv.includes('--preview')&&(width===390||width===1220)){
        await p.evaluate(()=>window.scrollTo(0,0));
        await p.screenshot({fullPage:true,path:join(import.meta.dirname,'../.local/tmp',shot+(width===390?'-mobile':'')+'.png')});
      }
    }
  }
  await p.setViewportSize({width:320,height:710});
  assert.ok(await p.isHidden('#accessRequest'));
  writeAccessRequest(join(home,'ops'),config.id,config.url,token,
    {operation:randomUUID(),version:releaseVersion,expiresAt:Date.now()+3600000});
  await p.tap('#refresh');await ready();
  assert.ok(await p.isVisible('#accessRequest'));
  assert.ok(!Object.values(delegated()).some(Boolean));
  await p.tap('#requestReview');
  assert.equal(await p.locator('#requestDelegation li').count(),6);
  assert.equal(await p.locator('#requestRemote li').count(),13);
  assert.match(await p.textContent('#requestExclusions'),/密钥管理/);
  assert.ok(!await p.isChecked('#requestHourly'));
  assert.ok(await p.locator('#requestDialog').evaluate(el=>el.scrollTop<4&&el.scrollWidth<=el.clientWidth+1));
  if(process.argv.includes('--access-screenshots')){
    const gallery=join(import.meta.dirname,'../.local/tmp',releaseVersion.replace(/^.*-rc\./,'rc'));
    mkdirSync(gallery,{recursive:true,mode:0o700});
    for(const width of [390,1320]){
      await p.setViewportSize({width,height:850});
      const dialog=p.locator('#requestDialog');
      const height=await dialog.evaluate(el=>Math.ceil((el.scrollHeight+70)/0.92));
      await p.setViewportSize({width,height});
      assert.ok(await dialog.evaluate(el=>el.scrollTop<4&&el.scrollHeight<=el.clientHeight+1&&el.scrollWidth<=el.clientWidth+1));
      await p.evaluate(()=>window.getSelection()?.removeAllRanges());
      await p.waitForTimeout(360); // Allow mobile tap feedback to fade.
      await p.screenshot({path:join(gallery,'access-review'+(width===390?'-mobile':'')+'.png')});
    }
    await p.setViewportSize({width:320,height:710});
  }
  await p.tap('#requestCancel');
  assert.ok(!Object.values(delegated()).some(Boolean));
  await p.tap('#requestReview');
  await p.fill('#requestConfirm','other');
  await p.tap('#requestApply');
  await p.waitForSelector('#requestError');
  assert.ok(!Object.values(delegated()).some(Boolean));
  await p.fill('#requestConfirm',config.id);
  await p.tap('#requestApply');await ready();
  assert.ok(await p.isHidden('#accessRequest'));
  assert.ok(Object.values(delegated()).every(Boolean));
  assert.equal(await p.inputValue('#addressHours'),'0');
  assert.ok(read().WORKER_TOKEN===token);
  await p.tap('#close');
  await p.waitForSelector('#workspace',{state:'hidden'});
  assert.equal(errors.length,0);
  console.log('Worker 控制台接入、复查、编辑、升级授权、握手与关闭通过。');
}finally{
  await browser?.close();
  await close();rmSync(grantHome,{recursive:true,force:true});
}
