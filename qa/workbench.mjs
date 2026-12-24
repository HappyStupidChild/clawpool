// Synthetic, local-only employee dispatch. Role IDs may match granted Agent IDs.
// No simulator calls an actual OpenClaw process or external service.
import {launchPhone} from './phone-browser.mjs';
import {createPoolServer} from '../lib/http.mjs';
import {employeeScope} from '../lib/employee-scopes.mjs';
import {master} from '../lib/access.mjs';
import {randomBytes,randomUUID} from 'node:crypto';
import {once} from 'node:events';
import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';

const root=join(import.meta.dirname,'../.local/tmp');
mkdirSync(root,{recursive:true,mode:0o700});
const tmp=mkdtempSync(join(root,'employee-'));
process.env.TMPDIR=tmp;
const key=()=>randomBytes(32).toString('base64url');
const admin=key(),node='private-host',other='foreign-host',hiddenAgent='private-writer';
const department='市场部',name='editor',common='brief';
let now=Date.parse('2027-04-12T00:35:00Z');
const workers={[node]:key(),[other]:key()};
const {server,pool,fleet,jobInputs}=createPoolServer({admin,workers,file:':memory:',clock:()=>now,recoveryEnv:{},accountingEnv:{}});
const desktop={width:1360,height:947};
const roles=['brief','research','archive'],agents=['brief','main'];
const user=(id,agents,roles)=>pool.access.issue({id,role:'employee',department,agents,roles},master).token;
const staff=user(name,agents,roles);
const prompt='根据本周市场调研资料，汇总三条用户反馈，并为每条反馈提出一项产品改进建议。';
function beat(){
  for(const [i,id] of [node,other].entries()){
    const list=i?['unrelated']:['main',common,hiddenAgent];
    fleet.heartbeat({id,instance:id,mock:false,slots:2,agents:list,tags:[],cpu:12,memory:35,running:[],
      machine:{fingerprint:String(i+1).repeat(64),managed:true,gateway:true,ready:true,checkedAt:now,skills:[],
        agents:list.map(id=>({id,skills:[]}))}});
  }
}
let browser;
try{
  beat();
  fleet.settings(node,{department});
  fleet.settings(other,{department:'研发部'});
  fleet.agentSettings(node,hiddenAgent,{roles:[common,'research'],limit:1,paused:false},master.id);
  fleet.agentSettings(other,'unrelated',{roles:[common,'archive'],limit:1,paused:false},master.id);
  const doc=pool.access.upload(master,{kind:'knowledge',name:'市场调研摘要.txt',department,data:Buffer.from('合成资料').toString('base64')});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  const actor=pool.access.identity(name);
  const task={agent:common,byRole:true,prompt};
  jobInputs.submit(actor,{...task,title:'华南门店 · 访谈要点'});
  jobInputs.submit(actor,{...task,title:'新品反馈分类与建议'});
  jobInputs.drafts.save(actor,randomUUID(),{...task,revision:0,missing:0,title:'春季产品调研',knowledge:[doc.id]});
  pool.conversations.handle(actor,'create',{members:['agent:main'],title:'四月内容计划'},randomUUID());
  const touch=process.argv.includes('--webkit');
  browser=await launchPhone(tmp);
  const p=await browser.newPage({viewport:desktop,hasTouch:touch,timezoneId:'Asia/Shanghai'});
  p.setDefaultTimeout(6100);
  const errors=[],posts=[];
  p.on('pageerror',e=>{errors.push(e.message);console.error(e.message);});
  p.on('dialog',d=>d.accept());
  await p.route('**/*',route=>{
    const q=route.request();
    if(!q.url().startsWith(base+'/'))return route.abort();
    if(q.url()===base+'/api/jobs'&&q.method()==='POST')posts.push(q.postDataJSON());
    return route.continue();
  });
  p.on('response',async r=>{if(r.status()>=400&&r.status()!==401)console.error(r.status(),new URL(r.url()).pathname,(await r.text().catch(()=>'' )).slice(0,140));});
  const click=s=>touch?p.locator(s).first().tap():p.locator(s).first().click();
  const wait=s=>p.waitForSelector(s).catch(async e=>{throw Error(s+' '+(await p.locator('#wbAlert,#wbError').allTextContents()).join(' ')+e.message);});
  const ready=()=>wait('#wbTarget');
  await p.goto(base);
  await p.fill('#login [name=token]',staff);await click('#login [type=submit]');
  await ready();
  assert.equal(await p.innerText('#title'),'我的工作');
  await p.selectOption('#wbTarget','role:brief');
  await click('#wbStar');
  await wait('#wbStar:text("取消收藏")');
  for(const [source,title] of [['minutes','团队例会纪要'],['compare','竞品调研对比']]){
    await p.selectOption('#wbSource','starter:'+source);
    await click('#wbNew');
    await p.fill('#wbForm input',title);
    await click('#wbForm button[type=submit]');
    await wait('[data-quick]:has-text("'+title+'")');
  }
  await p.selectOption('#wbSource','starter:report');
  const dir=join(import.meta.dirname,'../docs/images/main');
  for(const width of [1440,1024,320,390]){
    await p.setViewportSize({width,height:width>600?1050:915});
    await p.evaluate(()=>{document.activeElement?.blur();scrollTo(0,0);});
    await p.waitForTimeout(180);
    const bad=await p.evaluate(()=>[document.documentElement,...document.querySelectorAll('#wbHome,.wbCard,#wbHome button,.wbLinks,.wbHead')].filter(el=>el.clientWidth&&el.scrollWidth>el.clientWidth+2).map(el=>el.className||el.id||el.tagName));
    assert.deepEqual(bad,[],String(width)+' '+bad.join(','));
    if(process.argv.includes('--preview')&&[390,1440].includes(width)){
      mkdirSync(dir,{recursive:true});
      await p.screenshot({animations:'disabled',path:join(dir,'workbench'+(width===390?'-mobile':'')+'.png')});
    }
  }
  await click('[data-edit]');await click('[data-change=down]');
  await wait('.wbTile:first-child [data-quick]:has-text("竞品调研对比")');
  await click('#wbSchedule');await wait('#scForm');
  assert.equal(await p.inputValue('#scForm [name=mode]'),'role');
  assert.equal(await p.inputValue('#scForm [name=agent]'),common);
  assert.match(await p.inputValue('#scForm [name=prompt]'),/周报/);
  await click('#scClose');await click('#scDiscard');await p.waitForSelector('#schedulesDialog',{state:'hidden'});
  await click('[data-quick]');
  await wait('#composer[open]');
  assert.equal(await p.inputValue('#jobForm [name=byRole]'),'role');
  assert.equal(await p.inputValue('#jobForm [name=agent]'),common);
  assert.match(await p.inputValue('#jobForm [name=prompt]'),/用表格/);
  assert.equal(posts.length,0);
  await click('#jobForm [type=submit]');
  await p.waitForSelector('#composer',{state:'hidden'});
  assert.equal(posts.length,1);
  assert.equal(posts[0].byRole,true);
  await p.waitForURL('**/#jobs');
  await p.goto(base+'/#workbench');await ready();
  await click('#wbTalk');await wait('#chatCenter');
  await p.goto(base+'/#workbench');await ready();
  await click('[data-draft]');
  await p.waitForFunction(()=>document.querySelector('#jobTitle').value==='春季产品调研');
  assert.equal(await p.inputValue('#jobForm [name=prompt]'),prompt);
  await click('#jobForm [data-action=close]');
  await p.waitForSelector('#composer',{state:'hidden'});
  const grants={agents,roles:[],revision:actor.revision};
  const {confirmation}=employeeScope(pool.access,master,name,grants,true);
  employeeScope(pool.access,master,name,{...grants,confirmation},false);
  await click('#reload');
  await wait('[data-quick]:disabled');
  assert.match(await p.innerText('#wbShortcuts'),/授权已变更/);
  assert.equal(await p.inputValue('#wbTarget'),'');
  await p.selectOption('#wbTarget','agent:brief');
  assert.equal(await p.isDisabled('#wbJob'),false);
  assert.equal(posts.length,1);
  assert.deepEqual(errors,[]);
  console.log('PASS employee home, favorites, scoped launcher, reorder, schedule, manual dispatch, chat, draft and responsive layouts');
}finally{
  await browser?.close();
  server.closeAllConnections();
  await new Promise(resolve=>server.close(resolve));
  rmSync(tmp,{recursive:true,force:true});
}
