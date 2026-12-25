import assert from 'node:assert/strict';
import {randomBytes,createHash} from 'node:crypto';
import {once} from 'node:events';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {createPoolServer} from '../lib/http.mjs';
import {releaseVersion} from '../lib/protocol.mjs';
import {inspectClaw} from '../lib/claw-config.mjs';
import {launchPhone,controllerOffline} from './phone-browser.mjs';

const root=join(import.meta.dirname,'../.local/tmp');
mkdirSync(root,{recursive:true,mode:0o700});
const tmp=mkdtempSync(join(root,'qa-cluster-'));
process.env.TMPDIR=tmp;
const now=Date.now(),key=()=>randomBytes(32).toString('base64url');
const admin=key(),ids=['mini-lab','mini-01','mini-02','mini-03'];
const workers=Object.fromEntries(ids.map(id=>[id,key()]));
const target={version:releaseVersion,sha256:'a'.repeat(64)};
const workerReleases={get:()=>target,current:()=>target,status:()=>({...target,source:'local',checkedAt:now})};
const {server,pool,fleet}=createPoolServer({admin,workers,workerReleases,file:':memory:',
  clock:()=>now,accountingEnv:{},recoveryEnv:{}});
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
        allowedAgents:['main'],allowedModels:['local/main'],availableModels:['local/main','local/draft'],allowedSkills:[],removable:[]},version:'2026.10.3',model:'local/main',agents:[{id:'main',name:'数据分析'}],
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
  await p.goto('http://127.0.0.1:'+server.address().port+'/#openclaw');
  await p.fill('#login [name=token]',admin);
  await press('#login [type=submit]');
  const checkView=async tab=>{
    const tabs=p.locator('#ocCenter > .mgTabs[role=navigation]');
    await tabs.locator('a[href="#openclaw/'+tab+'"][aria-current=page]').waitFor();
    assert.equal(await tabs.locator('[aria-current]').count(),1);
    assert.deepEqual(await tabs.locator('a').evaluateAll(as=>as.map(a=>a.hash)),
      ['#openclaw/instances','#openclaw/templates','#openclaw/moves']);
    assert.deepEqual(await p.locator('#ocCenter .ocRelated[role=navigation] a').evaluateAll(as=>as.map(a=>a.hash)),
      ['#agents','#management/configuration','#remote','#management/verification','#management/versions']);
    assert.equal(await p.locator('#ocRefresh').count(),0);
  };
  await checkView('instances');
  await p.waitForSelector('[data-oc=report]:enabled');
  await p.fill('#ocQuery','mini-01');
  await Promise.all([p.waitForResponse(r=>r.url().endsWith('/api/runtime-templates/list')),press('#reload')]);
  await p.waitForSelector('#reload:enabled');
  assert.equal(await p.locator('[data-oc=report]:enabled').count(),1);
  await controllerOffline(p,true);
  await checkView('instances');
  assert.equal(await p.locator('#ocList article').count(),0);
  await controllerOffline(p,false);
  await p.waitForSelector('[data-oc=report]:enabled');
  assert.equal(await p.inputValue('#ocQuery'),'mini-01');
  await p.fill('#ocQuery','');
  await press('[data-oc="report"]');
  assert.match(await p.innerText('#fields'),/reports/);
  await p.keyboard.press('Escape');
  await press('#ocCenter .mgTabs [href="#openclaw/templates"]');
  await checkView('templates');
  await press('#ocNew');
  await p.selectOption('#ocSource','0');
  await press('#ocImport');
  assert.equal(await p.inputValue('#ocCreate [name=maxConcurrent]'),'2');
  assert.equal(await p.inputValue('#ocCreate [name=model]'),'local/main');
  assert.equal(await p.inputValue('#ocCreate [name=fallbackMode]'),'');
  await p.selectOption('#ocCreate [name=model]','local/draft');
  assert.match(await p.innerText('#ocScope'),/暂无符合/);
  await p.selectOption('#ocCreate [name=model]','local/main');
  await p.fill('#ocCreate [name=name]','数据分析');
  for(const width of [1320,390,320]){
    await p.setViewportSize({width,height:950});
    assert.ok(await p.evaluate(()=>document.querySelector('#editor').scrollWidth<=document.querySelector('#editor').clientWidth+1));
    if(process.argv.includes('--screenshots')&&width!==320)
      await p.screenshot({path:join(root,'runtime-create-'+width+'.png')});
  }
  await p.setViewportSize({width:1420,height:1000});
  await p.selectOption('#ocCreate [name=fallbackMode]','set');
  await p.selectOption('#ocCreate [name=fallback]','local/main');
  await press('#save');
  await p.waitForFunction(()=>document.querySelector('#editError').textContent.includes('重复'));
  await p.selectOption('#ocCreate [name=fallbackMode]','');
  await p.fill('#ocCreate [name=maxConcurrent]','3');
  await p.selectOption('#ocCreate [name=model]','local/main');
  await press('#save');
  await press('[data-oc="apply"]');
  await press('#ocApply [value="mini-02"]');
  await press('#save');
  await p.waitForFunction(()=>document.querySelector('#ocPreview')?.innerText.includes('2 → 3'));
  await press('#save');
  await p.waitForFunction(()=>document.querySelector('#ocList')?.innerText.includes('关联 1 台'));
  await press('#ocCenter .mgTabs [href="#openclaw/moves"]');
  await checkView('moves');
  await press('#ocNew');
  await p.selectOption('#ocMove [name=source]','mini-01');
  await p.selectOption('#ocMove [name=target]','mini-03');
  await press('#ocMove [name=skills]');
  await p.fill('#ocMove [name=member]','analyst');
  await press('#save');
  await p.waitForFunction(()=>document.querySelector('#ocPreview')?.innerText.includes('local/main'));
  await press('#save');
  await p.waitForSelector('[data-oc="stop"]');
  assert.equal(pool.sql('SELECT count(*) n FROM agent_transfers').get().n,1);
  await press('#ocCenter .mgTabs [href="#openclaw/instances"]');
  await checkView('instances');
  await p.waitForSelector('[data-oc="report"]');
  for(const [width,height] of [[320,640],[390,844],[768,900],[1440,970]]){
    await p.setViewportSize({width,height});
    await p.evaluate(()=>window.scrollTo(0,0));
    assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);
    assert.deepEqual(await p.locator('#ocCenter [role=navigation] a').evaluateAll(as=>as.filter(a=>{
      const b=a.getBoundingClientRect();
      return b.width<44||b.height<44||b.left<0||b.right>innerWidth+1||a.scrollWidth>a.clientWidth+2||!a.querySelector('svg')?.getBBox().width;
    }).map(a=>a.hash)),[],'navigation at '+width);
    if(process.argv.includes('--screenshots')&&[390,1440].includes(width)){
      await p.waitForSelector('#toast',{state:'hidden'});
      await p.screenshot({path:join(import.meta.dirname,'../docs/images/openclaw-center'+(width===390?'-mobile':'')+'.png')});
    }
  }
  assert.deepEqual(errors,[]);
  console.log('PASS OpenClaw instance, configuration template, preview and isolated transfer across two virtual nodes');
}finally{
  await browser?.close();server.closeAllConnections();server.close();
  rmSync(tmp,{recursive:true,force:true});
}
