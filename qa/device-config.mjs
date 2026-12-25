// Real in-memory controller. Each Worker identity and credential is an isolated test fixture.
import assert from 'node:assert/strict';
import {createHash,generateKeyPairSync,randomBytes,privateDecrypt,createDecipheriv} from 'node:crypto';
import {once} from 'node:events';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';
import {releaseVersion} from '../lib/protocol.mjs';
import {inspectClaw} from '../lib/claw-config.mjs';
import {launchPhone,controllerOffline} from './phone-browser.mjs';

const root=join(import.meta.dirname,'../.local/tmp');
mkdirSync(root,{recursive:true,mode:0o700});
const tmp=mkdtempSync(join(root,'qa-device-config-'));
process.env.TMPDIR=tmp;
const now=Date.now(),key=()=>randomBytes(32).toString('base64url'),hash=x=>createHash('sha256').update(x).digest('hex');
const admin=key(),old=key(),replacement=key(),ids=['one','two','three','legacy','readonly','profile'];
const pairs=new Map(['one','two'].map(id=>[id,generateKeyPairSync('rsa',{modulusLength:3072})]));
const workers=Object.fromEntries(ids.map(id=>[id,key()]));
const url='https://inference.example.invalid/v1',next='https://approved.example.invalid/v1';
const {server,pool,fleet}=createPoolServer({admin,workers,file:':memory:',clock:()=>now,accountingEnv:{},recoveryEnv:{}});
const operator=pool.access.issue({id:'shift',role:'operator'},master).token;
function report(id,generation){
  if(id==='legacy')return;
  const claw=inspectClaw({
    models:{mode:'merge',providers:{
      local:{api:'openai-completions',apiKey:old,baseUrl:url,models:[
        {id:'example-v1',contextWindow:8192,contextTokens:4096,maxTokens:1024,input:['text','image'],reasoning:true}]},
      hidden:{api:'openai-completions',baseUrl:url+'?access_token='+old,headers:{Authorization:old},models:[]}
    }},
    auth:id==='profile'?{profiles:{abc:{provider:'local',mode:'api_key'}}}:undefined,
    agents:{defaults:{model:{primary:'local/example-v1'},maxConcurrent:2,timeoutSeconds:60}},
    channels:{telegram:{enabled:true,token:old}},plugins:{entries:{files:{enabled:false}}},
    gateway:{bind:'loopback',port:18789,auth:{mode:'token',token:old}},tools:{profile:'coding'}
  });
  return {protocol:1,checkedAt:now,revision:hash(id+'-'+generation),writable:id!=='readonly',reason:'',
    permissions:{runtime:true,mac:true,providers:[{id:'local',urls:[url,next],keys:true},{id:'clawpool-new',urls:[next],keys:true}]},
    models:['local/example-v1','local/example-v2','clawpool-new/demo'],
    publicKey:(pairs.get(id)||pairs.get('one')).publicKey.export({format:'der',type:'spki'}).toString('base64'),
    claw,mac:{canKeepAwake:true,macOS:'15.4',arch:'arm64',sleepMinutes:0,awakeUntil:null,automaticChecks:false,firewall:true}};
}
function beat(id,generation=1){
  const configuration=report(id,generation);
  return fleet.heartbeat({id,instance:'isolated-worker',mock:false,cpu:10,memory:15,slots:2,tags:[],agents:['main'],
    delivery:{pending:0,expired:0,oldestAt:null,fault:false,blocked:false},workerVersion:releaseVersion,running:[],
    machine:{fingerprint:hash(id),hostname:'Mac',checkedAt:now,configuration,ready:true,gateway:true,managed:id!=='readonly',
      slotCeiling:6,followAgents:false,activation:{agents:['main'],limit:2,follow:false,cli:id==='one'?'local/example-v2':'local/example-v1'},
      startup:{worker:'ready',gateway:'ready'},fixedUpgradeVersions:['2026.10.3'],
      version:'2026.10.3',agents:[{id:'main',isDefault:true,model:'local/example-v1'}],skills:[]}});
}
let browser;
try{
  for(const id of ids)beat(id);
  for(const id of ['one','two'])fleet.settings(id,{name:'总部样机'});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  browser=await launchPhone(tmp);
  const p=await browser.newPage({viewport:{width:390,height:915},hasTouch:true,isMobile:true,serviceWorkers:'block'});
  p.setDefaultTimeout(8500);
  const errors=[],writes=[];
  p.on('pageerror',e=>errors.push(e.message));
  await p.route('**/*',route=>{
    const r=route.request();
    if(!r.url().startsWith(base+'/')||[old,replacement].some(v=>r.url().includes(v)||r.postData()?.includes(v))){
      errors.push('Unexpected URL or plaintext');return route.abort();
    }
    if(r.url().endsWith('/device-config/apply'))writes.push(r.postDataJSON());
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
  const fit=async()=>{
    for(const width of [1360,768,390,320]){
      await p.setViewportSize({width,height:915});
      const bad=await p.evaluate(()=>[document.documentElement,...document.querySelectorAll(
        '#dcView,#dcView *,#editor,#fields,#fields *')].filter(el=>
          el.clientWidth&&el.scrollWidth>el.clientWidth+3&&!el.matches('input,select')).map(el=>el.id||el.className||el.tagName));
      assert.deepEqual(bad,[],width+'px');
    }
  };
  async function capture(name,width){
    if(!process.argv.includes('--screenshots'))return;
    const before=p.viewportSize();
    await p.setViewportSize({width,height:950});
    await p.waitForSelector('#toast',{state:'hidden'});
    await p.evaluate(name=>{
      document.activeElement.blur();
      if(name.startsWith('configuration-check'))document.querySelector('#dcView .dcSwitch').scrollIntoView({block:'start'});
      else window.scrollTo(0,0);
    },name);
    await p.screenshot({path:join(import.meta.dirname,'../docs/images/'+name+'.png')});
    await p.setViewportSize(before);
  }
  const open=async id=>{
    await go('management/configuration/'+id);
    await wait('#dcNode');
    await p.waitForFunction(id=>document.querySelector('#dcNode')?.value===id,id);
    await wait(id==='legacy'?'#dcBody .empty':'[data-dc-provider="local"]');
  };
  await p.goto(base+'/#nodes/one');
  await login(admin);
  await p.tap('[href="#management/configuration/one"]');
  await wait('[data-dc-provider="local"]');
  assert.ok((await p.innerText('#dcView')).includes(url));
  await capture('device-config',1360);
  assert(!(await p.content()).includes(old));
  assert.match(await p.innerText('[data-dc-provider=hidden]'),/地址已隐藏/);
  await fit();
  // A response from a previous connection must not replace a fresh read,
  // re-enable an editor or turn a current issue into a stale success.
  async function reconnectDuringRead(endpoint,reload,complete,change){
    const url=base+'/api/device-config/'+endpoint, arrived=Promise.withResolvers(),release=Promise.withResolvers(),done=Promise.withResolvers();
    let reads=0;
    async function bounded(promise){
      let timer;
      try{return await Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Timed out reading '+endpoint)),8500);})]);}
      finally{clearTimeout(timer);}
    }
    const hold=async r=>{
      if(++reads!==1)return r.fallback();
      const res=await r.fetch(),body=await res.json();
      if(endpoint==='read')body.items[0].configuration.writable=false;
      else body.items[0].issues=['STALE_RESULT'];
      arrived.resolve();await release.promise;
      try{await r.fulfill({response:res,json:body});}finally{done.resolve();}
    };
    await p.route(url,hold);
    try{
      await p.tap(reload);
      await bounded(arrived.promise);
      if(!change)await controllerOffline(p,true);
      const renewed=p.waitForResponse(r=>r.url()===url&&r.ok());
      if(change)await change();else await controllerOffline(p,false);
      await renewed;
      await wait(complete);
      assert.ok(reads>=2);
    }finally{
      release.resolve();await p.unroute(url,hold);if(reads)await bounded(done.promise);
    }
    await p.waitForFunction(()=>!syncing);
    await p.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
    assert.ok(!(await p.innerText('#managementPanel')).includes('STALE_RESULT'));
    assert.equal(writes.length,0);
  }
  await reconnectDuringRead('read','#dcReload','[data-dc-id=local][data-dc-mode=one]:enabled');
  assert.ok(await p.isEnabled('[data-dc-id=local][data-dc-mode=one]'));
  const modelPanel='[data-dc-provider=local] details.dcModels';
  await p.locator(modelPanel).evaluate(el=>{el.open=true;el.querySelector('summary').focus();});
  await Promise.all([
    p.waitForResponse(r=>r.url()===base+'/api/device-config/read'),
    p.evaluate(()=>document.querySelector('#dcReload').click())
  ]);
  await wait('#dcReload:enabled');
  assert.ok(await p.locator(modelPanel).evaluate(el=>el.open&&el.contains(document.activeElement)));
  await p.tap('[data-dc-tab=verify]');
  await wait('[data-verify-row=model]');
  assert.match(await p.innerText('[data-verify-row=model]'),/运行有差异/);
  assert.match(await p.innerText('[data-verify-row=slots]'),/核验一致/);
  await fit();
  await p.tap('[data-field=model][data-verify-action=accept]');
  await wait('#editor[open]');
  await p.tap('#save');
  await p.waitForSelector('#editor',{state:'hidden'});
  await p.waitForSelector('[data-field=model][data-verify-action=accept]',{state:'detached'});
  assert.match(await p.innerText('[data-verify-row=model]'),/运行有差异/);
  await capture('configuration-check',1360);
  await capture('configuration-check-mobile',390);
  await go('management/verification');
  await wait('.dcFleetRow');
  assert.equal(await p.locator('.dcFleetRow').count(),ids.length);
  assert(!(await p.innerText('#dcOverview')).includes(url));
  await capture('fleet-verification',1360);
  await fit();
  await p.fill('#dcSearch','one');
  assert.equal(await p.locator('.dcFleetRow').count(),1);
  await reconnectDuringRead('overview','#dcSync','.dcFleetRow');
  assert.equal(await p.inputValue('#dcSearch'),'one');
  assert.equal(await p.locator('.dcFleetRow').count(),1);
  assert.equal(await p.locator('.dcFleetRow a').count(),1);
  const pause=async paused=>{
    fleet.agentSettings('one','main',{paused,limit:null,roles:[]},'admin');
    await p.evaluate(()=>refresh(false));
  };
  await reconnectDuringRead('overview','#dcSync','.dcFleetRow:has-text("当前策略下没有接单智能体")',()=>pause(true));
  assert.ok(!(await p.innerText('#dcScan')).includes('共 0 台'));
  await pause(false);await wait('#dcSync:enabled');
  assert.ok(!(await p.innerText('#dcRows')).includes('当前策略下没有接单智能体'));
  await p.tap('.dcFleetRow a:last-child');
  await wait('[data-verify-row=model]');
  await p.tap('[data-dc-tab=provider]');
  await open('readonly');
  assert.equal(await p.locator('[data-dc-edit]').count(),0);
  await open('legacy');
  assert.match(await p.innerText('#dcBody'),/更新 Worker/);
  await open('profile');
  await p.tap('[data-dc-id="local"][data-dc-mode="one"]');
  await wait('#dcForm');
  assert(await p.isDisabled('[name=baseUrl]'));
  assert.match(await p.innerText('#dcForm'),/认证档案/);
  await close();
  await open('one');
  await p.tap('[data-dc-id="clawpool-new"][data-dc-mode="one"]');
  await p.selectOption('[name=baseUrl]',next);
  await p.selectOption('[name=api]','openai-responses');
  await p.selectOption('[name=modelId]','demo');
  await p.tap('#save');
  await wait('#dcKey');
  assert.equal(await p.inputValue('#dcKey'),'');
  assert.match(await p.innerText('#dcConfirm'),/新增/);
  await close();
  assert.equal(writes.length,0);
  await p.tap('[data-dc-id=local][data-dc-mode=many]');
  await wait('#dcChoices input[value=two]');
  assert(await p.isDisabled('#dcChoices input[value=legacy]'));
  assert(await p.isDisabled('#dcChoices input[value=readonly]'));
  await p.tap('#dcChoices input[value=two]');
  await fit();
  await p.tap('#save');
  await wait('#dcForm');
  await p.selectOption('[name=modelId]','example-v1');
  await p.fill('[name=maxTokens]','10000');
  await p.tap('#save');
  await wait('#editError:has-text("上下文窗口")');
  await p.fill('[name=maxTokens]','3000');
  await p.selectOption('[name=baseUrl]',next);
  assert.equal(await p.inputValue('[name=keyAction]'),'rotate');
  await fit();
  await p.tap('#save');
  await wait('#dcKey');
  assert.equal(await p.locator('.dcPreview').count(),2);
  for(const row of await p.locator('.dcPreview').all())assert((await row.innerText()).includes(next));
  await fit();
  await p.fill('#dcKey',replacement);
  await p.tap('#save');
  await wait('.opRow[data-status=queued]');
  assert.equal(writes.length,1);
  const [{targets,change}]=writes;
  assert.deepEqual(targets.map(t=>t.node),['one','two']);
  assert.equal(change.keyAction,'rotate');
  assert.deepEqual(change.model,{id:'example-v1',maxTokens:3000});
  assert.equal(change.baseUrl,next);
  assert.notEqual(targets[0].seal.iv,targets[1].seal.iv);
  for(const {node,revision,seal} of targets){
    const aad=Buffer.from(JSON.stringify(['clawpool-key-v1',node,revision,change.id,change.baseUrl,change.api||'']));
    const aes=privateDecrypt({key:pairs.get(node).privateKey,oaepHash:'sha256',oaepLabel:aad},Buffer.from(seal.wrapped,'base64'));
    const d=createDecipheriv('aes-256-gcm',aes,Buffer.from(seal.iv,'base64'));
    const data=Buffer.from(seal.data,'base64');
    d.setAAD(aad);d.setAuthTag(data.subarray(-16));
    assert.equal(Buffer.concat([d.update(data.subarray(0,-16)),d.final()]).toString(),replacement);
  }
  assert(!(await p.evaluate(()=>JSON.stringify([sessionStorage,localStorage]))).includes(replacement));
  assert.match(await p.innerText('.opRow:first-of-type'),/更新设备配置/);
  await open('three');
  await p.tap('[data-dc-tab=runtime]');
  await fit();
  await p.tap('[data-dc-edit=runtime][data-dc-mode=one]');
  await p.fill('[name=maxConcurrent]','4');
  await p.selectOption('[name=fallbackMode]','set');
  await p.selectOption('[name=backupModel]','local/example-v2');
  await p.tap('#save');
  await wait('#dcConfirm');
  await fit();
  await close();
  await p.tap('[data-dc-tab=mac]');
  await fit();
  await controllerOffline(p,true);
  assert(await p.isDisabled('[data-dc-edit=mac][data-dc-mode=one]'));
  await controllerOffline(p,false);
  await p.evaluate(()=>refresh(false));
  await p.tap('[data-dc-edit=mac][data-dc-mode=one]');
  await p.selectOption('[name=awake]','30');
  await p.tap('#save');
  await wait('#dcConfirm');
  await p.tap('#save');
  await wait('.opRow[data-status=queued]');
  assert.deepEqual(writes[1].change,{type:'mac',action:{awakeMinutes:30}});
  await open('profile');
  await p.tap('[data-dc-id="clawpool-new"][data-dc-mode="one"]');
  await p.selectOption('[name=baseUrl]',next);
  await p.selectOption('[name=api]','openai-responses');
  await p.selectOption('[name=modelId]','demo');
  await p.tap('#save');
  await wait('#dcKey');
  await p.fill('#dcKey',replacement);
  await p.tap('#save');
  await wait('.opRow[data-status=queued]');
  assert.deepEqual(writes[2].change,{type:'provider',id:'clawpool-new',keyAction:'rotate',baseUrl:next,
    api:'openai-responses',model:{id:'demo'}});
  assert.equal(writes[2].targets.length,1);
  assert.equal(writes[2].targets[0].node,'profile');
  assert(writes[2].targets[0].seal?.wrapped);
  await p.tap('#logout');
  await login(operator);
  await go('management/configuration/one');
  await p.waitForTimeout(100);
  assert.equal(await p.locator('#dcView').count(),0);
  assert.deepEqual(errors,[]);
  console.log('PASS administrator device reports, legacy, independent profiles, dedicated provider creation, runtime, Mac, per-device sealed rotation, batch confirmation, role and mobile checks');
}finally{
  await browser?.close();
  await new Promise(resolve=>server.close(resolve));
  rmSync(tmp,{recursive:true,force:true});
}
