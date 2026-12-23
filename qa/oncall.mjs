import assert from 'node:assert/strict';
import {randomBytes,createHash} from 'node:crypto';
import {once} from 'node:events';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {createPoolServer} from '../lib/http.mjs';
import {releaseVersion} from '../lib/protocol.mjs';
import {inspectClaw} from '../lib/claw-config.mjs';
import {launchPhone} from './phone-browser.mjs';

const root=join(import.meta.dirname,'../.local/tmp');
mkdirSync(root,{recursive:true,mode:0o700});
const tmp=mkdtempSync(join(root,'qa-oncall-'));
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
      ready:true,gateway:true,managed:true,
      configuration:{revision:'c'.repeat(64),protocol:1,writable:true,checkedAt:now,
        permissions:{runtime:true,mac:false,providers:[]},models:['local/main'],
        claw:inspectClaw({agents:{defaults:{maxConcurrent:2,model:'local/main'}},plugins:{entries:{reports:{enabled:true}}}})},
      delegation:{create:true,agents:false,slots:false,skills:true,models:false,upgrades:false,
        allowedAgents:['main'],allowedModels:['local/main'],availableModels:['local/main'],allowedSkills:[],removable:[]},version:'2026.10.3',model:'local/main',agents:[{id:'main',name:'数据分析'}],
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
  await p.goto('http://127.0.0.1:'+server.address().port+'/#management/oncall');
  await p.fill('#login [name=token]',admin);
  await press('#login [type=submit]');
  await press('#dutySettings');
  await press('#fields input[name=enabled]');
  for(const id of ['mini-01','mini-02'])await press('#fields [name=scope][value="'+id+'"]');
  for(const kind of ['probe','capacity','pause'])await press('#fields [name=grants][value="'+kind+'"]');
  await press('#save');
  await p.waitForSelector('#editor',{state:'hidden'});
  await p.waitForFunction(()=>document.querySelector('#dutyStats')?.textContent.includes('2 台'));
  const chat=async text=>{
    await p.fill('#dutyForm textarea',text);
    await press('#dutyForm [type=submit]');
    await p.waitForFunction(()=>document.querySelector('#dutyForm textarea').value==='');
  };
  await chat('授权助手恢复接单');
  assert.match(await p.innerText('#fields'),/恢复接单/);
  await press('#save');
  await p.waitForSelector('#editor',{state:'hidden'});
  assert.ok(pool.duty.config().policy.grants.includes('resume'));
  await press('#dutyAction');
  await p.selectOption('#fields [name=kind]','capacity');
  await p.fill('#fields [name=value]','3');
  await press('#save');
  await p.waitForFunction(()=>document.querySelector('#editorTitle')?.textContent==='确认操作');
  await press('#save');
  await p.waitForSelector('#editor',{state:'hidden'});
  assert.equal(pool.nodes().find(n=>n.id==='mini-01').cap,3);
  await chat('跟踪 mini-01 每15分钟 持续24小时');
  pool.duty.scan();
  await chat('查看值班情况');
  await press('[data-tab=goals]');
  await p.waitForSelector('[data-duty=goal]');
  await press('[data-duty=goal]');await press('#save');
  await p.waitForSelector('#editor',{state:'hidden'});
  await p.waitForFunction(()=>document.querySelector('[data-duty=goal]')?.textContent==='恢复');
  await press('[data-duty=goal]');await press('#save');
  await p.waitForSelector('#editor',{state:'hidden'});
  await p.waitForFunction(()=>document.querySelector('[data-duty=goal]')?.textContent==='暂停');
  await press('[data-duty=track]');
  await p.selectOption('#fields [name=node]','mini-02');
  await p.selectOption('#fields [name=condition]','ready');
  assert.equal(await p.isVisible('#goalInterval'),false);
  assert.equal(await p.isVisible('#goalExplain'),true);
  await press('#save');
  await p.waitForSelector('#editor',{state:'hidden'});
  await p.waitForFunction(()=>document.body.innerText.includes('等待两轮新心跳'));
  assert.equal(await p.locator('[data-duty=interval]').count(),1);
  await press('[data-duty=goal]');await press('#save');
  await p.waitForSelector('#editor',{state:'hidden'});
  await p.waitForFunction(()=>document.body.innerText.includes('mini-02 · 已暂停'));
  await press('article:has-text("mini-02 · 已暂停") [data-duty=goal]');await press('#save');
  await p.waitForSelector('#editor',{state:'hidden'});
  await p.waitForFunction(()=>document.body.innerText.includes('mini-02 · 跟踪中'));
  for(const [width,height] of [[320,640],[390,844],[768,900],[1440,970]]){
    await p.setViewportSize({width,height});
    await p.evaluate(()=>window.scrollTo(0,0));
    assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);
    if(process.argv.includes('--screenshots')&&[390,1440].includes(width)){
      await p.waitForSelector('#toast',{state:'hidden'});
      await p.screenshot({path:join(import.meta.dirname,'../docs/images/oncall'+(width===390?'-mobile':'')+'.png')});
    }
  }
  assert.deepEqual(errors,[]);
  console.log('PASS oncall UI grants, conversation, capacity, tracking, controls, mobile layout');
}finally{
  await browser?.close();server.closeAllConnections();server.close();
  rmSync(tmp,{recursive:true,force:true});
}
