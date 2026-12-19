// Only a loopback controller and three in-memory devices. Exercise both sides of a lost reply.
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
const dir=mkdtempSync(join(tmp,'batch-'));
process.env.TMPDIR=dir;
const key=()=>randomBytes(32).toString('hex');
const admin=key(),now=1767225600000;
const ids=['mini-01','mini-02'],nodes=[...ids,'mini-03'];
const workers=Object.fromEntries(nodes.map(id=>[id,key()]));
const {server,pool,fleet}=createPoolServer({admin,workers,recoveryEnv:{},clock:()=>now});
let browser;
try{
  nodes.forEach((id,i)=>fleet.heartbeat({id,instance:'mock',mock:false,agents:['main'],tags:[],cpu:2,memory:10,slots:3,running:[],
    machine:{fingerprint:String(i).repeat(64),ready:true,gateway:true,managed:true,checkedAt:now,agents:[{id:'main'}],skills:[]}}));
  const operator=pool.access.issue({id:'ops',role:'operator'},master);
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    env:{PATH:process.env.PATH,HOME:dir,TMPDIR:dir,XDG_CACHE_HOME:dir,XDG_CONFIG_HOME:dir},
    args:['--disk-cache-dir='+dir,'--disable-background-networking','--no-first-run','--disable-sync','--no-default-browser-check']});
  for(const [width,height,user] of [[1366,900,admin],[360,760,operator.token]]){
    const mobile=width<740;
    const page=await browser.newPage({viewport:{width,height},hasTouch:mobile,isMobile:mobile});
    page.setDefaultTimeout(6500);
    const errors=[],calls=[],prompts=[];
    let accept=false,drop='';
    page.on('pageerror',err=>errors.push(err.message));
    page.on('dialog',d=>{prompts.push(d.message());return accept?d.accept():d.dismiss();});
    await page.route('**/*',async route=>{
      const r=route.request();
      if(!r.url().startsWith(base+'/'))return route.abort();
      if(r.method()==='POST'&&r.url().includes('/api/nodes/')){
        calls.push([new URL(r.url()).pathname,r.postDataJSON()]);
        if(drop){
          if(drop==='after')await route.fetch({maxRedirects:0});
          drop='';
          return route.abort();
        }
      }
      return route.continue();
    });
    const fit=async()=>assert.deepEqual(await page.evaluate(()=>{
      const items=[document.documentElement,...document.querySelectorAll('.toolbar,.rack,dialog[open],#fields')];
      return items.filter(el=>el.clientWidth && el.scrollWidth>el.clientWidth+2).map(el=>el.id||el.className||el.tagName);
    }),[]);
    const ready=()=>page.waitForFunction(()=>!submitting&&!syncing);
    const select=async()=>{
      for(const id of ids)await page.locator('[data-select-node="'+id+'"]').check();
      await fit();
    };
    const state=async paused=>{
      assert.deepEqual(pool.nodes().filter(n=>n.paused).map(n=>n.id),paused?ids:[]);
      assert.equal(await page.locator('.rack .pill.paused').count(),paused?2:0);
    };
    const act=async paused=>{
      const button=page.locator('[data-action='+(paused?'batchPause':'batchResume')+']');
      const n=calls.length;
      if(mobile)await button.tap();
      else await button.click();
      await ready();
      assert.equal(calls.length,n+Number(accept));
      if(accept)assert.deepEqual(calls.at(-1),['/api/nodes/intake',{ids,paused}]);
    };
    const notice=async(title,note)=>{
      await page.waitForSelector('#editor[open]');
      assert.match(await page.innerText('#editorTitle'),title);
      assert.match(await page.innerText('#fields'),note);
      await fit();
      await page.click('#editor .dialogHead button');
      await page.waitForSelector('#editor[open]',{state:'hidden'});
      assert.equal(await page.locator('.rackrow:not(.rackhead) .pick:checked').count(),2);
    };
    await page.goto(base+'/#nodes');
    await page.fill('#login input',user);
    await page.click('#login button');
    await select();
    await page.fill('#search',ids[1]);
    assert.match(await page.innerText('#batchSize'),/已选 2 台.*隐藏的 1 台/);
    await act(true);
    assert.ok(ids.every(id=>prompts.at(-1).includes(id)));
    assert.equal(await page.locator('.rackrow:not(.rackhead) .pick:checked').count(),1);
    accept=true;
    await act(true);
    await page.fill('#search','');
    await state(true);
    assert.equal(await page.locator('.pick:checked').count(),0);
    await select();
    await act(false);
    await state(false);
    console.log('PASS '+width+'px filtered selection, confirmation, atomic pause and resume');

    await select();
    const {ids:[operation]}=fleet.submit({nodes:[ids[1]],kind:'probe'},master);
    await act(true);
    await notice(/整批未更改/,/mini-02.*维护/);
    await state(false);
    fleet.decide(operation,'cancel',master);
    drop='before';
    await act(true);
    await notice(/待核实/,/刷新/);
    await state(false);
    drop='after';
    await act(true);
    await notice(/待核实/,/刷新/);
    await state(true);
    await page.click('#reload');
    await ready();
    assert.equal(await page.locator('.pick:checked').count(),2);
    await act(false);
    await state(false);
    assert.deepEqual(errors,[]);
    await page.close();
    console.log('PASS '+width+'px maintenance rollback, disconnect before and after commit, refreshed selection, no automatic retry');
  }
}finally{
  await browser?.close();
  await new Promise(resolve=>server.close(resolve));
  rmSync(dir,{recursive:true,force:true});
}
