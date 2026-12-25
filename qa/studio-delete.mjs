// A selected wire must never inherit the destructive action for the last node.
// Use a disposable controller and local transforms, without workers or integrations.
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {createPoolServer} from '../lib/http.mjs';
import {launchPhone} from './phone-browser.mjs';

const root=join(import.meta.dirname,'../.local/tmp');
mkdirSync(root,{recursive:true,mode:0o700});
const tmp=mkdtempSync(join(root,'studio-delete-'));
process.env.TMPDIR=tmp;
const admin=randomBytes(32).toString('base64url');
const {server,pool}=createPoolServer({file:':memory:',accountingEnv:{},recoveryEnv:{},workers:{},admin});
let browser;
try{
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port;
  browser=await launchPhone(tmp);
  const p=await browser.newPage({viewport:{width:1600,height:1050},serviceWorkers:'block'});
  const errors=[];
  p.on('pageerror',e=>errors.push(e.message));
  p.setDefaultTimeout(6500);
  await p.route('**/*',r=>r.request().url().startsWith(origin+'/')?r.continue():r.abort());
  const act=(op,id)=>p.click('[data-st="'+op+'"]'+(id?'[data-key="'+id+'"]':''));
  const wait=async s=>p.waitForSelector(s).catch(async e=>{
    const note=await p.evaluate(()=>['stAlert','stError'].map(id=>document.getElementById(id)?.textContent).filter(Boolean).join(' '));
    throw Error(errors[0]||note||e.message);
  });
  const toolbar='#stEdit [data-st=deleteNodes]';
  const nodes=['n1','n2','n3'],wire='n1:n2',remaining=['n2:n3'],chain=[wire,...remaining];
  const graph=async (edges,ids=nodes)=>{
    const actual=await p.locator('#stPlane').evaluate(el=>({
      nodes:Array.from(el.querySelectorAll('[data-node]'),n=>n.dataset.node).sort(),
      wires:Array.from(el.querySelectorAll('path[data-wire]'),n=>n.dataset.wire).sort()
    }));
    assert.deepEqual(actual,{nodes:ids,wires:edges});
  };
  const selectWire=async ()=>{
    // Hit the stroke itself. The + button opens a different command.
    const point=await p.locator('path[data-wire="'+wire+'"]').evaluate(path=>{
      for(const t of [.27,.73,.2,.8,.35,.65]){
        const {x,y}=path.getPointAtLength(t*path.getTotalLength()).matrixTransform(path.getScreenCTM());
        if(document.elementFromPoint(x,y)===path)return {x,y};
      }
      throw Error('No interactive part of the stroke');
    });
    await p.mouse.click(point.x,point.y);
    await wait('[data-handle=start]');
  };
  const save=async version=>{
    await act('save');await wait('#stAlert:has-text("已保存 v'+version+'")');
    const row=pool.sql('SELECT id,nodes FROM studio_versions WHERE version=?').get(version);
    return {id:row.id,nodes:JSON.parse(row.nodes)};
  };
  const checkDisconnected=async source=>{
    await graph(remaining);
    assert.equal(await p.locator('#stPlane [data-handle]').count(),0,source);
    assert.equal(await p.locator('#stPlane [data-node][aria-pressed=true]').count(),0,source);
    assert.ok(await p.isDisabled(toolbar),source+' left a destructive action enabled');
    // A second Delete on the focused board must not remove a former endpoint.
    await p.focus('#stView');await p.keyboard.press('Delete');
    await graph(remaining);
  };
  const checkHistory=async source=>{
    await checkDisconnected(source);
    await act('undo');await graph(chain);
    await act('redo');await checkDisconnected(source+' after redo');
    await act('undo');await graph(chain);
  };
  await p.goto(origin+'/#studio');
  await p.fill('#login [name=token]',admin);await p.click('#login [type=submit]');
  await wait('[data-node=n1]');await act('new');await wait('.stEmpty');
  await p.fill('#stName','断开连线并保留节点');
  for(const id of nodes){
    await act('add','transform');
    await p.fill('#stProps [data-field=name]',id+' 售后服务团队季度统计与跨部门月度综合复核报告');
    await p.fill('#stProps [data-field=template]',id+' {{data}}');
  }
  await act('fit');await graph(chain);
  const original=await save(1);

  // rc.106 lost n1 here. Check the resulting graph before the toolbar label.
  await p.click('[data-node=n1]');await selectWire();
  const label=await p.textContent(toolbar);
  await p.click(toolbar);
  await graph(remaining);
  assert.equal(label,'断开连线');
  await checkHistory('toolbar');

  await p.click('[data-node=n1]');await act('insert',wire);await act('disconnect');
  await checkHistory('wire menu');
  await p.click('[data-node=n2]');await act('unlink','n1');
  await checkHistory('upstream list');
  for(const width of [1600,390,320]){
    await p.setViewportSize({width,height:844});
    await p.click('[data-node=n2]');await act('fit');
    await p.locator('#stView').scrollIntoViewIfNeeded();await selectWire();
    assert.equal(await p.locator('#stPlane [data-node][aria-pressed=true]').count(),0);
    assert.equal(await p.textContent(toolbar),'断开连线');
    assert.ok(await p.isDisabled('#stEdit [data-st=copyNodes]'));
    assert.deepEqual(await p.evaluate(()=>[document.documentElement,...document.querySelectorAll(
      '#stBody,#stCanvas,#stProps,#stEdit,#stEdit button,#stHint,#stProps .stEnds,#stProps button'
    )].filter(e=>e.clientWidth&&e.scrollWidth>e.clientWidth+2).map(e=>e.id||e.dataset.st||e.tagName)),[],width+'px');
    await p.click('#stProps [data-st=disconnectWire]');
    await checkHistory('wire panel '+width+'px');
  }
  await p.setViewportSize({width:1600,height:1050});await act('fit');

  for(const key of ['Delete','Backspace']){
    await p.click('[data-node=n1]');await selectWire();
    await p.keyboard.press(key);await p.keyboard.press(key);
    await checkHistory(key);
  }

  // A wire also replaces a previous group selection, not just a single card.
  await p.click('[data-node=n1]');await act('multi');await p.click('[data-node=n3]');
  await selectWire();await p.click(toolbar);await checkDisconnected('previous group');
  const changed=await save(2);
  assert.deepEqual(changed.nodes,original.nodes.map(n=>n.id==='n2'?{...n,from:[]}:n));
  assert.deepEqual(JSON.parse(pool.sql('SELECT nodes FROM studio_versions WHERE id=?').get(original.id).nodes),original.nodes);
  await act('new');await wait('.stEmpty');
  await act('open');await act('load',changed.id);await wait('#stVersion:has-text("v2")');
  await graph(remaining);
  for(const id of nodes){
    await p.click('[data-node="'+id+'"]');
    assert.equal(await p.inputValue('#stProps [data-field=template]'),id+' {{data}}');
  }

  // Explicit single and group deletion must still remove the chosen nodes.
  await p.click('[data-port=n1]');await p.click('[data-node=n2]');
  await graph(chain);
  await p.click('[data-node=n2]');await p.click(toolbar);
  await graph([],['n1','n3']);await act('undo');await graph(chain);
  await p.click('[data-node=n1]');await act('multi');await p.click('[data-node=n2]');
  assert.equal(await p.locator('#stPlane [data-node][aria-pressed=true]').count(),2);
  await p.click(toolbar);await graph([],['n3']);
  await act('undo');await graph(chain);await act('redo');await graph([],['n3']);
  assert.deepEqual(errors,[]);
  console.log('PASS wire deletion entry points, repeated keys, saved graphs and explicit node deletion');
}finally{
  await browser?.close();
  if(server.listening)await new Promise(resolve=>server.close(resolve));
  rmSync(tmp,{recursive:true,force:true});
}
