import {navTarget} from './nav-target.mjs';
// Disposable loopback controller. TLS evidence comes from a fixture health
// report only. Never open a real gateway, Docker socket or deployment file.
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';
import {components,reportFormat} from '../lib/local-status.mjs';
import {releaseVersion} from '../lib/protocol.mjs';
import {controllerOffline,launchPhone} from './phone-browser.mjs';

const root=join(import.meta.dirname,'../.local/tmp');
mkdirSync(root,{recursive:true,mode:0o700});
const tmp=mkdtempSync(join(root,'certificate-monitor-'));
process.env.TMPDIR=tmp;
const hour=3600000;
let now=Date.UTC(2027,3,10,1,18,2),issued=now-6*hour,pausedUntil=null;
const admin=randomBytes(32).toString('base64url'),workerUrl='https://192.168.7.46:9443';
const localStatusFile=join(tmp,'report.json');
const {server,pool}=createPoolServer({admin,workerUrl,file:':memory:',workers:{},clock:()=>now,
  localStatusFile,accountingEnv:{},recoveryEnv:{}});
const marker='unfiltered-log-must-not-be-served',scopeKey='a2'.repeat(32);
function report(reason='healthy',checkedAt=now,producer={}){
  const mode=pausedUntil?'paused':'auto';
  const checks=components.map(id=>({id,state:'ok',detail:'检查通过'}));
  const from=reason==='expiring'?checkedAt-11.5*hour:issued;
  const events=[
    {at:from+500,kind:'renewed',raw:marker},
    {at:from-60000,kind:'failed',raw:marker},
    {at:from-8*hour,kind:'issued'}
  ];
  if(reason==='renewFailed')events.unshift({at:checkedAt-30000,kind:'failed'});
  if(reason==='pending')events.splice(0,events.length,{at:from+50,kind:'issued'});
  if(reason==='noLogs')events.length=0;
  const state=['pending','noLogs'].includes(reason)?'unknown':['healthy','noMode'].includes(reason)?'ok':'warn';
  const certificateMonitor=reason==='legacy'?undefined:{
    ...(reason==='noMode'?{}:{mode,pausedUntil}),scopeKey,state,reason:reason==='noMode'?'healthy':reason,logsAvailable:reason!=='noLogs',trusted:true,
    leaf:{from,until:from+12*hour},expectedRenewAt:from+8*hour,
    intermediate:{from:from-8*hour,until:from+160*hour},
    root:{from:from-8*hour,until:from+87600*hour},
    events,raw:marker,...(reason==='noMode'?{controlIssue:'unsupported'}:{})
  };
  writeFileSync(localStatusFile,JSON.stringify({version:releaseVersion,checkedAt,checks,certificateMonitor,...producer}),{mode:0o600});
}
let browser;
try{
  report();
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  const operator=pool.access.issue({id:'support',role:'operator'},master).token;
  async function read(path,token,status){
    const r=await fetch(base+'/api/'+path,{headers:{authorization:'Bearer '+token}});
    assert.equal(r.status,status);
    const body=await r.text();
    assert.ok(!body.includes(marker)&&!body.includes(scopeKey),'Private diagnostic fields returned by '+path);
    if(status===200)return JSON.parse(body);
  }
  const state=await read('state',admin,200);
  assert.equal(state.certificateMonitor?.reason,'healthy');
  assert.equal(state.certificateControlAvailable,true);
  assert.equal(state.certificateMonitor.events.length,3);
  await read('local-diagnostics',admin,200);
  assert.ok(!Object.hasOwn(await read('state',operator,200),'certificateMonitor'));
  await read('local-diagnostics',operator,403);

  browser=await launchPhone(tmp);
  const p=await browser.newPage({viewport:{width:390,height:844},hasTouch:true,isMobile:true,
    timezoneId:'Asia/Shanghai',serviceWorkers:'block'});
  p.setDefaultTimeout(7000);
  const errors=[],actions=[],actionUrl=base+'/api/certificate-actions';
  let confirming=false;
  p.on('pageerror',e=>errors.push(e.message));
  await p.route('**/*',route=>{
    const r=route.request();
    if(r.url()===actionUrl&&r.method()==='POST'&&confirming){
      actions.push(r.postDataJSON());
      confirming=false;
      return route.continue();
    }
    if(!r.url().startsWith(base+'/')||r.method()!=='GET'){
      errors.push('Unexpected external request or write');
      return route.abort();
    }
    return route.continue();
  });
  const wait=s=>p.waitForSelector(s,{state:'visible'});
  async function login(token){
    await p.fill('#login [name=token]',token);
    await p.tap('#login [type=submit]');
    await wait('#shell');
  }
  const verdict=label=>p.waitForFunction(label=>document.querySelector('#cmStatus')?.textContent.includes(label),label);
  const refresh=()=>p.evaluate(()=>refresh(false));
  async function fit(width,height=844){
    await p.setViewportSize({width,height});
    await p.evaluate(()=>document.fonts.ready);
    const overflow=await p.evaluate(()=>[document.documentElement,...document.querySelectorAll(
      '#nfHealth,#nfHealth .nfButtons,#nfCertificates,#cmPage,#cmPage *,#cmConfirm,#cmConfirm *')].filter(el=>
        el.clientWidth&&el.scrollWidth>el.clientWidth+2).map(el=>[el.id||el.className||el.tagName,el.scrollWidth,el.clientWidth]));
    assert.deepEqual(overflow,[],width+'px');
  }
  const nav='nav a[href="#certificates"]',alert='#content a[href="#certificates"]';
  const toggle='#cmSwitch[role="switch"]';
  async function locked(){
    assert.equal(await p.locator('#cmSwitch:visible:enabled,#cmRenew:visible:enabled').count(),0);
  }
  // Act as the host agent only against this in-memory controller. Reflect the
  // measured mode in the next diagnostic snapshot before acknowledging.
  async function host(step,body){
    const response=await fetch(actionUrl+'/'+step,{method:'POST',
      headers:{authorization:'Bearer '+admin,'content-type':'application/json'},body:JSON.stringify(body)});
    assert.equal(response.status,200,step);
    return response.json();
  }
  async function perform(action,result='ok'){
    const initialMode=String(!pausedUntil);
    assert.equal(await p.getAttribute(toggle,'aria-checked'),initialMode);
    await p.tap(action==='renew'?'#cmRenew':toggle);
    await wait('#cmConfirm');
    assert.match(await p.innerText('#cmConfirm'),{pause:/暂停.*1 小时/s,enable:/开启|恢复/,renew:/恢复自动续签/}[action]);
    await fit(320);
    confirming=true;
    const [response]=await Promise.all([p.waitForResponse(actionUrl),p.tap('#cmApply')]);
    assert.equal(response.status(),202,action);
    assert.deepEqual(actions.at(-1),{action,checkedAt:now});
    await wait('#cmOutcome[data-state="queued"]');
    await locked();
    assert.equal(await p.getAttribute(toggle,'aria-checked'),initialMode);
    if(result==='expired'){
      now+=121000;
      report();
      await refresh();
      await wait('#cmOutcome[data-state="expired"]');
      assert.match(await p.innerText('#cmOutcome'),/超时/);
      assert.deepEqual(await host('claim',{}),{task:null});
      return;
    }
    const {task}=await host('claim',{});
    assert.equal(task.action,action);
    assert.equal(task.pausedUntil,action==='pause'?now+hour:null);
    await refresh();
    await wait('#cmOutcome[data-state="running"]');
    await locked();
    now+=60000;
    if(result==='ok'){
      pausedUntil=task.pausedUntil;
      if(action==='renew')issued=now-1000;
    }
    report();
    assert.ok((await host('finish',{id:task.id,result})).ok);
    await refresh();
    await wait('#cmOutcome[data-state="'+(result==='ok'?'succeeded':'failed')+'"]');
    assert.equal(await p.getAttribute(toggle,'aria-checked'),String(!pausedUntil));
    await verdict(pausedUntil?'自动续签已暂停':'自动续签正常');
  }
  await p.goto(base+'/#nodes');
  await login(admin);
  await wait('#nfCertificates');
  await fit(320);
  await p.tap('#nfCertificates');
  await wait('#cmPage');
  await verdict('自动续签正常');
  assert.equal(new URL(p.url()).hash,'#certificates');
  const events=await p.innerText('#cmHistory');
  assert.match(events,/续签/);
  assert.match(events,/失败/);
  assert.match(events,/签发/);
  assert.equal(await p.locator('#cmHistory li').count(),3);
  assert.equal(await p.locator('.cmChain li').count(),3);
  assert.match(await p.innerText('.cmMetrics'),/03:18:02.*11:18:02.*15:18:02/s);
  assert.ok(!(await p.content()).includes(marker));
  for(const width of [320,390,1360])await fit(width);
  if(process.argv.includes('--screenshots')){
    const dir=join(root,'certificate-monitor-ui');
    mkdirSync(dir,{recursive:true,mode:0o700});
    for(const width of [390,1360]){
      await fit(width);
      await p.evaluate(()=>window.scrollTo(0,0));
      const height=await p.evaluate(()=>document.documentElement.scrollHeight);
      await fit(width,height);
      await p.screenshot({path:join(dir,width+'.png'),animations:'disabled'});
    }
  }
  await wait(nav);
  await p.tap('#cmHelpToggle');
  report('pending');
  await refresh();
  await verdict('等待续签记录');
  assert.equal(await p.locator('#cmHelp').evaluate(el=>el.open),true);
  assert.equal(await p.locator('#cmHistory li').count(),1);
  report('noLogs');
  await refresh();
  await verdict('无法读取续签记录');
  assert.equal(await p.locator('#cmHistory li').count(),0);
  const priorCollector=releaseVersion==='1.0.0-rc.98'?'1.0.0-rc.97':'1.0.0-rc.98';
  report('healthy',now,{version:priorCollector,format:reportFormat});
  await refresh();
  await verdict('自动续签正常');
  const compatible=await p.innerText('#cmPage');
  assert.ok(compatible.includes('采集端 '+priorCollector+' '));
  assert.match(compatible,/报告格式兼容/);
  assert.equal(await p.locator('#cmHistory li').count(),3);
  for(const [producer,title] of [
    [{format:'unsupported'},'报告格式不兼容'],
    [{format:reportFormat,certificateMonitor:null},'证书信息不完整'],
    [{checkedAt:now+60000},'体检时间异常']
  ]){
    report('healthy',now,producer);
    await refresh();
    await verdict(title);
    await locked();
  }
  report();
  await refresh();
  await verdict('自动续签正常');
  await p.tap(await navTarget(p,'nav a[href="#overview"]'));
  await wait('nav a[href="#overview"][aria-current]');
  assert.equal(await p.locator(alert).count(),0);
  report('expiring');
  await refresh();
  await p.tap(alert);
  await verdict('即将到期');
  assert.ok(await p.isDisabled(toggle));
  assert.ok(await p.isEnabled('#cmRenew'));
  await fit(320);
  report('renewFailed');
  await refresh();
  await verdict('续签失败');
  report('healthy',now-180000);
  await refresh();
  await verdict('报告已过期');
  await locked();
  report();
  await refresh();
  await verdict('自动续签正常');
  await controllerOffline(p,true);
  await verdict('同步中断');
  await locked();
  await controllerOffline(p,false);
  await verdict('自动续签正常');
  report('legacy');
  await refresh();
  await verdict('暂无报告');
  await locked();
  assert.equal(await p.locator('#cmHistory li').count(),0);
  report();
  await refresh();
  await verdict('自动续签正常');
  report('noMode');
  await refresh();
  await verdict('续签模式待核对');
  assert.match(await p.innerText('.cmHeading'),/最近一次续签成功.*Caddyfile/);
  await locked();
  report();
  await refresh();
  await verdict('自动续签正常');
  console.log('PASS live report, short-lived renewal history, expiry notice, stale and legacy snapshots, reconnect, responsive layouts');

  await wait('#cmControl');
  await p.tap(toggle);
  await wait('#cmConfirm');
  await p.tap('#cmCancel');
  await p.waitForSelector('#cmConfirm',{state:'hidden'});
  // The confirmation was opened for an older report. Never accept an
  // in-flight action against silently changed evidence.
  await p.tap('#cmRenew');
  await wait('#cmConfirm');
  now+=60000;
  report();
  await refresh();
  await p.tap('#cmApply');
  assert.match(await p.innerText('#cmError'),/重新确认/);
  assert.ok(await p.isDisabled('#cmApply'));
  await p.tap('#cmCancel');
  assert.equal((await read('state',admin,200)).certificateAction,null);
  await perform('pause');
  await perform('enable','unavailable');
  assert.match(await p.innerText('#cmOutcome'),/失败/);
  await perform('enable');
  await perform('pause');
  await perform('renew');
  assert.ok(await p.isDisabled('#cmRenew'));
  await perform('pause','expired');
  assert.deepEqual(actions.map(a=>a.action),['pause','enable','enable','pause','renew','pause']);
  const nonAdmin=await read('state',operator,200);
  assert.ok(!Object.hasOwn(nonAdmin,'certificateAction')&&!Object.hasOwn(nonAdmin,'certificateControlAvailable'));
  console.log('PASS cancellation, changed evidence, pause, failed retry, resume, immediate renewal, rate limit and queue expiry');

  await p.tap(await navTarget(p,'nav a[href="#nodes"]'));
  await wait('#nfCertificates');
  await p.tap('#more');
  await p.tap('#moreLinks a[href="#certificates"]');
  await verdict('自动续签正常');
  await fit(1360);
  await p.tap('#logout');
  await login(operator);
  await p.evaluate(()=>new Promise(resolve=>{
    window.addEventListener('hashchange',()=>resolve(),{once:true});
    location.hash='certificates';
  }));
  await wait('nav a[href="#overview"][aria-current]');
  assert.ok(await p.isHidden(nav));
  assert.equal(await p.locator('#cmPage,'+alert).count(),0);
  await p.tap(await navTarget(p,'nav a[href="#nodes"]'));
  await wait('#nfList');
  assert.equal(await p.locator('#nfCertificates').count(),0);
  assert.deepEqual(errors,[]);
  console.log('PASS administrator-only state, diagnostics, navigation and deep link, raw log redaction');
}finally{
  await browser?.close();
  server.closeAllConnections();
  await new Promise(resolve=>server.close(resolve));
  rmSync(tmp,{recursive:true,force:true});
}
