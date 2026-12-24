import assert from 'node:assert/strict';
import {randomBytes,createHash} from 'node:crypto';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {createPoolServer} from '../lib/http.mjs';
import {releaseVersion} from '../lib/protocol.mjs';
import {inspectClaw} from '../lib/claw-config.mjs';
import {launchPhone} from './phone-browser.mjs';

const preview=process.argv.includes('--preview');
const capture=preview||process.argv.includes('--screenshots');
const images=join(import.meta.dirname,'../docs/images',preview?'main':'');
if(capture)mkdirSync(images,{recursive:true});
const root=join(import.meta.dirname,'../.local/tmp');
mkdirSync(root,{recursive:true,mode:0o700});
const tmp=mkdtempSync(join(root,'qa-oncall-'));
process.env.TMPDIR=tmp;
const now=Date.now(),key=()=>randomBytes(32).toString('base64url');
const admin=key(),ids=['mini-lab','mini-01','mini-02','mini-03'];
const workers=Object.fromEntries(ids.map(id=>[id,key()]));
const target={version:releaseVersion,sha256:'a'.repeat(64)};
const workerReleases={get:()=>target,current:()=>target,status:()=>({...target,source:'local',checkedAt:now})};
const {server,pool,fleet}=createPoolServer({admin,observerKey:randomBytes(32).toString('hex'),workers,workerReleases,file:':memory:',
  clock:()=>now,accountingEnv:{},recoveryEnv:{}});
const modelKey=key();
let hold=false;
const service=createServer(async(req,res)=>{
  assert.equal(req.headers.authorization,'Bearer '+modelKey);
  let raw='';for await(const chunk of req)raw+=chunk;
  if(hold&&raw&&JSON.parse(raw).stream){
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    res.write('data: '+JSON.stringify({choices:[{delta:{content:'{"answer":"正在核对备份'}}]})+'\n\n');return;
  }
  res.end(JSON.stringify(req.url==='/v1/models'?{data:[{id:'local/a'},{id:'local/b'}]}:
    {choices:[{message:{content:'收到隔离检查'}}]}));
});
service.listen(0,'127.0.0.1');await once(service,'listening');
let browser;
try{
  for(const id of ids)fleet.heartbeat({id,instance:'fixture',mock:false,cpu:10,memory:15,slots:6,tags:[],agents:['main'],
    delivery:{pending:0,expired:0,oldestAt:null,fault:false,blocked:false},workerVersion:'1.0.0-rc.72',running:[],
    machine:{fingerprint:createHash('sha256').update(id).digest('hex'),hostname:'Mac',checkedAt:now,
      ready:true,gateway:true,managed:true,
      configuration:{revision:'c'.repeat(64),protocol:1,writable:true,checkedAt:now,
        permissions:{runtime:true,mac:false,providers:[]},models:['local/main'],
        claw:inspectClaw({agents:{defaults:{maxConcurrent:2,model:'local/main'}},plugins:{entries:{reports:{enabled:true}}}})},
      delegation:{create:true,agents:false,slots:false,skills:true,models:false,upgrades:false,
        allowedAgents:['main'],allowedModels:['local/main'],availableModels:['local/main'],allowedSkills:[],removable:[]},version:'2026.10.3',model:'local/main',agents:[{id:'main',name:'数据分析'}],
      skills:[{name:'reports',version:'2.1.1',enabled:true,eligible:true}],upgradeVersions:['2026.12.17'],
      workerUpdate:{protocol:1,enabled:true}}});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  browser=await launchPhone(tmp);
  const touch=process.argv.includes('--webkit');
  const p=await browser.newPage({hasTouch:touch,viewport:{width:1420,height:1000},serviceWorkers:'block'});
  const press=s=>touch?p.tap(s):p.click(s);
  const errors=[];
  p.on('pageerror',e=>errors.push(e.message));
  p.on('dialog',d=>d.accept());
  p.setDefaultTimeout(8000);
  await p.goto('http://127.0.0.1:'+server.address().port+'/#management/oncall');
  await p.fill('#login [name=token]',admin);
  await press('#login [type=submit]');
  await press('#dutySettings');
  await press('#fields input[name=enabled]');
  for(const id of ['mini-01','mini-02'])await press('#fields [name=scope][value="'+id+'"]');
  for(const kind of ['probe','capacity','pause'])await press('#fields [name=grants][value="'+kind+'"]');
  await press('#save');
  await p.waitForSelector('#editor',{state:'hidden'});
  await p.waitForFunction(()=>document.querySelector('#dutyStats')?.textContent.includes('2 台'));
  const chat=async text=>{
    await p.fill('#dutyForm textarea',text);
    await press('#dutyForm [type=submit]');
    await p.waitForFunction(()=>document.querySelector('#dutyForm textarea').value===''&&!document.querySelector('#dutyForm [type=submit]').disabled);
  };
  await chat('授权助手恢复接单');
  assert.match(await p.innerText('#fields'),/恢复接单/);
  await press('#save');
  await p.waitForSelector('#editor',{state:'hidden'});
  assert.ok(pool.duty.config().policy.grants.includes('resume'));
  await press('#dutyAction');
  await p.selectOption('#fields [name=kind]','capacity');
  await p.fill('#fields [name=value]','3');
  await press('#save');
  await p.waitForFunction(()=>document.querySelector('#editorTitle')?.textContent==='确认操作');
  await press('#save');
  await p.waitForSelector('#editor',{state:'hidden'});
  assert.equal(pool.nodes().find(n=>n.id==='mini-01').cap,3);
  await chat('跟踪 mini-01 每15分钟 持续24小时');
  pool.duty.scan();
  await chat('查看值班情况');
  await press('[data-tab=goals]');
  await p.waitForSelector('[data-duty=goal]');
  await press('[data-duty=goal]');await press('#save');
  await p.waitForSelector('#editor',{state:'hidden'});
  await p.waitForFunction(()=>document.querySelector('[data-duty=goal]')?.textContent==='恢复');
  await press('[data-duty=goal]');await press('#save');
  await p.waitForSelector('#editor',{state:'hidden'});
  await p.waitForFunction(()=>document.querySelector('[data-duty=goal]')?.textContent==='暂停');
  await press('[data-duty=track]');
  await p.selectOption('#fields [name=node]','mini-02');
  await p.selectOption('#fields [name=condition]','ready');
  assert.equal(await p.isVisible('#goalInterval'),false);
  assert.equal(await p.isVisible('#goalExplain'),true);
  await press('#save');
  await p.waitForSelector('#editor',{state:'hidden'});
  await p.waitForFunction(()=>document.body.innerText.includes('等待两轮新心跳'));
  assert.equal(await p.locator('[data-duty=interval]').count(),1);
  await press('[data-duty=goal]');await press('#save');
  await p.waitForSelector('#editor',{state:'hidden'});
  await p.waitForFunction(()=>document.body.innerText.includes('mini-02 · 已暂停'));
  await press('article:has-text("mini-02 · 已暂停") [data-duty=goal]');await press('#save');
  await p.waitForSelector('#editor',{state:'hidden'});
  await p.waitForFunction(()=>document.body.innerText.includes('mini-02 · 跟踪中'));
  for(const [width,height] of [[320,640],[390,844],[768,900],[1440,970]]){
    await p.setViewportSize({width,height});
    await p.evaluate(()=>window.scrollTo(0,0));
    assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);
    if(capture&&[390,1440].includes(width)){
      await p.waitForSelector('#toast',{state:'hidden'});
      await p.screenshot({animations:'disabled',path:join(images,'oncall'+(width===390?'-mobile':'')+'.png')});
    }
  }
  const modelBox='#dutyForm [name=model]',question='#dutyForm textarea';
  assert.equal(await p.isChecked(modelBox),false);
  await press(modelBox);
  await press('#dutyForm [type=submit]');
  await p.waitForSelector('.dutyModelEditor');
  await press('#editor [data-action=close]');
  await p.fill(question,'请给出巡检建议');
  await press('#dutyForm [type=submit]');
  assert.equal(await p.inputValue('[name=route]'),'api');
  assert.equal(await p.locator('[name=route] option').count(),3);
  assert.equal(await p.locator('[name=provider] option[value=litellm]').count(),0);
  await p.selectOption('[name=route]','openclaw');
  await p.waitForSelector('#dmGuide');
  assert.equal(await p.inputValue('[name=mainModel]'),'openclaw/ops-observer');
  assert.equal(await p.inputValue(question),'请给出巡检建议');
  await press('#dmGuide summary');
  assert.match(await p.innerText('#dmGuide'),/ops-observer/);
  const responsive=async name=>{
    for(const [width,height] of [[320,650],[390,844],[768,900],[1440,1060]]){
      await p.setViewportSize({width,height});
      assert.equal(await p.evaluate(()=>document.querySelector('#editor').scrollWidth>document.querySelector('#editor').clientWidth+1),false);
      if(width<=390)assert.ok(await p.evaluate(()=>{
        const d=document.querySelector('#editor');
        return d.getBoundingClientRect().bottom-d.querySelector('.dialogFoot').getBoundingClientRect().bottom<=2;
      }),'mobile footer must cover the bottom edge');
      if(capture&&[390,1440].includes(width)){
        await p.waitForSelector('#toast',{state:'hidden'});
        await p.evaluate(()=>{document.querySelector('#editor').scrollTop=0;});
        await p.screenshot({animations:'disabled',path:join(images,name+(width===390?'-mobile':'')+'.png')});
      }
    }
  };
  if(preview)await responsive('oncall-observer');
  await p.selectOption('[name=route]','ollama');
  assert.equal(await p.isHidden('#dmKey'),true);
  await p.selectOption('[name=route]','api');
  await p.selectOption('[name=provider]','openai');
  assert.equal(await p.inputValue('[name=base]'),'https://api.openai.com/v1');
  await p.selectOption('[name=provider]','compatible');
  assert.match(await p.innerText('#dmHelp'),/LiteLLM/);
  await responsive('oncall-model');
  await p.fill('[name=base]','http://127.0.0.1:'+service.address().port+'/v1');
  await p.fill('[name=secret]',modelKey);
  await press('#dmList');
  await p.waitForFunction(()=>document.querySelectorAll('#dmOptions option').length===2);
  await p.fill('[name=mainModel]','local/a');await p.fill('[name=backup]','local/b');
  await press('#dmTest');
  await p.waitForFunction(()=>document.querySelector('#dmResult').textContent.includes('通过'));
  await press('#save');await p.waitForSelector('#editor',{state:'hidden'});
  assert.equal(pool.duty.config().policy.share,false);
  assert.equal(await p.inputValue(question),'请给出巡检建议');
  assert.equal(await p.isChecked(modelBox),false);
  await press(modelBox);
  assert.match(await p.innerText('#dutyPrivacy'),/只发送当前问题/);
  let release;
  const gate=new Promise(resolve=>{release=resolve;});
  await p.route('**/api/oncall/chat',async route=>{await gate;await route.continue();},{times:1});
  await press('#dutyForm [type=submit]');
  try{
    await p.waitForSelector('#dutyPending');
    assert.equal(await p.inputValue(question),'');

    assert.equal(await p.locator('#dutyThread .dutyQ').last().innerText(),'请给出巡检建议');
    await p.fill(question,'下一条草稿');
  }finally{release();}
  await p.waitForSelector('#dutyPending',{state:'hidden'});
  await p.waitForFunction(()=>!document.querySelector('#dutyForm [type=submit]').disabled);
  assert.equal(await p.inputValue(question),'下一条草稿');
  assert.equal(await p.locator('#dutyThread .dutyQ').filter({hasText:'请给出巡检建议'}).count(),1);
  await p.route('**/api/oncall/chat',route=>route.fulfill({status:409,json:{error:'请重新核对'}}),{times:1});
  await press('#dutyForm [type=submit]');
  await p.waitForSelector('#dutyFailed');
  assert.equal(await p.inputValue(question),'下一条草稿');
  assert.equal(await p.locator('#dutyPending').count(),0);
  await p.waitForFunction(()=>document.querySelector('#dutyThread').innerText.includes('收到隔离检查'));
  assert.equal(await p.isChecked(modelBox),false);
  assert.equal(pool.duty.config().policy.digest,false);
  await press('[data-preset=night]');
  assert.equal(await p.isChecked('[value="auto.probe"]'),true);
  assert.equal(await p.isChecked('[value="capacity"]'),false);
  await responsive('oncall-modes');
  await press('#editor [data-action=close]');
  assert.equal(pool.duty.config().policy.grants.includes('auto.probe'),false);
  await press('[data-preset=analysis]');
  assert.equal(await p.isChecked('[name=share]'),true);
  assert.equal(await p.isChecked('[name=digest]'),true);
  await press('#save');await p.waitForSelector('#editor',{state:'hidden'});
  assert.equal(pool.duty.config().policy.digest,true);
  assert.deepEqual(pool.duty.config().policy.grants,[]);
  await press('#dutyForm [name=model]');
  assert.match(await p.innerText('#dutyPrivacy'),/最近 4 轮/);
  await chat('请总结管理风险');
  await p.waitForFunction(()=>document.querySelector('#dutyThread').innerText.includes('收到隔离检查'));
  await p.waitForFunction(()=>!document.querySelector('#dutyForm [type=submit]').disabled);
  await press('#dutyNew');
  await p.fill('#fields [name=title]','交接与备份');
  await p.selectOption('#fields [name=persona]','lead');
  await press('#fields [name=pinned]');
  await press('#save');await p.waitForSelector('#editor',{state:'hidden'});
  assert.match(await p.innerText('#dutyTopics'),/置顶 · 交接与备份/);
  assert.equal(await p.locator('#dutyThread .dutyQ').count(),0);
  await p.setInputFiles('#dutyFile',{name:'日报.md',mimeType:'text/markdown',buffer:Buffer.from('今日值班顺利')});
  await p.fill(question,'查看日报');
  await press('#dutyForm [type=submit]');
  assert.equal(await p.inputValue(question),'查看日报');
  await press(modelBox);
  assert.match(await p.innerText('#dutyPrivacy'),/部门主管/);
  await press('#dutyForm [type=submit]');
  await p.waitForSelector('#dutyThread .dutyRetry');
  assert.match(await p.innerText('#dutyThread'),/日报.md/);
  await press('.dutyRetry');
  assert.equal(await p.inputValue(question),'查看日报');
  assert.match(await p.innerText('#dutyFailed'),/重新选择附件/);
  await p.fill(question,'汇总今日备份');
  hold=true;
  await press(modelBox);await press('#dutyForm [type=submit]');
  await p.waitForFunction(()=>document.querySelector('#dutyPending')?.innerText.includes('正在核对备份'));
  await press('#dutyStop');
  await p.waitForFunction(()=>document.querySelector('#dutyFailed').innerText.includes('已停止'));
  hold=false;
  assert.equal(await p.inputValue(question),'汇总今日备份');
  await p.selectOption('#dutyTopics','main');
  await p.waitForFunction(()=>document.querySelector('#dutyThread').innerText.includes('请总结管理风险'));
  assert.equal(await p.inputValue(question),'');
  await press('#dutyFind');await p.fill('#fields [name=term]','查看日报');
  await press('#save');await press('#dutyMatches button');
  await p.waitForSelector('.dutyHit');
  assert.equal(await p.inputValue(question),'汇总今日备份');
  await press('#dutyEdit');await press('#dutyDelete');await press('#save');
  await p.waitForSelector('#editor',{state:'hidden'});
  assert.equal(await p.inputValue('#dutyTopics'),'main');
  await chat('授权助手调整并发');
  await press('#save');await p.waitForSelector('#editor',{state:'hidden'});
  await chat('查看值班情况');
  await p.waitForSelector('.dutyCards');
  assert.equal(await p.locator('.dutyCards meter').count(),4);
  await press('.dutyCards [data-duty=operate]');
  await press('#dutyMore summary');
  await press('#fields [name=also]:enabled');
  await p.selectOption('#fields [name=kind]','capacity');
  await p.fill('#fields [name=value]','2');
  await press('#save');await p.waitForSelector('.dutyBatch');
  assert.equal(await p.locator('.dutyBatch li').count(),2);
  await press('#save');await p.waitForSelector('#editor',{state:'hidden'});
  assert.ok(pool.nodes().filter(x=>['mini-01','mini-02'].includes(x.id)).every(n=>n.cap===2));
  await chat('每天上午九点汇总所有部门昨天完成的工作，并发送给我。');
  await p.waitForFunction(()=>document.querySelector('#fields').textContent.includes('09:00'));
  await press('#save');await p.waitForSelector('#editor',{state:'hidden'});
  await press('#dutyTabs [data-tab=reports]');
  assert.match(await p.innerText('#dutyRows'),/09:00/);
  await press('#dutyRows [data-duty=schedule]');
  assert.ok(await p.isChecked('#fields [name=enabled]'));
  await p.fill('#fields [name=time]','12:30');
  await press('#save');await p.waitForSelector('#editor',{state:'hidden'});
  assert.match(await p.innerText('#dutyRows'),/12:30/);
  await press('#dutyModel');
  assert.equal(await p.inputValue('[name=secret]'),'');
  assert.equal(await p.evaluate(s=>document.documentElement.innerHTML.includes(s),modelKey),false);
  await press('#dmRemove');await press('#save');await p.waitForSelector('#editor',{state:'hidden'});
  assert.equal(pool.duty.config().policy.digest,false);
  assert.equal(pool.duty.models.status().current,null);
  assert.deepEqual(errors,[]);
  console.log('PASS oncall UI grants, conversation, capacity, tracking, controls, mobile layout');
}finally{
  service.closeAllConnections();service.close();
  await browser?.close();server.closeAllConnections();server.close();
  rmSync(tmp,{recursive:true,force:true});
}
