// Test the administrator's command forms against a real in-memory controller.
// The fixtures report inventories, but no Worker is connected to execute mutations.
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';
import {releaseVersion} from '../lib/protocol.mjs';
import {launchPhone} from './phone-browser.mjs';

const root=join(import.meta.dirname,'../.local/tmp');
mkdirSync(root,{recursive:true,mode:0o700});
const tmp=mkdtempSync(join(root,'managed-operations-'));
process.env.TMPDIR=tmp;
const key=()=>randomBytes(32).toString('base64url'),now=Date.UTC(2027,5,19,9);
const admin=key(),ids=['mini-a','mini-b','mini-c','mini-d'];
const workers=Object.fromEntries(ids.map(id=>[id,key()]));
const {server,pool,fleet}=createPoolServer({admin,workers,file:':memory:',clock:()=>now,
  accountingEnv:{},recoveryEnv:{}});
const operator=pool.access.issue({id:'shift',role:'operator'},master).token;
const beat=(id,overrides={})=>{
  const i=ids.indexOf(id);
  const delegation={create:true,agents:true,slots:true,models:true,skills:false,upgrades:true,
    allowedAgents:['main','approved'],allowedModels:['direct/chat'],availableModels:['pool/shared','pool/local-'+i],
    allowedSkills:['docs'],removable:[],...overrides};
  fleet.heartbeat({id,instance:'fixture',mock:false,cpu:10,memory:15,slots:2,tags:[],agents:['main'],
    workerVersion:releaseVersion,running:[],machine:{fingerprint:String(i+1).repeat(64),
      hostname:'Mac',slotCeiling:i+2,checkedAt:now,ready:true,gateway:true,managed:true,delegation,
      version:'2026.12.17',model:'pool/shared',agents:[{id:'main',name:'助理',skills:[]},
        {id:'qc',name:i%2?'审查':'质检',skills:[]},{id:'local-'+i,skills:[]}],skills:[{name:'docs',enabled:true}]}
  });
};
let browser;
try{
  ids.forEach(id=>beat(id));
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  browser=await launchPhone(tmp);
  const p=await browser.newPage({viewport:{width:320,height:820},isMobile:true,hasTouch:true,serviceWorkers:'block'});
  p.setDefaultTimeout(9000);
  const errors=[];
  p.on('pageerror',e=>errors.push(e.message));
  p.on('dialog',d=>d.accept());
  await p.route('**/*',r=>r.request().url().startsWith(base+'/')?r.continue():r.abort());
  const login=async token=>{
    await p.fill('#login [name=token]',token);
    await p.tap('#login [type=submit]');
    await p.waitForSelector('#shell');
  };
  const go=hash=>p.evaluate(h=>location.hash=h,hash);
  const close=async()=>{
    await p.tap('#editor .dialogHead button');
    await p.waitForSelector('#editor',{state:'hidden'});
  };
  const save=async()=>{
    const [r]=await Promise.all([p.waitForResponse(base+'/api/commands'),p.tap('#save')]);
    assert.equal(r.status(),201);
    await p.waitForSelector('#editor',{state:'hidden'});
    await p.waitForFunction(()=>!submitting&&!syncing);
    return r.request().postDataJSON();
  };
  const kind='#editor select[name=kind]',agent='#editor input[name=agent]',model='#editor input[name=model]';
  const slots='#arguments select[name=slots]',members='#arguments input[name=members]';
  const values=target=>p.locator(target).evaluateAll(rows=>rows.map(row=>row.value));
  const fit=async()=>{
    for(const width of [320,390,1360,320]){
      await p.setViewportSize({width,height:820});
      assert.deepEqual(await p.evaluate(()=>[document.documentElement,...document.querySelectorAll(
        '#editor,#fields,#arguments,.dgPicks,.upInventory,.roGrant,.dgSummary,.dispatchPending')]
        .filter(e=>e.clientWidth&&e.scrollWidth>e.clientWidth+2).map(e=>e.id||e.className)),[],width+'px');
    }
  };
  const batch=async(nodes,k)=>{
    await go('nodes');
    for(const id of nodes)await p.tap('[data-select-node="'+id+'"]');
    await p.tap('[data-action=batchCommand]');
    await p.selectOption(kind,k);
  };

  await p.goto(base+'/#nodes/mini-a/agents/qc');await login(admin);
  await p.tap('.roGrant [data-kind="dispatch.extend"]');
  assert.deepEqual(await values(members+':checked'),['qc']);
  assert.equal(await p.inputValue(slots),'');
  await fit();await close();
  await p.tap('#roAdd [data-kind="agent.add"]');
  for(const id of ['qc','main','Bad','a.b']){
    await p.fill(agent,id);
    assert.ok(await p.isDisabled('#save'));
  }
  await p.fill(agent,'research');
  assert.ok(await p.isEnabled('#save'));
  assert.match(await p.innerText('#dgReview'),/自动追加/);
  beat('mini-a',{create:false});
  await p.evaluate(()=>refresh(false));
  await p.tap('#save');
  await p.waitForSelector('#editError:not(:empty)');
  assert.equal(pool.sql('SELECT count(*) n FROM operations').get().n,0);
  await close();
  await p.tap('#roAdd [data-kind="agent.add"]');
  await p.fill(agent,'research');assert.ok(await p.isDisabled('#save'));
  await p.fill(agent,'approved');assert.ok(await p.isEnabled('#save'));
  await close();
  beat('mini-a');
  await p.evaluate(()=>refresh(false));
  await batch(['mini-a','mini-b'],'agent.add');
  assert.deepEqual(await values('#dgModels option'),['direct/chat','pool/shared']);
  await p.fill(agent,'research');await p.fill(model,'pool/local-0');
  assert.ok(await p.isDisabled('#save'));
  await p.fill(model,'pool/shared');
  await fit();
  const add=await save();
  assert.deepEqual(add.nodes.sort(),['mini-a','mini-b']);
  assert.equal(add.kind,'agent.add');
  assert.deepEqual(add.args,{agent:'research',model:'pool/shared'});

  await batch(['mini-c','mini-d'],'dispatch.extend');
  assert.deepEqual(await values(members),['qc']);
  assert.match(await p.innerText('.dgPicks'),/各机名称不同/);
  assert.ok(await p.isDisabled('#save'));
  assert.deepEqual((await values(slots+' option')).slice(0,2),['','6']);
  await p.tap(members);
  await p.selectOption(slots,'8');
  await fit();
  const extend=await save();
  assert.deepEqual(extend.nodes.sort(),['mini-c','mini-d']);
  assert.equal(extend.kind,'dispatch.extend');
  assert.deepEqual(extend.args,{agents:['qc'],slots:8});
  assert.equal(pool.sql("SELECT count(*) n FROM operations WHERE status='queued'").get().n,4);
  await p.tap('#logout');await login(operator);
  await go('commands');await p.tap('#contextAction');
  await p.waitForSelector(kind);
  assert.ok(!(await values(kind+' option')).includes('dispatch.extend'));
  assert.deepEqual(errors,[]);
  console.log('PASS managed agent creation, local permission changes, fixed IDs, batch member and model intersections, concurrency and mobile layout');
}finally{
  await browser?.close();
  if(server.listening)await new Promise(done=>server.close(done));
  rmSync(tmp,{recursive:true,force:true,maxRetries:3});
}
