// Disposable controller, simulated Worker and approximate coordinates. No host geolocation.
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import assert from 'node:assert/strict';
import {createPoolServer} from '../lib/http.mjs';
import {releaseVersion} from '../lib/protocol.mjs';
import {launchPhone} from './phone-browser.mjs';

const tmp=mkdtempSync(join(import.meta.dirname,'../.local/tmp/location-'));
const admin=randomBytes(32).toString('hex'),key=randomBytes(32).toString('hex');
const id='mini-01',now=Date.now();
const {server}=createPoolServer({file:':memory:',admin,workers:{[id]:key},accountingEnv:{},recoveryEnv:{}});
server.listen(0,'127.0.0.1');
await once(server,'listening');
const base='http://127.0.0.1:'+server.address().port;
let browser;
try{
  const beat=async presence=>{
    const res=await fetch(base+'/api/worker/heartbeat',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+key},
      body:JSON.stringify({id,instance:'worker-1',agents:['main'],tags:['office'],cpu:17,memory:41,slots:2,running:[],mock:false,
        workerVersion:releaseVersion,presence,machine:{hostname:'office-mini',transport:'loopback',version:'2026.12.17',checkedAt:Date.now(),
        ready:true,gateway:true,chip:'Apple M4',os:'macOS',ramGB:16,cores:10,diskFreeGB:181,
        fingerprint:'e'.repeat(64),skills:[],agents:[{id:'main'}]}})});
    assert.equal(res.status,200);
    return res.json();
  };
  const data={addressLookup:true,native:'ready',panel:'current',addresses:['192.168.50.27','fd00:50::27'],automatic:true,fix:{lat:31.23042,lon:121.47372,accuracy:120,at:now}};
  await beat(data);
  browser=await launchPhone(tmp);
  const page=await browser.newPage({viewport:{width:1380,height:980},locale:'zh-CN',timezoneId:'Asia/Shanghai'});
  page.setDefaultTimeout(8500);
  await page.route('**/*',r=>r.request().url().startsWith(base+'/')?r.continue():r.abort());
  await page.goto(base+'/#nodes/'+id);
  await page.fill('#login [name=token]',admin);
  await page.click('#login [type=submit]');
  const card=page.locator('.devicePresence');
  await card.waitFor();
  await page.click('.deviceTabs a[href$="/location"]');
  await page.waitForSelector('[data-action=ipRegions]');
  assert.doesNotMatch(await card.innerText(),/代理|连接来源|转报|fd00/);
  assert.match(await card.innerText(),/设备 IP/);
  assert.match(await card.innerText(),/192\.168\.50\.27/);
  assert.match(await card.innerText(),/31\.230，121\.474/);
  await page.click('[data-action=deviceAddress]');
  await page.waitForFunction(()=>document.querySelector('.devicePresence').innerText.includes('正在查询'));
  const request=await beat(data);
  assert.equal(request.addressAt,now);
  assert.ok(request.locationRequest);
  await beat({...data,addressHours:6,locationAck:request.locationRequest,fix:{...data.fix,addressUpdated:now,address:'上海市黄浦区人民广场附近'}});
  await page.waitForFunction(()=>document.querySelector('.devicePresence').innerText.includes('人民广场附近'));
  assert.match(await card.innerText(),/每 6 小时/);
  assert.match(await card.innerText(),/地址查询时间/);
  const setSite=async text=>{
    await page.click('[data-action=deviceSite]');
    await page.fill('#editForm [name=site]',text);
    await page.click('#save');
    await page.waitForSelector('#editor',{state:'hidden'});
    await page.waitForFunction(t=>document.querySelector('.devicePresence')?.innerText.includes(t),text||'未填写');
  };
  await setSite('上海办公室 · A 区 08 号机柜');
  await page.waitForSelector('#toast',{state:'hidden'});
  for(const width of [1380,390,320]){
    await page.setViewportSize({width,height:960});
    await page.evaluate(()=>document.fonts.ready);
    assert.ok(await card.evaluate(el=>el.scrollWidth<=el.clientWidth+1&&el.getBoundingClientRect().right<=innerWidth+1));
    if(width!==320&&process.argv.includes('--screenshots')){
      await page.mouse.move(1,1);
      await card.screenshot({animations:'disabled',path:join(import.meta.dirname,'../docs/images/device-location'+(width===390?'-mobile':'')+'.png')});
    }
  }
  await setSite('');
  await page.click('[data-action=ipRegions]');
  await page.fill('#editForm [name=rules]','192.168.50.0/24 示例办公区');
  await page.click('#save');
  await page.waitForSelector('#editor',{state:'hidden'});
  await beat({...data,fix:null});
  await page.waitForFunction(()=>document.querySelector('.devicePresence').innerText.includes('示例办公区'));
  await page.click('[data-action=deviceLocate]');
  await page.waitForFunction(()=>document.querySelector('.devicePresence').innerText.includes('等待设备回应'));
  await beat({addresses:['2001:db8:1111:2222:3333:4444:5555:6666'],automatic:false});
  await page.waitForFunction(()=>document.querySelector('.devicePresence')?.innerText.includes('本机已关闭'));
  assert.doesNotMatch(await card.innerText(),/121\.474|192\.168\.50\.27/);
  assert.ok(await card.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  console.log('PASS device address, fix, site edit and clear, mobile layout');
} finally{
  await browser?.close();
  server.close();
  rmSync(tmp,{recursive:true,force:true,maxRetries:3});
}
