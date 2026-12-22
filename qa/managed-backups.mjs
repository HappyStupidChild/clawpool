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
    serviceWorkers:'block',timezoneId:'Asia/Shanghai'});
  p.setDefaultTimeout(9000);
  const writes=[],errors=[];
  let permit='',hold=false,unreachable=false,readCount=0;
  p.on('pageerror',e=>errors.push(e.message));
  await p.route('**/*',async r=>{
    const req=r.request();
    if(permit&&req.url()===api+'/'+permit&&req.method()==='POST'){
      writes.push([permit,req.postDataJSON()]);
      permit='';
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
  async function confirm(action){
    await wait('#mbDialog[open]');
    permit=action;
    const [result]=await Promise.all([p.waitForResponse(api+'/'+action),p.tap('#mbConfirm')]);
    assert.equal(result.status(),202);
    await p.waitForSelector('#mbDialog',{state:'hidden'});
  }
  await p.goto(base+'/'+route);
  await login(admin);
  await text('#mbTitle','尚未启用自动快照');
  assert.equal(await p.isEnabled('#mbBackup'),false);
  stop=startSnapshots(pool,env);
  await p.tap('#mbRefresh');
  await text('#mbTitle','自动备份正常');
  await wait('[data-mb-verify]');
  assert.equal(await p.locator('.mbRow').count(),1);
  assert.match(await p.innerText('#mbPolicy'),/保留最近 3 份/);
  await p.tap('#mbGuide summary');
  await p.selectOption('#mbFilter','auto');
  await p.tap('#mbBackup');
  await wait('#mbDialog[open]');
  await fit(320,570);
  await p.evaluate(()=>refresh(false));
  assert.ok(await p.isVisible('#mbDialog[open]'));
  await p.tap('#mbCancel');
  assert.equal(writes.length,0);
  await p.tap('#mbBackup');
  await confirm('backup');
  await text('#mbOutcome','手动备份成功');
  assert.deepEqual(writes,[['backup',{}]]);
  assert.equal(await p.inputValue('#mbFilter'),'auto');
  assert.ok(await p.evaluate(()=>document.querySelector('#mbGuide').open));
  assert.equal(await p.isEnabled('#mbBackup'),false);
  await p.selectOption('#mbFilter','manual');
  const id=await p.getAttribute('[data-mb-verify]','data-mb-verify');
  await p.tap('[data-mb-verify]');await confirm('verify');
  await wait('[data-check=passed]');
  assert.deepEqual(writes.at(-1),['verify',{id}]);
  assert.equal(await p.isEnabled('[data-mb-verify]'),false);
  await p.selectOption('#mbFilter','all');
  assert.equal(await p.locator('.mbRow').count(),2);
  for(const [w,h] of [[320,560],[390,844],[768,1000],[844,390],[1440,1030]])await fit(w,h);
  const body=await p.innerText('#mbPage');
  assert.ok(!body.includes(dir)&&!body.includes(env.SNAPSHOT_KEY));
  if(process.argv.includes('--screenshots')){
    for(const [width,height,name] of [[1440,1050,'desktop'],[390,840,'phone']]){
      await p.setViewportSize({width,height});
      await p.evaluate(()=>{window.scrollTo(0,0);document.activeElement?.blur()});
      await p.screenshot({path:join(temp,'managed-backups-'+name+'.png'),fullPage:name==='desktop',animations:'disabled'});
    }
  }
  // A verification badge must not survive a rewrite of the encrypted copy.
  const manual=join(dir,readdirSync(dir).find(name=>name.endsWith(id+'.cps')));
  const data=readFileSync(manual);data[80]^=1;writeFileSync(manual,data);
  offset+=31000;
  await p.selectOption('#mbFilter','manual');
  await p.tap('#mbRefresh');
  await wait('[data-check=pending]');
  await p.tap('[data-mb-verify]');await confirm('verify');
  await wait('[data-check=failed]');
  await text('#mbOutcome','校验失败');
  await text('#mbTitle','有快照校验失败');
  assert.equal(writes.length,3);
  unreachable=true;
  await p.tap('#mbRefresh');
  await text('#mbTitle','无法读取快照');
  assert.ok(await p.isDisabled('#mbBackup'));
  unreachable=false;
  await p.tap('#mbRefresh');
  await wait('[data-check=failed]');
  assert.ok(await p.isHidden('#mbError'));
  await controllerOffline(p,true);
  await text('#mbTitle','同步中断');
  assert.equal(await p.isEnabled('#mbBackup'),false);
  assert.equal(await p.locator('[data-mb-verify]').count(),0);
  await controllerOffline(p,false);
  await wait('[data-check=failed]');
  assert.equal(await p.inputValue('#mbFilter'),'manual');
  // Hold a real GET across navigation and a role change. Late replies must
  // never repopulate the dashboard or enable another account's controls.
  pending={ready:Promise.withResolvers(),release:Promise.withResolvers(),done:Promise.withResolvers()};
  hold=true;
  await p.tap('#mbRefresh');
  await pending.ready.promise;
  await p.evaluate(()=>{location.hash='#overview'});
  await p.waitForSelector('#mbPage',{state:'detached'});
  await p.evaluate(()=>document.querySelector('#logout').click());
  await p.waitForSelector('#login',{state:'visible'});
  const before=readCount;
  await p.evaluate(route=>{location.hash=route},route);
  await login(operator);
  pending.release.resolve();
  await pending.done.promise;
  await p.evaluate(()=>refresh(false));
  assert.equal(readCount,before);
  assert.equal(await p.locator('#mbPage').count(),0);
  assert.deepEqual(errors,[]);
  console.log('PASS backup controls, real encrypted copy and verification, tampering, permissions, stale responses and mobile layouts');
}finally{
  pending?.release.resolve();
  await browser?.close();
  await stop?.();
  await new Promise(resolve=>server.close(resolve));
  rmSync(tmp,{recursive:true,force:true});
}
