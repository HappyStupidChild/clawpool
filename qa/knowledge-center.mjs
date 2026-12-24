import assert from 'node:assert/strict';
import {randomBytes,createHash} from 'node:crypto';
import {once} from 'node:events';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {createPoolServer} from '../lib/http.mjs';
import {launchPhone} from './phone-browser.mjs';

const root=join(import.meta.dirname,'../.local/tmp');
mkdirSync(root,{recursive:true,mode:0o700});
const temp=mkdtempSync(join(root,'qa-knowledge-'));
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
  for(const id of Object.keys(workers)){
    fleet.settings(id,{department:'market',name:'市场研究部'});
    pool.create({pin:id,agent:'main',prompt:'整理用户调研'});
    const job=pool.claim(id).job;
    pool.finish({id,jobId:job.id,lease:job.lease,ok:true,output:'已完成访谈样本整理与分类。'});
  }
  const u=pool.access.identity('admin');
  const create=(kind,title)=>pool.library.handle(u,'save',{title,kind},'req-'+key()).base;
  const base=create('company','出差与财务制度');
  const put=(name,body)=>pool.library.handle(u,'write',{base,baseRevision:1,name,body},'req-'+key());
  put('差旅报销指引.md','出差申请须在预订前完成审批。报销时附上审批记录、行程单和电子发票，返程后 10 个工作日内提交。');
  put('住宿与交通标准.md','住宿报销以实际支付金额为准，超过部门标准须先取得书面批准。同城交通请按日期汇总行程。');
  put('办公用品采购说明.txt','采购前请先确认领用库存。');
  create('company','客户服务手册');create('private','我的调研笔记');
  server.listen(0,'127.0.0.1');await once(server,'listening');
  browser=await launchPhone(temp);
  const touch=process.argv.includes('--webkit');
  const p=await browser.newPage({hasTouch:touch,viewport:{width:1400,height:960},serviceWorkers:'block'});
  const press=s=>touch?p.tap(s):p.click(s);
  const errors=[];
  p.on('pageerror',e=>errors.push(e.message));
  p.setDefaultTimeout(7500);
  const origin='http://127.0.0.1:'+server.address().port;
  await p.goto(origin+'/#knowledge/'+base);
  await p.fill('#login [name=token]',admin);await press('#login [type=submit]');
  const input=(name,value)=>p.fill('#fields [name="'+name+'"]',value);
  const save=async()=>{
    await press('#save');
    await p.waitForSelector('#editor',{state:'hidden'}).catch(async e=>{throw Error((await p.innerText('#editError'))||errors[0]||e.message);});
  };
  const act=a=>press('[data-kc="'+a+'"]');
  const wait=async selector=>p.waitForSelector(selector).catch(async e=>{throw Error(errors[0]||
    await p.textContent('#editError',{timeout:500}).catch(()=>null)||await p.textContent('#kcError',{timeout:500}).catch(()=>null)||e.message);});
  await wait('#kcQuery input');
  await p.fill('#kcQuery input','出差报销需要哪些材料？');
  await press('#kcQuery button');await wait('[data-kc="ask"]');
  for(const width of [1024,320,390,1440]){
    await p.setViewportSize({width,height:width>600?1030:890});
    await p.evaluate(()=>{document.activeElement?.blur();scrollTo(0,0);});
    await p.waitForTimeout(290);
    const bad=await p.evaluate(()=>[document.documentElement,...document.querySelectorAll('#kcRoot,#kcRoot :is(header,section,button,aside,article)')].filter(el=>el.clientWidth&&el.scrollWidth>el.clientWidth+2).map(el=>el.className||el.id||el.tagName));
    assert.deepEqual(bad,[],String(width));
    if(process.argv.includes('--preview')&&[390,1440].includes(width))
      await p.screenshot({animations:'disabled',path:join(import.meta.dirname,'../docs/images/main/knowledge-center'+(width===390?'-mobile':'')+'.png')});
  }
  await act('ask');await save();
  const job=pool.claim('mini-01').job;
  assert.match(job.prompt,/行程单/);
  pool.finish({id:'mini-01',jobId:job.id,lease:job.lease,ok:true,output:'请提供审批记录、行程单和电子发票。[1]'});
  await wait('.kcReply:has-text("请提供")');
  await act('settings');await save();
  await act('create');await input('name','人事手册');await save();
  await act('add');await p.selectOption('#fields [name=from]','text');await press('#save');
  await input('name','内部办法');await input('body','培训课程请按时参加');await save();
  await act('edit');await input('body','培训课程请提前十分钟签到');await save();
  await act('read');await wait('#kcVersion');assert.equal(await p.locator('#kcVersion option').count(),2);
  await p.selectOption('#kcVersion',{index:1});await act('revert');await save();
  await act('trash');await save();await act('bin');await act('restore');await save();
  await act('bin');await wait('[data-kc="edit"]');
  await act('add');await p.setInputFiles('#fields input[type=file]',{name:'sample.html',mimeType:'text/html',buffer:Buffer.from('<h1>试读</h1><p>会议手册</p>')});
  await press('#save');await wait('#fields textarea');
  assert.match(await p.inputValue('#fields textarea'),/会议手册/);await save();
  assert.deepEqual(errors,[]);
  console.log('PASS knowledge search, citation handoff, permissions, private library, history, trash, HTML and responsive widths');
}finally{
  await browser?.close();
  if(server.listening)await new Promise(resolve=>server.close(resolve));
  rmSync(temp,{recursive:true,force:true});
}
