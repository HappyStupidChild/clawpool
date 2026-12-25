import assert from 'node:assert/strict';
import {randomBytes,createHash} from 'node:crypto';
import {once} from 'node:events';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {createPoolServer} from '../lib/http.mjs';
import {launchPhone} from './phone-browser.mjs';

const root=join(import.meta.dirname,'../.local/tmp');
mkdirSync(root,{recursive:true,mode:0o700});
const temp=mkdtempSync(join(root,'qa-studio-'));
const key=()=>randomBytes(32).toString('base64url'),admin=key(),workers={'mini-01':key(),'mini-02':key()};
const now=Date.now();
const {server,pool,fleet}=createPoolServer({file:':memory:',admin,workers,clock:()=>now,accountingEnv:{},recoveryEnv:{}});
function beat(id){
  pool.transaction(()=>fleet.heartbeat({id,instance:'qa',mock:false,cpu:12,memory:25,slots:3,agents:['main'],tags:[],running:[],acceptsAttachments:true,chatProtocol:1,
    machine:{fingerprint:createHash('sha256').update(id).digest('hex'),hostname:id,agents:[{id:'main',name:id==='mini-01'?'市场调研员':'质量审核员'}],
      checkedAt:now,skills:[],ready:true,gateway:true,managed:true,model:'internal/research',
      delegation:{create:true,agents:false,slots:false,models:false,skills:false,upgrades:false,allowedAgents:['main'],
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
  await p.goto(origin+'/#studio');
  await p.fill('#login [name=token]',admin);await press('#login [type=submit]');
  const act=op=>press('[data-st="'+op+'"]');
  const wait=async selector=>p.waitForSelector(selector).catch(async e=>{throw Error(errors[0]||
    await p.textContent('#stError',{timeout:300}).catch(()=>null)||await p.textContent('#stAlert',{timeout:300}).catch(()=>null)||e.message);});
  const pick=async id=>press('[data-node="'+id+'"]');
  const check=async width=>{
    await p.setViewportSize({width,height:width>600?1030:920});
    await act('fit');
    if(width<=390)await act('resetZoom');
    await p.evaluate(()=>{document.activeElement?.blur();scrollTo(0,0);});
    await p.waitForTimeout(280);
    const bad=await p.evaluate(()=>[document.documentElement,...document.querySelectorAll('#studio,#stBody,#stProps,#stTop,#stCanvas,#stTools,#stProps button,#stDialog')].filter(el=>el.clientWidth&&el.scrollWidth>el.clientWidth+2).map(el=>el.className||el.id||el.tagName));
    assert.deepEqual(bad,[],String(width));
    if(process.argv.includes('--preview')&&[390,1440].includes(width))
      await p.screenshot({animations:'disabled',path:join(import.meta.dirname,'../docs/images/main/studio'+(width===390?'-mobile':'')+'.png')});
  };
  await wait('[data-node="n1"]');
  for(const width of [1024,320,390,1440])await check(width);
  if(!touch){
    const b=await p.locator('[data-node=n1]').boundingBox();
    await p.mouse.move(b.x+12,b.y+16);
    await p.mouse.down();await p.mouse.move(b.x+18,b.y+46,{steps:6});await p.mouse.up();
    const after=await p.locator('[data-node=n1]').boundingBox();
    assert.ok(after.y>b.y+20);
  }
  await act('save');await wait('#stVersion:has-text("v1")');
  await act('run');await p.fill('#stInput','异常待核对');await act('execute');await wait('[data-state=approval]');
  // Approval waits without a revision change. A successful read must clear an old network warning.
  await p.route(origin+'/api/studio/detail',r=>r.abort(),{times:1});
  await wait('#stAlert:has-text("暂未同步")');
  await p.waitForFunction(()=>!document.querySelector('#stAlert').textContent);
  await pick('n2');await act('approve');await act('decide');await wait('#stVersion:has-text("已完成")');
  await pick('n5');assert.match(await p.innerText('#stProps'),/异常待核对/);
  await act('back');await wait('#stName');
  await p.fill('#stName','异常分流二版');await act('save');await wait('#stVersion:has-text("v2")');
  await act('history');await press('[data-st=load]:last-of-type >> nth=1');await wait('#stVersion:has-text("未保存")');
  await act('save');await wait('#stVersion:has-text("v3")');
  await pick('n5');await act('single');await p.fill('#stInput','本次单独核对');await act('execute');
  await wait('#stVersion:has-text("已完成")');assert.match(await p.innerText('#stProps'),/本次单独核对/);
  await act('inbox');await press('[data-st=read] >> nth=0');await wait('[data-st=back]');
  await act('new');await wait('.stEmpty');
  await press('[data-st=add][data-key=agent]');await p.selectOption('[data-field=target]','mini-02/main');
  await press('[data-st=add][data-key=notify]');await act('unlink');
  await pick('n1');await act('link');await pick('n2');
  assert.equal(await p.locator('#stProps [data-st=unlink]').count(),1);
  await act('save');await wait('#stVersion:has-text("v1")');
  await act('market');await press('[data-st=use][data-key="1"]');
  await wait('[data-node=n1] strong:has-text("分发")');
  // Lose only the acknowledgement. The real local transaction has committed.
  await act('new');await wait('.stEmpty');
  await press('[data-st=add][data-key=notify]');
  await p.fill('#stName','网络恢复演练');
  const save=origin+'/api/studio/save',start=origin+'/api/studio/start',detail=origin+'/api/studio/detail';
  const dropFirst=async url=>{
    const writes=[];
    await p.route(url,async r=>{
      const reply=await r.fetch();
      assert.equal(reply.status(),200);
      writes.push({key:r.request().headers()['idempotency-key'],id:(await reply.json()).id});
      if(writes.length===1)return r.abort();
      await r.fulfill({response:reply});
    });
    return writes;
  };
  const versions=await dropFirst(save);
  await act('save');await wait('#stAlert:not(:empty)');
  await act('save');await wait('#stVersion:has-text("v1")');
  await p.unroute(save);
  const starts=await dropFirst(start);
  const payload='确认只写入一条站内通知';
  await act('run');await p.fill('#stInput',payload);await act('execute');
  await wait('#stError:not(:empty)');
  await act('close');await act('run');
  assert.equal(await p.inputValue('#stInput'),payload);
  await act('execute');
  await wait('#stVersion:has-text("已完成")');
  await p.unroute(start);
  for(const pair of [versions,starts]){
    assert.equal(pair.length,2);
    assert.ok(pair[0].key);
    assert.deepEqual(pair[0],pair[1]);
  }
  assert.equal(pool.sql('SELECT COUNT(*) AS n FROM studio_versions WHERE name=?').get('网络恢复演练').n,1);
  assert.equal(pool.sql('SELECT COUNT(*) AS n FROM studio_runs WHERE input=?').get(payload).n,1);
  // A successful launch with a lost detail read only needs another read.
  await act('back');await wait('#stName');await act('run');
  const changed='只查询运行详情';
  await p.fill('#stInput',changed);
  const hold=Promise.withResolvers();
  let runs=0;
  await p.route(start,async r=>{
    runs++;
    const reply=await r.fetch();
    await hold.promise;
    await r.fulfill({response:reply});
  });
  await p.route(detail,r=>r.abort(),{times:1});
  try{
    await act('execute');await wait('#stDialog[aria-busy=true]');
    assert(await p.locator('#stDialog').evaluate(el=>el.inert));
    await p.keyboard.press('Escape');
    assert(await p.isVisible('#stDialog'));
  }finally{hold.resolve();}
  await wait('#stError:has-text("已启动")');
  assert.equal(runs,1);
  await act('execute');await wait('#stVersion:has-text("已完成")');
  assert.equal(runs,1);
  assert.equal(pool.sql('SELECT COUNT(*) AS n FROM studio_runs WHERE input=?').get(changed).n,1);
  await p.unroute(start);
  assert.deepEqual(errors,[]);
  console.log('PASS studio canvas, branches, version recovery, mobile, runtime approval, single step, notification, wiring, lost acknowledgement and detail retry');
}finally{
  await browser?.close();
  if(server.listening)await new Promise(resolve=>server.close(resolve));
  rmSync(temp,{recursive:true,force:true});
}
