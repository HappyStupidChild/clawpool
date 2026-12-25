// Exercise the actual SVG hit areas with a mouse in Chromium and WebKit.
// The only controller is disposable and all workflow steps execute locally.
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {createPoolServer} from '../lib/http.mjs';
import {launchPhone} from './phone-browser.mjs';

const root=join(import.meta.dirname,'../.local/tmp');
mkdirSync(root,{recursive:true,mode:0o700});
const tmp=mkdtempSync(join(root,'studio-wires-'));
process.env.TMPDIR=tmp;
const admin=randomBytes(32).toString('base64url');
const {server,pool}=createPoolServer({file:':memory:',accountingEnv:{},recoveryEnv:{},workers:{},admin});
let browser;
try{
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port;
  browser=await launchPhone(tmp);
  const p=await browser.newPage({viewport:{width:1600,height:1150},serviceWorkers:'block'});
  const errors=[];
  p.on('pageerror',e=>errors.push(e.message));
  p.setDefaultTimeout(7000);
  await p.route('**/*',r=>r.request().url().startsWith(origin+'/')?r.continue():r.abort());
  const act=(op,id)=>p.click('[data-st="'+op+'"]'+(id?'[data-key="'+id+'"]':''));
  const wait=async s=>p.waitForSelector(s).catch(async e=>{
    const note=await p.evaluate(()=>['stAlert','stError'].map(id=>document.getElementById(id)?.textContent).filter(Boolean).join(' '));
    throw Error(errors[0]||note||e.message);
  });
  const handle=id=>'#stPlane [data-handle="'+id+'"]';
  const wire=id=>p.locator('#stPlane svg path[data-wire="'+id+'"]');
  const shape=id=>wire(id).getAttribute('d');
  const links=async (...expected)=>{
    const actual=await p.locator('#stPlane path[data-wire]').evaluateAll(items=>items.map(x=>x.dataset.wire).sort());
    assert.deepEqual(actual,expected.sort());
  };
  const center=async selector=>{
    const box=await p.locator(selector).boundingBox();
    assert.ok(box,selector);
    return {x:box.x+box.width/2,y:box.y+box.height/2};
  };
  const shift=({x,y},dx,dy)=>({x:x+dx,y:y+dy});
  const drag=async (from,to)=>{
    await p.mouse.move(from.x,from.y);await p.mouse.down();
    await p.mouse.move(to.x,to.y,{steps:12});await p.mouse.up();
  };
  // Use an exposed part of the stroke, clear of ports, handles and the + button.
  const stroke=(id,reverse=false)=>wire(id).evaluate((path,reverse)=>{
    const length=path.getTotalLength(),matrix=path.getScreenCTM();
    for(const t of [.27,.19,.36,.12,.73,.81,.64,.88]){
      const {x,y}=path.getPointAtLength((reverse?1-t:t)*length).matrixTransform(matrix);
      if(document.elementFromPoint(x,y)===path)return {x,y};
    }
    throw Error('No interactive stroke on '+path.dataset.wire);
  },reverse);
  const select=async id=>{
    await p.click('[data-node=n1]');
    const point=await stroke(id);
    await p.mouse.click(point.x,point.y);
    await wait(handle('start'));await wait(handle('end'));
  };
  const rewire=async (id,side,target)=>{
    await select(id);
    await drag(await center(handle(side)),await center(target));
  };
  const save=async version=>{
    await act('save');await wait('#stAlert:has-text("已保存 v'+version+'")');
    const row=pool.sql('SELECT * FROM studio_versions WHERE version=?').get(version);
    return {...row,nodes:JSON.parse(row.nodes)};
  };
  const reopen=async row=>{
    await act('new');await wait('.stEmpty');
    await act('open');await act('load',row.id);
    await wait('#stVersion:has-text("v'+row.version+'")');
    await act('fit');
  };
  await p.goto(origin+'/#studio');
  await p.fill('#login [name=token]',admin);await p.click('#login [type=submit]');
  await wait('[data-node=n1]');await act('new');await wait('.stEmpty');
  await p.fill('#stName','连线调整');
  await act('add','transform');await p.fill('[data-field=template]','初审 {{input}}');
  await act('add','transform');
  const n2=await center('[data-node=n2]');
  await drag(n2,shift(n2,145,0));
  const n1=await center('[data-node=n1]');
  await p.mouse.dblclick(n1.x,n1.y+190);await act('choose','condition');
  await p.fill('[data-field=value]','通过');
  await p.click('[data-port=n3][data-branch=yes]');
  await act('add','transform');await act('add','transform');await act('fit');
  const id='n1:n2',base=['n3:n4','n4:n5'];
  await links(id,...base);

  // Inserting a bend, moving it and deleting it should be three separate edits.
  const auto=await shape(id);
  const s=await stroke(id);
  await drag(s,shift(s,0,-88));
  const bent=await shape(id);
  assert.notEqual(bent,auto);
  await act('undo');assert.equal(await shape(id),auto);
  await act('redo');assert.equal(await shape(id),bent);
  await select(id);
  const first=await center(handle(0));
  await drag(first,shift(first,44,30));
  const moved=await shape(id);
  assert.notEqual(moved,bent);
  await select(id);await p.click(handle(0));
  assert.equal(await shape(id),auto);
  await act('undo');assert.equal(await shape(id),moved);
  await act('insert',id);await act('straighten');
  assert.equal(await shape(id),auto);
  await act('undo');assert.equal(await shape(id),moved);
  await links(id,...base);

  // The click-based alternative should preserve the same undo semantics.
  await act('insert',id);await act('changeStart');
  await p.click('[data-port=n3][data-branch=no]');
  await links('n3:n2',...base);await act('undo');
  await act('insert',id);await act('changeEnd');
  await p.click('[data-node=n4]');
  await links('n1:n4',...base);await act('undo');
  await select(id);await p.keyboard.press('Delete');await links(...base);
  assert.equal(await p.locator('#stPlane [data-node]').count(),5);
  await act('undo');assert.equal(await shape(id),moved);

  // Read the saved version back through the editor, without relying on undo data.
  const old=await save(1);
  await reopen(old);assert.equal(await shape(id),moved);
  await select(id);await wait(handle(0));
  assert.ok(await p.isDisabled('[data-st=undo]'));
  await rewire(id,'end','[data-node=n1]');
  await links(id,...base);
  assert.equal(await shape(id),moved);
  assert.ok(await p.isDisabled('[data-st=undo]'),'self-link added a history entry');

  // A source can be changed to a particular output of a conditional node.
  // Retry immediately after the error, without reselecting the wire.
  await drag(await center(handle('start')),await center('[data-port=n3][data-branch=no]'));
  await links('n3:n2',...base);
  assert.equal(await p.textContent('#stAlert'),'');
  await p.click('[data-node=n2]');
  assert.equal(await p.inputValue('#stProps [data-when=n3]'),'no');
  const changed=await shape('n3:n2');
  await rewire('n3:n2','end','[data-node=n4]');
  await links('n3:n2',...base);
  assert.equal(await shape('n3:n2'),changed,'duplicate edge changed the route');
  await act('undo');await links(id,...base);assert.equal(await shape(id),moved);
  await act('redo');await links('n3:n2',...base);
  await act('undo');

  await rewire(id,'end','[data-node=n4]');
  await links('n1:n4',...base);
  const rerouted=await shape('n1:n4');
  await rewire('n1:n4','start','[data-node=n5]');
  await links('n1:n4',...base);
  assert.equal(await shape('n1:n4'),rerouted,'cycle changed the route');
  const latest=await save(2);
  await reopen(latest);await links('n1:n4',...base);
  assert.equal(await shape('n1:n4'),rerouted);
  assert.deepEqual(latest.nodes.find(n=>n.id==='n2').from,[]);
  assert.deepEqual(latest.nodes.find(n=>n.id==='n4').from.map(e=>e.id).sort(),['n1','n3']);
  assert.deepEqual(JSON.parse(pool.sql('SELECT nodes FROM studio_versions WHERE id=?').get(old.id).nodes),old.nodes);

  // The runtime must consume the new upstreams, independent of the bend geometry.
  await act('run');await p.fill('#stInput','通过');await act('execute');
  await wait('#stVersion:has-text("已完成")');
  const row=pool.sql('SELECT id FROM studio_runs WHERE versionId=?').get(latest.id);
  const result=pool.studio.row(row.id).states;
  assert.equal(result.n2.output,'通过');
  assert.deepEqual(result.n5.output.split('\n\n').sort(),['初审 通过','通过'].sort());
  assert.equal(await p.locator('#stPlane [data-handle]').count(),0);
  if(process.argv.includes('--screenshots')){
    await p.setViewportSize({width:1660,height:840});
    await act('market');await act('use','0');await act('expand');
    await act('minus');await act('minus');
    const last=await center('[data-node=n5]');
    await drag(last,shift(last,133,0));
    await p.click('[data-node=n5]');await act('fit');
    const pair='n4:n5',start=await center('[data-port=n4]'),end=await center('[data-node=n5]');
    await drag(await stroke(pair),shift(start,62,-100));
    await drag(await stroke(pair,true),shift(end,-152,-100));
    await wait(handle(1));
    await p.mouse.move(0,0);
    await p.evaluate(()=>document.activeElement?.blur());
    await p.screenshot({path:join(import.meta.dirname,'../docs/images/studio-wires.png'),animations:'disabled'});
  }
  assert.deepEqual(errors,[]);
  console.log('PASS wire bends, rerouting, invalid drops, history, persistence and execution');
}finally{
  await browser?.close();
  if(server.listening)await new Promise(resolve=>server.close(resolve));
  rmSync(tmp,{recursive:true,force:true});
}
