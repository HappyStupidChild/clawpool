// Make a second administrator save between the browser's last check and the
// controller's write. Use an in-memory controller and a single simulated Mac.
import {chromium} from 'playwright-core';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';
import {once} from 'node:events';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';

const root=join(import.meta.dirname,'../.local/tmp');
mkdirSync(root,{recursive:true,mode:0o700});
const tmp=mkdtempSync(join(root,'conflicts-ui-'));
process.env.TMPDIR=tmp;
const key=()=>randomBytes(32).toString('hex');
const admin=key(),now=1767225600000;
const {server,pool,fleet}=createPoolServer({admin,workers:{mini:key()},recoveryEnv:{},clock:()=>now});
let browser;
try{
  const partner=pool.access.issue({id:'second',role:'admin'},master).token;
  fleet.heartbeat({id:'mini',instance:'demo',mock:false,agents:['main','writer'],slots:8,
    running:[],tags:[],cpu:10,memory:60,machine:{fingerprint:'a'.repeat(64),ready:true,gateway:true,managed:true,
      checkedAt:now,agents:[{id:'main'},{id:'writer'}],skills:[]}});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    env:{PATH:process.env.PATH,HOME:tmp,TMPDIR:tmp,XDG_CACHE_HOME:tmp,XDG_CONFIG_HOME:tmp},
    args:['--disk-cache-dir='+tmp,'--disable-background-networking','--no-first-run','--disable-sync','--no-default-browser-check']});
  const p=await browser.newPage({viewport:{width:360,height:760},hasTouch:true,isMobile:true});
  p.setDefaultTimeout(6500);
  const errors=[];
  p.on('pageerror',err=>errors.push(err.message));
  const prompts=[];
  p.on('dialog',d=>{prompts.push(d.message());return d.accept();});
  let concurrent=null;
  await p.route('**/*',async route=>{
    const r=route.request();
    if(!r.url().startsWith(base+'/'))return route.abort();
    if(r.method()==='POST'&&r.url()===concurrent?.url){
      const {url,body}=concurrent;
      concurrent=null;
      const reached=await fetch(url,{method:'POST',redirect:'error',signal:AbortSignal.timeout(5000),
        headers:{authorization:'Bearer '+partner,'content-type':'application/json'},body:JSON.stringify(body)});
      if(!reached.ok)errors.push('Unexpected HTTP '+reached.status+' when writing partner update');
    }
    return route.continue();
  });
  const ready=()=>p.waitForFunction(()=>!submitting&&!syncing);
  const save=async(path,expected,body,button='#save')=>{
    const url=base+'/api/'+path;
    concurrent={url,body};
    const [response]=await Promise.all([
      p.waitForResponse(r=>r.url()===url&&r.request().method()==='POST'),
      p.tap(button)
    ]);
    assert.equal(response.status(),409,path);
    assert.deepEqual(response.request().postDataJSON().expected,expected);
    await ready();
    const selector=button==='#save'?'#editError':'#toast';
    await p.waitForSelector(selector,{state:'visible'});
    assert.match(await p.innerText(selector),/已变化.*刷新/);
    assert.ok(await p.evaluate(()=>[document.documentElement,...document.querySelectorAll('dialog[open],#fields')]
      .every(el=>!el.clientWidth||el.scrollWidth<=el.clientWidth+2)));
    if(button==='#save'){
      await p.tap('#editor .dialogHead button');
      await p.waitForSelector('#editor[open]',{state:'hidden'});
    }
    await p.tap('#reload');
    await ready();
    console.log('PASS 360px concurrent '+path+(button==='#save'?' edit':' toggle')+' detected and UI refreshed');
  };
  await p.goto(base+'/#nodes');
  await p.fill('#login input',admin);
  await p.tap('#login button');
  await p.tap('[data-action=policy]');
  await p.fill('#editor [name=limit]','6');
  await save('policies',null,{name:'*',maxSlots:2,autoThrottle:true});
  assert.equal(fleet.policies()['*'].maxSlots,2);
  await p.tap('[data-action=node][data-id=mini]');
  await p.tap('[data-action=settings]');
  await p.fill('#editor [name=name]','stale');
  await save('nodes/mini/settings',{name:'',group:'',department:'',allowedAgents:null,autoThrottle:false},
    {name:'fresh',group:'reports',allowedAgents:['main']});
  assert.equal(pool.nodes()[0].name,'fresh');
  await p.tap('[data-action=capacity]');
  await p.fill('#editor [name=limit]','5');
  await save('nodes/mini/capacity',null,{limit:4});
  assert.equal(pool.nodes()[0].cap,4);
  await p.tap('.deviceTabs a[href$="/agents"]');
  await p.tap('[data-action=profile][data-id=main]');
  await p.fill('#editor [name=roles]','stale');
  const active={roles:['active'],limit:1,paused:false};
  const updated={roles:['other'],limit:2,paused:false};
  await save('nodes/mini/agents/main',{roles:[],limit:null,paused:false},active);
  assert.deepEqual(pool.nodes()[0].machine.agents[0].policy,active);
  await save('nodes/mini/agents/main',active,updated,'[data-action=toggleAgent][data-id=main]');
  assert.deepEqual(pool.nodes()[0].machine.agents[0].policy,updated);
  await p.tap('[data-action=profile][data-id=main]');
  assert.equal(await p.inputValue('#editor [name=roles]'),'other');
  assert.equal(await p.inputValue('#editor [name=limit]'),'2');
  assert.equal(await p.isChecked('#editor [name=paused]'),false);
  await p.keyboard.press('Escape');
  pool.organization.save(master,'departments',{id:'sales',name:'销售部',description:'',revision:0,archived:false});
  pool.organization.save(master,'positions',{id:'writer',department:'sales',name:'文案岗',description:'',revision:0,archived:false});
  pool.access.issue({id:'planner',role:'employee',department:'sales',roles:['other']},master);
  fleet.settings('mini',{department:'marketing',name:'fresh'});
  await p.goto(base+'/#nodes/mini');
  await p.tap('#reload');
  await ready();
  await p.tap('[data-action=settings]');
  assert.ok(await p.locator('#orgDepartmentChoices option[value=sales]').count());
  await p.fill('#editor [name=department]','sales');
  await p.tap('#save');
  await p.waitForSelector('#editor[open]',{state:'hidden'});
  await ready();
  assert.match(prompts.at(-1),/销售部（sales）[\s\S]*other[\s\S]*planner/);
  assert.equal(pool.nodes()[0].department,'sales');
  await p.tap('.deviceTabs a[href$="/agents"]');
  await p.tap('[data-action=profile][data-id=main]');
  await p.selectOption('#agentPosition','writer');
  assert.equal(await p.inputValue('#editor [name=roles]'),'other, writer');
  await p.tap('#save');
  await p.waitForSelector('#editor[open]',{state:'hidden'});
  await ready();
  assert.deepEqual(pool.nodes()[0].machine.agents[0].policy,{...updated,roles:['other','writer']});
  console.log('PASS 360px department impact review and position picker preserve unrelated policy');
  assert.deepEqual(errors,[]);
}finally{
  await browser?.close();
  await new Promise(resolve=>server.close(resolve));
  rmSync(tmp,{recursive:true,force:true});
}
