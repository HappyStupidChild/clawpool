import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';
import {inspectClaw} from '../lib/claw-config.mjs';
import {launchPhone} from './phone-browser.mjs';
import {mkdtempSync,rmSync,mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import assert from 'node:assert/strict';
const root=join(import.meta.dirname,'../.local/tmp');
mkdirSync(root,{recursive:true});
const tmp=mkdtempSync(join(root,'qa-models-')),key=()=>randomBytes(32).toString('hex');
const admin=key(),workers={'mini-00':key(),'mini-01':key()};
const {server,fleet,pool}=createPoolServer({admin,file:':memory:',workers,observerKey:key(),accountingEnv:{},recoveryEnv:{}});
const base='https://gateway.example.invalid/v1';
let browser;
try{
  for(const id of Object.keys(workers))pool.transaction(()=>fleet.heartbeat({id,instance:'qa',mock:false,cpu:12,memory:15,slots:2,agents:['main'],tags:[],running:[],
    machine:{fingerprint:key(),hostname:id,delegation:{create:false,agents:false,slots:false,skills:false,models:false,upgrades:false,
        allowedModels:['team/research','team/fast'],allowedAgents:['main'],availableModels:[],allowedSkills:[],removable:[]},
      agents:[{id:'main',name:'市场分析师',model:'team/research'}],ready:true,managed:true,skills:[],gateway:true,checkedAt:Date.now(),
      configuration:{protocol:1,revision:key(),checkedAt:Date.now(),writable:true,publicKey:'',reason:'',
        permissions:{runtime:true,mac:false,providers:[{id:'team',urls:[base],keys:false}]},models:['team/research','team/fast'],
        claw:inspectClaw({models:{providers:{team:{baseUrl:base,api:'openai-completions',models:[{id:'research'},{id:'fast'}]}}}})}}}));
  server.listen(0,'127.0.0.1');await once(server,'listening');
  browser=await launchPhone(tmp);
  const touch=process.argv.includes('--webkit'),errors=[];
  const p=await browser.newPage({viewport:{width:1440,height:960},hasTouch:touch,serviceWorkers:'block'});
  p.setDefaultTimeout(5000);
  p.on('pageerror',e=>{errors.push(e.message);console.error(e.message);});
  const press=s=>touch?p.tap(s):p.click(s);
  const act=(a,key='')=>press('[data-mc="'+a+'"]'+(key?'[data-key="'+key+'"]':''));
  const close=()=>p.waitForSelector('#editor',{state:'hidden'});
  const save=async()=>{await press('#save');await close();};
  await p.goto('http://127.0.0.1:'+server.address().port+'/#models');
  await p.fill('#login [name=token]',admin);await press('#login [type=submit]');
  await p.waitForSelector('.mcEmpty');
  await act('new');
  for(const [field,value] of Object.entries({label:'企业推理服务',provider:'team',base,models:'research\nfast'}))await p.fill('#fields [name='+field+']',value);
  for(const id of Object.keys(workers))await press('#fields [value="'+id+'"]');
  await save();
  await p.waitForSelector('.mcCard');
  await act('route','general');
  await press('#mcAppend');await p.selectOption('#mcPick','1');await press('#mcAppend');
  await press('[data-up="1"]');await save();
  assert((await p.textContent('.mcRoute')).includes('team/fast → team/research'));
  if(process.argv.includes('--preview'))await p.waitForSelector('#toast',{state:'hidden',timeout:8000});
  for(const width of [1440,1080,740,390,320]){
    await p.setViewportSize({width,height:width<741?844:960});
    await p.evaluate(()=>window.scrollTo(0,0));
    assert(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'overflow '+width);
    if(process.argv.includes('--preview')&&[390,1440].includes(width))
      await p.screenshot({animations:'disabled',path:join(import.meta.dirname,'../docs/images/main/models'+(width===390?'-mobile':'')+'.png')});
  }
  const config=pool.duty.config();
  pool.transaction(()=>pool.duty.save(master,{...config.policy,scope:pool.modelCenter.view().nodes.map(({id,identity})=>({id,identity}))},config.revision));
  await p.evaluate(()=>{location.hash='management/oncall';});
  await p.fill('#dutyForm textarea','找出所有没有使用最新模型配置的智能体，生成统一修改方案。');
  await press('#dutyForm [type=submit]');
  await press('.dutyA a[href="#models/alignment"]');
  await p.waitForSelector('.maRow input');
  assert.equal(await p.locator('.maRow').count(),2);
  await p.fill('#maFilters [name=q]','mini-00');await press('#maFilters button[type=submit]');
  await p.waitForFunction(()=>document.querySelectorAll('.maRow').length===1);
  await p.fill('#maFilters [name=q]','');await press('#maRefresh');
  await p.waitForFunction(()=>document.querySelectorAll('.maRow').length===2);
  for(const i of [0,1])await p.locator('.maRow input').nth(i).check();
  for(const width of [1440,1080,740,390,320]){
    await p.setViewportSize({width,height:width<741?920:960});
    await p.evaluate(()=>{document.activeElement.blur();scrollTo(0,0);});
    await p.waitForTimeout(140);
    assert(await p.evaluate(()=>[document.documentElement,...document.querySelectorAll('#mcAlign,.maRow,#maFilters')].every(x=>x.scrollWidth<=x.clientWidth+1)),'alignment overflow '+width);
    if(process.argv.includes('--preview')&&[390,1440].includes(width))
      await p.screenshot({animations:'disabled',path:join(import.meta.dirname,'../docs/images/main/model-alignment'+(width===390?'-mobile':'')+'.png')});
  }
  await press('#maDeploy');
  await p.waitForSelector('#editor[open]');
  assert.match(await p.innerText('#fields'),/main → team\/fast/);
  assert.equal(pool.sql("SELECT count(*) n FROM operations WHERE kind='model.set'").get().n,0);
  await p.evaluate(()=>editor.close());
  await press('#mcAlign a[href="#models"]');
  await act('limits');await press('#mcAddCap');await p.selectOption('#mcType','user');
  await p.fill('#fields [name=runs]','120');await save();
  await act('limits');await press('[data-cap-edit="0"]');
  assert.equal(await p.inputValue('#fields [name=runs]'),'120');
  await p.fill('#fields [name=tokens]','100000');await save();
  await act('limits');await press('[data-cap-remove="0"]');await save();
  assert.equal(pool.modelLimits.rules(Date.now()).length,0);
  await act('defaults','general');
  for(const id of Object.keys(workers))await press('#fields [value="'+id+'"]');
  await press('#save');
  await p.waitForFunction(()=>document.querySelector('#save')?.textContent==='确认下发');
  await press('#save');
  await p.waitForSelector('#mcHistory');
  assert.equal(pool.sql("SELECT count(*) n FROM operations WHERE kind='config.apply'").get().n,2);
  await press('#mcHistory');await close();
  assert.deepEqual(errors,[]);
  console.log('PASS scoped model comparison from assistant, multi-device preview, model channel, device grants, fallback order, mobile batch preview and deployment');
}finally{
  await browser?.close();
  if(server.listening)await new Promise(resolve=>server.close(resolve));
  rmSync(tmp,{recursive:true,force:true});
}
