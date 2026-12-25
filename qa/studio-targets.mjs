// Two identically named devices and agents. Only the isolated fixture may claim a job.
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {createPoolServer} from '../lib/http.mjs';
import {launchPhone} from './phone-browser.mjs';

const tmpRoot=join(import.meta.dirname,'../.local/tmp');
mkdirSync(tmpRoot,{recursive:true});
const tmp=mkdtempSync(join(tmpRoot,'studio-targets-'));
process.env.TMPDIR=tmp;
const key=()=>randomBytes(32).toString('base64url');
const admin=key(),workers={'mini-01':key(),'mini-02':key()};
const now=Date.now();
const {server,pool,fleet}=createPoolServer({file:':memory:',admin,workers,clock:()=>now,accountingEnv:{},recoveryEnv:{}});
let browser;
try{
  for(const id of Object.keys(workers)){
    fleet.heartbeat({id,instance:'qa',mock:false,cpu:8,memory:16,slots:2,agents:['main'],tags:[],running:[],chatProtocol:1,
      machine:{fingerprint:(id==='mini-01'?'a':'b').repeat(64),hostname:id,agents:[
        {id:'main',name:'质量审核员',skills:[{name:'browser',enabled:true,eligible:true}]},
        {id:'not-allowed',name:'未授权'}
      ],checkedAt:now,skills:[],ready:true,gateway:true,managed:true}});
  }
  pool.sql("UPDATE inventory SET name='质检组'").run();
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port;
  browser=await launchPhone(tmp);
  const p=await browser.newPage({viewport:{width:1366,height:920},hasTouch:true,serviceWorkers:'block'});
  const errors=[];
  p.on('pageerror',e=>errors.push(e.message));
  p.setDefaultTimeout(7500);
  await p.route('**/*',r=>r.request().url().startsWith(origin+'/')?r.continue():r.abort());
  await p.goto(origin+'/#studio');
  await p.fill('#login [name=token]',admin);
  await p.tap('#login [type=submit]');
  const press=op=>p.tap('[data-st="'+op+'"]');
  const target='[data-field=target]';
  await p.waitForSelector('[data-node=n1]');
  await press('new');
  await p.tap('[data-st=add][data-key=agent]');
  const items=()=>p.locator(target+' option[value]:not([value=""])').evaluateAll(rows=>rows.map(x=>x.value));
  assert.deepEqual(await items(),['mini-01/main','mini-02/main']);
  assert.match(await p.textContent('#stTargetDevice'),/质检组（mini-02）/);
  await p.fill('#stTargetQuery','质检组 质量审核员 mini-02');
  assert.deepEqual(await items(),['mini-02/main']);
  await p.selectOption(target,'mini-02/main');
  assert.match(await p.innerText('.stDestination'),/质检组（mini-02）[\s\S]*质量审核员（main）[\s\S]*就绪/);
  await p.fill('#stTargetQuery','');
  await p.selectOption('#stTargetDevice','mini-01');
  assert.equal(await p.inputValue(target),'mini-02/main');
  assert.match(await p.innerText('#stTargetCount'),/原目标仍保留/);
  await p.selectOption('#stTargetDevice','mini-02');
  assert.deepEqual(await items(),['mini-02/main']);
  for(const width of [1440,1024,390,320]){
    await p.setViewportSize({width,height:912});
    assert.deepEqual(await p.evaluate(()=>[document.documentElement,...document.querySelectorAll('.stTargetPicker,#stProps,.stDestination')]
      .filter(el=>el.scrollWidth>el.clientWidth+2).map(x=>x.id||x.className||x.nodeName)),[],width+'px');
  }
  await p.setViewportSize({width:1366,height:920});
  await press('save');await p.waitForSelector('#stVersion:has-text("v1")');
  const saved=JSON.parse(pool.sql('SELECT nodes FROM studio_versions').get().nodes)[0];
  assert.equal(saved.target,'mini-02/main');
  assert.ok(saved.guard);
  await p.fill('#stTargetQuery','只筛选，不改派');
  assert.doesNotMatch(await p.textContent('#stVersion'),/未保存/);
  await press('run');
  assert.match(await p.innerText('#stDialog'),/mini-02\/main/);
  await p.fill('#stInput','仅通过已选设备接单');
  await press('execute');
  await p.waitForSelector('[data-state=job]');
  assert.match(await p.innerText('.stDestination'),/质检组（mini-02）/);
  assert.equal(pool.claim('mini-01').job,null);
  const job=pool.claim('mini-02').job;
  assert.equal(job.agent,'main');
  pool.finish({id:'mini-02',jobId:job.id,lease:job.lease,ok:true,output:'已核对'});
  await press('back');
  await p.waitForSelector('.stDestination');
  pool.sql("UPDATE inventory SET department='调整分组' WHERE node='mini-02'").run();
  await press('refreshTargets');
  await p.waitForSelector('.stWarn:has-text("目标已变化")');
  assert.equal(await p.inputValue(target),'');
  await press('new');
  await p.tap('[data-st=add][data-key=browser]');
  await p.selectOption('#stTargetDevice','mini-01');
  assert.deepEqual(await items(),['mini-01/main/browser']);
  await p.selectOption(target,'mini-01/main/browser');
  assert.match(await p.innerText('.stDestination'),/mini-01[\s\S]*browser/);
  if(process.argv.includes('--screenshots')){
    p.once('dialog',d=>d.accept());
    await press('market');
    await p.tap('[data-st=use][data-key="1"]');
    await p.fill('#stName','质检组 · 双人会审');
    for(const [node,id] of [['n2','mini-01'],['n3','mini-02']]){
      await p.tap('[data-node="'+node+'"]');
      await p.selectOption('#stTargetDevice',id);
      await p.selectOption(target,id+'/main');
    }
    for(const [width,height,suffix] of [[1440,1040,''],[390,844,'-mobile']]){
      await p.setViewportSize({width,height});
      await press('fit');
      await p.evaluate(()=>{
        document.activeElement?.blur();
        const props=document.querySelector('#stProps');
        props.scrollTop=0;
        if(innerWidth<760)props.scrollIntoView({block:'start'});
        else scrollTo(0,0);
      });
      await p.waitForTimeout(240);
      await p.screenshot({animations:'disabled',path:join(import.meta.dirname,'../docs/images/studio-targets'+suffix+'.png')});
    }
  }
  assert.deepEqual(errors,[]);
  console.log('PASS studio target identity, filtered choices, exact device claim, binding change and browser skills');
}finally{
  await browser?.close();server.close();rmSync(tmp,{recursive:true,force:true});
}
