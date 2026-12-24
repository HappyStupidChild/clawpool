import {navTarget} from './nav-target.mjs';
// The first-run page must survive the enrollment dialog going away, device
// disconnection and multiple identically named machines. No real Worker runs.
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {createPoolServer} from '../lib/http.mjs';
import {releaseVersion} from '../lib/protocol.mjs';
import {master} from '../lib/access.mjs';
import {launchPhone} from './phone-browser.mjs';

const root=join(import.meta.dirname,'../.local/tmp');
mkdirSync(root,{recursive:true,mode:0o700});
const tmp=mkdtempSync(join(root,'first-setup-'));
process.env.TMPDIR=tmp;
const admin=randomBytes(32).toString('hex');
let browser,now=Date.UTC(2027,4,2);
const workerUrl='https://192.168.7.45:9443';
const {server,pool}=createPoolServer({admin,file:':memory:',workers:{},clock:()=>now,workerUrl,
  accountingEnv:{},recoveryEnv:{}});
try{
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  async function post(path,body,token=admin){
    const response=await fetch(base+'/api/'+path,{method:'POST',redirect:'error',
      headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify(body)});
    assert.ok(response.ok,path+' '+response.status);
    return response.json();
  }
  browser=await launchPhone(tmp);
  const p=await browser.newPage({hasTouch:true,isMobile:true,viewport:{width:390,height:844},serviceWorkers:'block'});
  p.setDefaultTimeout(7000);
  const errors=[];
  p.on('pageerror',e=>errors.push(e.message));
  await p.route('**/*',route=>{
    const r=route.request();
    if(r.url().startsWith(base+'/')&&(r.method()==='GET'||r.url()===base+'/api/nodes/mac-b/commission'))
      return route.continue();
    errors.push('unexpected write or external request');
    return route.abort();
  });
  const wait=s=>p.waitForSelector(s,{state:'visible'});
  async function login(token){
    await p.fill('#login [name=token]',token);
    await p.tap('#login [type=submit]');
    await wait('#shell');
  }
  const sync=()=>p.evaluate(()=>refresh(false));
  async function fit(){
    for(const width of [320,390,820,1360]){
      await p.setViewportSize({width,height:844});
      const overflow=await p.evaluate(()=>[document.documentElement,...document.querySelectorAll(
        '.firstSteps,.firstSteps *,#firstSetup,#firstSetup *')].filter(el=>
          el.clientWidth&&el.scrollWidth>el.clientWidth+2).map(el=>el.id||el.className||el.tagName));
      assert.deepEqual(overflow,[],width+'px');
    }
  }
  await p.goto(base+'/#overview');
  await login(admin);
  await wait('.firstSteps');
  assert.match(await p.innerText('.firstSteps'),/连接后勾选.*共享并发.*准备测试任务/s);
  await fit();
  await p.tap('.firstSteps a[href="#nodes"]');
  await wait('#nfHealth');
  await p.tap(await navTarget(p,'nav a[href="#overview"]'));
  await wait('.welcome');

  const ids=['mac-a','mac-b'],name='华东质检站';
  const setup={ids,setup:{discover:true,names:[name,name]}};
  const {revision}=await post('invitations/preview',setup);
  const {invitations}=await post('invitations',{...setup,revision,replace:false,confirm:true});
  const tokens=new Map();
  for(const {id,code} of invitations)tokens.set(id,(await post('enroll',{id,code})).token);
  await sync();
  await wait('#cnFirst');
  const beat=(id,checkedAt=now)=>post('worker/heartbeat',{
    id,instance:'fixture',mock:false,cpu:15,memory:25,slots:2,agents:['qc'],running:[],tags:[],
    workerVersion:releaseVersion,machine:{fingerprint:id.at(-1).repeat(64),hostname:'Mac',ready:true,gateway:true,
      checkedAt,slotCeiling:2,skills:[],agents:[{id:'qc',name:'质量检查',skills:[]}]}
  },tokens.get(id));
  await beat('mac-a',now-95000);
  await sync();
  await wait('#firstSetup');
  assert.match(await p.innerText('#firstSetup'),/回传最新清单/);
  now+=60000;
  await sync();
  await wait('#firstSetup a[href="#connections/mac-a"]');
  assert.match(await p.innerText('#firstSetup'),/恢复在线/);
  await beat('mac-b');
  await sync();
  const target='#firstSetup a[href="#nodes/mac-b/enrollment"]';
  await wait(target);
  assert.match(await p.innerText('#firstSetup'),/2 台 Mac.*华东质检站.*mac-b/s);
  assert.equal(await p.locator('[data-action="firstJob"]:visible').count(),0);
  await fit();
  await p.tap(target);
  await wait('#nodeEnrollment');
  await p.tap('[data-action="commission"]');
  await p.tap('.setupChoice input[value="qc"]');
  const [receipt]=await Promise.all([p.waitForResponse(base+'/api/nodes/mac-b/commission'),p.tap('#save')]);
  assert.equal(receipt.status(),200);
  await p.waitForSelector('#editor',{state:'hidden'});
  await p.tap(await navTarget(p,'nav a[href="#overview"]'));
  await wait('#firstSetup a[href="#nodes/mac-a/enrollment"]');
  await p.tap('[data-action="firstJob"][data-id="mac-b"]');
  await wait('#testNote');
  assert.equal(await p.inputValue('#jobForm [name=pin]'),'mac-b');
  assert.equal(await p.inputValue('#firstAgent'),'qc');
  await p.keyboard.press('Escape');
  await p.waitForSelector('#composer',{state:'hidden'});
  await p.tap('#logout');
  await login(pool.access.issue({id:'shift',role:'operator'},master).token);
  await wait('nav a[href="#overview"][aria-current]');
  assert.equal(await p.locator('#firstSetup').count(),0);
  assert.deepEqual(errors,[]);
  console.log('PASS first-run steps, late inventory, outage, same-name Mac selection, gated setup, trial handoff and role limits');
}finally{
  await browser?.close();
  server.closeAllConnections();
  await new Promise(resolve=>server.close(resolve));
  rmSync(tmp,{recursive:true,force:true,maxRetries:3});
}
