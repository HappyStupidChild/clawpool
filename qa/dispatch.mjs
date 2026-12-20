// Synthetic submissions to an in-memory controller. Interrupt HTTP on both sides of the commit.
import {chromium} from 'playwright-core';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';
import {once} from 'node:events';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';

const tmp=join(import.meta.dirname,'../.local/tmp');
mkdirSync(tmp,{recursive:true,mode:0o700});
const dir=mkdtempSync(join(tmp,'dispatch-'));
process.env.TMPDIR=dir;
const key=()=>randomBytes(32).toString('hex');
const admin=key(),now=1781688600000;
const ids=['mini-01','mini-02'],nodes=[...ids,'mini-03'];
const workers=Object.fromEntries(nodes.map(id=>[id,key()]));
const {server,pool,fleet}=createPoolServer({admin,workers,recoveryEnv:{},clock:()=>now});
let browser;
try{
  nodes.forEach((id,i)=>fleet.heartbeat({id,instance:'mock',mock:false,agents:['main'],tags:[],cpu:2,memory:10,slots:3,running:[],
    machine:{fingerprint:String(i).repeat(64),ready:true,gateway:true,managed:true,checkedAt:now,agents:[{id:'main'}],skills:[]}}));
  const staff=pool.access.issue({id:'editor',role:'employee',agents:['main'],department:'内容部'},master);
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    env:{PATH:process.env.PATH,HOME:dir,TMPDIR:dir,XDG_CACHE_HOME:dir,XDG_CONFIG_HOME:dir},
    args:['--disk-cache-dir='+dir,'--disable-background-networking','--no-first-run','--disable-sync','--no-default-browser-check']});
  for(const [width,height,user] of [[1366,900,admin],[390,844,staff.token],[320,656,staff.token]]){
    const mobile=width<740;
    const page=await browser.newPage({viewport:{width,height},hasTouch:mobile,isMobile:mobile});
    page.setDefaultTimeout(6500);
    const errors=[],calls=[],prompts=[];
    let drop='',offline=false,skipState=false,delayState=false,continueSync;
    const syncHold=new Promise(resolve=>{continueSync=resolve;});
    const count=()=>pool.sql('SELECT count(*) n FROM jobs').get().n;
    const before=count();
    const name='产品周报 · 编辑部';
    const prompt='请把本周公开资料整理成一份周报，按产品动态、用户反馈和下周计划分组。每组列出三条要点并注明来源。';
    page.on('pageerror',err=>errors.push(err.message));
    page.on('dialog',d=>{prompts.push(d.message());return d.accept();});
    await page.route('**/*',async route=>{
      const r=route.request();
      if(!r.url().startsWith(base+'/'))return route.abort();
      const path=new URL(r.url()).pathname;
      if(path==='/api/jobs/receipt' && offline)return route.abort();
      if(path==='/api/state'&&skipState)return route.abort();
      if(path==='/api/state'&&delayState)await syncHold;
      if(r.method()==='POST' && path==='/api/jobs'){
        calls.push([r.headers()['idempotency-key'],r.postDataJSON()]);
        if(drop){
          if(drop==='after')await route.fetch({maxRedirects:0});
          drop='';
          return route.abort();
        }
      }
      return route.continue();
    });
    const click=selector=>mobile?page.tap(selector):page.click(selector);
    const ready=()=>page.waitForFunction(()=>!submitting&&!syncing);
    const wait=selector=>page.waitForSelector(selector,{state:'visible'});
    const fit=async()=>assert.deepEqual(await page.evaluate(()=>{
      const items=[document.documentElement,...document.querySelectorAll('#receiptBar, dialog[open], #templateFields, #jobForm, #templateForm')];
      return items.filter(el=>el.clientWidth&&el.scrollWidth>el.clientWidth+2).map(el=>el.id||el.tagName);
    }),[]);
    const login=async token=>{
      await page.fill('#login input',token);
      await page.click('#login button');
      await wait('#create');
    };
    const send=async(input,where)=>{
      await click('#create');
      await page.fill('#jobForm textarea',input);
      drop=where;
      await click('#jobForm [type=submit]');
      await page.waitForSelector('#composer',{state:'hidden'});
      await ready();
    };
    await page.goto(base+'/#jobs');
    await login(user);
    await click('#create');
    await page.fill('#jobForm textarea',prompt);
    if(!mobile){
      await click('#scheduling summary');
      await page.selectOption('[name=maxAttempts]','3');
      await page.check('[name=safeToReplay]');
    }
    await click('#newTemplate');
    await page.fill('#templates input',name);
    await fit();
    await click('#templateApply');
    await page.waitForSelector('#templates[open]',{state:'hidden'});
    assert.equal(await page.innerText('#templateStatus'),'模板已保存');
    assert.equal(count(),before);
    await click('#newTemplate');
    await page.fill('#templates input',name);
    await click('#templateApply');
    await wait('#templateError:not(:empty)');
    assert.match(await page.innerText('#templateError'),/同名/);
    await click('#templateBack');
    await page.fill('#jobForm textarea','草稿');
    await click('#pickTemplate');
    await wait('[data-pick]');
    await page.fill('#templateFields input','没有匹配的名称');
    assert.equal(await page.locator('[data-pick]').count(),0);
    await page.fill('#templateFields input','周报');
    await click('[data-pick]');
    await wait('#templates pre');
    await fit();
    if(width===390 && process.argv.includes('--screenshots')){
      await page.waitForTimeout(260);
      await page.screenshot({path:join(import.meta.dirname,'../docs/images/template-mobile.png')});
    }
    assert.equal(await page.innerText('#templates pre'),prompt);
    await click('#templateApply');
    assert.equal(await page.inputValue('#jobForm textarea'),prompt);
    assert.equal(await page.inputValue('#jobForm [name=agent]'),'');
    assert.equal(await page.inputValue('[name=maxAttempts]'),'1');
    assert.ok(!await page.isChecked('[name=safeToReplay]'));
    await click('#jobForm [type=submit]');
    assert.equal(calls.length,0);
    if(mobile)await page.selectOption('#jobForm [name=agent]','main');
    else await page.fill('#jobForm [name=agent]','main');
    await fit();
    drop='after';
    await click('#jobForm [type=submit]');
    await wait('#inspectReceipt');
    await ready();
    assert.equal(calls.length,1);
    assert.equal(count(),before+1);
    assert.ok(await page.isHidden('#repeatRequest'));
    await fit();
    if(width===390 && process.argv.includes('--screenshots')){
      await page.evaluate(()=>window.scrollTo(0,0));
      await page.waitForTimeout(260);
      await page.screenshot({path:join(import.meta.dirname,'../docs/images/receipt-mobile.png')});
    }
    await click('#inspectReceipt');
    await wait('#detail[open] #detailBody pre');
    assert.ok((await page.innerText('#detailBody')).includes(prompt));
    await click('#detail .dialogHead button');
    await click('#clearReceipt');
    console.log('PASS '+width+'px private templates, validation, explicit dispatch and lookup after lost POST reply');

    await send('整理内容索引 '+width,'before');
    await wait('#repeatRequest:enabled');
    assert.equal(count(),before+1);
    assert.equal(calls.length,2);
    await click('#create');
    assert.ok(await page.isHidden('#composer'));
    await fit();
    await click('#repeatRequest');
    await wait('#inspectReceipt');
    await ready();
    assert.equal(calls.length,3);
    assert.ok(calls[1][0] && calls[1][0]!==calls[0][0]);
    assert.deepEqual(calls[1],calls[2]);
    assert.equal(count(),before+2);
    await click('#clearReceipt');
    console.log('PASS '+width+'px manual same-key replay only after explicit confirmation');

    offline=true;
    await send('仅留在内存的文字 '+width,'after');
    await wait('#repeatRequest:enabled');
    assert.equal(count(),before+3);
    assert.equal(calls.length,4);
    assert.ok(!await page.evaluate(()=>JSON.stringify([sessionStorage,localStorage]).includes('仅留在内存的文字')));
    skipState=true;
    await page.reload();
    await wait('#retrySession:enabled');
    assert.ok(await page.isHidden('#login'));
    await fit();
    skipState=false;
    await page.evaluate(()=>window.dispatchEvent(new Event('online')));
    await wait('#checkReceipt:enabled');
    assert.ok(await page.isHidden('#repeatRequest'));
    await click('#logout');
    await login(mobile?admin:staff.token);
    assert.ok(await page.isHidden('#receiptBar'));
    await click('#create');
    await click('#pickTemplate');
    await wait('.noTemplates');
    await click('#templateBack');
    await click('#composer .dialogHead button');
    await click('#logout');
    offline=false;
    await login(user);
    await wait('#inspectReceipt');
    await ready();
    assert.equal(count(),before+3);
    assert.equal(calls.length,4);
    await click('#clearReceipt');
    await click('#create');
    await click('#pickTemplate');
    await click('[data-forget]');
    await wait('.noTemplates');
    assert.equal(prompts.length,2);
    await click('#templateBack');
    await click('#composer .dialogHead button');
    const doc=pool.access.upload(master,{kind:'knowledge',name:'参考.txt',department:'内容部',data:Buffer.from('示例').toString('base64')});
    await click('#reload');
    await ready();
    await click('#create');
    await click('#knowledgePicker summary');
    await page.check('[name=knowledge]');
    const draft='先整理会议记录，待核对后交付。';
    await page.fill('#jobForm textarea',draft);
    drop='before';
    await click('#jobForm [type=submit]');
    await wait('#repeatRequest:enabled');
    pool.access.remove(master,doc.id);
    await click('#repeatRequest');
    await wait('#restoreDraft:enabled');
    assert.ok(await page.isHidden('#repeatRequest'));
    assert.match(await page.innerText('#receiptHint'),/资料不存在/);
    await click('#restoreDraft');
    await wait('#composer[open]');
    assert.equal(await page.inputValue('#jobForm textarea'),draft);
    assert.equal(await page.inputValue('#jobForm [name=agent]'),'');
    assert.equal(await page.locator('[name=knowledge]:checked').count(),0);
    assert.equal(count(),before+3);
    if(mobile)await page.selectOption('#jobForm [name=agent]','main');
    else await page.fill('#jobForm [name=agent]','main');
    delayState=true;
    await click('#jobForm [type=submit]');
    await page.waitForSelector('#composer',{state:'hidden'});
    await click('#create');
    assert.ok(await page.isHidden('#composer'));
    delayState=false;
    continueSync();
    await ready();
    await click('#create');
    assert.ok(await page.isVisible('#composer'));
    assert.equal(count(),before+4);
    assert.notEqual(calls.at(-1)[0],calls.at(-2)[0]);
    assert.deepEqual(errors,[]);
    await page.close();
    console.log('PASS '+width+'px offline initial sync, account change, private receipt recovery and template deletion');
    console.log('PASS '+width+'px removed reference, manual draft recovery and back-to-back submission during slow refresh');
  }
}finally{
  await browser?.close();
  await new Promise(done=>server.close(done));
  rmSync(dir,{recursive:true,force:true,maxRetries:3});
}
