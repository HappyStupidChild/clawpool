// Two independent admin sessions and an in-memory controller. No model,
// external service or real employee account participates in this exercise.
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';
import {launchPhone} from './phone-browser.mjs';

const root=join(import.meta.dirname,'../.local/tmp');
mkdirSync(root,{recursive:true,mode:0o700});
const tmp=mkdtempSync(join(root,'target-guides-'));
process.env.TMPDIR=tmp;
const key=()=>randomBytes(32).toString('base64url');
const department='内容运营部',other='零售事业部',agent='weekly',long='z'.repeat(64);
const desktop={width:1366,height:944},small={width:320,height:612};
const admin=key(),now=Date.parse('2027-04-23T09:23:00+08:00');
const {server,pool}=createPoolServer({admin,workers:{},file:':memory:',clock:()=>now,accountingEnv:{},recoveryEnv:{}});
const issue=(id,role='admin',extra={})=>pool.access.issue({id,role,...extra},master).token;
const manager=issue('ops-lead'),peer=issue('editor-lead');
const staff=issue('author','employee',{department,agents:[agent],roles:[agent]});
const roleOnly=issue('associate','employee',{department,roles:[agent]});
const remote=issue('planner','employee',{department:other,agents:[agent],roles:[agent]});
const viewer=issue('readonly','viewer'),operator=issue('service','operator');
const catalog=['analyst','editor','translate',long,...Array.from({length:17},(_,i)=>'copy-'+(10+i))];
issue('newsroom','employee',{department,agents:catalog,roles:['retired','research']});
const endpoint='/api/users/target-guides/',entry='[data-action=targetGuides]',dialog='#targetGuides';
const direct={name:'周报撰写',description:'整理中文周报，标注数据来源和待核实的数字。'};
const role={name:'周报复核',description:'交叉核对销售和库存数据，列出差异和建议。'};
const retail={name:'门店回访',description:'整理本周门店回访记录，提取顾客关心的问题。'};
const updated={name:'经营周报复核',description:'检查各区域周报的统计口径，标出需要人工核实的部分。'};
const row=(agent,byRole=false)=>'.tgRow[data-agent="'+agent+'"][data-role="'+byRole+'"]';
const errors=[];
let browser,base;

async function api(path,body,token=admin){
  const r=await fetch(base+'/api/'+path,{method:body?'POST':'GET',redirect:'error',
    headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify(body)});
  assert.ok(r.ok,path+' HTTP '+r.status);
  return r.json();
}
async function employee(token,expected){
  const state=await api('state',undefined,token);
  const targets=state.employeeTargets.map(({agent,byRole,name,description})=>[agent,byRole,name,description]);
  assert.deepEqual(targets,expected.map(([byRole,guide])=>[agent,byRole,guide?.name,guide?.description]));
  return state.user;
}
async function session(token,touch=false){
  const p=await browser.newPage({viewport:touch?small:desktop,isMobile:touch,hasTouch:touch,
    timezoneId:'Asia/Shanghai',serviceWorkers:'block',reducedMotion:'reduce'});
  p.setDefaultTimeout(10000);
  const writes=[];
  let intercept=null,consent=null;
  p.on('pageerror',e=>errors.push(e.message));
  p.on('dialog',async d=>{
    if(consent===null||d.type()!=='confirm')errors.push('Unexpected dialog');
    const accept=consent;consent=null;
    await (accept?d.accept():d.dismiss());
  });
  await p.route('**/*',async route=>{
    const req=route.request(),u=new URL(req.url());
    if(u.origin!==base){errors.push('Unexpected destination');return route.abort();}
    if(req.method()!=='GET'){
      if(req.method()!=='POST'||![endpoint+'list',endpoint+'save'].includes(u.pathname)||u.search){
        errors.push('Unexpected write '+u.pathname);return route.abort();
      }
      if(u.pathname===endpoint+'save')writes.push(req.postDataJSON());
      if(intercept?.path===u.pathname){
        const {handler}=intercept;intercept=null;
        return handler(route);
      }
    }
    return route.continue();
  });
  const next=(op,handler)=>{assert.equal(intercept,null);intercept={path:endpoint+op,handler};};
  const wait=s=>p.locator(s).waitFor({state:'visible'});
  const hidden=s=>p.locator(s).waitFor({state:'hidden'});
  const click=s=>p.locator(s)[touch?'tap':'click']();
  const login=async token=>{
    await p.fill('#login [name=token]',token);await click('#login [type=submit]');
    await wait('#shell');await p.waitForFunction(()=>!syncing);
  };
  const switchTo=async token=>{await p.evaluate(()=>signOut());await login(token);};
  const list=async action=>{
    const [r]=await Promise.all([p.waitForResponse(r=>r.url()===base+endpoint+'list'),action()]);
    assert.equal(r.status(),200);
    const data=await r.json();
    await wait('#tgBody[aria-busy=false] #tgRows');
    await p.waitForFunction(ids=>{
      const rows=document.querySelectorAll('#tgRows .tgRow');
      return rows.length===ids.length&&Array.from(rows).every((el,i)=>
        el.dataset.agent===ids[i].agent&&el.dataset.role===String(ids[i].byRole));
    },data.items);
    return data;
  };
  const select=(s,value)=>list(()=>p.selectOption(s,value));
  const group=async dept=>{
    if(await p.inputValue('#tgDepartment')!==dept)await select('#tgDepartment',dept);
  };
  const open=async()=>{await list(()=>click(entry));await wait(dialog+'[open]');await group(department);};
  const search=async q=>{
    await p.fill('#tgQ',q);
    return list(()=>click('#tgSearch'));
  };
  const edit=async(id,byRole=false)=>{
    await click(row(id,byRole)+' [data-tg=edit]');await wait('#tgName');
  };
  const fill=async guide=>{
    await p.fill('#tgName',guide.name);await p.fill('#tgDescription',guide.description);
  };
  const status=word=>p.waitForFunction(word=>document.querySelector('#tgStatus')?.textContent.includes(word),word);
  const write=async(code=200,clear=false)=>{
    if(clear)consent=true;
    const [r]=await Promise.all([p.waitForResponse(r=>r.url()===base+endpoint+'save'),click(clear?'#tgClear':'#tgSave')]);
    assert.equal(r.status(),code);
    await status(code===409?'已变化':clear?'已清除':'已保存');
    await hidden('#tgName');await wait('#tgRows');
  };
  const fit=async()=>{
    const issues=await p.locator(dialog).evaluate(async d=>{
      await Promise.allSettled(d.getAnimations().map(a=>a.finished));
      const box=d.getBoundingClientRect(),issues=[];
      if(box.left< -1||box.right>innerWidth+1||box.top< -1||box.bottom>innerHeight+1)issues.push(['dialog',box.toJSON()]);
      for(const el of [document.documentElement,d,...d.querySelectorAll('*')]){
        if(!el.clientWidth||!el.clientHeight)continue;
        if(el.matches('button,select,input')&&el.getBoundingClientRect().height<43.99)issues.push([el.id,el.getBoundingClientRect().height,getComputedStyle(el).minHeight]);
        if(el.matches('input,textarea,select'))continue;
        if(el.scrollWidth>el.clientWidth+2)issues.push([el.id||el.className||el.tagName,el.scrollWidth,el.clientWidth]);
      }
      return issues;
    });
    assert.deepEqual(issues,[],JSON.stringify(p.viewportSize()));
  };
  await p.goto(base+'/#users');await login(token);await wait(entry);
  return {p,writes,next,click,wait,hidden,list,group,open,search,edit,fill,status,write,fit,switchTo,
    filter:value=>select('#tgFilter',value),deny:()=>{consent=false;}};
}

// A request can complete on the controller while the original profile is no
// longer active. Release a genuine HTTP response only after the transition.
async function delayed(c,op,button,change){
  const started=Promise.withResolvers(),resume=Promise.withResolvers(),finished=Promise.withResolvers();
  c.next(op,async route=>{
    try{
      const response=await route.fetch({maxRedirects:0});
      assert.equal(response.status(),200);started.resolve(route.request());await resume.promise;
      await route.fulfill({response});finished.resolve();
    }catch(e){started.resolve(e);finished.resolve(e);}
  });
  let timer;
  try{
    const timeout=new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Late response timed out')),10000);});
    await c.click(button);
    const req=await Promise.race([started.promise,timeout]);
    if(req instanceof Error)throw req;
    await change();resume.resolve();
    const error=await Promise.race([finished.promise,timeout]);
    if(error)throw error;
    const response=await Promise.race([req.response(),timeout]);
    assert.equal(response?.status(),200);
    await Promise.race([response.finished(),timeout]);
    await c.p.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  }finally{resume.resolve();clearTimeout(timer);}
}

async function capture(c){
  if(!process.argv.includes('--screenshots')||process.argv.includes('--webkit'))return;
  await c.hidden('#toast');
  await c.p.evaluate(async()=>{await document.fonts.ready;document.activeElement?.blur();});
  await c.p.mouse.move(1,1);
  const view=await c.p.innerText(dialog);
  for(const token of [admin,manager,peer,staff,remote])assert.ok(!view.includes(token));
  assert.ok(view.includes(direct.name)&&view.includes(role.name));
  await c.p.screenshot({path:join(import.meta.dirname,'../docs/images/target-guides.png'),animations:'disabled'});
}

try{
  server.listen(0,'127.0.0.1');await once(server,'listening');
  base='http://127.0.0.1:'+server.address().port;
  const initial=await employee(staff,[[false],[true]]);
  // Seed two examples for the named filter. All remaining writes use the UI.
  for(const [id,byRole,name,description] of [
    ['editor',false,'发布前校对','检查标题、标点、术语和品牌用语，保留原有的段落顺序。'],
    ['research',true,'市场调研','整理用户反馈，归纳高频问题和近期趋势。']
  ])await api('users/target-guides/save',{department,agent:id,byRole,name,description,revision:0});
  browser=await launchPhone(tmp);
  const desk=await session(manager),phone=await session(peer,true);
  await desk.open();
  assert.equal(await desk.p.locator('#tgRows .tgRow').count(),20);
  const second=await desk.list(()=>desk.click('#tgNext'));
  assert.deepEqual([second.total,second.page,second.items.length],[25,2,5]);
  assert.equal(await desk.p.locator(row(agent)).count(),1);
  assert.equal(await desk.p.locator(row(agent,true)).count(),1);
  assert.equal((await desk.list(()=>desk.click('#tgPrev'))).page,1);
  assert.equal((await desk.filter('agent')).total,22);
  assert.equal((await desk.filter('role')).total,3);
  assert.equal((await desk.filter('unnamed')).total,23);
  assert.equal((await desk.filter('named')).total,2);
  await desk.filter('all');
  const exact=await desk.search('WEEKLY');
  assert.deepEqual(exact.items.map(t=>t.byRole),[false,true]);
  await desk.edit(agent);
  await desk.fill(direct);await desk.write();
  assert.deepEqual(desk.writes.at(-1),{department,agent,byRole:false,...direct,revision:0});
  await desk.edit(agent,true);
  assert.equal(await desk.p.inputValue('#tgName'),'');
  await desk.fill(role);await desk.write();
  assert.deepEqual(desk.writes.at(-1),{department,agent,byRole:true,...role,revision:0});
  assert.equal(await desk.p.inputValue('#tgQ'),'WEEKLY');
  assert.deepEqual((await desk.search('交叉核对')).items.map(t=>t.byRole),[true]);
  assert.deepEqual((await desk.search(direct.name)).items.map(t=>t.byRole),[false]);
  await desk.search('');await desk.filter('named');await desk.fit();await capture(desk);
  assert.deepEqual(await employee(staff,[[false,direct],[true,role]]),initial);
  await employee(roleOnly,[[true,role]]);
  await employee(remote,[[false],[true]]);
  console.log('PASS desktop creation, search by ID, name and description, five filters, second page and same-ID role isolation');

  await phone.open();await phone.fit();
  await phone.search(long);await phone.fit();await phone.edit(long);
  const full={name:'资料核对'.repeat(8),description:'W'.repeat(100)};
  await phone.fill(full);await phone.fit();
  await phone.p.evaluate(()=>document.documentElement.style.setProperty('-webkit-text-size-adjust','150%'));
  await phone.fit();
  await phone.p.setViewportSize({width:667,height:320});await phone.fit();
  await phone.p.setViewportSize(small);await phone.write();await phone.fit();
  await phone.p.evaluate(()=>document.documentElement.style.removeProperty('-webkit-text-size-adjust'));
  assert.equal(phone.writes.at(-1).description.length,100);
  await phone.search('');await phone.group(other);await phone.edit(agent);
  assert.equal(await phone.p.inputValue('#tgName'),'');
  await phone.fill(retail);await phone.write();
  assert.deepEqual(phone.writes.at(-1),{department:other,agent,byRole:false,...retail,revision:0});
  await employee(remote,[[false,retail],[true]]);
  await employee(staff,[[false,direct],[true,role]]);
  console.log('PASS 320px phone, large text, short landscape, full-length name, description and ID, private department scopes');

  await phone.group(department);await phone.search(agent);
  await phone.edit(agent,true);await phone.fill({name:'过期修改',description:'保留另一管理员的更新'});
  await desk.edit(agent,true);await desk.fill(updated);await desk.write();
  await phone.write(409);
  assert.equal(phone.writes.at(-1).revision,1);
  await phone.edit(agent,true);assert.equal(await phone.p.inputValue('#tgName'),updated.name);
  await employee(staff,[[false,direct],[true,updated]]);
  const count=phone.writes.length;
  phone.deny();await phone.click('#tgClear');await phone.wait('#tgName');
  assert.equal(phone.writes.length,count);
  await phone.write(200,true);
  assert.deepEqual(phone.writes.at(-1),{department,agent,byRole:true,name:'',description:'',revision:2});
  await employee(staff,[[false,direct],[true]]);await employee(roleOnly,[[true]]);
  await employee(remote,[[false,retail],[true]]);
  console.log('PASS stale administrator edit returns 409, latest copy visible, dismissed and confirmed clear affect one assignment only');

  // A successful write whose response never arrives must only cause a read.
  await phone.edit(agent,true);await phone.fill(role);
  const attempts=phone.writes.length;
  phone.next('save',async route=>{
    const result=await route.fetch({maxRedirects:0});
    if(result.status()!==200)errors.push('Expected committed save');
    await route.abort();
  });
  await phone.click('#tgSave');await phone.status('未能确认');
  await phone.wait(row(agent,true));
  assert.ok((await phone.p.innerText(row(agent,true))).includes(role.name));
  assert.equal(phone.writes.length,attempts+1);
  assert.equal(phone.writes.at(-1).revision,3);
  await employee(staff,[[false,direct],[true,role]]);
  await phone.search('retired');await phone.edit('retired',true);
  await phone.fill({name:'旧目录整理',description:'仅用于演示停用流程。'});await phone.write();
  const scope={agents:catalog,roles:['research'],revision:1};
  const path='users/newsroom/scope';
  const {confirmation}=await api(path+'/preview',scope);
  await api(path,{...scope,confirmation});
  await phone.list(()=>phone.click('#tgRefresh'));await phone.edit('retired',true);
  assert.ok(await phone.p.isDisabled('#tgName')&&await phone.p.isDisabled('#tgDescription'));
  await phone.hidden('#tgSave');await phone.write(200,true);
  assert.equal(await phone.p.locator('.tgRow').count(),0);
  console.log('PASS committed save followed by a lost response, one write only, inactive target read-only until cleared');

  // Populate a second named page with one entry. Clearing it first returns
  // an empty page two. The open dialog should move the user back to page one.
  for(const id of catalog.filter(id=>id.startsWith('copy-')).slice(0,16))
    await api('users/target-guides/save',{department,agent:id,byRole:false,name:'文案 '+id,description:'',revision:0});
  await desk.list(()=>desk.click('#tgRefresh'));
  const end=await desk.list(()=>desk.click('#tgNext'));
  assert.equal(end.total,21);
  assert.deepEqual(end.items.map(t=>[t.agent,t.byRole]),[[agent,true]]);
  await desk.edit(agent,true);await desk.write(200,true);
  assert.equal(await desk.p.locator('.tgRow').count(),20);
  await desk.hidden('#tgNext');
  assert.equal(await desk.p.inputValue('#tgFilter'),'named');
  await employee(staff,[[false,direct],[true]]);
  await desk.filter('all');await desk.search(agent);
  await desk.edit(agent,true);await desk.fill(role);await desk.write();
  assert.equal(desk.writes.at(-1).revision,5);
  await employee(staff,[[false,direct],[true,role]]);
  console.log('PASS last item removed from page two, original named filter retained, clear and restore use successive versions');

  // Losing the save before it reaches the server and losing its read-back
  // must not create a retry on refresh or leave the edited text on screen.
  await phone.search(agent);await phone.edit(agent);
  const before=phone.writes.length;
  await phone.fill({name:'暂存草稿',description:'丢包后应重新核对'});
  phone.next('save',async route=>{
    phone.next('list',r=>r.abort());
    await route.abort();
  });
  await phone.click('#tgSave');await phone.wait('#tgRestart');await phone.status('未能确认');
  assert.ok(!(await phone.p.innerText(dialog)).includes('暂存草稿'));
  await phone.list(()=>phone.click('#tgRefresh'));
  assert.ok((await phone.p.innerText(row(agent))).includes(direct.name));
  assert.equal(phone.writes.length,before+1);
  await employee(staff,[[false,direct],[true,role]]);
  console.log('PASS interrupted before save, failed read-back, explicit refresh reads the original without a second write');

  await delayed(phone,'list','#tgRefresh',async()=>{
    await phone.p.evaluate(()=>window.dispatchEvent(new Event('offline')));
    await phone.hidden(dialog);
  });
  assert.equal(await phone.p.locator(dialog).count(),0);
  await phone.p.evaluate(()=>window.dispatchEvent(new Event('online')));
  await phone.hidden('#warning');await phone.open();
  await phone.search(agent);await phone.edit(agent);
  await phone.fill(updated);
  await delayed(phone,'save','#tgSave',()=>phone.switchTo(viewer));
  assert.equal(await phone.p.locator(dialog).count(),0);
  assert.ok(!(await phone.p.innerText('body')).includes(updated.description));
  await employee(staff,[[false,updated],[true,role]]);
  for(const token of [viewer,operator,roleOnly]){
    if(token!==viewer)await phone.switchTo(token);
    assert.equal(await phone.p.locator(entry).count(),0);
    assert.equal(await phone.p.locator(dialog).count(),0);
  }
  await desk.click('#tgClose');await desk.hidden(dialog);
  const saved=desk.writes.length;
  await desk.click('#quickOpen');await desk.p.fill('#quickQ','派单说明');
  await desk.list(()=>desk.click('[data-quick-id=targetGuides]'));
  await desk.group(department);
  // A truncated list must not leave even a single row editable.
  desk.next('list',async route=>{
    const response=await route.fetch({maxRedirects:0}),data=await response.json();
    data.items.pop();await route.fulfill({response,json:data});
  });
  await desk.click('#tgRefresh');await desk.wait('#tgRestart');
  assert.equal(await desk.p.locator('[data-tg=edit]').count(),0);
  await desk.list(()=>desk.click('#tgRefresh'));
  await desk.edit('editor');await desk.fill({name:'未提交的修改',description:''});
  await desk.p.evaluate(()=>refresh(false));
  assert.equal(await desk.p.inputValue('#tgName'),'未提交的修改');
  await desk.p.evaluate(()=>{
    Object.defineProperty(document,'hidden',{value:true,configurable:true});
    document.dispatchEvent(new Event('visibilitychange'));
  });
  assert.equal(await desk.p.locator(dialog).count(),0);
  assert.equal(desk.writes.length,saved);
  console.log('PASS shortcut, truncated response withheld, polling keeps in-progress text, background clears the unsaved form');
  assert.equal(pool.sql('SELECT count(*) n FROM jobs').get().n,0);
  assert.deepEqual(errors,[]);
  console.log('PASS offline list response, delayed committed edit after account change, role-specific visibility, zero dispatches');
}finally{
  await browser?.close();
  server.closeAllConnections();
  await new Promise(resolve=>server.close(resolve));
  rmSync(tmp,{recursive:true,force:true,maxRetries:3});
}
