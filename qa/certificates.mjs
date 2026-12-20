// Only synthetic service origins and an in-memory controller on loopback.
// No trust store, camera, clipboard or external HTTPS connection is involved.
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';
import {launchPhone} from './phone-browser.mjs';

const root=join(import.meta.dirname,'../.local/tmp');
mkdirSync(root,{recursive:true,mode:0o700});
const tmp=mkdtempSync(join(root,'certificates-'));
process.env.TMPDIR=tmp;
const key=()=>randomBytes(32).toString('base64url');
const admin=key(),day=86400000,host='https://192.0.2.50';
const validTo=Date.parse('2027-05-16T02:30:00Z'),validFrom=validTo-90*day;
let now=validTo-13*day,browser,offline=false,scenario='';
const mobileUrl=host+':9445';
const tlsCertificates=['MOBILE','WORKER'].map(kind=>({
  kind,scope:'direct',nameMatches:true,validFrom,validTo,sharedWith:[kind==='MOBILE'?'WORKER':'MOBILE']
}));
tlsCertificates.push({kind:'APP',scope:'separate',nameMatches:null,validFrom,
  validTo:validTo+40*day,sharedWith:[]});
const {server,pool}=createPoolServer({admin,file:':memory:',workers:{},accountingEnv:{},recoveryEnv:{},
  tlsCertificates,clock:()=>now,workerUrl:host+':9443',mobileUrl,appUrl:'https://apps.example.org'});
const other=pool.access.issue({id:'support',role:'operator'},master).token;
const shots=process.argv.includes('--screenshots'),issues=[];
const picture=name=>join(import.meta.dirname,'../docs/images/certificates'+name+'.png');
try{
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  browser=await launchPhone(tmp);
  const p=await browser.newPage({hasTouch:true,isMobile:true,viewport:{width:390,height:844},deviceScaleFactor:1,
    timezoneId:'Asia/Shanghai'});
  p.setDefaultTimeout(6000);
  p.on('pageerror',e=>issues.push(e.name));
  await p.route('**/*',async route=>{
    const r=route.request(),url=new URL(r.url());
    if(url.origin!==base||r.method()!=='GET'){issues.push(r.method()+' '+url.origin);return route.abort();}
    if(url.pathname==='/api/state'){
      if(offline)return route.abort();
      if(scenario){
        const response=await route.fetch(),json=await response.json();
        if(scenario==='mismatch')json.tlsCertificates.find(c=>c.kind==='MOBILE').nameMatches=false;
        if(scenario==='local')json.mobileUrl='https://127.0.0.1:9445';
        if(scenario==='proxy')json.tlsCertificates=[];
        if(scenario==='disabled'){json.tlsCertificates=[];delete json.mobileUrl;}
        return route.fulfill({response,json});
      }
    }
    return route.continue();
  });
  const refresh=async()=>{await p.evaluate(()=>refresh(false));};
  const fit=async(width,height)=>{
    await p.setViewportSize({width,height});
    const problems=await p.evaluate(()=>{
      const list=[document.documentElement,...document.querySelectorAll('#editor,#endpointList,#endpointList *')];
      return list.filter(el=>el.clientWidth&&(el.scrollWidth>el.clientWidth+2||
        (el.matches('summary,button')&&el.getBoundingClientRect().height<43.9)))
        .map(el=>[el.id||el.tagName,el.scrollWidth,el.clientWidth,el.getBoundingClientRect().height]);
    });
    assert.deepEqual(problems,[],width+'px');
  };
  const login=async token=>{
    await p.fill('#login [name=token]',token);
    await p.press('#login [name=token]','Enter');
    await p.waitForSelector('#shell');
  };
  const open='.duty [data-action=endpoints]',mobile='[data-ep=MOBILE]';
  const scan='#epScan summary',canvas='#epCode canvas';
  await p.goto(base);
  await login(admin);
  assert.match(await p.innerText('.duty'),/2 个 HTTPS 入口需要关注/);
  await p.tap(open);
  await p.waitForSelector('#endpointList');
  assert.match(await p.innerText(mobile),/30 天内到期.*2027/s);
  assert.match(await p.innerText(mobile),/与执行机共用证书/);
  assert.match(await p.innerText('[data-ep=APP]'),/另行检查外部证书/);
  assert.equal(await p.innerText('#epMobile'),mobileUrl);
  await fit(390,844);
  if(shots){
    await p.waitForTimeout(340);
    await p.screenshot({path:picture('-mobile'),animations:'disabled'});
  }
  await p.tap(scan);await p.waitForSelector(canvas);
  // Sample every module, including the white border. The encoder has separate
  // reference-matrix tests. This also catches accidental token or hash inclusion.
  assert.equal(await p.evaluate(url=>{
    const matrix=mobileQrModules(url),el=document.querySelector('#epCode canvas');
    const scale=el.width/(matrix.length+8),ctx=el.getContext('2d');
    if(!Number.isInteger(scale)||el.height!==el.width)return false;
    for(let y=0;y<matrix.length+8;y++)for(let x=0;x<matrix.length+8;x++){
      const [r,,,a]=ctx.getImageData((x+0.5)*scale,(y+0.5)*scale,1,1).data;
      if((r<100)!==!!matrix[y-4]?.[x-4]||a!==255)return false;
    }
    return true;
  },mobileUrl),true);
  if(process.env.CLAWPOOL_QR_DECODER){
    const {default:decode}=await import(process.env.CLAWPOOL_QR_DECODER);
    const {rgba,size}=await p.evaluate(()=>{
      const el=document.querySelector('#epCode canvas'),size=el.width;
      return {rgba:Array.from(el.getContext('2d').getImageData(0,0,size,size).data),size};
    });
    assert.equal(decode(Uint8ClampedArray.from(rgba),size,size)?.data,mobileUrl);
  }
  for(const [w,h] of [[320,560],[390,844],[768,1024],[844,390],[1180,1160]])await fit(w,h);
  await p.evaluate(()=>{document.querySelector('#editor').scrollTop=0;});
  if(shots){
    await p.setViewportSize({width:1180,height:1420});
    await p.locator('#editor').screenshot({path:picture(''),animations:'disabled'});
  }
  await fit(390,844);
  await p.focus(scan);
  now=validTo-7*day;
  await refresh();
  assert.match(await p.innerText(mobile),/7 天内到期/);
  assert.ok(await p.isVisible(canvas));
  assert.ok(await p.evaluate(()=>document.activeElement.matches('#epScan summary')));
  assert.ok(await p.locator('.duty li.urgent [data-action=endpoints]').count());
  offline=true;await refresh();
  assert.match(await p.innerText('#epSummary'),/断开连接/);
  assert.equal(await p.locator('#endpointList .epBadge,#epCode canvas').count(),0);
  assert.equal(await p.locator('#endpointList button:visible').count(),0);
  offline=false;await refresh();
  assert.ok(await p.isVisible(scan));assert.equal(await p.locator(canvas).count(),0);
  await p.tap(scan);await p.waitForSelector(canvas);
  now=validTo;await refresh();
  assert.match(await p.innerText(mobile),/已过期/);
  assert.ok(await p.isHidden('[data-id=epMobile]'));
  assert.ok(await p.isHidden(scan));assert.equal(await p.locator(canvas).count(),0);
  now=validFrom-1;await refresh();
  assert.match(await p.innerText(mobile),/尚未生效/);
  now=validTo-30*day;await refresh();
  assert.match(await p.innerText(mobile),/30 天内到期/);
  now=validTo-30*day-1;await refresh();
  assert.equal(await p.locator(open).count(),0);
  assert.match(await p.innerText(mobile),/有效期内/);
  for(const condition of ['mismatch','local','proxy','disabled']){
    scenario=condition;await refresh();
    assert.ok(await p.isHidden(scan),condition);
    assert.match(await p.innerText(mobile),({mismatch:/地址不匹配/,local:/仅限调度器/,
      proxy:/未检查外部证书/,disabled:/未启用原生手机/})[condition]);
  }
  await p.tap('#epEnable summary');
  assert.match(await p.innerText('#epEnable'),/配置远程入口\.command/);
  await fit(320,560);
  scenario='';await refresh();
  await p.tap(scan);await p.waitForSelector(canvas);
  await p.evaluate(()=>signOut());
  assert.equal(await p.locator('#endpointList, #epCode canvas').count(),0);
  now=validTo-day;
  await login(other);
  assert.equal(await p.locator('[data-action=endpoints]').count(),0);
  assert.ok(!await p.evaluate(()=>Object.hasOwn(pool,'tlsCertificates')));
  assert.deepEqual(issues,[]);
  console.log('PASS mobile QR origin, 5 touch sizes, focus across polls, stale and expired states, proxy, sign-out and operator scope');
}finally{
  await browser?.close();
  server.close();
  rmSync(tmp,{recursive:true,force:true});
}
