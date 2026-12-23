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
const tmp=mkdtempSync(join(root,'qa-elastic-'));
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
  for(const id of ids)fleet.heartbeat({id,instance:'fixture',mock:false,cpu:10,memory:15,slots:6,tags:[],agents:['main'],
    delivery:{pending:0,expired:0,oldestAt:null,fault:false,blocked:false},workerVersion:'1.0.0-rc.72',running:[],
    machine:{fingerprint:createHash('sha256').update(id).digest('hex'),hostname:'Mac',checkedAt:now,
      ready:true,gateway:true,managed:true,version:'2026.10.3',model:'local/main',agents:[{id:'main',name:'数据分析'}],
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
  await p.goto('http://127.0.0.1:'+server.address().port+'/#management/dispatch');
  await p.fill('#login [name=token]',admin);
  await press('#login [type=submit]');
  await press('a[href="#management/elastic"]');
  await press('[data-ea-edit="mini-01"]');
  await press('#eaForm [name=enabled]');
  await p.fill('#eaForm [name=base]','3');
  await p.selectOption('#eaForm [name=kind0]','browser');
  await press('#save');
  await p.waitForFunction(()=>document.querySelector('#eaList')?.innerText.includes('自动 1'));
  assert.equal(pool.nodes().find(n=>n.id==='mini-01').slots,3);
  assert.equal(pool.nodes().find(n=>n.id==='mini-01').machine.agents[0].resourceKind,'browser');
  await press('[data-ea-info="mini-01"]');
  assert.match(await p.innerText('#fields'),/尚无已结束的任务/);
  await p.keyboard.press('Escape');
  for(const [width,height] of [[320,640],[390,844],[768,900],[1440,970]]){
    await p.setViewportSize({width,height});
    await p.evaluate(()=>window.scrollTo(0,0));
    assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);
    if(process.argv.includes('--screenshots')&&[390,1440].includes(width)){
      await p.waitForSelector('#toast',{state:'hidden'});
      await p.screenshot({path:join(import.meta.dirname,'../docs/images/elastic'+(width===390?'-mobile':'')+'.png')});
    }
  }
  await p.setViewportSize({width:320,height:640});
  await press('[data-ea-edit="mini-01"]');
  assert.equal(await p.inputValue('#eaForm [name=kind0]'),'browser');
  assert.equal(await p.evaluate(()=>document.querySelector('#fields').scrollWidth>document.querySelector('#fields').clientWidth+2),false);
  await p.keyboard.press('Escape');
  assert.deepEqual(errors,[]);
  console.log('PASS elastic settings, browser profile, mobile and desktop, live dispatch limit');
}finally{
  await browser?.close();server.closeAllConnections();server.close();
  rmSync(tmp,{recursive:true,force:true});
}
