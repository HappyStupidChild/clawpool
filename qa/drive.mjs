import assert from 'node:assert/strict';
import {randomBytes,createHash} from 'node:crypto';
import {once} from 'node:events';
import {master} from '../lib/access.mjs';
import {localShare} from '../lib/worker-share.mjs';
import {mkdirSync,mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {createPoolServer} from '../lib/http.mjs';
import {launchPhone} from './phone-browser.mjs';

const root=join(import.meta.dirname,'../.local/tmp');
mkdirSync(root,{recursive:true,mode:0o700});
const temp=mkdtempSync(join(root,'qa-drive-'));
const key=()=>randomBytes(32).toString('base64url'),admin=key(),workers={'mini-01':key(),'mini-02':key()};
const now=Date.now();
const {server,pool,fleet}=createPoolServer({file:':memory:',admin,workers,clock:()=>now,accountingEnv:{},recoveryEnv:{}});
const folders=new Map();
let pulse;
const beat=id=>({id,share:folders.get(id)?.report(),instance:'qa',mock:false,cpu:12,memory:25,slots:3,agents:['main'],tags:[],running:[],acceptsAttachments:true,chatProtocol:1,
    machine:{fingerprint:createHash('sha256').update(id).digest('hex'),hostname:id,agents:[{id:'main',name:id==='mini-01'?'市场调研员':'质量审核员'}],
      checkedAt:now,skills:[],ready:true,gateway:true,managed:true,model:'internal/research',
      delegation:{create:false,agents:false,slots:false,models:false,skills:false,upgrades:false,allowedAgents:['main'],
        allowedSkills:[],removable:[],availableModels:[],allowedModels:['internal/research']}}});
let browser;
try{
  for(const id of Object.keys(workers)){
    const dir=join(temp,id,'ops');
    mkdirSync(dir,{recursive:true,mode:0o700});
    const workspace=join(temp,id,'workspace');
    mkdirSync(workspace,{mode:0o700});
    const s=localShare(dir,id,'http://127.0.0.1:4310',workers[id],()=>[{id:'main',workspace}]);
    s.save('initial','write',['main'],'write');folders.set(id,s);
    pool.transaction(()=>fleet.heartbeat(beat(id)));
  }
  server.listen(0,'127.0.0.1');await once(server,'listening');
  browser=await launchPhone(temp);
  const touch=process.argv.includes('--webkit');
  const p=await browser.newPage({hasTouch:touch,viewport:{width:1400,height:960},serviceWorkers:'block'});
  const press=s=>touch?p.tap(s):p.click(s);
  const errors=[];
  p.on('pageerror',e=>errors.push(e.message));
  p.setDefaultTimeout(7500);
  const origin='http://127.0.0.1:'+server.address().port;
  let active=false;
  pulse=setInterval(async()=>{
    if(active)return;
    active=true;
    try{
      for(const [id,share] of folders){
        const post=async (endpoint,body)=>{
          const res=await fetch(origin+'/api/worker/'+endpoint,{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+workers[id]},
            body:JSON.stringify({id,instance:'qa',...body})});
          const v=await res.json();assert.ok(res.ok,v.error);return v;
        };
        const {shareTicket:ticket}=await post('heartbeat',beat(id));
        if(!ticket)continue;
        const {task}=await post('drive',{ticket,step:'take'});
        await post('drive',{ticket,step:'finish',result:share.handle(task)});
      }
    }catch(e){errors.push(e.message);}
    finally{active=false;}
  },200);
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
  await press('article:has-text("调研提纲") [data-dr=more]');
  await click('export');
  await p.selectOption('#drNode','mini-01');await click('commit');
  await p.waitForFunction(()=>document.querySelector('#drFeedback')?.textContent.includes('目标设备已确认'));
  await press('#editor [data-action=close]');
  await click('devices');await p.selectOption('#drNode','mini-01');
  await p.waitForSelector('#drRemoteRows [data-dr=forward]');
  if(process.argv.includes('--preview')){
    await p.waitForSelector('#toast',{state:'hidden'});
    await p.screenshot({animations:'disabled',path:join(import.meta.dirname,'../docs/images/main/drive-devices.png')});
  }
  await click('forward');await p.waitForFunction(()=>document.querySelector('#drNode')?.value==='');
  await p.selectOption('#drNode','mini-02');
  await p.fill('#drNewName','main');await click('newdir');
  await click('enter');await p.waitForSelector('#drFolder button:has-text("main")');
  await click('commit');
  await p.waitForFunction(()=>document.querySelector('#drFeedback')?.textContent.includes('目标设备已确认'));
  assert.equal(readFileSync(join(temp,'mini-02','ClawPool-Shared-mini-02','main','调研提纲.md'),'utf8'),'本周先梳理同类产品');
  await press('#editor [data-action=close]');
  await click('devices');await p.selectOption('#drNode','mini-01');
  await click('forward');await p.waitForFunction(()=>document.querySelector('#drNode')?.value==='');
  await p.selectOption('#drNode','mini-02/main');await click('commit');
  await p.waitForFunction(()=>document.querySelector('#drFeedback')?.textContent.includes('目标设备已确认'));
  await press('#editor [data-action=close]');
  await click('devices');await p.selectOption('#drNode','mini-02/main');
  await press('#drRemoteRows [data-dr=text]');
  assert.equal(await p.inputValue('#drRemoteText'),'本周先梳理同类产品');
  await p.fill('#drRemoteText','补充访谈提纲');await save();
  const sub=join(temp,'mini-02','workspace','ClawPool-Shared-mini-02');
  assert.equal(readFileSync(join(sub,'调研提纲-修订.md'),'utf8'),'补充访谈提纲');
  assert.equal(readFileSync(join(sub,'调研提纲.md'),'utf8'),'本周先梳理同类产品');
  // An upload made while the dialog is open invalidates the whole folder.
  const target='article:has-text("访谈记录")';
  const parent=await p.getAttribute(target+' [data-dr=open]','data-id');
  const {space}=pool.drive.item(master,parent);
  await press(target+' [data-dr=more]');await click('trash');
  const added=pool.transaction(()=>pool.drive.create(master,{parent,space,name:'新资料.md'},'file',Buffer.from('保留')));
  await press('#save');
  await p.waitForSelector('#editorTitle:has-text("操作未执行")');
  assert.match(await p.innerText('#fields'),/内容已变更/);
  assert.equal(await p.isVisible('#save'),false);
  assert.equal(pool.drive.item(master,added.id).trash,'');
  await press('#editor [data-action=close]');
  await press(target+' [data-dr=more]');await click('trash');await save();
  assert.equal(pool.drive.item(master,added.id,true).trash,parent);
  await press('article:has-text("调研提纲") [data-dr=send]');
  await p.selectOption('#fields [name=target]','mini-01/main');
  await p.fill('#fields [name=text]','按采购场景整理');
  await save();await p.waitForSelector('#ccForm');
  assert.match(await p.innerText('#ccThread'),/采购场景/);
  assert.deepEqual(errors,[]);
  console.log('PASS drive project, folder, versions, preview, rename, trash, agent handoff and responsive layout');
}finally{
  clearInterval(pulse);await browser?.close();server.close();rmSync(temp,{recursive:true,force:true});
}
