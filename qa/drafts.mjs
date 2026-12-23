// Isolated browser contexts model a handset and another computer. Synthetic
// data only. No system clipboard, browser profile or real Worker is used.
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {once} from 'node:events';
import {join} from 'node:path';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';
import {launchPhone} from './phone-browser.mjs';

const root=join(import.meta.dirname,'../.local/tmp');
mkdirSync(root,{recursive:true,mode:0o700});
const tmp=mkdtempSync(join(root,'drafts-'));
process.env.TMPDIR=tmp;
const key=()=>randomBytes(32).toString('base64url');
const admin=key(),department='内容运营部',node='office';
let now=Date.parse('2027-04-12T01:36:00Z'),browser,base;
const {server,pool,fleet,jobInputs}=createPoolServer({
  admin,workers:{[node]:key()},file:':memory:',clock:()=>now,accountingEnv:{},recoveryEnv:{}
});
const access=pool.access;
const issue=id=>access.issue({id,role:'employee',department,agents:['writer'],roles:['brief']},master).token;
const owner=issue('author'),peer=issue('reviewer');
const actor=access.identity('author'),drafts=jobInputs.drafts;
const text='梳理本月门店反馈，列出优先跟进的三项工作。',title='华东门店回访 · 4 月';
const upload=(name,content)=>access.upload(master,{name,kind:'knowledge',department,
  data:Buffer.from(content).toString('base64')}).id;
const report=upload('门店回访.md','南园店\n北山店'),doc=upload('渠道调研.txt','周报摘录');
const count=()=>pool.sql('SELECT count(*) n FROM jobs').get().n;
const list=()=>drafts.list(actor).items;
const seed=(title,knowledge=[],byRole=true)=>drafts.save(actor,randomUUID(),{
  title,prompt:text,agent:byRole?'brief':'writer',byRole,knowledge,revision:0,missing:0
}).item.id;
const small={width:320,height:625},desktop={width:1360,height:910};
const form='#jobForm ',prompt=form+'textarea',field=name=>form+'[name="'+name+'"]';
const submit=form+'[type=submit]',close='#composer .dialogHead button';
const edit=id=>'[data-continue="'+id+'"]',drop=id=>'[data-drop="'+id+'"]';
const errors=[],writes=[],saves=[];
let loseSave=false,loseJob=false,hold=null;
async function client(touch,token){
  const useTap=touch||process.argv.includes('--webkit');
  const p=await browser.newPage({viewport:touch?small:desktop,isMobile:touch,hasTouch:useTap,timezoneId:'Asia/Shanghai'});
  p.setDefaultTimeout(9000);
  const click=s=>p.locator(s).first()[useTap?'tap':'click']();
  const wait=s=>p.locator(s).first().waitFor({state:'visible'});
  const hidden=s=>p.locator(s).first().waitFor({state:'hidden'});
  const ready=()=>p.waitForFunction(()=>!syncing&&!submitting);
  const read=s=>p.locator(s).textContent();
  const value=s=>p.inputValue(s);
  const login=async identity=>{
    await p.fill('#login [name=token]',identity);await click('#login [type=submit]');await wait('#shell');await ready();
  };
  p.on('pageerror',e=>errors.push(e.message));
  p.on('dialog',async d=>{
    if(d.type()!=='confirm'||!/替换当前内容|删除「/.test(d.message()))errors.push('unexpected '+d.type());
    await d.accept();
  });
  await p.route('**/*',async r=>{
    const req=r.request(),u=new URL(req.url());
    if(u.origin!==base)return r.abort();
    if(req.method()==='POST'){
      if(u.pathname==='/api/jobs'){
        writes.push(req.postDataJSON());
        if(loseJob){
          loseJob=false;
          const response=await r.fetch({maxRedirects:0});
          assert.equal(response.status(),201);return r.abort();
        }
      }else if(u.pathname.endsWith('/save')){
        saves.push([u.pathname,req.postDataJSON()]);
        if(loseSave){
          loseSave=false;
          const response=await r.fetch({maxRedirects:0});
          assert.equal(response.status(),201);return r.abort();
        }
      }else if(!u.pathname.endsWith('/delete')&&u.pathname!=='/api/jobs/knowledge'&&
          !['/api/jobs/lookup','/api/jobs/progress','/api/jobs/sent'].includes(u.pathname)){
        errors.push('Unexpected POST '+u.pathname);return r.abort();
      }
    }
    if(hold?.path===u.pathname){
      const gate=hold;hold=null;
      const response=await r.fetch({maxRedirects:0});gate.start.resolve();await gate.release.promise;
      await r.fulfill({response});gate.end.resolve();return;
    }
    return r.continue();
  });
  const fit=async label=>{
    const issues=await p.evaluate(()=>[document.documentElement,...document.querySelectorAll(
      'dialog[open],#jobForm,#draftContent,#draftRows,.drRow,.drRow button,#draftNote,.drReview,.drControls,.drChoice,.drChoice div,.drChoice pre,.drContext')]
      .filter(e=>e.clientWidth&&e.scrollWidth>e.clientWidth+2).map(e=>[e.id||e.className,e.scrollWidth,e.clientWidth]));
    assert.deepEqual(issues,[],label);
    if(touch)assert.deepEqual(await p.evaluate(()=>[...document.querySelectorAll(
      '#draftShelf button,#draftQuery,#draftCompare,#draftOpen,#composer .dialogFoot button,.drReview button')]
      .filter(e=>e.offsetHeight&&e.getBoundingClientRect().height<43.99).map(e=>[e.id,e.offsetHeight])),[]);
  };
  const privacy=async()=>{
    const storage=await p.evaluate(()=>JSON.stringify([sessionStorage,localStorage,location.href,history.state]));
    for(const marker of [title,text,'门店回访.md','周报摘录'])assert.ok(!storage.includes(marker));
    assert.deepEqual(errors,[]);
  };
  const open=async()=>{await click('#create');await wait('#composer');};
  const shelf=async()=>{await click('#draftOpen');await wait('#draftRefresh');};
  const restore=async id=>{await shelf();await click(edit(id));await wait('#draftNote');await hidden('#draftShelf');};
  const leave=async()=>{await click(close);await hidden('#composer');};
  const shot=async()=>{
    if(!process.argv.includes('--screenshots'))return;
    await p.setViewportSize(touch?{width:414,height:896}:desktop);
    await p.evaluate(()=>document.activeElement?.blur());await p.mouse.move(0,0);await p.waitForTimeout(300);
    await p.screenshot({path:join(import.meta.dirname,'../docs/images/drafts'+(touch?'-mobile':'')+'.png')});
    if(touch)await p.setViewportSize(small);
  };
  await p.goto(base+'/#jobs');await login(token);
  return {p,click,wait,hidden,ready,read,value,fit,privacy,open,shelf,restore,leave,login,shot};
}

async function exercise(){
  fleet.heartbeat({id:node,instance:'test',agents:['writer'],tags:['reports'],slots:3,cpu:5,memory:10,mock:false,running:[],
    machine:{fingerprint:'a'.repeat(64),gateway:true,managed:true,ready:true,checkedAt:now,skills:[],agents:[{id:'writer',skills:[]}]}});
  fleet.settings(node,{department});
  fleet.agentSettings(node,'writer',{roles:['brief'],limit:2,paused:false},master.id);
  const phone=await client(true,owner),desk=await client(false,owner);
  const {p,click,wait,hidden,read,value,fit,privacy,open,shelf,restore,leave}=phone;
  const old=seed('渠道调研摘要',[{id:report,start:4,end:7},doc],false);
  now+=720000;seed('周会准备 · 产品反馈',[doc]);
  now+=720000;seed('门店巡检记录整理',[report,doc],false);
  now+=720000;
  await p.evaluate(()=>{location.hash='sent';});await wait('#stForm');
  await p.evaluate(()=>{location.hash='jobs';});await hidden('#stForm');
  await open();
  // An explicit reference choice is work even before the first text entry.
  await click('#knowledgePicker summary');await click('#knowledgePicker [value="'+doc+'"]');
  await click(close);
  assert.ok(await p.isVisible('#draftKeep'),'Closing discarded the only selected reference without a warning');
  await hidden('#draftCommit');await click('#draftKeep');
  assert.deepEqual(await p.evaluate(()=>selectedKnowledge()),[doc]);
  await click('#knowledgePicker [value="'+doc+'"]');await leave();
  assert.equal(saves.length,0);assert.equal(writes.length,0);
  console.log('PASS closing after a selection-only edit protects references and reverting clears the warning');
  await open();
  await p.fill(prompt,text);await p.fill('#jobTitle',title);
  await p.selectOption(field('byRole'),'role');await p.selectOption(field('agent'),'brief');
  await click('#knowledgePicker summary');await click('#knowledgePicker [value="'+doc+'"]');
  await p.goBack();await wait('#draftDiscard');
  assert.equal(new URL(p.url()).hash,'#jobs');
  await click('#draftKeep');assert.equal(await value(prompt),text);
  await p.keyboard.press('Escape');await wait('#draftKeep');await fit('mobile exit');
  await click('#draftKeep');await hidden('#draftShelf');
  await click('#draftSave');await wait('#draftCommit');await fit('mobile save');
  loseSave=true;
  await click('#draftCommit');await wait('#draftError:not(:empty)');
  assert.equal(list().length,4);assert.equal(count(),0);
  await click('#draftCommit');await hidden('#draftShelf');await wait('#draftState');
  assert.deepEqual(saves[0],saves[1]);assert.equal(saves.length,2);
  const id=list()[0].id;
  const draft=drafts.get(actor,id);
  assert.equal(draft.agent,'brief');assert.ok(draft.byRole);assert.equal(draft.revision,1);
  assert.deepEqual(draft.knowledge.map(k=>k.id),[doc]);
  assert.equal(await value(prompt),text);await fit('saved');await privacy();
  for(const width of [1080,1100,1366]){
    await p.setViewportSize({width,height:820});await fit('landscape saved '+width);
  }
  await p.setViewportSize(small);
  await leave();await open();await shelf();await fit('shelf');
  await phone.shot();
  for(const size of [{width:625,height:320},{width:390,height:844},{width:768,height:1024},small]){
    await p.setViewportSize(size);await fit('rotated '+size.width);
  }
  await p.fill('#draftQuery','writer');assert.equal(await p.locator('[data-continue]').count(),2);
  await p.fill('#draftQuery','华东');assert.equal(await p.locator('[data-continue]').count(),1);
  await click(edit(id));await wait('#draftState');assert.equal(await value('#jobTitle'),title);
  assert.equal(await value(field('agent')),'brief');assert.equal(await value(field('byRole')),'role');
  await desk.open();await desk.shelf();await desk.shot();await desk.click(edit(id));await desk.wait('#draftState');
  assert.equal(await desk.value(prompt),text);await desk.privacy();
  await desk.p.fill(prompt,text+' 按优先级排序。');
  await desk.click('#draftSave');await desk.click('#draftCommit');await desk.hidden('#draftShelf');
  assert.equal(drafts.get(actor,id).revision,2);
  await p.fill(prompt,'手机旧内容');await click('#draftSave');await click('#draftCommit');await wait('#draftError:not(:empty)');
  assert.match(await read('#draftError'),/草稿已变化/);
  await click('#draftKeep');await click(submit);await wait('#formError:not(:empty)');
  assert.match(await read('#formError'),/草稿已变化/);assert.equal(count(),0);
  await restore(id);assert.equal(await value(prompt),text+' 按优先级排序。');
  loseJob=true;await click(submit);await hidden('#composer');await wait('#receiptBar.confirmed');await phone.ready();
  assert.equal(count(),1);assert.equal(list().length,3);
  assert.deepEqual(writes.at(-1).fromDraft,{id,revision:2,missing:0});
  await desk.click(submit);await desk.wait('#formError:not(:empty)');assert.match(await desk.read('#formError'),/草稿已变化/);
  await desk.click('#draftCompare');await desk.wait('#draftRetry');await desk.fit('retired draft');
  assert.match(await desk.read('#draftError'),/不存在或已派单/);
  await desk.hidden('#draftApply');await desk.click('#draftKeep');
  assert.equal(count(),1);await desk.leave();await phone.privacy();await desk.privacy();
  console.log('PASS phone Back, Esc, lost save, two-device conflict, lost dispatch receipt and one consumed draft');

  // One employee edits two copies. Reconcile only after reviewing the
  // exact saved revision, with no new draft or implicit dispatch.
  const shared=seed('门店建议',[doc],false),sharedStart=list().length;
  const localText='手机补充 <b>原文</b>\n'+('双设备'.repeat(120));
  const serverText='电脑汇总。请使用指定的门店资料。';
  await open();await restore(shared);await p.fill(prompt,localText);await p.fill('#jobTitle','手机标题');
  await desk.open();await desk.restore(shared);
  await desk.p.fill(prompt,serverText);await desk.p.fill('#jobTitle','周会简报');
  await desk.p.selectOption(field('byRole'),'role');await desk.p.selectOption(field('agent'),'brief');
  await desk.click('#knowledgePicker [value="'+doc+'"]');await desk.click('#knowledgePicker [value="'+report+'"]');
  await desk.click('#draftSave');await desk.click('#draftCommit');await desk.hidden('#draftShelf');
  await click('#draftSave');await click('#draftCommit');await wait('#draftError:not(:empty)');
  assert.equal(await read('#draftCommit'),'核对版本');
  const savedCount=saves.length;
  await click('#draftCommit');await wait('#draftApply');
  assert.equal(await p.isDisabled('#draftApply'),true);
  assert.ok((await read('#draftContent')).includes(localText));assert.ok((await read('#draftContent')).includes(serverText));
  assert.equal(await p.locator('.drChoice b').count(),0);
  assert.match(await read('.drContext'),/渠道调研.txt/);assert.match(await read('.drContext'),/门店回访.md/);
  await fit('version review');await privacy();
  for(const size of [{width:625,height:320},{width:390,height:844},small]){
    await p.setViewportSize(size);await fit('version review '+size.width);
  }
  const zoom=size=>p.locator('#draftContent :is(label,legend,pre,p,strong,button)').evaluateAll((items,size)=>
    items.forEach(e=>e.style.fontSize=size),size);
  await zoom('22px');await fit('large text version review');await zoom('');
  const choose=async()=>{
    await click('[name=dr-title][value=remote]');await click('[name=dr-prompt][value=local]');
    assert.equal(await p.isDisabled('#draftApply'),true);
    await click('#draftAcceptRoute');await wait('#draftApply:enabled');
  };
  await choose();
  // A third edit wins while the phone is comparing. Even the local editor
  // must stay unchanged until this version is reviewed.
  await desk.p.fill('#jobTitle','周会简报 · 核定');
  await desk.click('#draftSave');await desk.click('#draftCommit');await desk.hidden('#draftShelf');await desk.leave();
  await click('#draftApply');await wait('#draftRetry');
  await hidden('#draftApply');assert.equal(await value(prompt),localText);
  assert.equal(await value('#jobTitle'),'手机标题');
  assert.equal(await value(field('agent')),'writer');
  assert.deepEqual(await p.evaluate(()=>selectedKnowledge()),[doc]);
  await click('#draftRetry');await wait('#draftApply');
  assert.match(await read('#draftContent'),/第 3 版/);
  await p.keyboard.press('Escape');await hidden('#draftShelf');
  assert.equal(await value(prompt),localText);
  const lag=hold={start:Promise.withResolvers(),release:Promise.withResolvers(),end:Promise.withResolvers(),path:'/api/drafts/'+shared};
  await click('#draftCompare');
  try{
    await lag.start.promise;
    await p.evaluate(()=>dispatchEvent(new Event('pagehide')));
    await hidden('#draftShelf');
  }finally{lag.release.resolve();}
  await lag.end.promise;await phone.ready();
  assert.equal(await value(prompt),localText);await hidden('#draftApply');
  await click('#draftCompare');await wait('#draftApply');await choose();
  await click('#draftApply');await hidden('#draftShelf');await wait('#draftState');
  assert.equal(await value(prompt),localText);assert.equal(await value('#jobTitle'),'周会简报 · 核定');
  assert.equal(await value(field('agent')),'brief');assert.equal(await value(field('byRole')),'role');
  assert.deepEqual(await p.evaluate(()=>selectedKnowledge()),[report]);
  assert.match(await read('#draftState'),/未保存/);await privacy();
  assert.equal(saves.length,savedCount+1);assert.equal(writes.length,3);
  assert.equal(drafts.get(actor,shared).prompt,serverText);
  await click('#draftSave');await click('#draftCommit');await hidden('#draftShelf');
  assert.equal(saves.at(-1)[1].revision,3);
  const reconciled=drafts.get(actor,shared);
  assert.equal(reconciled.revision,4);assert.equal(reconciled.prompt,localText);assert.equal(reconciled.agent,'brief');
  assert.equal(list().length,sharedStart);assert.equal(count(),1);await leave();
  drafts.remove(actor,shared,{revision:4});
  console.log('PASS read-only comparison, concurrent third edit, explicit local instruction and latest title, route and references');

  await open();await restore(old);
  assert.deepEqual(await p.evaluate(()=>selectedKnowledge()),[{id:report,start:4,end:7},doc]);
  await leave();
  access.remove(master,doc);
  await restoreAfterRemoval();
  async function restoreAfterRemoval(){
    await open();await restore(old);await wait('#draftMissing');
    await click('#draftCompare');await wait('#draftApply');await click('#draftApply');await hidden('#draftShelf');
    assert.equal(await p.isChecked('#draftMissing'),false);
    await click(submit);assert.equal(writes.length,3);
    await click('#draftMissing');await click(close);await wait('#draftCommit');
    await click('#draftCommit');await hidden('#composer');
    assert.equal(drafts.get(actor,old).revision,2);assert.equal(drafts.get(actor,old).missing,0);
    assert.deepEqual(drafts.get(actor,old).knowledge.map(({id,start,end})=>({id,start,end})),[{id:report,start:4,end:7}]);
  }
  const scope={agents:['writer'],roles:[],revision:actor.revision};
  const change=async(path,body)=>{
    const r=await fetch(base+'/api/'+path,{method:'POST',headers:{authorization:'Bearer '+admin,
      'content-type':'application/json'},body:JSON.stringify(body),redirect:'error'});
    assert.ok(r.ok);return r.json();
  };
  const path='users/author/scope';
  const {confirmation}=await change(path+'/preview',scope);await change(path,{...scope,confirmation});
  const expired=list().find(item=>item.byRole).id;
  await p.evaluate(()=>refresh());await open();await restore(expired);
  assert.equal(await value(field('agent')),'');assert.match(await read('#draftNote'),/授权已变化/);
  await click('#draftCompare');await wait('#draftApply');await click('#draftAcceptRoute');
  await click('#draftApply');await hidden('#draftShelf');
  assert.equal(await value(field('agent')),'');
  await click(submit);assert.equal(writes.length,3);assert.equal(count(),1);
  await click(close);if(await p.isVisible('#draftDiscard'))await click('#draftDiscard');await hidden('#composer');
  console.log('PASS ordered excerpts restored, disappeared reference acknowledged before updating, revoked role has no fallback');

  await open();await shelf();
  const gate=hold={start:Promise.withResolvers(),release:Promise.withResolvers(),end:Promise.withResolvers(),path:'/api/drafts/'+old};
  await click(edit(old));
  try{
    await gate.start.promise;
    await p.evaluate(()=>{sessionStorage.removeItem(tokenKey);dispatchEvent(new Event('storage'));});
    await wait('#login');await hidden('#draftShelf');await hidden('#composer');await phone.login(peer);
  }finally{gate.release.resolve();}
  await gate.end.promise;
  await open();await shelf();assert.equal(await p.locator('[data-continue]').count(),0);
  assert.ok(!(await read('body')).includes(text));assert.equal(await value(prompt),'');
  await click('#draftBack');await leave();await privacy();
  await desk.open();await desk.shelf();await desk.click(drop(old));await desk.hidden(drop(old));
  assert.equal(list().length,2);await desk.click('#draftBack');await desk.leave();
  await desk.p.close();
  await click('#logout');await phone.login(admin);
  await open();await p.fill(prompt,text);await p.fill('#jobTitle','跨设备排版');
  await p.selectOption(field('pin'),node);await p.fill(field('tag'),'reports');
  await click('#scheduling summary');await click(field('desktop'));await p.fill(field('priority'),'6');
  await p.fill(field('timeoutSec'),'100');await p.selectOption(field('maxAttempts'),'3');await click(field('safeToReplay'));
  await click('#draftSave');await click('#draftCommit');await hidden('#draftShelf');await leave();
  const saved=drafts.list(master).items[0];
  await open();await restore(saved.id);
  assert.equal(await value(field('pin')),node);assert.equal(await value(field('priority')),'6');
  assert.equal(await value(field('timeoutSec')),'100');assert.equal(await value(field('tag')),'reports');
  assert.equal(await value(field('maxAttempts')),'1');assert.equal(await p.isChecked(field('safeToReplay')),false);
  assert.equal(await p.isChecked(field('desktop')),true);
  pool.enabled.delete(node);
  await p.evaluate(()=>refresh());await wait('#draftPin');
  await click('#draftCompare');await wait('#draftAcceptRoute');await fit('retired pin');
  await click('#draftAcceptRoute');await click('#draftApply');await hidden('#draftShelf');await wait('#draftPin');
  assert.equal(await value(field('pin')),'__reselect__');await click(submit);assert.equal(writes.length,3);
  await p.selectOption(field('pin'),'');assert.equal(await value(field('agent')),'writer');
  await click(close);await click('#draftDiscard');await hidden('#composer');
  assert.equal(count(),1);
  await privacy();await p.close();
  console.log('PASS delayed open during sign-out, empty peer shelf, deletion, staff settings, safe retries and retired node');
}
try{
  server.listen(0,'127.0.0.1');await once(server,'listening');
  base='http://127.0.0.1:'+server.address().port;
  browser=await launchPhone(tmp);
  await exercise();assert.deepEqual(errors,[]);
}finally{
  await browser?.close();
  server.closeAllConnections();await new Promise(resolve=>server.close(resolve));
  rmSync(tmp,{recursive:true,force:true});
}
