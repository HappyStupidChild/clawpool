// Exercise real admin and operator routes on an isolated in-memory controller.
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';
import {releaseVersion} from '../lib/protocol.mjs';
import {launchPhone} from './phone-browser.mjs';

const root=join(import.meta.dirname,'../.local/tmp');
mkdirSync(root,{recursive:true,mode:0o700});
const tmp=mkdtempSync(join(root,'admin-'));
process.env.TMPDIR=tmp;
const key=()=>randomBytes(32).toString('base64url');
const now=Date.now(),admin=key(),workers={private:key(),local:key(),other:key(),old:key()};
const {server,pool,fleet}=createPoolServer({admin,workers,file:':memory:',clock:()=>now,
  accountingEnv:{},recoveryEnv:{},workerUrl:'https://192.168.7.46:9443'});
const operator=pool.access.issue({id:'shift',role:'operator'},master).token;
let browser;
try{
  Object.keys(workers).forEach((id,i)=>fleet.heartbeat({
    id,instance:'fixture',mock:false,cpu:10,memory:15,slots:2,tags:[],agents:['main'],
    workerVersion:releaseVersion,running:[],machine:{fingerprint:String(i+1).repeat(64),
      recoveryGuard:i!==3,startup:{gateway:'ready'},hostname:'Mac',checkedAt:now,ready:true,gateway:true,managed:true,version:'2026.10.3',
      transport:['worker-lan','loopback','https'][i],transportInferred:i===0,
      upgradeVersions:i===0?['2026.11.3']:[],agents:[{id:'main'}],skills:[]}}));
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  browser=await launchPhone(tmp);
  const touch=process.argv.includes('--webkit');
  const p=await browser.newPage({hasTouch:touch,viewport:{width:1366,height:960},serviceWorkers:'block'});
  const press=selector=>touch?p.tap(selector):p.click(selector);
  const errors=[];
  p.on('pageerror',e=>errors.push(e.message));
  p.setDefaultTimeout(6500);
  const login=async key=>{
    await p.goto(base+'/#management');
    await p.fill('#login [name=token]',key);
    await press('#login [type=submit]');
  };
  const go=async(hash,selector)=>{
    await p.evaluate(hash=>{location.hash=hash},hash);
    await p.waitForSelector(selector);
  };
  await login(admin);
  await p.waitForSelector('[data-manage="mgVersions"]');
  if(process.argv.includes('--screenshots')){
    for(const [width,height,suffix] of [[1440,1000,''],[390,844,'-mobile']]){
      await p.setViewportSize({width,height});
      await p.screenshot({path:join(import.meta.dirname,'../docs/images/management'+suffix+'.png')});
    }
  }
  for(const width of [320,390,740,741,768,850,861,921,1080,1081,1210,1239,1240,1280,1281,1349,1350,1366,1440,1536,1639,1640,1680,1799,1800,1920]){
    await p.setViewportSize({width,height:960});
    await p.waitForTimeout(55);
    const bad=await p.evaluate(()=>{
      const nav=document.querySelector('nav'),all=[...nav.querySelectorAll('a,#more')],issues=[];
      const counters=['pendingCount','followBadge','appCount','cmBadge'].map(id=>document.getElementById(id));
      const original=counters.map(b=>[b.hidden,b.textContent]);
      for(const size of [0,1000]){
        for(const b of counters){b.hidden=!size;b.textContent=String(size)}
        const visible=all.filter(a=>a.getBoundingClientRect().width);
        if(innerWidth>740&&new Set(visible.map(a=>a.querySelector('use')?.getAttribute('href'))).size!==visible.length)
          issues.push(['repeated icon']);
        if(visible.length!==(innerWidth>740?6:5))issues.push(['entry count',visible.length]);
        if(document.documentElement.scrollWidth>innerWidth+1||nav.scrollWidth>nav.clientWidth+1)
          issues.push(['overflow',nav.scrollWidth,nav.clientWidth]);
        const rows=new Map();
        for(const a of visible){
          const rect=a.getBoundingClientRect(),svg=a.querySelector('svg');
          const key=Math.round(rect.top);
          rows.set(key,(rows.get(key)||0)+1);
          if(!svg?.getBoundingClientRect().width||!svg.getBBox().width||rect.height<43.9||rect.width<43.9)
            issues.push(['icon or tap area',a.hash||a.id]);
          if(innerWidth>740&&a.scrollWidth>a.clientWidth+2)issues.push(['clipping',a.hash,a.clientWidth,a.scrollWidth]);
        }
        if([...rows.values()].includes(1))issues.push(['isolated',...rows.values()]);
      }
      counters.forEach((b,i)=>{[b.hidden,b.textContent]=original[i]});
      return issues;
    });
    assert.deepEqual(bad,[],String(width)+'px '+JSON.stringify(bad));
  }
  await press('[data-manage="mgVersions"]');
  await p.waitForSelector('.mgVersions');
  assert.equal(await p.locator('.mgRow').count(),4);
  assert.equal(await p.locator('[data-upgrade-node]:enabled').count(),4);
  await press('[data-upgrade-node="private"]');
  await p.waitForSelector('#upTarget');
  await p.keyboard.press('Escape');
  await go('management/healing','[data-heal-one="private"]');
  const approve=dialog=>dialog.accept();
  p.on('dialog',approve);
  await press('[data-heal-one="old"]');
  assert.ok(await p.isDisabled('#healForm [name=restart]'));
  await p.keyboard.press('Escape');
  await press('[data-heal-pick="private"]');
  await press('[data-heal-pick="local"]');
  await press('#healEdit');
  await press('#healForm [name=enabled]');
  await press('#healForm [name=restart]');
  await p.fill('#healForm [name=attempts]','3');
  for(const width of [1360,390,320]){
    await p.setViewportSize({width,height:870});
    assert.ok(await p.locator('#healForm').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    const spill=await p.locator('#healView').evaluate(el=>el.scrollWidth>el.clientWidth+1?[...el.querySelectorAll('*')].filter(x=>x.getBoundingClientRect().right>el.getBoundingClientRect().right+1).map(x=>[x.localName,x.id,x.className,x.clientWidth]):[]);
    assert.deepEqual(spill,[],JSON.stringify({width,spill}));
  }
  if(process.argv.includes('--screenshots')){
    await p.setViewportSize({width:390,height:990});
    await p.evaluate(()=>{document.activeElement.blur();document.querySelector('#editor').scrollTop=0;});
    await p.screenshot({path:join(import.meta.dirname,'../docs/images/healing-mobile.png')});
  }
  await press('#save');
  await p.waitForSelector('#editor',{state:'hidden'});
  await p.waitForFunction(()=>document.querySelector('#healStatus').textContent.includes('2 台已启用'));
  assert.equal(pool.sql('SELECT count(*) n FROM healing_rules').get().n,2);
  assert.equal(JSON.parse(pool.sql("SELECT policy FROM healing_rules WHERE node='local'").get().policy).attempts,3);
  await p.setViewportSize({width:1366,height:960});
  if(process.argv.includes('--screenshots')){
    await p.waitForSelector('#toast',{state:'hidden'});
    await p.evaluate(()=>{window.scrollTo(0,0);document.activeElement.blur();});
    await p.screenshot({path:join(import.meta.dirname,'../docs/images/healing.png')});
  }
  await press('[data-heal-log="private"]');
  assert.match(await p.innerText('#editor'),/保存保护策略/);
  await p.keyboard.press('Escape');
  p.off('dialog',approve);
  await go('management/notifications','[data-manage="outageNotices"]');
  await press('[data-manage="outageNotices"]');
  await p.waitForSelector('dialog[open]');
  await p.keyboard.press('Escape');
  await go('certificates','.mgCert');
  assert.match(await p.innerText('.mgCert'),/1 台在线 · 共 1 台/);
  await press('.mgCert a');
  await p.waitForSelector('.neStage');
  assert.match(await p.innerText('#content'),/私网 HTTPS · 9443（推断）/);
  await go('nodes','[data-transport]');
  const list=await p.innerText('#nfList');
  for(const s of ['本机回环 HTTP','私网 HTTPS · 9443','接入 · HTTPS','接入 · 待确认'])assert.ok(list.includes(s),s);
  await p.setViewportSize({width:390,height:844});
  await press('#more');
  await press('#moreLinks a[href="#management"]');
  await p.waitForSelector('.mgGroup');
  await press('#logout');
  await login(operator);
  await p.waitForSelector('nav a[aria-current]');
  assert.equal(await p.locator('nav [href="#management"]:visible,#mgCenter').count(),0);
  assert.deepEqual(errors,[]);
  console.log('PASS management entry, 26 navigation widths with icons and counters, notifications, version controls, transport, role gates');
}finally{
  await browser?.close();
  server.closeAllConnections();
  server.close();
  rmSync(tmp,{recursive:true,force:true});
}
