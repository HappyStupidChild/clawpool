import assert from 'node:assert/strict';
import {randomBytes,createHash} from 'node:crypto';
import {once} from 'node:events';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {createPoolServer} from '../lib/http.mjs';
import {releaseVersion} from '../lib/protocol.mjs';
import {inspectClaw} from '../lib/claw-config.mjs';
import {launchPhone} from './phone-browser.mjs';

const root=join(import.meta.dirname,'../.local/tmp');
mkdirSync(root,{recursive:true,mode:0o700});
const testRoot=process.env.TMPDIR?.startsWith(root+'/')?process.env.TMPDIR:root;
const tmp=mkdtempSync(join(testRoot,'qa-cluster-'));
process.env.TMPDIR=tmp;
let now=Date.now();
const key=()=>randomBytes(32).toString('base64url');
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
  await p.goto('http://127.0.0.1:'+server.address().port+'/#workflows');
  await p.fill('#login [name=token]',admin);
  await press('#login [type=submit]');
  await press('#contextAction');
  await p.fill('#wfEditor [name=name]','门店周报 · 双线复核');
  await press('#fcAgent');
  await p.waitForSelector('#steps .flowStep:nth-child(3)');
  const row=i=>'#steps .flowStep:nth-child('+i+')';
  for(const [i,name] of ['整理门店销售变化','梳理客服反馈','汇总前三项改进建议'].entries()){
    const field=key=>row(i+1)+' [name="'+key+'"]';
    await p.fill(field('agent'),'main');
    await p.fill(field('prompt'),name);
    await p.selectOption(field('pin'),ids[i+1]);
    if(i){
      await press(row(i+1)+' .wfRules summary');
      await press(field(i===1?'parallel':'approval'));
    }
  }
  await press('#fcLayout');
  assert.equal(await p.locator('#fcWires path[data-to="3"]').count(),2);
  await press('#fcScene g[data-fc-node="2"]');
  await p.locator(row(3)+' .wfRules').evaluate(el=>el.scrollIntoView({block:'nearest'}));
  if(process.argv.includes('--screenshots')){
    await p.mouse.move(0,0);
    await p.evaluate(async()=>{document.activeElement.blur();await document.fonts.ready;});
    await p.screenshot({path:join(import.meta.dirname,'../docs/images/workflow-groups.png'),animations:'disabled'});
  }
  const [reply]=await Promise.all([p.waitForResponse(r=>r.url().endsWith('/api/workflows')),press('#save')]);
  assert.equal(reply.status(),201);
  const {id}=await reply.json();
  const jobs=ids.slice(1,3).map(id=>pool.claim(id).job);
  for(const [i,job] of jobs.entries())pool.finish({id:ids[i+1],jobId:job.id,lease:job.lease,ok:true,output:i?'顾客反馈':'销售数据'});
  pool.workflows.tick();
  assert.equal(pool.claim(ids[3]).job,null);
  await press('.wfRow[data-id="'+id+'"] [data-wf="detail"]');
  await p.waitForSelector('#wfApprove');
  await p.setViewportSize({width:390,height:844});
  await press('#wfInspect');
  await p.waitForSelector('#wfInspection:not([hidden])');
  assert.match(await p.innerText('#wfInspection'),/汇总前三项改进建议/);
  await p.waitForTimeout(250);
  assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth&&document.querySelector('#wfBody').scrollWidth<=document.querySelector('#wfBody').clientWidth+2));
  if(process.argv.includes('--screenshots'))await p.screenshot({
    path:join(import.meta.dirname,'../docs/images/workflow-groups-mobile.png'),animations:'disabled'});
  const [decision]=await Promise.all([p.waitForResponse(r=>r.url().endsWith('/decision')),press('#wfApprove')]);
  assert.equal(decision.status(),200);
  pool.workflows.tick();
  const job=pool.claim(ids[3]).job;
  assert.match(job.prompt,/销售数据[\s\S]*顾客反馈/);
  pool.finish({id:ids[3],jobId:job.id,lease:job.lease,ok:true,output:'完成'});
  pool.workflows.tick();
  await press('#wfClose');
  // An administrator can inspect before the delay expires and leave the
  // dialog open. Advancing time must not itself approve or dispatch a job.
  async function openDelay(approval){
    const step={agent:'main',pin:ids[1],prompt:'复核'};
    const {id}=pool.workflows.start({name:'延迟',steps:[step,{...step,delaySeconds:1,approval}]},'admin');
    const task=pool.claim(ids[1]).job;
    pool.finish({id:ids[1],jobId:task.id,lease:task.lease,ok:true,output:'就绪'});
    pool.workflows.tick();
    await press('#wfRefresh');
    await press('.wfRow[data-id="'+id+'"] [data-wf="detail"]');
    await p.waitForSelector('.wfGate');
    return id;
  }
  const delayed=await openDelay(true);
  await press('#wfInspect');
  await p.waitForSelector('#wfInspection:not([hidden])');
  assert.ok(await p.isDisabled('#wfApprove'));
  now+=1000;
  await p.waitForSelector('#wfApprove:enabled',{timeout:5000});
  assert.equal(pool.claim(ids[1]).job,null);
  assert.equal(pool.sql('SELECT status FROM workflows WHERE id=?').get(delayed).status,'review');
  await press('#wfApprove');
  await p.waitForSelector('.wfGate:has-text("已通过")');
  await press('#wfClose');
  pool.workflows.tick();
  const after=pool.claim(ids[1]).job;
  assert.ok(after);
  pool.finish({id:ids[1],jobId:after.id,lease:after.lease,ok:true,output:'已审批'});
  pool.workflows.tick();
  const cancelled=await openDelay(false);
  pool.workflows.cancel(cancelled);
  await press('#wfReload');
  await p.waitForSelector('#wfDetail[data-status="cancelled"]');
  assert.doesNotMatch(await p.innerText('.wfGate'),/定时等待/);
  assert.deepEqual(errors,[]);
  console.log('PASS parallel editor, fan-in, review, mobile administrator consent, cross-device handoff');
}finally{
  await browser?.close();server.closeAllConnections();server.close();
  rmSync(tmp,{recursive:true,force:true});
}
