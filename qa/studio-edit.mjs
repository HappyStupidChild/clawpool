// Edit and run only local, in-memory examples. No external targets or credentials.
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {master} from '../lib/access.mjs';
import {createPoolServer} from '../lib/http.mjs';
import {launchPhone} from './phone-browser.mjs';

const root=join(import.meta.dirname,'../.local/tmp');
mkdirSync(root,{recursive:true,mode:0o700});
const dir=mkdtempSync(join(root,'edit-'));
process.env.TMPDIR=dir;
const admin=randomBytes(32).toString('base64url');
const {pool,server}=createPoolServer({file:':memory:',admin,workers:{},accountingEnv:{},recoveryEnv:{}});
let browser;
try{
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port;
  browser=await launchPhone(dir);
  const touch=process.argv.includes('--webkit');
  const p=await browser.newPage({viewport:{width:touch?390:1480,height:980},hasTouch:touch,serviceWorkers:'block'});
  const errors=[];
  p.on('pageerror',e=>errors.push(e.message));
  p.setDefaultTimeout(6000);
  await p.route('**/*',r=>r.request().url().startsWith(origin+'/')?r.continue():r.abort());
  const press=s=>touch?p.tap(s):p.click(s);
  const act=(op,id)=>press('[data-st="'+op+'"]'+(id?'[data-key="'+id+'"]':''));
  const pick=id=>press('[data-node="'+id+'"]');
  const wait=s=>p.waitForSelector(s);
  const field=k=>'#stProps [data-field="'+k+'"]';
  const mode=v=>p.selectOption(field('mode'),v);
  const read=k=>p.inputValue(field(k));
  const put=(k,v)=>p.fill(field(k),v);
  const confirms=[];
  let discard=false;
  p.on('dialog',async d=>{
    confirms.push(d.type());
    await (discard?d.accept():d.dismiss());
  });
  await p.goto(origin+'/#studio');
  await p.fill('#login [name=token]',admin);await press('#login [type=submit]');
  await wait('[data-node=n1]');await act('new');
  await act('add','transform');await mode('replace');
  await put('value','\n');await put('replacement','\n下行');await put('template','\n开头 {{input}}');
  await act('add','file');await pick('n1');
  assert.equal(await read('value'),'\n');
  assert.equal(await read('replacement'),'\n下行');
  assert.equal(await read('template'),'\n开头 {{input}}');
  await pick('n2');await mode('save');
  await put('template','\n归档 {{n1}}');await mode('read');
  // A file node may have a dormant save template while showing read options.
  await act('insert','n1:n2');await act('choose','transform');await pick('n2');await mode('save');
  assert.equal(await read('template'),'\n归档 {{n3}}');
  await mode('copy');await pick('n3');await act('deleteNodes');await act('add','notify');
  assert.equal(await p.locator('[data-node=n3]').count(),0,'Do not reuse an ID in a dormant template.');
  await pick('n2');await mode('save');assert.equal(await read('template'),'\n归档 {{n3}}');
  await act('check');await wait('#stDialog[open]');
  assert.match(await p.innerText('#stDialog'),/n3.*缺少直接上游/);
  await act('close');
  await act('undo');await act('redo');assert.equal(await read('template'),'\n归档 {{n3}}');
  // An anchor and browser Back are both same-document navigations.
  await press('#stTop a[href="#workflows"]');
  await p.waitForFunction(()=>location.hash==='#studio'&&document.querySelector('#stName'));
  assert.deepEqual(confirms,['confirm']);
  assert.equal(await read('template'),'\n归档 {{n3}}');
  assert.equal(await p.evaluate(()=>!dispatchEvent(new Event('beforeunload',{cancelable:true}))),true);
  await p.evaluate(()=>quickVisit({kind:'feature',id:'compose'}));
  await p.waitForFunction(()=>location.hash==='#studio'&&document.querySelector('#stName'));
  assert.equal(await p.isVisible('#composer'),false);
  assert.deepEqual(confirms,['confirm','confirm']);
  discard=true;
  await press('#stTop a[href="#workflows"]');
  await p.waitForFunction(()=>location.hash==='#workflows'&&!document.querySelector('#studio'));
  await p.evaluate(()=>{location.hash='studio';});
  await wait('[data-node=n1]');await p.fill('#stName','编辑中的分流');
  discard=false;await p.evaluate(()=>history.back());
  await p.waitForFunction(()=>location.hash==='#studio'&&document.querySelector('#stName')?.value==='编辑中的分流');
  assert.deepEqual(confirms,['confirm','confirm','confirm','confirm']);
  await act('save');await wait('#stAlert:has-text("已保存 v1")');
  assert.equal(await p.evaluate(()=>!dispatchEvent(new Event('beforeunload',{cancelable:true}))),false);
  // Reproduce an old terminal approval with every node done but the run still active.
  const call=(op,data)=>pool.studio.handle(master,op,data,randomUUID());
  const version=call('save',{name:'旧末节点审批',nodes:[{id:'n1',type:'approval',from:[],x:12,y:30,name:'复核'}]});
  const {id}=call('start',{version:version.id,input:'旧版核对',confirmed:true});
  pool.studio.tick();
  call('approve',{id,step:'n1',accept:true,revision:call('detail',{id}).revision});
  pool.sql("UPDATE studio_runs SET status='active' WHERE id=?").run(id);
  await act('runs');await act('detail',id);await act('complete');await wait('#stDialog[open]');
  assert.match(await p.innerText('#stDialog'),/不会重做/);
  await act('close');assert.equal(call('detail',{id}).status,'active');
  await act('complete');await act('decide','complete');await wait('#stVersion:has-text("已完成")');
  assert.equal(call('detail',{id}).status,'done');
  assert.equal(await p.locator('[data-st=complete]').count(),0);
  assert.equal(pool.sql('SELECT count(*) AS n FROM studio_runs').get().n,1);
  const bad=call('save',{name:'缺失字段',nodes:[
    {id:'n1',type:'transform',mode:'json',value:'missing',from:[],x:12,y:30,name:'提取'}
  ]});
  const failed=call('start',{version:bad.id,input:'{}',confirmed:true});
  pool.studio.tick();
  await act('runs');await act('detail',failed.id);
  await wait('[data-st=retry]');await act('stop');await act('decide','stop');
  await wait('#stVersion:has-text("已停止")');
  assert.equal(await p.locator('[data-st=retry]').count(),0);
  // A draft is not allowed to keep an expired or explicitly signed-out session alive.
  await act('back');await p.fill('#stName','未保存');
  await p.evaluate(()=>document.querySelector('#logout').click());
  await wait('#login [name=token]');
  assert.equal(confirms.length,4);
  assert.equal(await p.locator('#studio').count(),0);
  assert.deepEqual(errors,[]);
  console.log('Studio editor · multiline input, hidden references, navigation, legacy completion, stopped state and sign-out verified');
}finally{
  await browser?.close();await new Promise(r=>server.close(r));rmSync(dir,{recursive:true,force:true});
}
