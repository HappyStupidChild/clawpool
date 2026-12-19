// In-memory controller, synthetic accounts and simulated Macs only. A real browser
// drives all account UI. Never write a credential or a token-bearing screenshot.
import {launchPhone} from './phone-browser.mjs';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';
import {once} from 'node:events';
import {randomBytes,randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';

const root=join(import.meta.dirname,'../.local/tmp');
mkdirSync(root,{recursive:true,mode:0o700});
const tmp=mkdtempSync(join(root,'account-'));
process.env.TMPDIR=tmp;
const key=()=>randomBytes(32).toString('base64url');
const admin=key(),ids=['mac-01','mac-02','mac-03','mac-04'];
const workers=Object.fromEntries(ids.map(id=>[id,key()]));
const phone={width:390,height:844},small={width:320,height:661},desktop={width:1360,height:960};
let now=Date.parse('2027-04-15T02:12:00Z');
const {server,pool,fleet,schedules,workflows}=createPoolServer({
  admin,workers,file:':memory:',clock:()=>now,accountingEnv:{},recoveryEnv:{}
});
const signal=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {resolve,promise};};
const operator='ops-shanghai',employee='writer-01',manager='people-admin',peer='second-admin';
const department='上海运营中心';
const bodyText='个人资料合成样例';
const secrets=[admin,...Object.values(workers)];
const user=(id,role)=>{
  const {token}=pool.access.issue({id,role,department,...(role==='employee'?{agents:['main'],roles:['brief']}:{})},master);
  secrets.push(token);
  return token;
};
const op=user(operator,'operator'),staff=user(employee,'employee'),supervisor=user(manager,'admin');
const longId='reader-'+('a'.repeat(57));
user(peer,'admin');user(longId,'viewer');
let browser,hold;
try{
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  const api=async(path,token=admin,body,status)=>{
    const r=await fetch(base+'/api/'+path,{method:body?'POST':'GET',redirect:'error',body:body?JSON.stringify(body):undefined,
      headers:{authorization:'Bearer '+token,'content-type':'application/json'}});
    assert.ok(status?r.status===status:r.ok,'Unexpected HTTP '+r.status+' for '+path);
    return r.json();
  };
  const lifecycle=id=>api('users/'+id+'/lifecycle');
  const issue=async id=>{
    const {version}=await lifecycle(id);
    const result=await api('users/'+id+'/rotate',admin,{version,confirmId:id});
    secrets.push(result.token);
    return result;
  };
  const beat=(index,receipt)=>{
    const id=ids[index];
    return fleet.heartbeat({id,instance:id,agents:['main'],mock:false,tags:[],slots:3,cpu:10,memory:30,running:[],receipt,
      machine:{fingerprint:String(index+1).repeat(64),hostname:id,ready:true,managed:true,gateway:true,checkedAt:now,
        agents:[{id:'main',skills:[]}],skills:[]}});
  };
  for(const [i,id] of ids.entries()){beat(i);fleet.settings(id,{department});}
  const actor=pool.access.identity(operator);
  const job=()=>pool.access.job(actor,{agent:'main',prompt:bodyText,pin:ids[0]});
  const running=job();
  const work=pool.claim(ids[0]).job;
  assert.equal(work.id,running.id);
  const queued=[job(),job()];
  const ops=fleet.submit({nodes:[ids[1]],kind:'backup'},actor);
  assert.equal(ops.status,'pending');
  const probes=fleet.submit({nodes:[ids[2],ids[3]],kind:'probe'},actor);
  assert.equal(probes.status,'queued');
  const command=beat(3).command;
  assert.equal(command.id,probes.ids[1]);
  const workflow=workflows.start({name:bodyText,steps:[{agent:'main',prompt:'整理'},{agent:'main',prompt:'复核'}]},actor.id);
  const proposal={name:'每周运营报告',agent:'main',zone:'Asia/Shanghai',time:'16:00',
    days:[1,2,3,4,5],prompt:bodyText,limit:12};
  const plan=schedules.create(actor,{...proposal,confirm:true,expectedNextAt:schedules.preview(actor,proposal).slots[0]},randomUUID());
  const file=pool.access.upload(actor,{kind:'file',name:'个人资料.txt',department,data:Buffer.from(bodyText).toString('base64')});
  const template=await api('templates',op,{name:'部门模板',prompt:bodyText});
  const owned=await api('jobs',staff,{agent:'brief',byRole:true,prompt:bodyText});
  const usage=await api('templates',staff,{name:'个人模板',prompt:bodyText});
  const before=await lifecycle(operator);
  for(const k of ['queued','running','plans','operations','runningOperations','workflows','files','templates'])
    assert.ok(before.impact[k]>0,'Missing simulated '+k);
  now+=3_000;
  const errors=[],requests=[];
  let loss=false,pause=false;
  browser=await launchPhone(tmp);
  const p=await browser.newPage({viewport:phone,isMobile:true,hasTouch:true,timezoneId:'Asia/Shanghai'});
  p.setDefaultTimeout(8000);
  p.on('pageerror',e=>errors.push(e.name));
  await p.route('**/*',async route=>{
    const r=route.request();
    if(!r.url().startsWith(base+'/'))return route.abort();
    const matched=new URL(r.url()).pathname.match(/^\/api\/users\/([\w-]+)\/(lifecycle|rotate|revoke)$/);
    if(!matched)return route.continue();
    const [,id,action]=matched;
    requests.push({id,action,data:r.method()==='POST'?r.postDataJSON():undefined});
    if(loss||pause){
      const drop=loss,delay=pause&&hold;
      loss=false;pause=false;
      const response=await route.fetch({maxRedirects:0});
      if(!response.ok())throw Error('Expected successful synthetic API call');
      if(action==='rotate')secrets.push((await response.json()).token);
      if(drop)return route.abort();
      delay.enter.resolve();
      await delay.release.promise;
      await route.fulfill({response});
      delay.done.resolve();
      return;
    }
    return route.continue();
  });
  const wait=s=>p.waitForSelector(s,{state:'visible'}),hidden=s=>p.waitForSelector(s,{state:'hidden'});
  const click=s=>p.locator(s).first().click(),text=s=>p.locator(s).first().innerText();
  const ready=()=>p.waitForFunction(()=>!submitting&&!syncing);
  const login=async(token,waitForIdle=true)=>{
    await p.fill('#login [name=token]',token);await click('#login [type=submit]');await wait('#shell');if(waitForIdle)await ready();
  };
  const change=async token=>{await click('#logout');await login(token);};
  const users=async()=>{
    await p.evaluate(()=>{location.hash='#users';});await wait('.users');await ready();
  };
  const action=(verb,id)=>'[data-action='+verb+'User][data-id="'+id+'"]';
  const field='#editor [name=confirmId]';
  const open=async(verb,id)=>{
    await click(action(verb,id));await wait('#accountReview');
    assert.equal(await p.inputValue(field),'');
    assert.ok(await p.isDisabled('#save'));
  };
  const confirm=async id=>{
    await p.fill(field,id);await wait('#save:enabled');await click('#save');
  };
  const close=async()=>{
    await click('#editor .dialogHead button');await hidden('#editor');
    await p.waitForFunction(()=>!document.getElementById('fields').childElementCount);
  };
  const fit=async context=>{
    const bad=await p.evaluate(()=>[document.documentElement,...document.querySelectorAll(
      '#workspace,.users,.record,.memberAccount,#editor[open],#editor[open] :is(form,div,p,button,pre,section,label,article)')]
      .filter(e=>e.clientWidth&&e.scrollWidth>e.clientWidth+2).map(e=>e.id||e.className||e.tagName));
    assert.deepEqual([...new Set(bad)],[],context+' horizontal layout');
  };
  const clean=async()=>{
    const html=await p.content(),storage=await p.evaluate(()=>JSON.stringify([sessionStorage,localStorage]));
    assert.ok(secrets.every(token=>!html.includes(token)),'Unexpected personal credential in HTML');
    assert.ok(secrets.slice(1+ids.length).filter(t=>t!==supervisor&&t!==staff).every(t=>!storage.includes(t)),'Rotated credential in browser storage');
  };
  const hide=async value=>p.evaluate(hidden=>{
    Object.defineProperty(document,'hidden',{configurable:true,value:hidden});
    document.dispatchEvent(new Event('visibilitychange'));
  },value);
  const delay=()=>{
    pause=true;hold={enter:signal(),release:signal(),done:signal()};
  };
  const release=async()=>{
    hold.release.resolve();await hold.done.promise;await ready();await p.waitForTimeout(150);
  };
  const impact=async data=>{
    for(const [key,n] of Object.entries(data.impact))
      assert.equal(Number(await text('#accountReview [data-impact='+key+'] strong')),n,key);
    assert.ok(!(await text('#accountReview')).includes(bodyText));
  };
  await p.goto(base+'/#users');await login(admin);await wait('.users');
  await open('revoke',operator);await impact(before);await clean();await fit('phone preview');
  if(process.argv.includes('--screenshots')){
    await p.evaluate(()=>{document.activeElement.blur();document.getElementById('editor').scrollTop=0;});
    await p.mouse.move(1,1);await p.waitForTimeout(450);
    assert.equal(await p.locator('#editor .secret').count(),0);
    await clean();
    await p.screenshot({path:join(import.meta.dirname,'../docs/images/account-mobile.png')});
  }
  await p.fill(field,operator.toUpperCase());
  assert.ok(await p.isDisabled('#save'));
  assert.ok(requests.every(r=>r.action==='lifecycle'));
  await p.setViewportSize(small);await fit('320 revocation');await close();
  await open('rotate',longId);await fit('320 long ID');await close();
  await p.setViewportSize(desktop);
  await open('rotate',employee);
  await impact(await lifecycle(employee));await fit('desktop rotation');
  const changed=await issue(employee);
  await confirm(employee);
  await wait('#accountConflict');
  assert.match(await text('#editor'),/重新核对/);
  assert.equal(requests.filter(r=>r.action==='rotate').length,1);
  await click('#accountReload');await wait('#accountReview');
  assert.equal(await p.inputValue(field),'');
  assert.ok(await p.isDisabled('#save'));
  await confirm(employee);await wait('#editor .secret');await ready();
  const fresh=(await text('#editor .secret')).trim();
  assert.ok(/^[A-Za-z0-9_-]{43}$/.test(fresh),'Expected personal token shown exactly once');
  secrets.push(fresh);
  const rotation=requests.at(-1);
  assert.equal(rotation.action,'rotate');
  assert.deepEqual(rotation.data,{version:changed.version,confirmId:employee});
  await api('state',staff,null,401);await api('state',changed.token,null,401);
  const state=await api('state',fresh);
  assert.deepEqual(state.user.roles,['brief']);
  assert.deepEqual(state.user.agents,['main']);
  assert.equal(state.user.department,department);
  assert.equal(state.jobs.find(j=>j.id===owned.id).status,'queued');
  assert.equal((await api('templates',fresh))[0].id,usage.id);
  await hide(true);await wait('#accountCleared');await clean();await hide(false);
  await ready();await clean();await close();await clean();
  console.log('PASS account impact preview, exact ID, stale rotation, personal access preserved and old sessions invalidated');

  await p.setViewportSize(phone);
  const old=await browser.newPage({viewport:desktop});
  old.setDefaultTimeout(8000);
  old.on('pageerror',e=>errors.push(e.name));
  await old.route('**/*',r=>r.request().url().startsWith(base+'/')?r.continue():r.abort());
  await old.goto(base+'/#jobs');
  await old.fill('#login [name=token]',fresh);
  await old.click('#login [type=submit]');
  await old.waitForSelector('#shell');
  await open('rotate',employee);
  loss=true;
  const original=(await lifecycle(employee)).version;
  await confirm(employee);
  await wait('#accountConflict');await ready();
  assert.match(await text('#editor'),/待核对/);
  assert.equal(requests.filter(r=>r.action==='rotate').length,3);
  await api('state',fresh,null,401);await clean();
  await old.evaluate(()=>refresh());
  await old.waitForSelector('#login');
  assert.ok(await old.evaluate(()=>sessionStorage.getItem('clawpoolToken')===null));
  assert.ok(!(await old.content()).includes(bodyText));
  await old.close();
  const afterDrop=await lifecycle(employee);
  assert.ok(afterDrop.version!==original);
  await click('#accountReload');await wait('#accountReview');
  assert.equal(await p.inputValue(field),'');
  assert.ok(await p.isDisabled('#save'));
  assert.equal(requests.filter(r=>r.action==='rotate').length,3);
  delay();
  await confirm(employee);await hold.enter.promise;
  await hide(true);await hide(false);
  await release();await wait('#accountCleared');await clean();await close();
  await open('rotate',employee);await confirm(employee);
  await wait('#editor .secret');await ready();
  const current=(await text('#editor .secret')).trim();secrets.push(current);
  await api('state',current);
  await p.evaluate(()=>{location.hash='#jobs';});await hidden('#editor');
  await p.waitForFunction(()=>!document.getElementById('fields').childElementCount);
  await clean();await users();
  console.log('PASS interrupted rotation, GET-only recovery, cleared results after background and navigation');

  await change(supervisor);await users();
  for(const id of [manager,peer]){
    assert.equal(await p.locator(action('rotate',id)).count(),0);
    assert.equal(await p.locator(action('revoke',id)).count(),0);
  }
  await wait(action('rotate',employee));await wait(action('revoke',operator));
  delay();await click(action('rotate',employee));await hold.enter.promise;
  await p.evaluate(()=>signOut());
  await login(admin);await users();await release();
  assert.equal(await p.isVisible('#editor'),false);
  await clean();
  await open('rotate',peer);await close();
  await open('revoke',manager);await close();
  await p.setViewportSize(desktop);
  await open('revoke',operator);
  const prior=await lifecycle(operator);
  queued.push(job());
  await confirm(operator);await wait('#accountConflict');await ready();
  assert.ok(pool.access.active(operator),'Account must remain active after stale impact preview');
  assert.equal(requests.filter(r=>r.action==='revoke').length,1);
  await click('#accountReload');await wait('#accountReview');
  assert.equal(await p.inputValue(field),'');
  const reviewed=await lifecycle(operator);
  assert.equal(reviewed.impact.queued,prior.impact.queued+1);
  await impact(reviewed);await fit('desktop impact');
  await confirm(operator);await hidden('#editor');await ready();
  const revocations=requests.filter(r=>r.action==='revoke');
  assert.equal(revocations.length,2);
  assert.deepEqual(revocations.at(-1).data,{version:reviewed.version,confirmId:operator,confirmation:reviewed.confirmation});
  assert.equal(await p.locator(action('revoke',operator)).count(),0);
  await api('state',op,null,401);
  for(const {id} of queued)assert.equal(pool.get(id).status,'cancelled');
  assert.equal(pool.get(work.id).status,'running');
  assert.equal((await api('schedules/'+plan.id)).status,'archived');
  const operation=id=>fleet.commands().find(row=>row.id===id).status;
  assert.equal(operation(command.id),'running');
  assert.equal(operation(ops.ids[0]),'cancelled');
  assert.equal(operation(probes.ids[0]),'cancelled');
  pool.finish({id:ids[0],jobId:work.id,lease:work.lease,ok:true,output:'模拟完成'});
  beat(3,{id:command.id,ok:true,message:'模拟探测'});
  assert.equal(pool.get(work.id).status,'succeeded');
  assert.equal(operation(command.id),'done');
  assert.equal(pool.sql('SELECT owner FROM documents WHERE id=?').get(file.id).owner,operator);
  assert.equal(pool.sql('SELECT owner FROM job_templates WHERE id=?').get(template.id).owner,operator);
  const cancelledFlow=workflows.list().find(item=>item.id===workflow.id);
  assert.equal(cancelledFlow.status,'cancelled');
  assert.equal(pool.get(cancelledFlow.jobId).status,'cancelled');
  assert.ok(!pool.access.active(operator));
  console.log('PASS administrator boundaries, stale impact conflict, queued work withdrawn, in-flight work completes, records retained');
  await open('revoke',longId);
  loss=true;
  await confirm(longId);
  await wait('#accountConflict');await ready();
  assert.match(await text('#editor'),/待核对/);
  assert.ok(!pool.access.active(longId));
  await click('#accountReload');
  await wait('#accountConflict');await ready();
  assert.match(await text('#editor'),/不可管理/);
  assert.equal(await p.locator('#accountReload').count(),0);
  assert.equal(requests.filter(r=>r.action==='revoke'&&r.id===longId).length,1);
  await close();
  console.log('PASS committed revocation with lost response is checked without resubmitting');
  await open('rotate',employee);
  delay();
  await confirm(employee);await hold.enter.promise;
  await p.evaluate(()=>signOut());
  await login(supervisor,false);await wait('.users');
  await release();await clean();
  assert.equal(await p.isVisible('#editor'),false);
  await click('#logout');await clean();
  assert.deepEqual(errors,[]);
  console.log('PASS no cross-account delivery of a late token');
}finally{
  hold?.release.resolve();
  await browser?.close();
  server.closeAllConnections();
  await new Promise(resolve=>server.close(resolve));
  rmSync(tmp,{recursive:true,force:true});
}
