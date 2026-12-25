import assert from 'node:assert/strict';
import {randomBytes,createHash} from 'node:crypto';
import {once} from 'node:events';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {createPoolServer} from '../lib/http.mjs';
import {launchPhone} from './phone-browser.mjs';

const root=join(import.meta.dirname,'../.local/tmp');
mkdirSync(root,{recursive:true,mode:0o700});
const temp=mkdtempSync(join(root,'qa-teams-'));
const key=()=>randomBytes(32).toString('base64url'),admin=key(),workers={'mini-01':key(),'mini-02':key()};
const now=Date.now();
const {server,pool,fleet}=createPoolServer({file:':memory:',admin,workers,clock:()=>now,accountingEnv:{},recoveryEnv:{}});
function beat(id){
  pool.transaction(()=>fleet.heartbeat({id,instance:'qa',mock:false,cpu:12,memory:25,slots:3,agents:['main'],tags:[],running:[],acceptsAttachments:true,chatProtocol:1,
    machine:{fingerprint:createHash('sha256').update(id).digest('hex'),hostname:id,agents:[{id:'main',name:id==='mini-01'?'市场调研员':'质量审核员'}],
      checkedAt:now,skills:[],ready:true,gateway:true,managed:true,model:'internal/research',
      delegation:{create:false,agents:false,slots:false,models:false,skills:false,upgrades:false,allowedAgents:['main'],
        allowedSkills:[],removable:[],availableModels:[],allowedModels:['internal/research']}}}));
}
let browser;
try{
  for(const id of Object.keys(workers))beat(id);
  server.listen(0,'127.0.0.1');await once(server,'listening');
  browser=await launchPhone(temp);
  const touch=process.argv.includes('--webkit');
  const p=await browser.newPage({hasTouch:touch,viewport:{width:1400,height:960},serviceWorkers:'block'});
  const press=s=>touch?p.tap(s):p.click(s);
  const errors=[];
  p.on('pageerror',e=>errors.push(e.message));
  p.setDefaultTimeout(7500);
  const origin='http://127.0.0.1:'+server.address().port;
  await p.goto(origin+'/#chat');
  await p.fill('#login [name=token]',admin);await press('#login [type=submit]');
  await press('#teamLink');
  const checkBoard=async empty=>{
    await p.waitForSelector('.tmBoard > section:visible');
    const previous=p.viewportSize();
    for(const width of [1440,851,850,390,320]){
      await p.setViewportSize({width,height:960});
      const cards=await p.locator('.tmBoard > section:visible').evaluateAll(sections=>sections.map(section=>{
        const {left,top,width,height,bottom,right}=section.getBoundingClientRect();
        const heading=section.querySelector('h3').getBoundingClientRect();
        const body=section.children[1].getBoundingClientRect();
        const board=getComputedStyle(section.parentElement);
        return {left,top,width,height,bottom,right,title:heading.top-top,content:body.top-top,
          rowGap:parseFloat(board.rowGap),columnGap:parseFloat(board.columnGap)};
      }));
      const columns=width>850;
      assert.equal(cards.length,empty||columns?3:1,'visible lanes at '+width);
      const [first]=cards;
      const same=(x,y)=>assert(Math.abs(x-y)<1,'lane alignment at '+width+'px: '+x+' vs '+y);
      for(const [i,c] of cards.entries()){
        same(c.width,first.width);same(c.height,first.height);
        same(c.title,first.title);same(c.content,first.content);
        if(columns)same(c.top,first.top);
        else same(c.left,first.left);
        if(i>0){
          const prev=cards[i-1];
          if(columns)same(c.left-prev.right,c.columnGap);
          else same(c.top-prev.bottom,c.rowGap);
        }
      }
    }
    await p.setViewportSize(previous);
  };
  const checkRoster=async (active,waiting)=>{
    await p.waitForSelector('.tmSummary');
    assert.equal(await p.locator('.tmBoard,.tmFilters,.tmProject').count(),0);
    assert.equal(await p.locator('#tmRoot a[href="#teams/projects"]').count(),1);
    assert.deepEqual(await p.locator('.tmSummary b').allTextContents(),[String(active),String(waiting)]);
    assert.equal(await p.locator('[data-tm=start]:not(.tmTeams [data-tm=start])').count(),0);
  };
  await checkRoster(0,0);
  await press('.tmSummary');
  await checkBoard(true);
  assert.equal(await p.locator('[data-tm=create],[data-tm=start]').count(),0);
  await press('#tmRoot a[href="#teams"]');await checkRoster(0,0);
  assert.equal(await p.locator('[data-tm=reload]').count(),0);
  const act=a=>press('[data-tm="'+a+'"]');
  const input=(name,value)=>p.fill('#fields [name="'+name+'"]',value);
  const save=async()=>{
    await press('#save');
    await p.waitForSelector('#editor',{state:'hidden'}).catch(async e=>{throw Error((await p.innerText('#editError'))||errors[0]||e.message);});
  };
  await act('create');
  await input('name','市场研究小组');await input('memory','分别注明已验证事实和待核实的假设。');
  for(const [i,id] of Object.keys(workers).entries()){
    await p.selectOption('#tmPick',id+'/main');await press('#tmAppend');
    await p.fill('#tmRole'+i,['项目负责人','质量审核'][i]);
  }
  await save();
  await checkRoster(0,0);
  assert.equal(await p.locator('.tmTeams [data-tm=start]').count(),1);
  const teamId=await p.getAttribute('.tmTeams [data-tm=start]','data-key');
  await act('start');
  assert.equal(await p.inputValue('#tmTeam'),teamId);
  await input('name','企业客户访谈');await input('goal','整理企业客户访谈提纲，核对每个问题的适用对象和验证方式。');
  await save();await p.waitForSelector('.tmStep');
  const projectId=new URL(p.url()).hash.split('/').at(-1);
  assert.equal(new URL(p.url()).hash,'#teams/projects/'+projectId);
  await press('#tmRoot a[href="#teams"]');await checkRoster(1,0);
  const run=(id,output)=>{
    const j=pool.claim(id,[],true,true).job;assert(j);
    pool.finish({id,jobId:j.id,lease:j.lease,ok:true,output});
    pool.workflows.tick();
  };
  run('mini-01','先以采购和交付两个环节为主线，请审核员确认问题是否可验证。');
  run('mini-02','建议拆开采购决策和验收环节，分别向业务负责人和交付负责人核实。');
  run('mini-01','向采购负责人核实决策链，向交付负责人核实验收标准。');
  await press('#reload');
  await p.waitForFunction(()=>document.querySelector('.tmSummary span:nth-child(2) b')?.textContent==='1');
  await checkRoster(0,1);
  if(process.argv.includes('--preview'))await p.waitForSelector('#toast',{state:'hidden'});
  for(const width of [1440,1080,741,390,320]){
    await p.setViewportSize({width,height:width<741?844:1050});
    await p.evaluate(()=>window.scrollTo(0,0));
    assert(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'overflow '+width);
    if(process.argv.includes('--preview')&&[390,1440].includes(width))
      await p.screenshot({animations:'disabled',path:join(import.meta.dirname,'../docs/images/main/teams'+(width===390?'-mobile':'')+'.png')});
  }
  // Existing team detail bookmarks must retain project review and delegation.
  await p.evaluate(id=>{location.hash='teams/'+id;},projectId);
  await p.waitForSelector('[data-tm="accept"]');
  assert.match(await p.innerText('#tmData'),/企业客户访谈/);
  await act('delegate');await input('note','请核对受访岗位');await p.selectOption('#fields [name=to]','mini-02/main');await save();
  run('mini-02','受访岗位已核对。');run('mini-01','形成采购、业务与交付三方访谈清单。');
  await press('#reload');await act('accept');await input('note','访谈清单已核对');await save();
  await p.waitForSelector('[data-state="accepted"]');
  await press('#tmRoot a[href="#teams"]');await checkRoster(0,0);
  await press('#more');await press('#moreLinks a[href="#teams/projects"]');
  await p.waitForSelector('#tmProjectSearch');await p.waitForSelector('.tmProject');
  assert.match(await p.innerText('.tmBoard'),/已交付/);
  assert.equal(await p.locator('[data-tm=create]').count(),0);
  assert.equal(await p.locator('[data-tm=start]').count(),1);
  await p.selectOption('#tmOwner','self');await p.fill('#tmProjectSearch','市场研究');
  assert.equal(await p.locator('.tmProject').count(),1);
  await p.selectOption('#tmStatus','running');assert.equal(await p.locator('.tmProject').count(),0);
  await checkBoard(true);
  await press('#tmReset');await p.waitForSelector('.tmProject');
  await checkBoard(false);
  assert.equal(await p.locator('.tmTeams').count(),0);
    for(const width of [320,390,741,1440]){
      await p.setViewportSize({width,height:width<741?844:980});
      await p.evaluate(()=>scrollTo(0,0));
      assert(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'overflow '+width);
      if(process.argv.includes('--preview')&&[390,1440].includes(width)){
        await p.waitForSelector('#toast',{state:'hidden'});
        await p.screenshot({animations:'disabled',path:join(import.meta.dirname,'../docs/images/main/projects'+(width===390?'-mobile':'')+'.png')});
      }
    }
  await press('.tmProject');await p.waitForSelector('.tmGoal');
  assert.match(p.url(),/#teams\/projects\//);
  assert.equal(await p.getAttribute('nav [aria-current]','href'),'#teams/projects');
  await press('#tmRoot a[href="#teams/projects"]');await p.waitForSelector('#tmProjectSearch');
  assert.deepEqual(errors,[]);
  console.log('PASS team roster summary, scoped project start, unique board, old bookmarks, delegation and review on desktop and mobile');
}finally{
  await browser?.close();
  if(server.listening)await new Promise(resolve=>server.close(resolve));
  rmSync(temp,{recursive:true,force:true});
}
