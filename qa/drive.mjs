import assert from 'node:assert/strict';
import {randomBytes,createHash} from 'node:crypto';
import {once} from 'node:events';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {createPoolServer} from '../lib/http.mjs';
import {launchPhone} from './phone-browser.mjs';

const root=join(import.meta.dirname,'../.local/tmp');
mkdirSync(root,{recursive:true,mode:0o700});
const temp=mkdtempSync(join(root,'qa-drive-'));
const key=()=>randomBytes(32).toString('base64url'),admin=key(),workers={'mini-01':key(),'mini-02':key()};
const now=Date.now();
const {server,pool,fleet}=createPoolServer({file:':memory:',admin,workers,clock:()=>now,accountingEnv:{},recoveryEnv:{}});
function beat(id){
  pool.transaction(()=>fleet.heartbeat({id,instance:'qa',mock:false,cpu:12,memory:25,slots:3,agents:['main'],tags:[],running:[],acceptsAttachments:true,chatProtocol:1,
    machine:{fingerprint:createHash('sha256').update(id).digest('hex'),hostname:id,agents:[{id:'main',name:id==='mini-01'?'市场调研员':'质量审核员'}],
      checkedAt:now,skills:[],ready:true,gateway:true,managed:true,model:'internal/research',
      delegation:{create:false,agents:false,slots:false,models:false,skills:false,upgrades:false,allowedAgents:['main'],
        allowedSkills:[],removable:[],availableModels:[],allowedModels:['internal/research']}}}));
}
let browser;
try{
  for(const id of Object.keys(workers))beat(id);
  server.listen(0,'127.0.0.1');await once(server,'listening');
  browser=await launchPhone(temp);
  const touch=process.argv.includes('--webkit');
  const p=await browser.newPage({hasTouch:touch,viewport:{width:1400,height:960},serviceWorkers:'block'});
  const press=s=>touch?p.tap(s):p.click(s);
  const errors=[];
  p.on('pageerror',e=>errors.push(e.message));
  p.setDefaultTimeout(7500);
  const origin='http://127.0.0.1:'+server.address().port;
  await p.goto(origin+'/#drive');await p.fill('#login [name=token]',admin);await press('#login [type=submit]');
  const click=action=>press('[data-dr="'+action+'"]');
  const save=async()=>{await press('#save');await p.waitForSelector('#editor',{state:'hidden'});};
  await p.waitForSelector('#drSpaces button');
  await click('project');await p.fill('#fields [name=name]','市场调研小组');await save();
  await click('mkdir');await p.fill('#fields [name=name]','调研材料');await save();
  await press('#drList [data-dr=open]');
  await click('upload');
  const upload=async body=>{
    await p.setInputFiles('#fields [name=file]',{name:'市场调研计划.md',mimeType:'text/markdown',buffer:Buffer.from(body)});
    await save();
  };
  await upload('本周先梳理同类产品');
  await click('preview');
  assert.equal(await p.innerText('#drBody'),'本周先梳理同类产品');
  await press('#editor [data-action=close]');
  await click('more');await click('replace');await upload('补充采购方访谈');
  await click('more');await click('history');
  await p.waitForSelector('.drVersions article');
  assert.equal(await p.locator('.drVersions article').count(),2);
  await click('revert');await save();
  await click('more');await click('move');
  await p.waitForSelector('#drDest [name=folder]',{state:'attached'});
  await p.fill('#fields [name=name]','调研提纲.md');
  await save();
  await click('more');await click('trash');await save();
  await click('bin');await click('restore');await save();
  await click('bin');
  await press('#drList [data-dr=open]');
  await p.waitForSelector('#drList [data-dr=send]');
  assert.match(await p.innerText('#drList'),/调研提纲/);
  await click('mkdir');await p.fill('#fields [name=name]','访谈记录');await save();
  await click('mkdir');await p.fill('#fields [name=name]','周报与交付');await save();
  await click('upload');
  await p.setInputFiles('#fields [name=file]',{name:'竞品清单.csv',mimeType:'text/csv',buffer:Buffer.from('产品,目标客群\n甲,中小团队')});
  await save();
  for(const [width,height] of [[320,650],[390,844],[768,900],[1440,980]]){
    await p.setViewportSize({width,height});await p.evaluate(()=>window.scrollTo(0,0));
    assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1&&
      document.querySelector('#drList').getBoundingClientRect().right<=innerWidth+1),'Drive layout '+width);
    if(process.argv.includes('--preview')&&[390,1440].includes(width)){
      await p.waitForSelector('#toast',{state:'hidden'});
      await p.screenshot({animations:'disabled',path:join(import.meta.dirname,'../docs/images/main/drive'+(width===390?'-mobile':'')+'.png')});
    }
  }
  await press('article:has-text("调研提纲") [data-dr=send]');
  await p.selectOption('#fields [name=target]','mini-01/main');
  await p.fill('#fields [name=text]','按采购场景整理');
  await save();await p.waitForSelector('#ccForm');
  assert.match(await p.innerText('#ccThread'),/采购场景/);
  assert.deepEqual(errors,[]);
  console.log('PASS drive project, folder, versions, preview, rename, trash, agent handoff and responsive layout');
}finally{
  await browser?.close();server.close();rmSync(temp,{recursive:true,force:true});
}
