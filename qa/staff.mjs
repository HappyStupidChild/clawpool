import assert from 'node:assert/strict';
import {randomBytes,createHash} from 'node:crypto';
import {once} from 'node:events';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {createPoolServer} from '../lib/http.mjs';
import {launchPhone} from './phone-browser.mjs';

const root=join(import.meta.dirname,'../.local/tmp');
mkdirSync(root,{recursive:true,mode:0o700});
const temp=mkdtempSync(join(root,'qa-staff-'));
const key=()=>randomBytes(32).toString('base64url'),admin=key(),workers={'mini-01':key(),'mini-02':key()};
const now=Date.now();
const {server,pool,fleet}=createPoolServer({file:':memory:',admin,workers,clock:()=>now,accountingEnv:{},recoveryEnv:{}});
function beat(id,added=false,receipt){
  const agents=added?['main','newhire']:['main'];
  return pool.transaction(()=>fleet.heartbeat({id,receipt,instance:'qa',mock:false,cpu:12,memory:25,slots:3,agents,tags:[],running:[],acceptsAttachments:true,chatProtocol:1,
    machine:{fingerprint:createHash('sha256').update(id).digest('hex'),hostname:id,agents:agents.map(agent=>({id:agent,model:'internal/research',name:id==='mini-01'?'市场调研员':'质量审核员'})),
      checkedAt:now,skills:[],ready:true,gateway:true,managed:true,model:'internal/research',
      delegation:{create:true,agents:false,slots:false,models:false,skills:false,upgrades:false,allowedAgents:agents,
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
  server.listen(0,'127.0.0.1');await once(server,'listening');
  browser=await launchPhone(temp);
  const touch=process.argv.includes('--webkit');
  const p=await browser.newPage({hasTouch:touch,viewport:{width:1400,height:960},serviceWorkers:'block'});
  const press=s=>touch?p.tap(s):p.click(s);
  const errors=[];
  p.on('pageerror',e=>errors.push(e.message));
  p.on('dialog',d=>d.accept());
  p.setDefaultTimeout(7500);
  const origin='http://127.0.0.1:'+server.address().port;
  await p.goto(origin+'/#staff');
  await p.fill('#login [name=token]',admin);await press('#login [type=submit]');
  const input=(name,value)=>p.fill('#fields [name="'+name+'"]',value);
  const save=async()=>{
    await press('#save');
    await p.waitForSelector('#editor',{state:'hidden'}).catch(async e=>{throw Error((await p.innerText('#editError'))||errors[0]||e.message);});
  };
  const act=a=>press('[data-sf="'+a+'"]');
  await p.waitForSelector('.sfRow').catch(async e=>{throw Error(errors[0]||await p.locator('#sfError').first().textContent({timeout:800}).catch(()=>null)||e.message);});
  assert.equal(await p.locator('#sfList article').count(),2);
  await act('edit');
  await input('duties','整理用户访谈，提交市场研究周报。');
  await p.selectOption('#fields [name=avatar]','chart');
  await p.selectOption('#fields [name=state]','leave');
  await press('#sfShift');await p.waitForSelector('#sfHours');await save();
  assert.match(await p.innerText('#sfList'),/休假中/);
  await act('work');await press('[data-rate="0"]');
  await p.selectOption('#fields [name=score]','5');
  await input('note','样本清晰');await save();
  assert.match(await p.innerText('#sfList'),/5.0 \/ 5/);
  await p.fill('#sfSearch','mini-02');
  assert.equal(await p.locator('#sfList article').count(),1);
  await act('edit');await input('duties','审核报告，复核数据口径与引用来源。');
  await p.selectOption('#fields [name=avatar]','check');await save();
  await p.fill('#sfSearch','');
  await p.locator('#sfSearch').blur();
  await p.waitForSelector('#toast',{state:'hidden',timeout:8000});
  for(const width of [1440,768,390,320]){
    await p.setViewportSize({width,height:width>900?960:844});
    assert(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'overflow '+width);
    if(process.argv.includes('--preview')&&[390,1440].includes(width))
      await p.screenshot({animations:'disabled',path:join(import.meta.dirname,'../docs/images/main/staff'+(width===390?'-mobile':'')+'.png')});
  }
  await p.fill('#sfSearch','mini-01');
  await act('move');
  await p.waitForSelector('#sfTransfer');
  assert.equal(await p.inputValue('#sfTransfer [name=target]'),'mini-02');
  await input('member','newhire');
  await press('#save');
  await p.waitForSelector('#sfTransferPreview:visible').catch(async e=>{throw Error(await p.innerText('#editError')||errors[0]||e.message);});
  for(const width of [1440,1024,768,390,320]){
    await p.setViewportSize({width,height:width>900?1020:920});
    await p.evaluate(()=>{document.activeElement?.blur();editor.scrollTop=0;});
    await p.waitForTimeout(120);
    assert.deepEqual(await p.evaluate(()=>[document.documentElement,editor,...document.querySelectorAll('#sfList article,.sfActions,.sfActions button,#sfTransfer,.sfOrigin')].filter(e=>e.clientWidth&&e.scrollWidth>e.clientWidth+2).map(e=>e.id||e.className)),[],'profile overflow '+width);
    if(process.argv.includes('--preview')&&[390,1440].includes(width))
      await p.screenshot({animations:'disabled',path:join(import.meta.dirname,'../docs/images/main/staff-transfer'+(width===390?'-mobile':'')+'.png')});
  }
  await save();
  await p.waitForSelector('#ocList [data-oc=stop]');
  const added=beat('mini-02').command;
  assert.equal(added.kind,'agent.add');
  beat('mini-02',true,{id:added.id,ok:true});
  await press('#ocRefresh');await press('[data-oc=complete]');
  await p.waitForFunction(()=>document.querySelector('#ocList')?.textContent.includes('已核对并交接'));
  await press('#ocCenter a[href="#staff"]');
  await p.waitForSelector('.sfActions');
  await p.fill('#sfSearch','newhire');
  assert.match(await p.innerText('#sfList'),/休假中/);
  await act('work');await press('#sfWork [data-link]');
  await p.waitForSelector('#sfWork [data-rate]');
  await p.evaluate(()=>editor.close());
  await p.fill('#sfSearch','');
  await act('batch');await press('#sfAdd');await press('#sfRows button');
  await input('agent','research');await input('name','市场调研');
  assert(await p.evaluate(()=>editor.scrollWidth<=editor.clientWidth+1),'dialog overflow');
  await press('#save');
  await p.waitForSelector('#save:has-text("确认创建")').catch(async e=>{throw Error(await p.innerText('#editError')||errors[0]||e.message);});
  await save();
  await act('plans');await p.waitForSelector('#sfPlans');
  assert.match(await p.innerText('#sfPlans'),/research/);
  assert.deepEqual(errors,[]);
  console.log('PASS staff profiles, ratings, shift, handoff, historical results, batch preview and plans on desktop and mobile');
}finally{
  await browser?.close();
  if(server.listening)await new Promise(resolve=>server.close(resolve));
  rmSync(temp,{recursive:true,force:true});
}
