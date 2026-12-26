import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {launchPhone} from './phone-browser.mjs';
import {remoteFixture} from './remote-fixture.mjs';

const root=join(import.meta.dirname,'../.local/tmp');
mkdirSync(root,{recursive:true,mode:0o700});
const temp=mkdtempSync(join(root,'qa-remote-'));
const f=remoteFixture(),{admin,server}=f;
let browser;
try{
  f.submit();await f.run();
  f.grants['mini-02']=undefined;f.beat('mini-02');
  server.listen(0,'127.0.0.1');await once(server,'listening');
  browser=await launchPhone(temp);
  const touch=process.argv.includes('--webkit');
  const p=await browser.newPage({hasTouch:touch,viewport:{width:1440,height:1040},serviceWorkers:'block'});
  const press=s=>touch?p.tap(s):p.click(s);
  const errors=[];
  p.on('pageerror',e=>errors.push(e.message));
  p.setDefaultTimeout(6500);
  const origin='http://127.0.0.1:'+server.address().port;
  await p.goto(origin+'/#remote/mini-01/plugins');
  await p.fill('#login [name=token]',admin);await press('#login [type=submit]');
  const act=op=>press('[data-rc="'+op+'"]');
  const wait=async selector=>p.waitForSelector(selector).catch(async e=>{throw Error(errors[0]||
    await p.textContent('#rcStatus',{timeout:300}).catch(()=>null)||e.message);});
  const check=async width=>{
    await p.setViewportSize({width,height:width>600?1030:920});
    await p.evaluate(()=>{document.activeElement?.blur();scrollTo(0,0);});
    await p.waitForTimeout(200);
    const bad=await p.evaluate(()=>[document.documentElement,...document.querySelectorAll('#rcHome,#rcBody,#rcPane,#rcColumn,#rcTools,#rcHistory,#rcHome button,#rcConfirm')].filter(el=>el.clientWidth&&el.scrollWidth>el.clientWidth+2).map(el=>el.className||el.id||el.tagName));
    assert.deepEqual(bad,[],String(width)+' '+bad.join(','));
    if(process.argv.includes('--preview')&&[390,1440].includes(width))
      await p.screenshot({animations:'disabled',path:join(import.meta.dirname,'../docs/images/main/remote-center'+(width===390?'-mobile':'')+'.png')});
  };
  await wait('#rcItems article');
  // The fixture is in memory. Only change the recorded ID, never request a connection.
  for(const remoteId of ['123456','654321','']){
    f.p.transaction(()=>f.p.fleet.remote('mini-01',{remoteId},false));
    await p.evaluate(()=>refresh(false));
    await wait(remoteId?'#rcTools [data-peer="'+remoteId+'"]':'#rcTools .rcPair a[href="#nodes/mini-01"]');
    assert.equal(await p.locator('#rcTools a[href="#nodes/mini-01"]').count(),1);
    assert.equal(await p.locator('#rcTools [data-action="remoteQuick"]').count(),remoteId?1:0);
  }
  for(const width of [1440,1024,390,320])await check(width);
  await p.fill('#rcFilter','知识');
  assert.equal(await p.locator('#rcItems article').count(),1);
  await act('enable');await wait('#rcConfirm[open]');
  assert.match(await p.innerText('#rcConfirm'),/mini-01/);
  await act('cancel');
  await act('enable');
  const applied=p.waitForResponse(r=>r.url().endsWith('/remote/submit'));
  await act('confirm');assert.equal((await applied).status(),200);
  await wait('#rcPane .rcNotice');
  assert.equal((await f.run()).ok,true);
  assert(f.plugins['mini-01'][1].enabled);assert(!f.plugins['mini-02'][1].enabled);
  await act('refresh');await wait('[data-rc=scan]:enabled');
  await act('batch');await wait('#rcChoices');
  assert.equal(await p.locator('#rcChoices input').count(),1);
  await press('#rcChoices label');await act('confirm');await wait('#rcPane .rcNotice');
  await f.run();await act('refresh');
  await wait('#rcItems article:nth-child(2) [data-rc=disable]');
  await p.selectOption('#rcDevice','mini-02');
  await wait('#rcPane .rcNotice');
  assert.match(await p.innerText('#rcPane'),/请更新/);
  assert(await p.isDisabled('[data-rc=scan]'));
  assert.equal(await p.locator('#rcItems').count(),0);
  await p.selectOption('#rcSections','network');await wait('#rcPane h2:has-text("网络配置")');

  // An in-memory workspace receipt. No files or native apps are accessed.
  const node='mini-01',query={agent:'main',file:'IDENTITY.md'};
  const extra={share:{mode:'write',revision:'d'.repeat(64),spaces:[{agent:query.agent,mode:'write'}]}};
  f.beat(node,undefined,extra);
  const {ids:[id]}=f.submit({...f.scan(),topic:'workspace',query});
  assert.equal(f.beat(node,undefined,extra).command.id,id);
  const inventory={text:'原始内容',rows:[{title:query.file,detail:query.agent,state:'可写',ref:'a'.repeat(64),ops:['edit']}]};
  assert.equal(f.beat(node,{id,ok:true,message:'读取成功',inventory},extra).ack,id);
  await p.evaluate(()=>{location.hash='remote/mini-01/workspace'});
  await wait('[data-rc=edit]');await act('edit');await wait('#rcValue');
  const draft='我正在编写的工作区内容';
  await p.fill('#rcValue',draft);
  await p.evaluate(expires=>{
    Date.now=()=>expires+1;
    document.querySelector('#rcHome').check();
  },f.p.clock()+600_000);
  assert(await p.isVisible('#rcConfirm[open] #rcValue'));
  assert.equal(await p.inputValue('#rcValue'),draft);
  assert.match(await p.innerText('#rcError'),/已过期/);
  assert(await p.isDisabled('[data-rc=confirm]'));
  assert.equal(await p.locator('#rcPane pre').count(),0);
  await act('cancel');
  await p.waitForSelector('#rcConfirm[open]',{state:'hidden'});
  assert.equal(f.view().history[0].id,id);
  console.log('PASS workspace expiry preserves the draft for copying and rejects stale changes');
  assert.deepEqual(errors,[]);
  console.log('PASS remote inventories, grant state, confirmation, receipts, batch selection and responsive navigation');
}finally{
  await browser?.close();
  if(server.listening)await new Promise(resolve=>server.close(resolve));
  rmSync(temp,{recursive:true,force:true});
}
