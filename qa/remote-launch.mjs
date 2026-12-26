// A loopback fixture only. Intercept both scripted and user-initiated links
// before any app code runs. Never open a native remote desktop client in QA.
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';
import {releaseVersion} from '../lib/protocol.mjs';
import {launchPhone} from './phone-browser.mjs';

const tmpRoot=join(import.meta.dirname,'../.local/tmp');
mkdirSync(tmpRoot,{recursive:true,mode:0o700});
const tmp=mkdtempSync(join(tmpRoot,'remote-launch-'));
process.env.TMPDIR=tmp;
const key=()=>randomBytes(32).toString('base64url');
const admin=key(),id='lab-01',remoteId='123456789',url='rustdesk://connection/new/'+remoteId;
const now=Date.UTC(2027,3,10,12);
const {server,pool,fleet}=createPoolServer({file:':memory:',admin,workers:{[id]:key()},
  clock:()=>now,recoveryEnv:{},accountingEnv:{}});
let browser,gate;
try{
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  const connect=base+'/api/nodes/'+id+'/connect';
  const operator=pool.access.issue({id:'shift',role:'operator'},master).token;
  fleet.heartbeat({id,instance:'fixture',mock:false,slots:2,running:[],cpu:20,memory:35,
    tags:[],agents:['main'],workerVersion:releaseVersion,
    machine:{hostname:'Demo Mac',fingerprint:'1'.repeat(64),chip:'Apple M4',version:'2026.12.16',
      checkedAt:now,ready:true,gateway:true,managed:true,skills:[],agents:[{id:'main',skills:[]}],
      startup:{worker:'ready',gateway:'ready',remote:'running'}}});
  const bind=await fetch(base+'/api/nodes/'+id+'/remote',{method:'POST',
    headers:{authorization:'Bearer '+admin,'content-type':'application/json'},body:JSON.stringify({remoteId})});
  assert.ok(bind.ok);await bind.body.cancel();

  browser=await launchPhone(tmp);
  const p=await browser.newPage({viewport:{width:320,height:780},isMobile:true,hasTouch:true,serviceWorkers:'block'});
  p.setDefaultTimeout(8000);
  await p.addInitScript(()=>{
    window.launches=[];
    const intercept=a=>a&&(a.matches('a.launch')||a.protocol==='rustdesk:');
    const native=HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click=function(){
      if(intercept(this)){window.launches.push(['script',this.href]);return}
      return native.call(this);
    };
    window.addEventListener('click',e=>{
      const a=e.target.closest?.('a');
      if(!intercept(a))return;
      e.preventDefault();e.stopImmediatePropagation();
      window.launches.push(['tap',a.href]);
    },true);
  });
  const errors=[],requests=[],edits=[];
  let replacement;
  p.on('pageerror',e=>errors.push(e.message));
  await p.route('**/*',async route=>{
    const r=route.request();
    if(r.url()===base+'/api/remote/view'&&r.method()==='POST')return route.continue();
    if(r.url()===base+'/api/nodes/'+id+'/remote'&&r.method()==='POST'){
      edits.push(r.postDataJSON());
      return route.continue();
    }
    if(r.url()===connect&&r.method()==='POST'){
      requests.push(r.postDataJSON());
      if(replacement)return route.fulfill({json:replacement});
      if(gate){
        const response=await route.fetch();
        await gate.promise;
        return route.fulfill({response});
      }
      return route.continue();
    }
    if(!r.url().startsWith(base+'/')||r.method()!=='GET'){
      errors.push('unexpected request');return route.abort();
    }
    return route.continue();
  });
  const quick='[data-action=remoteQuick]',summary='#nodes/'+id+'/summary';
  const wait=s=>p.waitForSelector(s,{state:'visible'});
  const login=async token=>{
    await p.fill('#login [name=token]',token);await p.tap('#login [type=submit]');
    await wait('#shell');
  };
  const launched=()=>p.evaluate(()=>window.launches);
  await p.goto(base+'/'+summary);await login(admin);await wait(quick);
  // Observe when the real handler has finished, including rejected or stale
  // responses. Waiting only for the network would race its post-await checks.
  await p.evaluate(()=>{
    const handle=window.handleWorkspaceAction;
    window.handled=0;
    window.handleWorkspaceAction=async function(control){
      try{return await handle(control)}
      finally{if(control.dataset.action==='remoteQuick')window.handled++}
    };
  });
  async function tapQuick(leave=false){
    const before=requests.length;
    await Promise.all([p.waitForRequest(connect),p.locator(quick).first().tap()]);
    if(leave){
      await p.evaluate(()=>{location.hash='nodes'});
      await wait('#nfList');
      gate.resolve();
    }
    await p.waitForFunction(n=>window.handled>n,before);
    assert.equal(requests.length,before+1);
    assert.deepEqual(requests.at(-1),{reason:'例行巡检',expectedId:remoteId,expectedFingerprint:'1'.repeat(64)});
  }
  await p.tap('.rdHelp summary');
  await p.evaluate(()=>refresh(false));
  assert.ok(await p.isVisible('.rdHelp[open] ol'));
  assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+2));
  await p.tap('.rdHelp summary');
  await tapQuick();
  await wait('a.launch');
  assert.deepEqual(await launched(),[['script',url]]);
  assert.equal(await p.getAttribute('a.launch','href'),url);
  assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+2));
  const res=await fetch(base+'/api/state',{headers:{authorization:'Bearer '+admin}});
  assert.ok(res.ok);
  const events=(await res.json()).events.filter(e=>e.kind==='申请远程桌面');
  assert.equal(events.length,1);
  assert.ok(events[0].detail.includes(id)&&events[0].detail.includes('例行巡检'));
  await p.tap('a.launch');
  const expected=[['script',url],['tap',url]];
  assert.deepEqual(await launched(),expected);
  assert.equal(requests.length,1);
  await p.tap('#editor .dialogHead [data-action=close]');
  await p.waitForSelector('#editor[open]',{state:'hidden'});
  console.log('PASS 320px quick desktop request, audit, intercepted native URI and manual fallback');

  for(replacement of [{id:'987654321',url:'rustdesk://connection/new/987654321'},
    {id:remoteId,url:url+'?unexpected=1'}]){
    await tapQuick();
    assert.deepEqual(await launched(),expected);
    assert.equal(await p.locator('a.launch').count(),0);
    if(await p.isVisible('#editor'))await p.tap('#editor .dialogHead [data-action=close]');
  }
  replacement=undefined;
  gate=Promise.withResolvers();
  await tapQuick(true);
  assert.deepEqual(await launched(),expected);
  assert.equal(await p.locator('a.launch').count(),0);
  console.log('PASS mismatched ID, unexpected URI parameter and delayed response after leaving the device dropped');

  gate=null;
  // The remote center has its own device selector, including the default
  // device at #remote where there is no ID in the location.
  for(const hash of ['remote','remote/'+id+'/plugins']){
    await p.evaluate(hash=>{location.hash=hash},hash);await wait('#rcTools '+quick);
    await tapQuick();
    await wait('a.launch');
    expected.push(['script',url]);
    assert.deepEqual(await launched(),expected);
    await p.tap('#editor .dialogHead [data-action=close]');
  }
  gate=Promise.withResolvers();
  await tapQuick(true);
  assert.deepEqual(await launched(),expected);
  console.log('PASS remote center resolved selection, explicit device and stale response after navigation');

  await p.evaluate(hash=>{location.hash=hash},summary);
  await p.tap('[data-action="remote"]');await wait('#editor [name=remoteId]');
  await p.fill('#editor [name=remoteId]','');
  p.once('dialog',d=>d.dismiss());
  await p.tap('#save');
  await p.waitForSelector('#editor[open] #save:enabled');
  assert.deepEqual(edits,[]);
  const other='654321';
  fleet.remote(id,{remoteId:other},false);
  await p.fill('#editor [name=remoteId]','123456');
  await p.tap('#save');
  await wait('#editError:has-text("设备绑定已变化")');
  assert.deepEqual(edits,[{remoteId:'123456',expectedId:remoteId,expectedFingerprint:'1'.repeat(64)}]);
  assert.equal(await p.inputValue('#editor [name=remoteId]'),'123456');
  await p.tap('#editor .dialogHead [data-action=close]');
  await p.evaluate(()=>refresh(false));
  await wait(quick+'[data-peer="'+other+'"]');
  console.log('PASS cancel unbind keeps the editor and a competing update is preserved');

  await p.setViewportSize({width:1280,height:900});
  await p.tap('#logout');await login(operator);
  await p.evaluate(hash=>{location.hash=hash},summary);
  await wait('#nodeStartup');
  assert.equal(await p.locator(quick).count(),0);
  assert.deepEqual(errors,[]);
  console.log('PASS operator cannot see the quick desktop button');
}finally{
  gate?.resolve();
  await browser?.close();server.closeAllConnections();
  await new Promise(resolve=>server.close(resolve));rmSync(tmp,{recursive:true,force:true});
}
