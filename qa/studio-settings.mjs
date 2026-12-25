// Exercise the 15 node editors against one disposable controller. The graph
// is saved and read back, never started. No model, endpoint or worker is called.
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {master} from '../lib/access.mjs';
import {createPoolServer} from '../lib/http.mjs';
import {endpoints,types} from '../lib/studio-plan.mjs';
import {launchPhone} from './phone-browser.mjs';

const root=join(import.meta.dirname,'../.local/tmp');
mkdirSync(root,{recursive:true,mode:0o700});
const tmp=mkdtempSync(join(root,'studio-settings-'));
process.env.TMPDIR=tmp;
const key=()=>randomBytes(32).toString('base64url');
const admin=key(),clock=Date.now(),workers={'qa-mini':key()};
const {server,pool,fleet}=createPoolServer({file:':memory:',admin,workers,clock:()=>clock,accountingEnv:{},recoveryEnv:{}});
let browser;
try{
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port;
  fleet.heartbeat({id:'qa-mini',instance:'qa',mock:false,cpu:4,memory:16,slots:2,agents:['main'],tags:[],running:[],chatProtocol:1,
    machine:{fingerprint:'a'.repeat(64),hostname:'qa-mini',agents:[
      {id:'main',name:'质量审核员',skills:[{name:'browser',enabled:true,eligible:true}]}
    ],checkedAt:clock,skills:[],ready:true,gateway:true,managed:true}});
  const kb=data=>pool.library.handle(master,'save',{kind:'company',...data},randomUUID());
  const {base}=kb({title:'审核手册'});
  kb({title:'另一本手册'});
  const space=pool.drive.spaces(master)[0].id;
  const folder=pool.drive.create(master,{space,name:'季度资料'},'folder').id;
  const file=pool.drive.create(master,{space,name:'汇总说明.txt'},'file',Buffer.from('测试文档'));
  const child=pool.studio.handle(master,'save',{name:'行内处理',nodes:[
    {id:'n1',type:'transform',name:'清理空白',x:30,y:30,from:[],mode:'trim'}
  ]},randomUUID());
  pool.modelCenter.save(master,{label:'本地测试渠道',provider:'local',base:origin+'/v1',devices:[],enabled:true,models:['summary']});
  const model=pool.studio.list(master,{}).choices.model.find(x=>x.id.endsWith('/summary')).id;
  const setEndpoint=path=>{
    pool.studio.endpoints=endpoints(JSON.stringify([
      {id:'delivery',name:'送审记录',url:origin+path},{id:'other',name:'其他记录',url:origin+'/other'}
    ]));
  };
  setEndpoint('/delivery');
  browser=await launchPhone(tmp);
  const desktop={width:1600,height:1050};
  const touch=process.argv.includes('--webkit')&&!process.argv.includes('--mouse');
  const p=await browser.newPage({viewport:desktop,...(touch?{hasTouch:true}:{}),serviceWorkers:'block'});
  const errors=[];
  p.on('pageerror',e=>errors.push(e.message));
  p.setDefaultTimeout(6500);
  await p.route('**/*',r=>r.request().url().startsWith(origin+'/')?r.continue():r.abort());
  const press=s=>touch?p.tap(s):p.click(s);
  const act=(op,id)=>press('[data-st="'+op+'"]'+(id?'[data-key="'+id+'"]':''));
  const wait=async s=>p.waitForSelector(s).catch(async e=>{
    const note=await p.evaluate(()=>['stAlert','stError'].map(id=>document.getElementById(id)?.textContent).filter(Boolean).join(' '));
    throw Error(errors[0]||note||e.message);
  });
  const pick=id=>press('[data-node="'+id+'"]');
  const field=k=>'#stProps [data-field="'+k+'"]';
  const read=k=>p.inputValue(field(k));
  const write=(k,v)=>p.fill(field(k),String(v));
  const choose=(k,v)=>p.selectOption(field(k),String(v));
  const mode=v=>choose('mode',v);
  const target=v=>choose('target',v);
  const verify=async fields=>{
    for(const [k,v] of Object.entries(fields))assert.equal(await read(k),String(v),k);
  };
  const ids=new Map(),names=new Map();
  const add=async (type,name)=>{
    await act('add',type);
    const id='n'+(ids.size+1);
    await wait('[data-node="'+id+'"][aria-pressed=true]');
    await write('name',name);ids.set(type,id);names.set(type,name);
  };
  const locate=async id=>{
    await act('check');
    await wait('#stDialog [data-st=locate][data-key="'+id+'"]');
    await act('locate',id);await wait('[data-node="'+id+'"][aria-pressed=true]');
  };
  const verifyPlan=async ()=>{
    await act('check');await wait('#stDialog[open]');
    const result=await p.innerText('#stDialog');
    assert.match(result,/调度端已核对/);
    assert.equal(await p.locator('#stDialog [data-st=locate]').count(),0,result);
    await act('close');
  };
  const refresh=async ()=>{
    await act('refreshResources');
    await wait('#stBody:not([aria-busy=true])');
  };
  const order=()=>p.locator('#stProps [data-st=unlink]').evaluateAll(items=>items.map(x=>x.dataset.key));
  const delay=async ()=>{
    const unit=await p.inputValue('#stProps [data-unit]');
    return Number(await read('value'))*({s:1,m:60,h:3600,d:86400})[unit];
  };

  await p.goto(origin+'/#studio');
  await p.fill('#login [name=token]',admin);await press('#login [type=submit]');
  await wait('[data-node=n1]');await act('new');await wait('.stEmpty');
  const flow='季度复核设置';
  await p.fill('#stName',flow);
  await add('parallel','分发复核材料');await write('template','复核 {{input}}');
  await add('agent','核对文本');await target('qa-mini/main');
  await choose('priority',7);await write('timeoutSec',120);
  await pick('n1');await add('browser','核对公开资料');await target('qa-mini/main/browser');
  await choose('priority',3);await write('timeoutSec',300);
  await add('join','合并结果');await p.selectOption('#stSource','n2');
  assert.deepEqual(await order(),['n3','n2']);
  await act('sourceUp','n2');assert.deepEqual(await order(),['n2','n3']);
  await act('sourceDown','n2');assert.deepEqual(await order(),['n3','n2']);
  await act('sourceUp','n2');await write('separator','\\n汇总\\n');

  await add('transform','整理结果');
  await mode('replace');await write('value','原文');await write('replacement','更新');
  await mode('json');await write('value','items..title');await pick('n1');await locate('n5');
  await write('value','items.0.title');await mode('replace');await verify({value:'原文',replacement:'更新'});
  await mode('json');await verify({value:'items.0.title'});await mode('replace');
  await add('condition','按关键词分流');await write('value','重要');
  await mode('missing');assert.equal(await p.locator(field('value')).count(),0);
  await mode('contains');await verify({value:'重要'});
  await add('approval','人工确认');await write('template','核对 {{n6}}');
  await pick('n6');await press('[data-port=n6][data-branch=no]');
  await add('notify','站内提醒');await write('template','提醒 {{data}}');
  await add('timer','稍后再处理');
  const unit='#stProps [data-unit]';
  assert.equal(await p.inputValue(unit),'s');await verify({value:60});
  await p.selectOption(unit,'m');await verify({value:1});await write('value',2);
  assert.equal(await delay(),120);
  await mode('at');await write('at','2035-01-12T10:30');
  await mode('delay');assert.equal(await delay(),120);
  await mode('at');assert.ok((await read('at')).startsWith('2035-01-12T10:30'));
  await mode('delay');

  // Revisions and destination bindings can change under the same resource ID.
  await add('knowledge','查制度');await target(base);await choose('topK',3);
  await refresh();await verify({target:base,topK:3});
  kb({id:base,revision:1,title:'审核手册第二版'});
  await refresh();await verify({target:'',topK:3});
  await pick('n1');await locate('n10');await target(base);
  await add('model','提取摘要');await target(model);
  const system='仅依据提供的材料归纳。\n先列依据，再列结论。';
  await write('system',system);await write('template','归纳 ');await act('var','data');
  await refresh();await verify({target:model,system,template:'归纳 {{data}}'});
  await add('http','登记记录');await target('delivery');await refresh();
  await verify({target:'delivery'});setEndpoint('/revised');await refresh();
  await verify({target:''});await target('delivery');
  await add('file','整理档案');await target(file.version);
  await mode('save');await choose('space',space);await choose('folder',folder);
  const filename='复核-{{run}}.txt';
  await write('filename',filename);await write('template','归档 {{data}}');
  await mode('read');await verify({target:file.version});
  await mode('copy');await target(file.version);await choose('space',space);await choose('folder',folder);
  await write('filename','副本-{{run}}.txt');
  await mode('save');await verify({space,folder,filename,template:'归档 {{data}}'});
  await add('subflow','固定子流程');await target(child.id);
  await add('loop','逐行处理');await target(child.id);await choose('limit',4);await write('separator',' | ');
  await refresh();await verify({target:child.id,limit:4,separator:' | '});
  assert.deepEqual([...ids.keys()].sort(),[...types].sort());
  await verifyPlan();await act('save');await wait('#stAlert:has-text("已保存 v1")');
  await verifyPlan();
  const row=pool.sql('SELECT id,nodes FROM studio_versions WHERE name=?').get(flow);
  const stored=JSON.parse(row.nodes);
  assert.equal(stored.length,15);
  const node=t=>stored.find(n=>n.type===t);
  for(const [type,id] of ids){
    assert.equal(node(type).id,id);
    assert.equal(node(type).name,names.get(type));
    if(node(type).target)assert.ok(node(type).guard);
  }
  assert.equal(node('join').separator,'\n汇总\n');
  assert.deepEqual(node('join').from.map(x=>x.id),['n2','n3']);
  assert.equal(node('loop').limit,4);assert.equal(node('loop').separator,' | ');
  assert.equal(node('knowledge').topK,3);assert.equal(node('knowledge').guard,'2');
  assert.equal(node('http').guard,pool.studio.endpoints.get('delivery').guard);
  assert.equal(node('timer').value,'120');
  assert.equal(node('approval').from[0].when,'yes');assert.equal(node('notify').from[0].when,'no');
  assert.equal(node('model').system,system);
  assert.equal(node('file').target,undefined);
  assert.equal(node('agent').priority,7);assert.equal(node('browser').timeoutSec,300);

  const expected={
    parallel:{template:'复核 {{input}}'},agent:{target:'qa-mini/main',priority:7,timeoutSec:120},
    browser:{target:'qa-mini/main/browser',priority:3,timeoutSec:300},join:{separator:'\\n汇总\\n'},
    transform:{mode:'replace',value:'原文',replacement:'更新'},condition:{mode:'contains',value:'重要'},
    approval:{template:'核对 {{n6}}'},notify:{template:'提醒 {{data}}'},timer:{mode:'delay'},
    knowledge:{target:base,topK:3},model:{target:model,system,template:'归纳 {{data}}'},http:{target:'delivery'},
    file:{mode:'save',space,folder,filename,template:'归档 {{data}}'},subflow:{target:child.id},
    loop:{target:child.id,limit:4,separator:' | '}
  };
  await act('new');await wait('.stEmpty');await act('open');await act('load',row.id);await wait('#stVersion:has-text("v1")');
  for(const width of [desktop.width,390,320]){
    await p.setViewportSize({width,height:940});await act('fit');
    for(const [type,id] of ids){
      await pick(id);await verify({name:names.get(type),...expected[type]});
      if(type==='timer')assert.equal(await delay(),120);
      if(type==='join')assert.deepEqual(await order(),['n2','n3']);
      assert.deepEqual(await p.evaluate(()=>[document.documentElement,...document.querySelectorAll(
        '#stBody,#stCanvas,#stEdit button,#stProps,#stProps fieldset,#stProps button,#stProps section,#stProps label,#stHint'
      )].filter(e=>e.clientWidth&&e.scrollWidth>e.clientWidth+2).map(e=>e.id||e.dataset.st||e.className||e.tagName)),[],type+' '+width+'px');
    }
  }
  assert.doesNotMatch(await p.innerText('#stVersion'),/未保存/);
  if(process.argv.includes('--screenshots')){
    // Save a compact 15-node example through the same controller. Four
    // parallel paths fit at normal zoom, with the merge order in view.
    const layout=[
      [1,0,1.5],[2,1,0,1],[3,1,1,1],[10,1,2,1],[9,1,3,1],
      [4,2,.5,2,3],[11,2,2,10],[14,2,3,9],
      [6,3,.5,4],[5,3,2,11],[15,3,3,14],
      [7,4,0,6],[8,4,1,-6],[13,4,2,5],[12,4,3,15]
    ];
    const nodes=layout.map(([id,col,line,...sources])=>({
      ...stored.find(n=>n.id==='n'+id),x:32+col*263,y:56+line*166,
      from:sources.map(i=>({id:'n'+Math.abs(i),...(Math.abs(i)===6?{when:i>0?'yes':'no'}:{})}))
    }));
    const example=pool.studio.handle(master,'save',{name:'样例 · 季度资料复核与归档',nodes},randomUUID());
    await p.setViewportSize({width:1820,height:960});
    await act('open');await act('load',example.id);await wait('#stVersion:has-text("v1")');
    await act('expand');await pick('n4');await act('fit');
    await verifyPlan();await p.mouse.move(0,0);
    await p.evaluate(()=>{document.activeElement?.blur();document.querySelector('#stProps').scrollTop=0;});
    await p.screenshot({path:join(import.meta.dirname,'../docs/images/studio-settings.png'),animations:'disabled'});
  }
  assert.equal(pool.sql('SELECT COUNT(*) AS n FROM studio_runs').get().n,0);
  assert.equal(pool.sql('SELECT COUNT(*) AS n FROM jobs').get().n,0);
  assert.deepEqual(errors,[]);
  console.log('PASS all 15 editors, mode drafts, validation, resource refresh, save/reopen and responsive layout');
}finally{
  await browser?.close();
  if(server.listening)await new Promise(resolve=>server.close(resolve));
  rmSync(tmp,{recursive:true,force:true});
}
