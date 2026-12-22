// Chromium with an isolated profile, loopback HTTP, in-memory controller and
// synthetic worker reports. Never open an existing browser or a live console.
import {chromium} from 'playwright-core';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';

const root=join(import.meta.dirname,'../.local/tmp');
mkdirSync(root,{recursive:true,mode:0o700});
const dir=mkdtempSync(join(root,'blueprint-screen-'));
process.env.TMPDIR=dir;
const token=()=>randomBytes(32).toString('base64url');
const admin=token(),workers={east:token(),west:token()},now=Date.now();
let server,browser;
try{
  const ctx=createPoolServer({workers,admin,clock:()=>now,file:':memory:',recoveryEnv:{},accountingEnv:{}});
  const {pool,fleet}=ctx;
  server=ctx.server;
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port;
  for(const [id,department,agentName] of [['east','华东','上海小编'],['west','西部','西安小编']]){
    fleet.heartbeat({id,instance:'proc-'+id,agents:['main'],mock:false,slots:3,running:[],tags:[],cpu:0,memory:1,
      machine:{fingerprint:(id==='east'?'a':'b').repeat(64),checkedAt:now,ready:true,gateway:true,skills:[],
        agents:[{id:'main',name:agentName,skills:[{name:'news.digest',enabled:true,eligible:true}]}]}});
    fleet.settings(id,{department});
  }
  const position=(id,archived,revision)=>pool.organization.save(master,'positions',{
    id,department:'华东',name:id==='brief'?'简报员':'停用岗位',description:'',archived,revision});
  position('brief',false,0);
  position('legacy',false,0);
  position('legacy',true,1);
  const operator=pool.access.issue({id:'observer',role:'operator'},master).token;
  const policy=id=>pool.nodes().find(row=>row.id===id).machine.agents[0].policy;
  const manager=pool.blueprints;
  browser=await chromium.launch({headless:true,
    executablePath:process.env.CHROME_PATH||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    env:{PATH:process.env.PATH,HOME:dir,TMPDIR:dir,XDG_CACHE_HOME:dir,XDG_CONFIG_HOME:dir},
    args:['--disk-cache-dir='+dir,'--disable-background-networking','--no-first-run','--disable-sync','--no-default-browser-check']});
  const p=await browser.newPage({viewport:{width:390,height:844},hasTouch:true,isMobile:true});
  const errors=[];
  p.on('pageerror',e=>errors.push(e.message));
  p.setDefaultTimeout(6500);
  await p.route('**/*',r=>r.request().url().startsWith(origin+'/')?r.continue():r.abort());
  const wait=selector=>p.locator(selector).first().waitFor({state:'visible'});
  const click=selector=>p.locator(selector).first().click();
  const login=async key=>{
    await p.fill('#login input',key);
    await click('#login button');
    await wait('#shell');
  };
  const fit=async()=>{
    for(const [width,height] of [[320,660],[390,844],[755,790],[1380,960]]){
      await p.setViewportSize({width,height});
      const overflow=await p.evaluate(()=>[...document.querySelectorAll('#blueprintDialog,#blueprintDialog > *,.bpTarget,.bpSearch,.bpCard,.bpRow,.bpChange,.bpSpec,#bpCreate,.bpOriginal,.bpField')]
        .filter(n=>n.clientWidth&&n.scrollWidth>n.clientWidth+2).map(n=>n.id||n.className));
      assert.deepEqual(overflow,[],'horizontal overflow at '+width+' px: '+overflow.join(', '));
    }
  };
  const confirm=async()=>{
    await p.check('#bpAgree');
    await click('#bpCommit');
  };
  const current=()=>[...manager.plans().values()].find(x=>x.name==='简报策略');
  await p.goto(origin+'/#nodes');
  await login(admin);
  await click('[data-action=blueprints]');
  await click('#bpNew');
  await wait('#bpKnownRoles');
  assert.match(await p.innerText('#bpKnownRoles'),/简报员/);
  assert.doesNotMatch(await p.innerText('#bpKnownRoles'),/停用岗位/);
  await p.fill('#bpCreate [name=name]','简报策略');
  await p.selectOption('#bpKnownRoles','brief');
  await p.selectOption('#bpKnownRoles','brief');
  await p.selectOption('#bpKnownSkills','news.digest');
  assert.equal(await p.inputValue('#bpRoles'),'brief');
  assert.equal(await p.inputValue('#bpSkills'),'news.digest');
  await fit();
  await click('#bpSave');await wait('#bpDepartment');
  await p.selectOption('#bpDepartment',{label:'华东'});
  await p.fill('#bpQuery','上海小编');
  assert.equal(await p.locator('.bpTarget').count(),1);
  await click('#bpAll');
  await p.selectOption('#bpDepartment',{label:'西部'});
  assert.match(await p.innerText('#bpCount'),/隐藏 1/);
  await p.fill('#bpQuery','');
  await fit();
  await click('#bpReview');
  assert.match(await p.innerText('.bpOriginal'),/华东/);
  await confirm();
  await wait('#bpDetach');
  assert.deepEqual(policy('east').roles,['brief']);
  assert.deepEqual(policy('west').roles,[]);
  await click('#bpEdit');await wait('#bpCreate');
  await p.fill('#bpRoles','new-role');
  const id=current().id;
  manager.write(id,'update',{name:'简报策略',roles:['brief'],limit:2,skills:['news.digest'],revision:1},master);
  await click('#bpSave');await wait('#bpError');
  assert.match(await p.innerText('#bpError'),/已更新/);
  assert.equal(await p.inputValue('#bpRoles'),'new-role');
  await click('#bpBack');await wait('#bpEdit');
  await click('#bpEdit');await wait('#bpCreate');
  assert.equal(await p.inputValue('#bpCreate [name=limit]'),'2');
  await p.fill('#bpRoles','new-role');
  await fit();
  await click('#bpSave');await wait('#bpResults');
  assert.equal(current().revision,3);
  assert.match(await p.innerText('#bpStatus'),/偏差/);
  assert.deepEqual(policy('east').roles,['brief']);
  await click('#bpCopy');await wait('#bpCreate');
  assert.equal(await p.inputValue('#bpCreate [name=name]'),'');
  assert.equal(await p.inputValue('#bpRoles'),'new-role');
  await p.fill('#bpCreate [name=name]','另一方案');
  await click('#bpSave');await wait('#bpDelete');
  await click('#bpDelete');await confirm();await wait('#bpHistory');
  assert.equal(manager.plans().size,1);
  console.log('PASS role and skill suggestions, Chinese search, departmental review, stale draft protection, independent copy and delete');

  for(let i=0;i<20;i++){
    const write=verb=>{
      const {node,agent,version}=manager.preview(id).targets.find(t=>t.node==='west');
      manager.write(id,verb,{targets:[{node,agent,version}]},master);
    };
    write('apply');
    write('detach');
  }
  await click('#bpHistory');await wait('#bpOlder');
  await click('#bpOlder');await wait('[data-undo]');
  await click('.bpChange summary');
  assert.match(await p.innerText('.bpChange'),/版本 1/);
  await fit();
  await click('[data-undo]');await wait('#bpAgree');
  await confirm();await wait('#bpOlderBack');
  assert.deepEqual(policy('east').roles,[]);
  assert.equal(current().revision,3);
  await p.evaluate(()=>signOut());
  await login(operator);
  await click('[data-action=blueprints]');await click('[data-compare]');await wait('#bpResults');
  assert.equal(await p.locator('#bpEdit,#bpCopy,#bpDelete,#bpReview').count(),0);
  assert.deepEqual(errors,[]);
  console.log('PASS mobile and desktop layouts, older page rollback and read-only operator');
}finally{
  await browser?.close();
  if(server)await new Promise(resolve=>server.close(resolve));
  rmSync(dir,{recursive:true,force:true,maxRetries:3});
}
