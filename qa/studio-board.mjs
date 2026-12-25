// Real editor and local transforms, using an empty, disposable controller.
// No workers, model services, webhook endpoints or external notifications.
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {createPoolServer} from '../lib/http.mjs';
import {launchPhone} from './phone-browser.mjs';

const root=join(import.meta.dirname,'../.local/tmp');
mkdirSync(root,{recursive:true,mode:0o700});
const tmp=mkdtempSync(join(root,'studio-board-'));
process.env.TMPDIR=tmp;
const admin=randomBytes(32).toString('base64url');
const {server,pool}=createPoolServer({file:':memory:',accountingEnv:{},recoveryEnv:{},workers:{},admin});
let browser;
try{
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port;
  browser=await launchPhone(tmp);
  const touch=process.argv.includes('--webkit');
  const p=await browser.newPage({viewport:{width:1440,height:1024},hasTouch:touch,serviceWorkers:'block'});
  const errors=[];
  p.on('pageerror',e=>errors.push(e.message));
  p.setDefaultTimeout(7500);
  await p.route('**/*',r=>r.request().url().startsWith(origin+'/')?r.continue():r.abort());
  const press=s=>touch?p.tap(s):p.click(s);
  const act=(op,id)=>press('[data-st="'+op+'"]'+(id?'[data-key="'+id+'"]':''));
  const pick=id=>press('[data-node="'+id+'"]');
  const wait=async s=>p.waitForSelector(s).catch(async e=>{
    const note=await p.evaluate(()=>['stAlert','stError'].map(id=>document.getElementById(id)?.textContent).filter(Boolean).join(' '));
    throw Error(errors[0]||note||e.message);
  });
  const graph=async (count,links)=>{
    assert.equal(await p.locator('#stPlane [data-node]').count(),count);
    const actual=await p.locator('#stPlane [data-st=insert]').evaluateAll(items=>items.map(x=>x.dataset.key).sort());
    assert.deepEqual(actual,links.slice().sort());
  };
  const select=mode=>p.selectOption('#stProps [data-field=mode]',mode);
  const write=(field,text)=>p.fill('#stProps [data-field="'+field+'"]',text);
  await p.goto(origin+'/#studio');
  await p.fill('#login [name=token]',admin);await press('#login [type=submit]');
  await wait('[data-node=n1]');
  await act('new');await wait('.stEmpty');
  assert(await p.isDisabled('[data-st=undo]'));
  await p.fill('#stName','工单摘要');
  await act('add','transform');
  assert.equal(await p.inputValue('[data-field=mode]'),'template');
  await act('add','notify');
  await write('template','已收到 {{n1}}');
  await graph(2,['n1:n2']);

  // Disconnect an edge, then restore it via a desktop pointer or a touch port.
  await act('insert','n1:n2');await act('disconnect');await graph(2,[]);
  await act('check');await wait('#stDialog [data-st=locate]');await act('locate');
  if(touch){
    await press('[data-port=n1]');await pick('n2');
  }else{
    const port=await p.locator('[data-port=n1]').boundingBox();
    const dest=await p.locator('[data-node=n2]').boundingBox();
    await p.mouse.move(port.x+port.width/2,port.y+port.height/2);
    await p.mouse.down();
    await p.mouse.move(dest.x+dest.width/2,dest.y+dest.height/2,{steps:12});
    await p.mouse.up();
  }
  await graph(2,['n1:n2']);
  await act('insert','n1:n2');await act('choose','transform');
  const chain=['n1:n3','n3:n2'];
  await graph(3,chain);
  await pick('n2');
  assert.equal(await p.inputValue('[data-field=template]'),'已收到 {{n3}}');
  assert.equal(await p.locator('#stProps [data-st=unlink]').getAttribute('data-key'),'n3');
  await act('undo');await graph(2,['n1:n2']);
  await pick('n2');
  assert.equal(await p.inputValue('[data-field=template]'),'已收到 {{n1}}');
  await act('redo');await graph(3,chain);
  await act('arrange');
  const xy=await p.locator('#stPlane [data-node]').evaluateAll(nodes=>Object.fromEntries(
    nodes.map(n=>[n.dataset.node,{x:n.offsetLeft,w:n.offsetWidth}])));
  assert.ok(xy.n1.x+xy.n1.w<xy.n3.x&&xy.n3.x+xy.n3.w<xy.n2.x);

  // Tapping the edge menu works without precision dragging, including on touch.
  await act('insert','n3:n2');await act('changeStart');await pick('n1');
  await graph(3,['n1:n3','n1:n2']);
  await pick('n2');
  assert.equal(await p.inputValue('[data-field=template]'),'已收到 {{n1}}');
  await act('undo');await graph(3,chain);
  await act('insert','n3:n2');await act('changeEnd');await pick('n1');
  await graph(3,chain);
  await wait('#stAlert:has-text("循环")');
  await pick('n2');
  // Multi-copy preserves internal connections, with the original source shared.
  await pick('n2');await act('multi');await pick('n3');
  assert.equal(await p.locator('[data-node][aria-pressed=true]').count(),2);
  await act('copyNodes');
  const shared=[...chain,'n1:n5','n5:n4'];
  await graph(5,shared);
  assert.equal(await p.locator('[data-node][aria-pressed=true]').count(),2);
  await act('deleteNodes');await graph(3,chain);
  await act('undo');await graph(5,shared);
  await pick('n4');
  assert.equal(await p.inputValue('[data-field=template]'),'已收到 {{n5}}');
  await act('redo');await graph(3,chain);
  await pick('n1');
  await select('replace');await write('value','原文');await write('replacement','更新');
  await select('json');await write('value','items.0.title');
  assert.equal(await p.locator('[data-field=replacement]').count(),0);
  await pick('n3');await select('trim');
  await act('expand');await wait('#studio.stWide');await act('expand');
  assert.equal(await p.locator('#studio.stWide').count(),0);
  for(const width of [1366,900,390,320]){
    await p.setViewportSize({width,height:920});
    await act('fit');
    assert.deepEqual(await p.evaluate(()=>[document.documentElement,...document.querySelectorAll(
      '#stBody,#stCanvas,#stProps,#stEdit button,#stHint')].filter(n=>n.clientWidth&&n.scrollWidth>n.clientWidth+2)
      .map(n=>n.id||n.dataset.st||n.nodeName)),[],width+'px');
  }
  await p.setViewportSize({width:1366,height:960});await act('fit');
  async function execute(source,expected){
    await act('run');await p.fill('#stInput',source);await act('execute');
    await wait('#stVersion:has-text("已完成")');
    assert.equal(await p.locator('#stPlane [data-state=done]').count(),3);
    await pick('n2');
    assert.equal(await p.locator('#stProps pre').last().textContent(),expected);
    const row=pool.sql('SELECT id,versionId FROM studio_runs WHERE input=?').get(source);
    const nodes=JSON.parse(pool.sql('SELECT nodes FROM studio_versions WHERE id=?').get(row.versionId).nodes);
    assert.deepEqual(nodes.find(n=>n.id==='n2').from,[{id:'n3'}]);
    assert.deepEqual(nodes.find(n=>n.id==='n3').from,[{id:'n1'}]);
    assert.equal(pool.studio.row(row.id).states.n2.output,expected);
    assert.equal(pool.sql('SELECT COUNT(*) AS n FROM studio_messages WHERE run=? AND step=?').get(row.id,'n2').n,1);
  }
  await execute(JSON.stringify({items:[{title:'  售后回访  '}]}),'已收到 售后回访');
  await act('back');await wait('#stName');await pick('n1');
  await select('replace');await write('value','申请');await write('replacement','审核');
  await pick('n3');await select('template');await write('template','优先处理 {{n1}}');
  await execute('退款申请','已收到 优先处理 退款审核');
  assert.equal(pool.sql('SELECT COUNT(*) AS n FROM jobs').get().n,0);
  await act('back');await wait('#stName');
  await p.setViewportSize({width:1440,height:1024});
  await act('new');await wait('.stEmpty');
  assert(await p.isDisabled('[data-st=undo]'));

  await p.fill('#stName','自动分流');
  await act('add','condition');
  await write('value','ok');
  await press('[data-port=n1][data-branch=yes]');
  await act('add','notify');
  await write('template','处理 {{n1}}');
  if (touch) {
    await press('[data-port=n1][data-branch=no]');
    await act('add','notify');
  }else{
    const port=await p.locator('[data-port=n1][data-branch=no]').boundingBox();
    const dest=await p.locator('#stView').boundingBox();
    await p.mouse.move(port.x+port.width/2,port.y+port.height/2);
    await p.mouse.down();
    await p.mouse.move(dest.x+390,dest.y+340,{steps:12});
    await p.mouse.up();
    await act('choose','notify');
  }
  await write('template','归档 {{n1}}');
  await graph(3,['n1:n2','n1:n3']);
  await press('[data-port=n3]');await pick('n1');
  await wait('#stAlert:has-text("循环")');
  await graph(3,['n1:n2','n1:n3']);
  await act('run');await p.fill('#stInput','无匹配');await act('execute');
  await wait('#stVersion:has-text("已完成")');
  assert.equal(await p.getAttribute('[data-node=n2]','data-state'),'skipped');
  assert.equal(await p.getAttribute('[data-node=n3]','data-state'),'done');
  assert.deepEqual(errors,[]);
  console.log('PASS board wiring, insertion, undo/redo, arrangement, multi-edit, transforms and local notifications');
}finally{
  await browser?.close();
  if(server.listening)await new Promise(resolve=>server.close(resolve));
  rmSync(tmp,{recursive:true,force:true});
}
