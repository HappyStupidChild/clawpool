// Disposable loopback controller. No live device, system startup item or
// Docker access. The only enrollment is a fixture code reserved before login.
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';
import {components} from '../lib/local-status.mjs';
import {releaseVersion} from '../lib/protocol.mjs';
import {launchPhone,controllerOffline} from './phone-browser.mjs';

const tmpRoot=join(import.meta.dirname,'../.local/tmp');
mkdirSync(tmpRoot,{recursive:true,mode:0o700});
const tmp=mkdtempSync(join(tmpRoot,'auto-detect-'));
process.env.TMPDIR=tmp;
const key=()=>randomBytes(32).toString('base64url');
const localStatusFile=join(tmp,'report.json');
let now=Date.UTC(2027,3,10,12);
const admin=key(),workerUrl='https://192.168.7.46:9443',id='mini-00';
const {server,pool,fleet}=createPoolServer({file:':memory:',admin,workers:{[id]:key(),'mini-01':key()},
  localStatusFile,workerUrl,clock:()=>now,recoveryEnv:{},accountingEnv:{}});
let browser,gate;
function report(checkedAt,state='ok'){
  const samples={
    startup:'已配置用户登录后启动',docker:'引擎已就绪，10 个容器运行中',pool:'健康检查通过，控制接口可用',
    edge:'HTTPS 握手及管理端隔离检查通过',worker:'已启用登录启动，执行机运行中',openclaw:'网关运行中，登录启动项有效',
    remote:'注册和中继端口可用，客户端运行中，待实连',monitor:'监控容器运行中，Grafana 数据库正常',
    gateway:'模型网关与数据库连接正常',queues:'队列端口可用，两个连接器均在运行',paperclip:'管理服务和登录启动项正常'
  };
  const checks=components.map(id=>({id,state:id==='gateway'?state:'ok',
    detail:id==='gateway'&&state!=='ok'?'模型网关尚未配置模型':samples[id]}));
  writeFileSync(localStatusFile,JSON.stringify({version:releaseVersion,checkedAt,checks}),{mode:0o600});
}
try{
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  const operator=pool.access.issue({id:'shift',role:'operator'},master).token;
  const seed=await fetch(base+'/api/invitations',{method:'POST',headers:{authorization:'Bearer '+admin,'content-type':'application/json'},
    body:JSON.stringify({ids:['MINI-02']})});
  assert.ok(seed.ok);await seed.body.cancel();
  const heartbeat=startup=>fleet.heartbeat({id,instance:'fixture',mock:false,slots:2,running:[],cpu:20,memory:35,
    tags:[],agents:['main'],workerVersion:releaseVersion,
    delivery:{pending:0,expired:0,fault:false,blocked:false,oldestAt:null},
    machine:{hostname:'Demo Mac',fingerprint:'1'.repeat(64),chip:'Apple M4',version:'2026.12.16',
      checkedAt:now,ready:true,gateway:true,managed:true,skills:[],agents:[{id:'main',skills:[]},{id:'support',skills:[]}],startup}});
  heartbeat({worker:'ready',gateway:'disabled',remote:'running'});
  browser=await launchPhone(tmp);
  const p=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true,serviceWorkers:'block'});
  p.setDefaultTimeout(8000);
  const errors=[];
  let reports=0;
  p.on('pageerror',e=>errors.push(e.message));
  await p.route('**/*',async route=>{
    const r=route.request();
    if(!r.url().startsWith(base+'/')||r.method()!=='GET'){
      errors.push('Unexpected request');return route.abort();
    }
    if(r.url()===base+'/api/local-diagnostics'){
      reports++;
      if(gate){
        const response=await route.fetch();
        gate.waiting.resolve();
        await gate.release.promise;
        return route.fulfill({response});
      }
    }
    return route.continue();
  });
  const wait=s=>p.waitForSelector(s,{state:'visible'});
  const login=async token=>{
    await p.fill('#login [name=token]',token);await p.click('#login [type=submit]');
    await wait('#shell');
  };
  const text=s=>p.locator(s).innerText();
  const expectVerdict=label=>p.waitForFunction(label=>document.querySelector('#nfVerdict')?.textContent===label,label);
  const fit=async()=>assert.deepEqual(await p.evaluate(()=>[document.documentElement,...document.querySelectorAll(
    '#nfHealth,#nfHealth div,#nfHealth button,#nodeStartup,#obSource,#obSuggestion,#enroll')].filter(el=>
      el.clientWidth&&el.scrollWidth>el.clientWidth+2).map(el=>el.id||el.className)),[]);
  await p.goto(base+'/#nodes');await login(admin);
  await expectVerdict('暂无报告');
  await p.tap('#nfToggle');
  report(now,'warn');
  await p.click('#nfRead');await expectVerdict('1 项待处理');
  assert.equal(await p.locator('.nfCheck').count(),components.length);
  assert.match(await text('.nfCheck:first-child'),/尚未配置模型/);
  assert.match(await text('[data-detected]'),/发现 2 个智能体 · 可接单 1/);
  for(const width of [320,390,1360]){await p.setViewportSize({width,height:860});await fit();}
  if(process.argv.includes('--screenshots')){
    const dir=join(tmpRoot,'ui57');
    mkdirSync(dir,{recursive:true,mode:0o700});
    for(const [width,height,name] of [[1480,1100,'doctor.png'],[390,844,'doctor-mobile.png']]){
      await p.setViewportSize({width,height});
      await p.evaluate(async()=>{await document.fonts.ready;document.activeElement?.blur();window.scrollTo(0,0);});
      await p.mouse.move(1,1);
      await p.screenshot({path:join(dir,name)});
    }
  }
  await p.focus('#search');await p.evaluate(()=>refresh(false));
  assert.equal(await p.evaluate(()=>document.activeElement.id),'search');
  assert.equal(await p.getAttribute('#nfToggle','aria-expanded'),'true');
  report(now-180000);await p.click('#nfRead');await expectVerdict('报告已过期');
  assert.equal(await p.locator('.nfCheck').count(),0);
  report(now);await p.click('#nfRead');await expectVerdict(components.length+' 项正常');
  await controllerOffline(p,true);await expectVerdict('同步中断');
  assert.ok(!await p.isVisible('[data-detected]'));
  await controllerOffline(p,false);await expectVerdict(components.length+' 项正常');
  assert.ok(await p.isVisible('[data-detected]'));
  console.log('PASS missing, partial health, stale, offline and recovered reports, focus and mobile widths');

  await p.setViewportSize({width:320,height:780});
  await p.click('#addDevice');await wait('#obSuggestion');
  assert.equal(await p.inputValue('#obIds'),'mini-03');
  assert.equal(await p.inputValue('#enroll [name=endpoint]'),workerUrl);
  assert.match(await text('#obSource'),/内部 CA/);await fit();
  await p.fill('#obIds','my-mac');await p.fill('#enroll [name=endpoint]','https://workers.example.org');
  await p.evaluate(()=>refresh(false));
  assert.equal(await p.inputValue('#obIds'),'my-mac');
  assert.equal(await p.inputValue('#enroll [name=endpoint]'),'https://workers.example.org');
  assert.ok(!await p.isVisible('#obSuggestion')&&!await p.isVisible('#obSource'));
  await p.click('#enroll [data-action=close]');
  await p.click('[data-action=node][data-id="mini-00"]');await wait('#nodeStartup');await fit();
  assert.match(await text('#nodeStartup'),/已配置，运行中/);
  assert.match(await text('#nodeStartup'),/已停用/);
  await controllerOffline(p,true);
  assert.doesNotMatch(await text('#nodeStartup'),/运行中/);
  await controllerOffline(p,false);
  await p.waitForFunction(()=>document.querySelector('#nodeStartup')?.textContent.includes('已配置，运行中'));
  now+=30000;await p.evaluate(()=>refresh(false));
  assert.doesNotMatch(await text('#nodeStartup'),/运行中/);
  heartbeat();await p.evaluate(()=>refresh(false));
  assert.match(await text('#nodeStartup'),/未上报/);
  console.log('PASS reserved and enrolled IDs, address inference, manual edits and live/old/legacy startup data');

  await p.setViewportSize({width:1280,height:900});
  gate={waiting:Promise.withResolvers(),release:Promise.withResolvers()};
  await p.click('a.back[href="#nodes"]');await gate.waiting.promise;
  const count=reports;
  await p.click('#logout');await login(operator);
  await p.evaluate(()=>{location.hash='nodes';});await wait('#nfList');
  gate.release.resolve();
  await p.evaluate(()=>refresh(false));
  assert.equal(await p.locator('#nfHealth').count(),0);assert.equal(reports,count);
  assert.deepEqual(errors,[]);
  console.log('PASS role switch rejects stale administrator replies and no background writes');
}finally{
  gate?.release.resolve();
  await browser?.close();server.closeAllConnections();
  await new Promise(resolve=>server.close(resolve));rmSync(tmp,{recursive:true,force:true});
}
