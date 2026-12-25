// Private loopback controller and fresh encryption key. No live databases,
// restore destinations, external connections or deployment files are used.
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {mkdirSync,mkdtempSync,readdirSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {createPoolServer} from '../lib/http.mjs';
import {startSnapshots} from '../lib/snapshot.mjs';
import {master} from '../lib/access.mjs';
import {controllerOffline,launchPhone} from './phone-browser.mjs';

const temp=join(import.meta.dirname,'../.local/tmp');
mkdirSync(temp,{recursive:true,mode:0o700});
const tmp=mkdtempSync(join(temp,'managed-backups-'));
process.env.TMPDIR=tmp;
const admin=randomBytes(32).toString('base64url'),dir=join(tmp,'copies');
const env={SNAPSHOT_DIR:dir,SNAPSHOT_KEEP:'3',SNAPSHOT_KEY:randomBytes(32).toString('hex')};
let offset=0;
const {server,pool}=createPoolServer({file:join(tmp,'seed.db'),workers:{},admin,
  accountingEnv:{},recoveryEnv:{},clock:()=>Date.now()+offset});
let browser,stop,pending;
try{
  const operator=pool.access.issue({id:'shift',role:'operator'},master).token;
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  const api=base+'/api/snapshots',route='#management/backups';
  browser=await launchPhone(tmp);
  const p=await browser.newPage({viewport:{width:390,height:844},hasTouch:true,isMobile:true,
    serviceWorkers:'block',timezoneId:'Asia/Tokyo'});
  p.setDefaultTimeout(9000);
  const writes=[],errors=[];
  let permit='',hold=false,unreachable=false,readCount=0,beforeWrite;
  p.on('pageerror',e=>errors.push(e.message));
  await p.route('**/*',async r=>{
    const req=r.request();
    if(permit&&req.url()===api+'/'+permit&&req.method()==='POST'){
      writes.push([permit,req.postDataJSON()]);
      permit='';
      if(beforeWrite){
        const interfere=beforeWrite;
        beforeWrite=undefined;
        await interfere();
      }
      return r.continue();
    }
    if(req.method()!=='GET'||!req.url().startsWith(base+'/')){
      errors.push('Unexpected request');
      return r.abort();
    }
    if(req.url()===api){
      readCount++;
      if(unreachable)return r.abort();
      if(hold){
        hold=false;
        const response=await r.fetch();
        pending.ready.resolve();
        await pending.release.promise;
        await r.fulfill({response});
        pending.done.resolve();
        return;
      }
    }
    return r.continue();
  });
  const wait=selector=>p.waitForSelector(selector,{state:'visible'});
  const text=(selector,value)=>p.waitForFunction(([s,v])=>document.querySelector(s)?.textContent.includes(v),[selector,value]);
  async function login(key){
    await p.fill('#login [name=token]',key);
    await p.tap('#login [type=submit]');
    await wait('#shell');
  }
  async function fit(width,height=840){
    await p.setViewportSize({width,height});
    await p.evaluate(()=>document.fonts.ready);
    const errors=await p.evaluate(()=>[document.documentElement,...document.querySelectorAll('#mbPage,#mbPage *')]
      .filter(el=>el.clientWidth&&(el.scrollWidth>el.clientWidth+2||
        el.matches('button,summary,select')&&el.getBoundingClientRect().height<43.9))
      .map(el=>[el.id||el.tagName,el.clientWidth,el.scrollWidth,el.getBoundingClientRect().height]));
    assert.deepEqual(errors,[],width+'px');
  }
  async function confirm(action,expected=['delete','schedule'].includes(action)?200:202){
    await wait('#mbDialog[open]');
    permit=action;
    const [result]=await Promise.all([p.waitForResponse(api+'/'+action),p.tap('#mbConfirm')]);
    assert.equal(result.status(),expected,action);
    await p.waitForSelector('#mbDialog',{state:'hidden'});
    return result.json();
  }
  async function adminRequest(body){
    const r=await fetch(api+(body?'/schedule':''),{method:body?'POST':'GET',body:JSON.stringify(body),
      headers:{authorization:'Bearer '+admin,'content-type':'application/json'}});
    assert.equal(r.status,200);
    return r.json();
  }
  await p.goto(base+'/'+route);
  await login(admin);
  await text('#mbTitle','尚未启用自动快照');
  assert.equal(await p.isEnabled('#mbBackup'),false);
  assert.equal(await p.locator('#mbRefresh').count(),0);
  stop=startSnapshots(pool,env);
  await p.tap('#reload');
  await text('#mbTitle','自动备份正常');
  await wait('[data-mb-verify]');
  assert.equal(await p.locator('.mbRow').count(),1);
  assert.match(await p.innerText('#mbPolicy'),/保留最近 3 份/);
  // Exercise both modes and a real concurrent edit through another client.
  const initial={revision:0,enabled:true,mode:'interval',minutes:60,at:'02:00',timeZone:'Asia/Shanghai'};
  assert.deepEqual((await adminRequest()).schedule,initial);
  assert.equal(await p.getAttribute('#mbSwitch','aria-checked'),'true');
  assert.ok(await p.isDisabled('#mbSave'));
  for(const invalid of ['0','10081','1.2']){
    await p.fill('#mbMinutes',invalid);
    assert.ok(await p.isDisabled('#mbSave'));
  }
  await p.fill('#mbMinutes','90');
  await p.evaluate(()=>refresh(false));
  assert.equal(await p.inputValue('#mbMinutes'),'90');
  await p.tap('#mbSave');
  await text('#mbExplain','90 分钟');
  await p.tap('#mbCancel');
  assert.equal(writes.length,0);
  await p.tap('#mbSave');
  beforeWrite=()=>adminRequest({...initial,at:'04:15'});
  await confirm('schedule',409);
  await wait('#mbConflict');
  assert.equal(await p.inputValue('#mbMinutes'),'90');
  assert.ok(await p.isDisabled('#mbSave'));
  await p.tap('#mbMerge');await p.tap('#mbSave');
  const merged=await confirm('schedule');
  assert.deepEqual(merged,{...initial,minutes:90,at:'04:15',revision:2});
  await text('#mbCurrentPlan','90 分钟');
  await p.selectOption('#mbMode','daily');
  assert.equal(await p.inputValue('#mbAt'),'04:15');
  for(const zone of ['Asia/Tokyo','UTC','Asia/Shanghai'])
    assert.equal(await p.locator('#mbTimeZone option[value="'+zone+'"]').count(),1);
  await p.fill('#mbAt','01:23');
  await p.selectOption('#mbTimeZone','UTC');
  await fit(320,560);
  await p.tap('#mbSave');await text('#mbExplain','01:23 · UTC');
  const daily=await confirm('schedule');
  assert.deepEqual(daily,{...merged,mode:'daily',at:'01:23',timeZone:'UTC',revision:3});
  await text('#mbMetrics','01:23');
  await p.tap('#mbSwitch');await p.tap('#mbSave');
  await text('#mbDecision','关闭自动备份');
  const disabled=await confirm('schedule');
  assert.deepEqual(disabled,{...daily,enabled:false,revision:4});
  await text('#mbTitle','自动备份已关闭');
  const paused=await adminRequest();
  assert.equal(paused.nextAt,null);
  assert.equal(paused.configured,true);
  assert.equal(paused.count,1);
  assert.ok(await p.isEnabled('#mbBackup'));
  const runDrill=async(action,button)=>{
    permit=action;
    p.once('dialog',d=>d.accept());
    const [res]=await Promise.all([p.waitForResponse(api+'/'+action),p.tap(button)]);
    assert.equal(res.status(),action==='drill'?202:200);
  };
  await runDrill('drill','#mbRunDrill');
  await text('#mbEvidence','通过');
  await runDrill('drill-policy','#mbDrillSwitch');
  await text('#mbDrillSwitch','自动演练已开启');
  await p.waitForSelector('#mbDrillSwitch:enabled');
  await runDrill('drill-policy','#mbDrillSwitch');
  await text('#mbDrillSwitch','自动演练已关闭');
  await p.waitForSelector('#mbBackup:enabled');
  const scheduleWrites=writes.length;
  await p.tap('#mbGuide summary');
  await p.selectOption('#mbFilter','auto');
  await p.tap('#mbBackup');
  await wait('#mbDialog[open]');
  await fit(320,570);
  await p.evaluate(()=>refresh(false));
  assert.ok(await p.isVisible('#mbDialog[open]'));
  await p.tap('#mbCancel');
  assert.equal(writes.length,scheduleWrites);
  await p.tap('#mbBackup');
  await confirm('backup');
  await text('#mbOutcome','手动备份成功');
  assert.deepEqual(writes.at(-1),['backup',{}]);
  assert.equal(await p.inputValue('#mbFilter'),'auto');
  assert.ok(await p.evaluate(()=>document.querySelector('#mbGuide').open));
  assert.equal(await p.isEnabled('#mbBackup'),false);
  await p.selectOption('#mbFilter','manual');
  const id=await p.getAttribute('[data-mb-verify]','data-mb-verify');
  await p.tap('[data-mb-verify]');await confirm('verify');
  await wait('[data-check=passed]');
  assert.deepEqual(writes.at(-1),['verify',{id}]);
  assert.equal(await p.isEnabled('[data-mb-verify]'),false);
  await p.tap('#mbSwitch');await p.tap('#mbSave');
  await confirm('schedule');
  await text('#mbTitle','自动备份正常');
  await p.selectOption('#mbFilter','all');
  assert.equal(await p.locator('.mbRow').count(),2);
  for(const [w,h] of [[320,560],[390,844],[768,1000],[844,390],[1440,1030]])await fit(w,h);
  const body=await p.innerText('#mbPage');
  assert.ok(!body.includes(dir)&&!body.includes(env.SNAPSHOT_KEY));
  if(process.argv.includes('--screenshots')){
    await p.waitForSelector('#toast',{state:'hidden'});
    for(const [width,height,name] of [[1440,1450,'desktop'],[390,840,'phone']]){
      await p.setViewportSize({width,height});
      await p.evaluate(phone=>{
        document.activeElement?.blur();
        if(phone)document.querySelector('#mbDrill').scrollIntoView({block:'center'});
        else window.scrollTo(0,0);
      },name==='phone');
      await p.screenshot({path:join(temp,'managed-backups-'+name+'.png'),animations:'disabled'});
    }
  }
  // A verification badge must not survive a rewrite of the encrypted copy.
  const manual=join(dir,readdirSync(dir).find(name=>name.endsWith(id+'.cps')));
  const data=readFileSync(manual);data[80]^=1;writeFileSync(manual,data);
  offset+=31000;
  await p.selectOption('#mbFilter','manual');
  await p.tap('#reload');
  await wait('[data-check=pending]');
  await p.tap('[data-mb-verify]');await confirm('verify');
  await wait('[data-check=failed]');
  await text('#mbOutcome','校验失败');
  await text('#mbTitle','有快照校验失败');
  assert.equal(writes.length,scheduleWrites+4);
  unreachable=true;
  await p.tap('#reload');
  await text('#mbTitle','无法读取快照');
  assert.ok(await p.isDisabled('#mbBackup'));
  unreachable=false;
  await p.tap('#reload');
  await wait('[data-check=failed]');
  assert.ok(await p.isHidden('#mbError'));
  await controllerOffline(p,true);
  await text('#mbTitle','同步中断');
  assert.equal(await p.isEnabled('#mbBackup'),false);
  assert.equal(await p.locator('[data-mb-verify]').count(),0);
  await controllerOffline(p,false);
  await wait('[data-check=failed]');
  assert.equal(await p.inputValue('#mbFilter'),'manual');
  // Disabling the plan leaves the current key's snapshots and deletion controls usable.
  await p.tap('#mbSwitch');await p.tap('#mbSave');
  await confirm('schedule');await text('#mbTitle','自动备份已关闭');
  await fit(320,560);
  const deletion='[data-mb-delete]';
  const delCount=writes.length;
  await p.tap(deletion);
  await text('#mbExplain',id.slice(-8));
  assert.match(await p.innerText('#mbExplain'),/手动快照.*大小.*不可恢复/);
  assert.ok(await p.isHidden('#mbLastWarning'));
  await fit(320,560);
  await p.tap('#mbCancel');
  assert.equal(writes.length,delCount);
  // Replace bytes during submission. The server should reject the stale revision,
  // refresh the row and require a new confirmation.
  const before=(await adminRequest()).items.find(item=>item.id===id);
  await p.tap(deletion);
  beforeWrite=()=>writeFileSync(manual,Buffer.concat([data,Buffer.from([1])]));
  await confirm('delete',409);
  await wait('#mbError');
  await wait(deletion+':enabled');
  assert.equal((await adminRequest()).count,2);
  assert.deepEqual(writes.at(-1),['delete',{id,revision:before.revision,confirm:true,lastCopy:false}]);
  const replacement=(await adminRequest()).items.find(item=>item.id===id);
  assert.notEqual(replacement.revision,before.revision);
  await p.tap(deletion);await confirm('delete');
  assert.deepEqual(writes.at(-1),['delete',{id,revision:replacement.revision,confirm:true,lastCopy:false}]);
  await text('#mbOutcome','已删除');
  await text('#mbCount','共 1 份');
  await p.selectOption('#mbFilter','all');
  const last=(await adminRequest()).items[0];
  await p.tap(deletion);
  await wait('#mbLastWarning');
  await text('#mbExplain',last.id.slice(-8));
  await p.tap('#mbConfirm');
  await wait('#mbAcknowledge');
  assert.ok(await p.isDisabled('#mbConfirm'));
  await fit(320,560);
  await p.tap('#mbCancel');
  assert.equal((await adminRequest()).count,1);
  await p.tap(deletion);await p.tap('#mbConfirm');
  assert.ok(!await p.isChecked('#mbAcknowledge'));
  await p.tap('#mbAcknowledge');
  await confirm('delete');
  assert.deepEqual(writes.at(-1),['delete',{id:last.id,revision:last.revision,confirm:true,lastCopy:true}]);
  await text('#mbCount','共 0 份');
  assert.equal((await adminRequest()).count,0);
  // Exercise the second page with synthetic, unverified names in the isolated
  // directory. Their contents are deliberately never reported as verified.
  const stamp=Date.now()-100000;
  const prefix=manual.slice(0,manual.indexOf('manual-'));
  assert.ok(prefix.startsWith(dir+'/clawpool-'));
  for(let i=1;i<=51;i++){
    const name=prefix+(stamp+i)+'-'+i.toString(16).padStart(24,'0')+'.cps';
    writeFileSync(name,'disposable pagination fixture',{mode:0o600,flag:'wx'});
  }
  await p.tap('#reload');
  await wait('#mbPager');
  await fit(320,560);
  assert.equal(await p.locator('.mbRow').count(),50);
  await p.tap('#mbNext');await text('#mbCount','第 2 / 2 页');
  await fit(320,560);
  assert.equal(await p.locator('.mbRow').count(),1);
  await p.tap('[data-mb-verify]');await confirm('verify');
  await wait('[data-check=failed]');
  await text('#mbVerification','本机校验通过 0 份 · 待校验 50 份 · 失败 1 份');
  await p.selectOption('#mbFilter','passed');await text('#mbList','本页没有');
  await p.selectOption('#mbFilter','all');
  await p.tap('#mbPrev');await text('#mbCount','第 1 / 2 页');
  await text('#mbVerification','第 2 页查看失败记录');
  await p.selectOption('#mbPageNumber','2');await text('#mbCount','第 2 / 2 页');
  await p.tap(deletion);
  assert.ok(await p.isHidden('#mbLastWarning'));
  await confirm('delete');
  await text('#mbCount','共 50 份');
  assert.equal(writes.at(-1)[1].lastCopy,false);
  assert.equal(writes.at(-1)[1].id,'1'.padStart(24,'0'));
  assert.ok(await p.isHidden('#mbPager'));
  assert.equal(await p.locator('.mbRow').count(),50);
  // Hold a real GET across navigation and a role change. Late replies must
  // never repopulate the dashboard or enable another account's controls.
  pending={ready:Promise.withResolvers(),release:Promise.withResolvers(),done:Promise.withResolvers()};
  hold=true;
  await p.tap('#reload');
  await pending.ready.promise;
  await p.evaluate(()=>{location.hash='#overview'});
  await p.waitForSelector('#mbPage',{state:'detached'});
  await p.evaluate(()=>document.querySelector('#logout').click());
  await p.waitForSelector('#login',{state:'visible'});
  const adminReads=readCount;
  await p.evaluate(route=>{location.hash=route},route);
  await login(operator);
  pending.release.resolve();
  await pending.done.promise;
  await p.evaluate(()=>refresh(false));
  assert.equal(readCount,adminReads);
  assert.equal(await p.locator('#mbPage').count(),0);
  assert.deepEqual(errors,[]);
  console.log('PASS isolated recovery rehearsal, auto policy, schedules, concurrent edits, encrypted manual backup, verification, paged deletion, last-copy confirmation, session isolation and responsive layouts');
}finally{
  pending?.release.resolve();
  await browser?.close();
  await stop?.();
  await new Promise(resolve=>server.close(resolve));
  rmSync(tmp,{recursive:true,force:true});
}
