import assert from 'node:assert/strict';
import {randomBytes,createHash} from 'node:crypto';
import {once} from 'node:events';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {createPoolServer} from '../lib/http.mjs';
import {releaseVersion} from '../lib/protocol.mjs';
import {launchPhone} from './phone-browser.mjs';

const root=join(import.meta.dirname,'../.local/tmp');
mkdirSync(root,{recursive:true,mode:0o700});
const tmp=mkdtempSync(join(root,'qa-plans-'));
process.env.TMPDIR=tmp;
const now=Date.now(),key=()=>randomBytes(32).toString('base64url');
const admin=key(),ids=['mini-lab','mini-01','mini-02','mini-03'];
const workers=Object.fromEntries(ids.map(id=>[id,key()]));
const target={version:releaseVersion,sha256:'a'.repeat(64)};
const workerReleases={get:()=>target,current:()=>target,status:()=>({...target,source:'local',checkedAt:now})};
const {server,pool,fleet}=createPoolServer({admin,workers,workerReleases,file:':memory:',
  clock:()=>now,accountingEnv:{},recoveryEnv:{}});
let browser;
try{
  for(const id of ids)fleet.heartbeat({id,instance:'fixture',mock:false,cpu:10,memory:15,slots:2,tags:[],agents:['main'],
    delivery:{pending:0,expired:0,oldestAt:null,fault:false,blocked:false},workerVersion:'1.0.0-rc.72',running:[],
    machine:{fingerprint:createHash('sha256').update(id).digest('hex'),hostname:'Mac',checkedAt:now,
      ready:true,gateway:true,managed:true,version:'2026.10.3',model:'local/main',agents:[{id:'main'}],
      skills:[{name:'reports',version:'2.1.1',enabled:true,eligible:true}],upgradeVersions:['2026.12.17'],
      workerUpdate:{protocol:1,enabled:true}}});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  browser=await launchPhone(tmp);
  const touch=process.argv.includes('--webkit');
  const p=await browser.newPage({hasTouch:touch,viewport:{width:1420,height:1000},serviceWorkers:'block'});
  const press=s=>touch?p.tap(s):p.click(s);
  const errors=[];
  p.on('pageerror',e=>errors.push(e.message));
  p.on('dialog',d=>d.accept());
  p.setDefaultTimeout(8000);
  await p.goto('http://127.0.0.1:'+server.address().port+'/#management/versions');
  await p.fill('#login [name=token]',admin);
  await press('#login [type=submit]');
  await press('a[href="#management/rollouts"]');
  await press('[data-su-skills="mini-lab"]');
  assert.match(await p.innerText('#fields'),/2.1.1/);
  await p.keyboard.press('Escape');
  await press('#suNew');
  await p.selectOption('#suTarget','worker.update/'+target.version);
  for(const id of ids)await press('#suChoose input[value="'+id+'"]');
  assert.equal(await p.inputValue('#suSchedule [name=count1]'),'3');
  for(const width of [1360,768,390,320]){
    await p.setViewportSize({width,height:900});
    for(const name of ['#suView','#suEdit'])assert.ok(await p.locator(name).evaluate(el=>el.scrollWidth<=el.clientWidth+1),name+' '+width);
  }
  await p.setViewportSize({width:390,height:950});
  await press('#save');
  await p.waitForSelector('#suReport b');
  assert.equal(pool.stages.list().total,0);
  assert.match(await p.innerText('#suReport'),/第 1 阶段.*mini-lab/);
  if(process.argv.includes('--screenshots')){
    await p.evaluate(()=>{document.activeElement.blur();document.querySelector('#editor').scrollTop=0;});
    await p.screenshot({path:join(import.meta.dirname,'../docs/images/rollouts-mobile.png')});
  }
  await press('#save');
  await p.waitForSelector('#editor',{state:'hidden'});
  const active=pool.stages.list().items[0];
  assert.equal(active.state,'applying');
  assert.equal(active.targets.filter(t=>t.operation).length,1);
  await p.setViewportSize({width:1420,height:980});
  await p.waitForSelector('[data-su-info]');
  if(process.argv.includes('--screenshots')){
    await p.waitForSelector('#toast',{state:'hidden'});
    await p.evaluate(()=>window.scrollTo(0,0));
    await p.screenshot({path:join(import.meta.dirname,'../docs/images/rollouts.png')});
  }
  await press('[data-su-info]');
  assert.match(await p.innerText('#fields'),/观察 30 分钟/);
  await p.keyboard.press('Escape');
  await press('[data-su-stop]');
  await p.waitForFunction(()=>document.querySelector('#suPlans')?.innerText.includes('已停止'));
  assert.equal(pool.stages.list().items[0].targets[0].status,'cancelled');
  assert.deepEqual(errors,[]);
  console.log('PASS inventory, ordered pilot, phase preview, manual stop, 320px to desktop');
}finally{
  await browser?.close();server.closeAllConnections();server.close();
  rmSync(tmp,{recursive:true,force:true});
}
