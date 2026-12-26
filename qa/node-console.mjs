import {navTarget} from './nav-target.mjs';
// Runs only against a loopback server, a simulated worker and injected recovery client.
// Use --screenshots to refresh the two node console examples in docs/images.

const { chromium }=await import('playwright-core');
const { createPoolServer }=await import('../lib/http.mjs');
const { randomBytes }=await import('node:crypto');
const { once }=await import('node:events');
const {default:assert}=await import('node:assert/strict');
const {mkdtempSync,mkdirSync,rmSync}=await import('node:fs');
const {join}=await import('node:path');

const token = ()=>randomBytes(32).toString('base64url');
const admin=token(), worker=token(), id='lab-01', instance='worker1';

const root=join(import.meta.dirname,'../.local/tmp');
const images=join(import.meta.dirname,'../docs/images');
mkdirSync(root,{recursive:true,mode:0o700});
const tmp=mkdtempSync(join(root,'node-console-'));
process.env.TMPDIR=tmp;
process.env.AGENT_DEPARTMENTS='{}';
process.env.MODEL_RATES=JSON.stringify({'sample/research':{input:1,output:3}});
let time=Date.now();
const entity='switch.test_only',ha='https://ha.invalid',fingerprint='a'.repeat(64);
const recoveryEnv={
  BITWARDEN_URL:'https://vault.example', HA_URL:ha, HA_TOKEN:token(),
  POWER_TARGETS:JSON.stringify({[id]:{provider:'homeassistant',entity,fingerprint}}),
  UNLOCK_TARGETS:JSON.stringify({[id]:{fingerprint,alias:'mini_01'}})
};
const calls=[];
const recoveryRequest=async (url,opts)=>{
  calls.push(url);
  assert.equal(opts.redirect,'error');
  assert.equal(opts.headers.authorization,'Bearer '+recoveryEnv.HA_TOKEN);
  if (url===ha+'/api/states/'+entity) {
    return Response.json({entity_id:entity,state:'off',last_changed:new Date(time-61000).toISOString()});
  }
  assert.equal(url,ha+'/api/services/switch/turn_on');
  assert.equal(opts.method,'POST');
  assert.deepEqual(JSON.parse(opts.body),{entity_id:entity});
  return Response.json([]);
};
const {server}=createPoolServer({workers:{[id]:worker},admin,file:':memory:',clock:()=>time,recoveryEnv,recoveryRequest});

server.listen(0,'127.0.0.1');await once(server,'listening');
const base=`http://127.0.0.1:${server.address().port}`;
const workerRequest=async(verb,body={})=>{
 const r=await fetch(`${base}/api/worker/${verb}`,{method:'POST',headers:{Authorization:'Bearer '+worker,'Content-Type':'application/json'},body:JSON.stringify({id,instance,...body})});
 if(!r.ok)throw Error('worker '+verb+' '+await r.text());return r.json()
};
const state=async(token=admin)=>{const r=await fetch(base+'/api/state',{headers:{Authorization:'Bearer '+token}});assert.equal(r.status,200);return r.json()};
const heartbeat=async (receipt,fields={})=>workerRequest('heartbeat',{
 agents:['main','writer'],slots:2,tags:['docs'],cpu:12,memory:42,mock:false,running:[],receipt,
 machine:{fingerprint: 'a'.repeat(64),hostname:'mac-mini-01',chip:'Apple M4',os:'macOS',version:'2026.12.14',model:'openai/gpt',cores:10,ramGB:24,diskFreeGB:180,ready:true,managed:true,gateway:true,checkedAt:time,agents:[{id:'main',isDefault:true,model:'openai/gpt',skills:[{name:'sample',enabled:true,eligible:true,editable:true},{name:'test.ro',enabled:true,eligible:true,editable:false}]},{id:'writer',skills:null}],power:{autoRestart:true,fileVault:'on',operations:['power.restart','power.shutdown','power.autorestart','power.schedule']},skills:[{name:'sample',enabled:true}],backups:[]},...fields
});
const done=async(expected,output)=>{
 const {job}=await workerRequest('claim');assert.ok(job,'missing job');
 assert.match(job.prompt,expected);
 const r=await workerRequest('finish',{jobId:job.id,lease:job.lease,ok:true,output});
 assert.equal(r.ok,true);return job.id;
};

const post=async(path,body,auth=admin,expected=200)=>{
  const r=await fetch(base+'/api/'+path,{
    method:'POST',body:JSON.stringify(body),headers:{Authorization:'Bearer '+auth,'content-type':'application/json'},redirect:'error'
  });
  assert.equal(r.status,expected,path);
  return r.json();
};

let browser, p;
try{
 await heartbeat();
 browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    env:{PATH:process.env.PATH,HOME:tmp,TMPDIR:tmp,XDG_CACHE_HOME:tmp,XDG_CONFIG_HOME:tmp},
    args:['--disk-cache-dir='+tmp,'--disable-background-networking','--no-first-run','--disable-sync','--no-default-browser-check']});
 p=await browser.newPage({viewport:{width:1360,height:850},deviceScaleFactor:process.argv.includes('--screenshots')?1.5:1});
 await p.route('**/*',r=>r.request().url().startsWith(base+'/')?r.continue():r.abort());

 const errors=[];
 p.setDefaultTimeout(5500);
 p.on('pageerror',err=>errors.push(err.message));
 let dismiss=false;
 p.on('dialog',d=>dismiss?d.dismiss():d.accept());
 p.on('response',r=>{if (r.status()>=400 && r.status()!==401 && !r.url().endsWith('/favicon.ico')) errors.push(new URL(r.url()).pathname+' '+r.status())});
 const click=sel=>p.locator(sel).first().click();
 const fill=(sel,text)=>p.locator(sel).fill(text);
 const wait=sel=>p.waitForSelector(sel,{state:'visible'});
 const signIn=async key=>{await fill('#login [name=token]',key);await click('#login [type=submit]');await wait('#shell')};
 const goto=async key=>{await click(await navTarget(p,`nav [href="#${key}"]`));await wait(`nav [href="#${key}"][aria-current]`)};
 const submit=async (path,keep=false,btn='#save')=>{
   const result=p.waitForResponse(r=>r.url()===base+'/api/'+path&&r.request().method()==='POST');
   await click(btn);
   const response=await result;
   assert.ok(response.ok(),'POST '+path+' HTTP '+response.status());
   if(!keep) await p.waitForSelector('dialog[open]',{state:'hidden'});
   await p.waitForFunction(()=>!document.getElementById('reload').disabled);
   return response.json();
 };
 const close=async()=>{await p.keyboard.press('Escape');await p.waitForSelector('dialog[open]',{state:'hidden'})};
 const refresh=async()=>{
   const response=p.waitForResponse(r=>r.url()===base+'/api/state');
   await click('#reload');await response;
   await p.waitForFunction(()=>!document.getElementById('reload').disabled);
 };
 const user=async (uid,role)=>{
   await goto('users');await click('#contextAction');
   await fill('#editor [name=id]',uid);await p.selectOption('#editor [name=role]',role);
   if(role==='employee'){await fill('#editor [name=department]','销售部');await fill('#editor [name=agents]','main')}
   const created=await submit('users',true);await wait('#editor .secret');
   assert.equal(await p.textContent('#editor .secret'),created.token);
   await close();return created.token;
 };

 await p.goto(base+'/'); await signIn(admin);await wait('[data-action=node]');await click('[data-action=node]');
 await click('.deviceTabs a[href$="/enrollment"]');
 await click('[data-action=policy]');
 await fill('#editor [name=limit]','4');
 dismiss=true;
 await click('#save');
 await wait('#editor[open] #save:enabled');
 assert.equal(await p.inputValue('#editor [name=limit]'),'4');
 dismiss=false;
 await close();
 console.log('PASS cancelling policy confirmation preserves the editor and its values');
 await click('.deviceTabs a[href$="/agents"]');
 await wait('.agentRoster');

 await p.setViewportSize({width:378,height:850});

 assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth),378);
 await p.setViewportSize({width:1360,height:850});
 await click('[data-action=profile]');
 await fill('#editor [name=limit]','1');await fill('#editor [name=roles]','project');
 await submit('nodes/'+id+'/agents/main');
 const first=(await state()).nodes[0].machine.agents[0];
 assert.equal(first.policy.limit,1);assert.deepEqual(first.policy.roles,['project']);
 await click('[data-action=toggleAgent]');
 await wait('.agentRoster a:has-text("已暂停")');
 assert.equal((await state()).nodes[0].machine.agents[0].policy.paused,true);
 await click('[data-action=toggleAgent]');
 await wait('[data-action=agentTask]');
 await click('[data-action=agentTask]');assert.equal(await p.inputValue('#composer [name=pin]'),id);
 await p.selectOption('#composer [name=byRole]','role');assert.equal(await p.inputValue('#composer [name=agent]'),'project');
 await click('#scheduling summary');
 assert.deepEqual(await p.locator('#skillList option').allTextContents(),['sample','test.ro']);
 await fill('#composer [name=skill]','sample');
 await p.selectOption('#composer [name=maxAttempts]','2');
 await fill('#composer [name=prompt]','Smoke role');
 await submit('jobs',false,'#composer [type=submit]');
 await heartbeat();
 const result=(await state()).jobs[0];assert.equal(result.agent,'project');assert.equal(result.byRole,true);assert.equal(result.pin,id);assert.equal(result.skill,'sample');

 const {job:firstTry}=await workerRequest('claim');
 assert.equal(firstTry.agent,'main');
 await workerRequest('finish',{jobId:firstTry.id,lease:firstTry.lease,ok:false,output:'simulated retry'});
 await refresh();
 const row=p.locator('.table tbody tr').first();
 assert.equal(await row.locator('td').nth(2).innerText(),'角色 project');
 assert.equal(await row.locator('td').nth(3).innerText(),'待分配');
 console.log('PASS retry jobs do not appear assigned to a previous worker');

 await done(/Smoke role/,'ok');
 assert.equal((await state()).jobs[0].assignedAgent,'main');
 console.log('PASS profile limit, roles, pause/resume, pin, named role routing, per-agent skill filter');
 await p.evaluate(()=>location.hash='nodes/lab-01/agents/main');
 await click('[data-action=editSkills]');
 const disabled=p.locator('#editor [name=skill][value="test.ro"]');
 assert.equal(await disabled.isDisabled(),true);
 await p.uncheck('#editor [name=skill][value=sample]');
 await submit('commands');
 const op=(await heartbeat()).command;assert.equal(op.kind,'agent.skills');
 assert.deepEqual(op.args,{agent:'main',skills:['test.ro']});
 await heartbeat({id:op.id,ok:true,message:'simulated confirmation'});
 console.log('PASS managed skills retain readonly values');
 await click('.deviceTabs [href$="/power"]');
 await wait('.powerOperations');
await refresh();
 await click('.powerOperations [data-action=pause]');
 await click('[data-action=powerAction][data-id="power.restart"]');
 await fill('#editor [name=confirm]','wrong');
 await click('#save');await wait('#editError:not(:empty)');
 assert.equal((await state()).commands.length,1);
 await fill('#editor [name=confirm]',id);
 await submit('commands');
 const planned = (await heartbeat()).command;
 assert.equal(planned.kind,'power.restart');assert.deepEqual(planned.args,{});
 await heartbeat({id:planned.id,ok:true,message:'test stub never restarts'});
 console.log('PASS power restrictions and simulated restart API with confirm, no real system operation');
 await p.evaluate(()=>location.hash='nodes/lab-01/power');
 await wait('[data-action=vault]');await click('[data-action=vault]');
 const fake='ab5b3cbf-11eb-4cbd-84c5-b904d3322687';
 await fill('#editor [name=login]','not-an-id');
 assert.equal(await p.inputValue('#editor [name=login]'),'');
 await fill('#editor [name=login]',fake);
 assert.equal(await p.inputValue('#editor [name=login]'),fake);
 const binding=p.waitForRequest(base+'/api/nodes/'+id+'/vault');
 await submit('nodes/'+id+'/vault');
 const emptyRefs={login:'',recovery:'',remote:''},expected={...emptyRefs,fingerprint};
 assert.deepEqual((await binding).postDataJSON().expected,expected);
 await post('nodes/'+id+'/vault',{...emptyRefs,expected},admin,409);
 await click('[data-action=vault]');
 await fill('#editor [name=login]','');
 dismiss=true;await click('#save');
 await wait('#editor[open] #save:enabled');
 assert.equal(await p.inputValue('#editor [name=login]'),'');
 dismiss=false;await close();
 await post('nodes/'+id+'/vault',{login:'not-an-id',recovery:'',remote:''},admin,400);
 await click('[data-action=vaultOpen]');
 await wait('#editor .launch');
 assert.equal(await p.getAttribute('#editor .launch','href'),'https://vault.example/#/vault?itemId='+fake);
 await close();
 console.log('PASS UUID-only Bitwarden references and safe destination');
 await click('[data-action=unlock]');
 await wait('#unlockCommand');assert.equal(await p.textContent('#unlockCommand'),'ssh -o StrictHostKeyChecking=yes -o ForwardAgent=no -o ClearAllForwardings=yes mini_01');
 assert.ok(await p.isVisible('[data-action=copyFingerprint]'));
 console.log('PASS verified alias and exact offline command, no SSH or clipboard invocation');



 await close();
 time+=240000;
 await refresh();
 await click('[data-action=powerAction][data-id=start]');
 await fill('#editor [name=confirm]',id);
 await submit('nodes/'+id+'/start');
 assert.deepEqual(calls,[ha+'/api/states/'+entity,ha+'/api/services/switch/turn_on']);
 await heartbeat();
 if (process.argv.includes('--screenshots')) await screenshots({page:p,post,workerRequest,heartbeat,refresh,images,id});
 console.log('PASS offline power-on call to injected Home Assistant substitute');

 const operator=await user('test-operator','operator');
 await click('#logout');await signIn(operator);await goto('nodes');
 await click('[data-action=node]');
 await wait('.machine');
 assert.equal(await p.isVisible('[href$="/power"]'),false);
 const limited=await state(operator);
 for(const key of ['vault','startProvider','unlockAlias']) assert.equal(limited.nodes[0][key],undefined);
 assert.equal(limited.nodes[0].machine.power,undefined);
 await post('nodes/'+id+'/unlock',{confirm:id},operator,403);
 await post('nodes/'+id+'/start',{confirm:id},operator,403);
 await post('nodes/'+id+'/agents/main',{paused:true,roles:[],limit:1},operator,403);
 await post('nodes/'+id+'/vault/open',{purpose:'login'},operator,403);
 await click('.deviceTabs a[href$="/agents"]');await wait('.agentRoster');
 assert.equal(await p.isVisible('[data-action=profile]'),false);
 console.log('PASS non-admin permissions');
 assert.deepEqual(errors,[]);

} catch(err) {
 console.error('Fail at',p?.url(),(await p?.locator('#editError').textContent().catch(()=>'')),(await p?.locator('#formError').textContent().catch(()=>'')));
 throw err;
} finally {
 await browser?.close();
 server.closeAllConnections();server.close();
 rmSync(tmp,{force:true,recursive:true,maxRetries:3});
}

async function screenshots({page,post,workerRequest,heartbeat,refresh,images,id}) {
  // This fixture is entirely synthetic and visibly labelled as an example.
  mkdirSync(images,{recursive:true});
  const roster=[
    ['research','fieldwork',3], ['writer','editorial',2], ['reviewer','quality',2],
    ['analyst','analysis',2], ['translator','language',1]
  ];
  const skills=['web-search','source-check','report.export'].map(name=>({name,enabled:true,eligible:true,editable:name!=='source-check'}));
  const machine={
    fingerprint,hostname:'sample-mini',chip:'Apple M4 Pro',os:'macOS 26',cores:12,ramGB:48,
    diskFreeGB:326,version:'2026.12.14',gateway:true,ready:true,managed:true,model:'sample/research',
    agents:roster.map(([id],index)=>({id,isDefault:index===0,model:'sample/'+id,skills})),
    skills,backups:[],checkedAt:time,
    power:{fileVault:'on',autoRestart:true,operations:['power.restart','power.shutdown','power.autorestart','power.schedule']}
  };
  for(let i=0;i<24;i++) await heartbeat(undefined,{
    machine,agents:roster.map(([id])=>id),slots:6,
    cpu:Math.round(39+11*Math.cos(i/2)+8*Math.sin(i*5)),memory:Math.round(54+7*Math.cos(i/4)+4*Math.sin(i))
  });
  await post(`nodes/${id}/settings`,{name:'市场调研组（模拟设备）',department:'示例业务部',group:'上海办公室'});
  for(const [name,role,limit] of roster) {
    await post(`nodes/${id}/agents/${name}`,{roles:[role],limit,paused:name==='translator'});
  }
  await page.setViewportSize({width:1380,height:1080});
  await page.goto(base+'/#nodes/'+id+'/power');
  await page.reload();
  await page.waitForSelector('.machineTitle:has-text("模拟设备")');
  await page.waitForSelector('.powerOperations [data-id="power.restart"]');
  await page.locator('#toast').waitFor({state:'hidden'});
  await page.screenshot({path:join(images,'power.png'),fullPage:true});
  await post(`nodes/${id}/resume`,{});
  for (let i=0;i<28;i++) {
    const agent=i<26?'research':i===26?'writer':'reviewer';
    await post('jobs',{pin:id,agent,prompt:'整理公开市场资料，核对发布来源'},admin,201);
    const {job}=await workerRequest('claim');
    assert.equal(job.agent,agent);
    if(i<24)await workerRequest('finish',{
      jobId:job.id,lease:job.lease,ok:true,output:'样例结果',
      usage:{input:1642,output:568,provider:'sample',model:'research'}
    });
  }
  await page.goto(base+'/#nodes/'+id+'/agents/research');
  await refresh();
  await page.waitForSelector('.agentWorkspace');
  await page.setViewportSize({width:1380,height:1192});
  await page.mouse.move(0,0);
  await page.waitForSelector('.machineTitle:has-text("模拟设备")');
  await page.waitForSelector('.roster a:has-text("执行中")');
  await page.locator('#toast').waitFor({state:'hidden'});
  await page.screenshot({path:join(images,'agents.png')});
  console.log('PASS simulated device screenshots generated');
}
