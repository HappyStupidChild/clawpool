// UI checks only use the in-memory pool and loopback. Paths copied from the
// guide are checked against constants before the harness uses them locally.
import {launchPhone,controllerOffline} from './phone-browser.mjs';
import {createPoolServer} from '../lib/http.mjs';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import assert from 'node:assert/strict';

const root=join(import.meta.dirname,'../.local/tmp');
mkdirSync(root,{recursive:true,mode:0o700});
const tmp=mkdtempSync(join(root,'app-binding-'));
process.env.TMPDIR=tmp;
const key=()=>randomBytes(32).toString('base64url');
const admin=key(),worker=key(),node='mini-01',appUrl='https://apps.example.invalid';
let browser,now=Date.parse('2027-04-21T02:30:00Z');
const {server,pool,apps,fleet}=createPoolServer({admin,workers:{[node]:worker},appUrl,
  file:':memory:',clock:()=>now,recoveryEnv:{},accountingEnv:{}});
function beat(){
  fleet.heartbeat({id:node,instance:'test',mock:false,agents:['writer'],tags:[],slots:4,running:[],cpu:16,memory:30,
    machine:{fingerprint:'3'.repeat(64),ready:true,managed:true,gateway:true,checkedAt:now,agents:[{id:'writer'}],skills:[]}});
}
function issue(id,name,days,agent='writer'){
  return apps.issue({id,name,days,dailyLimit:3,maxActive:1,capabilities:[
    {id:'weekly',description:'整理每周业务简报',agent,nodes:[node],approval:true}
  ]}).token;
}
const collect=()=>pool.sql('SELECT count(*) n FROM jobs').get().n;
const mobile={width:402,height:874},desktop={width:1400,height:978};

try{
  beat();
  const long='a'.repeat(64);
  const expired=issue('seasonal','季报工具',1);
  now+=86400000;beat();
  const retired=issue('archive','归档平台',6);
  apps.revoke('archive');
  issue(long,'研发助理',28);
  const weekly=issue('reports','业务周报',7);
  issue('briefs','市场快讯',14,'designer');
  const other=issue('support','客服助手',1);
  let retail=issue('retail','华东零售周报',30);
  apps.submit(apps.authenticate('Bearer '+weekly),{requestId:'Order-8412',capability:'weekly',prompt:'test'});
  const privateData=[admin,worker,retail,other,weekly,expired,retired];
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  const lookup=async(path,token,status=200)=>{
    const res=await fetch(base+path,{redirect:'error',headers:{Authorization:'Bearer '+token}});
    assert.equal(res.status,status);
    const data=await res.json();
    assert.ok(!privateData.some(s=>JSON.stringify(data).includes(s)));
    return data;
  };
  const bound='/api/v1/apps/retail',catalog=bound+'/capabilities';
  await lookup('/api/v1/capabilities',retail);
  await lookup('/api/v1/apps/support/capabilities',other);
  browser=await launchPhone(tmp);
  const p=await browser.newPage({viewport:mobile,isMobile:true,hasTouch:true,timezoneId:'Asia/Shanghai'});
  p.setDefaultTimeout(8000);
  const issues=[];
  p.on('pageerror',e=>issues.push(e.message));
  await p.route('**/*',route=>{
    const req=route.request();
    if(!req.url().startsWith(base+'/')||req.method()!=='GET'){
      issues.push('Unexpected request');return route.abort();
    }
    return route.continue();
  });
  const click=sel=>p.locator(sel).first().tap();
  const visible=sel=>p.locator(sel).first().waitFor({state:'visible'});
  const hidden=sel=>p.locator(sel).first().waitFor({state:'hidden'});
  const text=sel=>p.locator(sel).first().innerText();
  const settle=()=>p.waitForFunction(()=>!syncing&&!submitting);
  const sync=async()=>{await p.evaluate(()=>refresh(false));await settle();};
  const nav=async path=>{
    await p.evaluate(hash=>new Promise(resolve=>{
      window.addEventListener('hashchange',()=>resolve(),{once:true});
      location.hash=hash;
    }),path);
    await settle();
  };
  const counts=async expected=>{
    await visible('.abChecks');
    const shown=await p.locator('[data-app-check]').evaluateAll(nodes=>Object.fromEntries(nodes.map(n=>[n.dataset.appCheck,Number(n.querySelector('strong').textContent)])));
    assert.deepEqual(shown,expected);
  };
  const filter=key=>'[data-app-check="'+key+'"]';
  const fit=async()=>{
    const problem=await p.evaluate(()=>[document.documentElement,...document.querySelectorAll(
      '.exBoard,.exBoard a,.exOverview,.exEntry,.abChecks,.abChecks button,.abBinding,.appSplit,.appList,.appProfile,#editor[open],.abScope,#guideBinding,#guideQuota,.guideCode')]
      .filter(el=>el.clientWidth&&(el.scrollWidth>el.clientWidth+2||
        el.matches('.exEntry a,.exBoard a,.abChecks button')&&el.getBoundingClientRect().height<44))
      .map(el=>[el.id||el.className,el.scrollWidth,el.clientWidth]));
    assert.deepEqual(problem,[]);
    const html=await p.content();
    assert.ok(!privateData.some(s=>html.includes(s)));
  };
  const shot=async file=>{
    if(process.argv.includes('--screenshots')&&!process.argv.includes('--webkit')){
      await p.evaluate(()=>document.activeElement.blur());
      await p.screenshot({animations:'disabled',path:join(import.meta.dirname,'../docs/images/'+file+'.png')});
    }
  };
  await p.goto(base+'/#apps/retail');
  await p.fill('#login [name=token]',admin);
  await click('#login [type=submit]');await visible('.abBinding');await settle();
  const initial={unread:4,expiring:2,limited:1,waiting:1};
  await counts(initial);
  assert.equal(await p.locator('.appList a').count(),7);
  assert.match(await text('.abBinding'),/未读绑定清单/);
  for(const width of [320,375,390,402,667,768,800,820,821,980,1100,1101,1440]){
    await p.setViewportSize({width,height:width<600?790:900});await fit();
  }
  await p.setViewportSize(mobile);
  await click(filter('expiring'));await visible('.abMissing');
  assert.deepEqual(await p.locator('.appList a').evaluateAll(nodes=>nodes.map(n=>n.hash)),['#apps/support?state=expiring','#apps/reports?state=expiring']);
  assert.equal(await p.locator('.appProfile').count(),0);
  await click(filter('expiring'));await visible('.appProfile');
  await click(filter('waiting'));await visible('.abMissing');assert.equal(await p.locator('.appList a').count(),1);
  await click(filter('limited'));await visible('.abMissing');
  assert.equal(await p.getAttribute('.appList a','href'),'#apps/reports?state=limited');
  await p.fill('#search','周报');await counts({unread:2,expiring:1,limited:1,waiting:0});
  await click('.appList a');await visible('.appIdentity');
  assert.equal(await text('.appIdentity h2'),'业务周报');
  assert.equal(await p.inputValue('#status'),'limited');
  assert.equal(await p.inputValue('#search'),'周报');
  assert.equal(await p.locator('.appList a').count(),1);
  assert.doesNotMatch(await p.evaluate(()=>decodeURIComponent(location.hash)+JSON.stringify(history.state)),/周报/);
  await p.goBack();await visible('.abMissing');
  assert.equal(await p.inputValue('#search'),'周报');
  await p.fill('#search','');await click(filter('limited'));await visible('.abBinding');
  await nav('apps/RETAIL');await visible('.abMissing');
  assert.equal(await p.locator('.appIdentity,[data-action=appRotate]').count(),0);
  await nav('apps/retail/extra');await visible('.abMissing');
  await nav('apps/retail');await visible('.abBinding');
  assert.equal(await text('.appIdentity h2'),'华东零售周报');
  await click('.exEntry a');await visible('.exOverview');
  const deadlineRows=()=>p.locator('.appList a').evaluateAll(nodes=>nodes.map(n=>n.hash));
  assert.deepEqual(await deadlineRows(),['seasonal','support','reports'].map(id=>'#apps/'+id+'?state=expiry'));
  assert.deepEqual(await p.locator('[data-band] strong').allTextContents(),['1','1','1']);
  assert.equal(await p.locator('[data-action=appRotate]').count(),0);
  for(const width of [320,360,390,430,667,768,800,801,820,980,1100,1280,1440]){
    await p.setViewportSize({width,height:width<600?790:900});await fit();
  }
  await p.setViewportSize(mobile);
  await p.evaluate(()=>window.scrollTo(0,0));await shot('app-expiry-mobile');
  await click('[data-band=urgent]');await visible('[data-band=urgent][aria-current]');
  assert.deepEqual(await deadlineRows(),['#apps/support?state=urgent']);
  await click('.appList a');await visible('.exBack');await fit();
  assert.equal(await text('.appIdentity h2'),'客服助手');
  await click('.exBack');await visible('.exOverview');
  await click('[data-band=lapsed]');await visible('[data-band=lapsed][aria-current]');
  assert.deepEqual(await deadlineRows(),['#apps/seasonal?state=lapsed']);
  await click('.appList a');await visible('.exBack');
  assert.equal(await p.getAttribute('[data-action=appRotate]','data-id'),'seasonal');
  await nav('apps/seasonal?state=urgent');await visible('.abMissing');
  await nav('apps/reports?state=expiry&state=urgent');await visible('.abMissing');
  await nav('apps/retail');await visible('.abBinding');
  console.log('PASS expiry windows at exact boundaries, no revoked or unrelated app, 13 widths, scoped detail and Back');
  console.log('PASS exact scope, no invalid-link substitution, 7 apps, 4 overlapping health filters, 13 widths');
  const guide='[data-action=appConnect][data-id=retail]';
  await click(guide);await visible('#guideBinding');
  assert.equal(await text('#guideAppId'),'retail');
  assert.match(await text('#guideBinding'),/未读绑定清单/);
  const requestId=await text('#guideRequest');
  const mode=value=>p.selectOption('#platformMode',value);
  const paths={mcpUrl:'mcp',schemaUrl:'openapi.json',catalogUrl:'capabilities',submitUrl:'jobs',
    receiptUrl:'receipts',pollUrl:'jobs/{id}',cancelUrl:'jobs/{id}/cancel'};
  for(const [field,path] of Object.entries(paths))assert.equal(await p.textContent('#'+field),appUrl+bound+'/'+path);
  for(const value of ['mcp','http','cli','stdio']){
    await mode(value);await p.setViewportSize({width:320,height:655});await fit();
    assert.equal(await text('#guideRequest'),requestId);
  }
  assert.equal(await text('#mcpExpected'),'retail');
  await mode('cli');
  for(const id of ['checkCli','capacityCli','submitCli','receiptCli','waitCli','resultCli'])
    assert.match(await text('#'+id),/ --app-id retail(?: |$)/);
  await lookup(catalog,other,403);await sync();
  assert.match(await text('#guideBinding'),/未读绑定清单/);
  now+=1000;
  const actual=await lookup(catalog,retail);
  assert.equal(actual.appId,'retail');assert.equal(actual.limits.today,0);
  await sync();await visible('#guideBinding .abRead');assert.equal(await text('#guideRequest'),requestId);
  await p.setViewportSize(mobile);await mode('http');
  await p.evaluate(()=>{document.querySelector('#editor').scrollTop=0;});
  await shot('app-binding-mobile');
  await p.keyboard.press('Escape');await hidden('#editor');await counts({...initial,unread:3});
  await p.setViewportSize(desktop);
  await p.evaluate(()=>{const top=document.querySelector('.abChecks').getBoundingClientRect().top;window.scrollBy(0,top-12);});
  await fit();await shot('app-checks');
  await p.setViewportSize(mobile);
  await p.evaluate(()=>{const top=document.querySelector('.abChecks').getBoundingClientRect().top;window.scrollBy(0,top-12);});
  await shot('app-checks-mobile');
  await click(guide);await visible('#guideBinding .abRead');
  retail=apps.rotate('retail',{days:30}).token;privateData.push(retail);
  await sync();await visible('#guideHold');await hidden('#guideBinding');
  await p.keyboard.press('Escape');await hidden('#editor');await counts(initial);
  await controllerOffline(p,true);await hidden('.abChecks');await hidden('.abBinding');
  await controllerOffline(p,false);await visible('.abChecks');await settle();
  assert.match(await text('.abBinding'),/未读绑定清单/);
  now+=2*86400000;beat();await sync();
  // The outstanding request is now past its one-hour approval window.
  await counts({...initial,expiring:1,limited:0});
  await nav('apps/?state=expiry');await visible('.exOverview');
  assert.deepEqual(await deadlineRows(),['#apps/reports?state=expiry']);
  await click('.appList a');await visible('.exBack');
  privateData.push(apps.rotate('reports',{days:30}).token);await sync();await visible('.empty');
  assert.equal(await p.locator('[data-action=appRotate]').count(),0);
  assert.equal(collect(),1);assert.deepEqual(issues,[]);
  console.log('PASS four bound guides, wrong app stays unread, catalog evidence arrives live, rotation, outage and expiry, no browser writes');
  await p.close();
}finally{
  await browser?.close();
  server.closeAllConnections();if(server.listening)await new Promise(resolve=>server.close(resolve));
  rmSync(tmp,{recursive:true,force:true});
}
