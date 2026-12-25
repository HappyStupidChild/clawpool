// Isolated controller, real invitation and enrollment routes, synthetic Worker inventory.
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {createPoolServer} from '../lib/http.mjs';
import {releaseVersion} from '../lib/protocol.mjs';
import {parse} from '../ops/onboard.mjs';
import {launchPhone} from './phone-browser.mjs';

const root=join(import.meta.dirname,'../.local/tmp');
mkdirSync(root,{recursive:true,mode:0o700});
const tmp=mkdtempSync(join(root,'discover-'));
process.env.TMPDIR=tmp;
const admin=randomBytes(32).toString('hex'),id='mini-39',name='研发部 · 质检组';
const workerUrl='https://192.168.50.10:9443';
const {server,pool}=createPoolServer({admin,workers:{},file:':memory:',workerUrl,
  accountingEnv:{},recoveryEnv:{}});
let browser;
try{
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  const api=async(path,data,token=admin)=>{
    const r=await fetch(base+'/api/'+path,{method:'POST',redirect:'error',
      headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify(data)});
    assert.ok(r.ok,path+' failed, HTTP '+r.status);
    return r.json();
  };
  browser=await launchPhone(tmp);
  const p=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true,serviceWorkers:'block'});
  const errors=[];
  p.setDefaultTimeout(7000);
  p.on('pageerror',e=>errors.push(e.name));
  await p.route('**/*',r=>r.request().url().startsWith(base+'/')?r.continue():r.abort());
  const sync=async()=>{await p.waitForFunction(()=>!syncing&&!submitting);await p.evaluate(()=>refresh(false))};
  const fits=async()=>assert.deepEqual(await p.evaluate(()=>[document.documentElement,...document.querySelectorAll(
    'dialog[open],#fields,.setupBanner,.setupIdentity,.setupChoice,.setupList,.setupSection,#obNames,#obReview,.obSetup')]
    .filter(x=>x.clientWidth&&x.scrollWidth>x.clientWidth+2).map(x=>x.id||x.className)),[]);
  await p.goto(base+'/#nodes');
  await p.fill('#login [name=token]',admin);await p.tap('#login [type=submit]');
  await p.tap('#addDevice');
  assert.ok(await p.isChecked('#obDiscover'));
  assert.ok(await p.isHidden('#obPresetFields'));
  await p.fill('#obIds',id);
  await p.fill('#obNames input[data-node="'+id+'"]',name);
  await fits();
  await p.tap('#previewInvitations');
  await p.waitForSelector('#issue');
  assert.ok((await p.innerText('#obReview')).includes(name));
  const issue=p.waitForResponse(base+'/api/invitations');
  await p.tap('#issue');
  const {invitations:[ticket]}=await (await issue).json();
  const config=parse(await p.textContent('.obPlain pre'));
  assert.deepEqual(config,{format:'clawpool-worker-v2',url:workerUrl,id,internal:true});
  const token=(await api('enroll',{id,code:ticket.code})).token;
  const beat=(ids=['writer','qc'],grants=['writer'],ceiling=3)=>api('worker/heartbeat',{
    id,instance:'sample',mock:false,cpu:9,memory:38,running:[],agents:grants,slots:3,tags:['office'],
    workerVersion:releaseVersion,machine:{fingerprint:'c'.repeat(64),hostname:'Office',chip:'Apple M4',ramGB:16,
      ready:true,gateway:true,managed:false,checkedAt:Date.now(),slotCeiling:ceiling,followAgents:false,
      agents:ids.map(id=>({id,name:id==='qc'?'质量检查':'中文写作',model:'example/'+id,skills:[]})),skills:[]}
  },token);
  await beat();
  const node=()=>pool.nodes().find(n=>n.id===id);
  assert.equal(node().name,name);
  assert.equal(node().setupPending,true);
  assert.deepEqual(node().agents,[]);
  await sync();
  await p.waitForSelector('.obSelectSetup');
  assert.equal(await p.locator('[data-action=firstJob]:visible').count(),0);
  await p.tap('.obSelectSetup');
  await p.waitForSelector('#nodeEnrollment');
  assert.ok((await p.innerText('.machineTitle')).includes(name));
  await p.waitForSelector('#setupFilter');
  assert.equal(await p.locator('.setupChoice').count(),2);
  assert.ok(await p.isDisabled('#save'));
  assert.equal(await p.inputValue('[name=setupLimit]'),'3');
  await p.tap('#setupGranted');
  await p.fill('#setupFilter','质量');
  assert.equal(await p.locator('.setupChoice:visible').count(),1);
  assert.match(await p.innerText('#setupCount'),/筛选外已选 1/);
  assert.ok(await p.isDisabled('#setupGranted'));
  await p.tap('.setupChoice input[value=qc]');
  await p.fill('#setupFilter','写作');
  await p.tap('#setupGranted');
  assert.ok(await p.isChecked('.setupChoice input[value=qc]'));
  await p.fill('#setupFilter','');
  await p.selectOption('[name=setupLimit]','5');
  assert.match(await p.innerText('#setupHint'),/本机|放行/);
  for(const width of [320,768,1280,390]){
    await p.setViewportSize({width,height:840});await fits();
  }
  if(process.argv.includes('--preview'))await p.screenshot({path:join(root,'confirm-mac.png')});
  const commission=base+'/api/nodes/'+id+'/commission';
  let submits=0;
  await p.route(commission,async route=>{
    submits++;
    // Commit the actual operation, then lose the response.
    const response=await route.fetch();
    assert.equal(response.status(),200);
    await route.abort('failed');
  });
  await beat(['writer']);
  await p.tap('#save');
  await p.waitForSelector('#editError:not(:empty)');
  assert.equal(submits,0);
  assert.equal(node().setupPending,true);
  await p.tap('#editor .dialogHead button');
  await beat();await sync();
  await p.tap('[data-action=commission]');
  await p.tap('.setupChoice input[value=writer]');
  await p.tap('.setupChoice input[value=qc]');
  await p.selectOption('[name=setupLimit]','5');
  await beat(['qc','writer']);
  await p.tap('#save');
  await p.waitForSelector('#editor[open]',{state:'hidden'});
  await sync();
  assert.equal(await p.locator('[data-action=commission]').count(),0);
  assert.equal(submits,1);
  assert.match(await p.innerText('#nodeEnrollment .neApply'),/1 个成员待授权.*并发目标/);
  assert.equal(node().slots,3);
  assert.deepEqual(node().agents,['writer']);
  assert.deepEqual((await beat()).dispatchRequest,{agents:['qc'],slots:5});
  await beat(['writer','qc'],['writer','qc'],5);
  await sync();
  assert.ok(await p.isHidden('#nodeEnrollment .neApply'));
  assert.equal(submits,1);
  assert.equal(node().slots,5);
  assert.deepEqual(node().agents,['writer','qc']);
  assert.deepEqual(errors,[]);
  console.log('PASS name, v2 direct setup, filtered selection, refreshed inventory, reordered agents, lost confirmation reconciliation, grant limits and responsive layout');
}finally{
  await browser?.close();
  if(server.listening)await new Promise(resolve=>server.close(resolve));
  rmSync(tmp,{recursive:true,force:true,maxRetries:3});
}
