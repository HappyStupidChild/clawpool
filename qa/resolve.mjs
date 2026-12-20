// Isolated loopback only. Hold real controller reads, switch the administrator's
// context, and drop replies both before and after an in-memory resolution.
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {launchPhone} from './phone-browser.mjs';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';

const root=join(import.meta.dirname,'../.local/tmp');
mkdirSync(root,{recursive:true,mode:0o700});
const tmp=mkdtempSync(join(root,'resolve-'));
process.env.TMPDIR=tmp;
const key=()=>randomBytes(32).toString('base64url');
const note='已在业务系统核对模拟记录。',otherNote='另一项核查的说明。';
const servers=[];
let browser;

async function exercise(mobile){
  const admin=key(),now=Date.now();
  const {server,pool,fleet}=createPoolServer({admin,workers:{office:key()},file:':memory:',
    clock:()=>now,accountingEnv:{},recoveryEnv:{}});
  servers.push(server);
  const operator=pool.access.issue({role:'operator',id:'shift'},master).token;
  fleet.heartbeat({id:'office',instance:'test',mock:false,slots:2,agents:['main'],tags:[],memory:36,cpu:20,
    running:[],machine:{fingerprint:'a'.repeat(64),ready:true,managed:true,gateway:true,checkedAt:now,
      agents:[{id:'main',skills:[]}],skills:[]}});
  function review(name){
    const {id}=pool.create({agent:'main',prompt:'模拟核查 '+name});
    const {job}=pool.claim('office');
    assert.equal(job.id,id);
    pool.finish({id:'office',jobId:id,lease:job.lease,output:'需要核对',uncertain:true});
    assert.equal(pool.get(id).status,'review');
    return id;
  }
  const a=review('第一项'),b=review('第二项'),c=review('第三项'),d=review('第四项');
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  const p=await browser.newPage({isMobile:mobile,hasTouch:mobile,serviceWorkers:'block',
    viewport:mobile?{width:320,height:650}:{width:1366,height:900}});
  p.setDefaultTimeout(8000);
  const errors=[],posts=[],reads=[],path=id=>'/api/jobs/'+id,resolve=id=>path(id)+'/resolve';
  let intercept,allow='';
  p.on('pageerror',e=>errors.push(e.message));
  await p.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url()),part=url.pathname;
    if(url.origin!==base)return route.abort();
    if(req.method()==='POST'&&part===allow){
      posts.push({path:part,body:req.postDataJSON()});allow='';
    }else if(req.method()!=='GET'){
      errors.push('Unexpected write '+part);return route.abort();
    }else if(part.startsWith('/api/jobs/'))reads.push(part);
    if(intercept?.part===part){
      const action=intercept.action;intercept=null;
      return action(route);
    }
    return route.continue();
  });
  const wait=s=>p.locator(s).first().waitFor({state:'visible'});
  const hidden=s=>p.locator(s).first().waitFor({state:'hidden'});
  const click=s=>p.locator(s).first()[mobile?'tap':'click']();
  const ready=()=>p.waitForFunction(()=>!submitting&&!syncing);
  const button=id=>'#content [data-action=resolveJob][data-id="'+id+'"]';
  const open=async id=>{
    await click(button(id));await wait('#resolutionNotice');
    assert.ok((await p.innerText('#fields')).includes(id));
  };
  const fill=async()=>{
    await p.fill('#editor [name=note]',note);
    await click('#editor [name=verified]');
  };
  const clear=async()=>{
    await hidden('#editor');
    await p.waitForFunction(()=>!document.querySelector('#fields').childElementCount);
    assert.equal(await p.locator('#editor textarea').count(),0);
  };
  const login=async token=>{
    await p.fill('#login input',token);await click('#login button');await wait('#shell');await ready();
  };
  const event=name=>p.evaluate(name=>window.dispatchEvent(new Event(name)),name);
  const background=value=>p.evaluate(value=>{
    if(value)Object.defineProperty(document,'hidden',{configurable:true,value:true});
    else delete document.hidden;
    document.dispatchEvent(new Event('visibilitychange'));
  },value);
  const go=async hash=>{
    await p.evaluate(h=>{location.hash=h;},hash);
    await p.waitForFunction(h=>page===h.split('/')[0],hash);
  };
  const delay=async(part,trigger,during)=>{
    const holding=Promise.withResolvers(),release=Promise.withResolvers();
    intercept={part,action:async route=>{
      const response=await route.fetch({maxRedirects:0});
      holding.resolve(response.status());
      await release.promise;
      await route.fulfill({response});
    }};
    let timer;
    const reply=p.waitForResponse(r=>r.url()===base+part);
    try{
      await trigger();
      const status=await Promise.race([holding.promise,new Promise((_,reject)=>{
        timer=setTimeout(()=>reject(Error('Expected delayed response')),8000);
      })]);
      assert.equal(status,200);await during();
    }finally{clearTimeout(timer);release.resolve();}
    await (await reply).finished();
    await p.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
    await ready();
  };
  await p.goto(base+'/#jobs/review');await login(admin);
  await delay(path(a),()=>click(button(a)),async()=>{await open(b);await fill();});
  assert.equal(await p.innerText('#editor .approvalText'),'模拟核查 第二项');
  assert.equal(await p.inputValue('#editor [name=note]'),note);
  assert.ok(await p.isChecked('#editor [name=verified]'));
  await event('offline');await wait('#warning');await clear();
  await event('online');await hidden('#warning');await ready();
  await delay(path(a),()=>click(button(a)),()=>go('nodes'));
  await clear();await go('jobs/review');
  await delay(path(a),()=>click(button(a)),()=>event('pagehide'));await clear();
  await delay(path(a),()=>click(button(a)),async()=>{
    await p.evaluate(()=>signOut());await login(operator);
  });
  await clear();assert.equal(await p.locator('[data-action=resolveJob]').count(),0);
  await p.evaluate(()=>signOut());await login(admin);
  const wrong={part:path(a),action:async route=>{
    const response=await route.fetch({maxRedirects:0});
    await route.fulfill({response,json:{...await response.json(),id:b}});
  }};
  intercept=wrong;await click(button(a));
  await p.waitForFunction(()=>document.querySelector('#toast')?.textContent.includes('无法核对任务'));
  await clear();
  await open(a);await fill();intercept=wrong;
  await click('#save');await wait('#editError:not(:empty)');
  assert.match(await p.innerText('#editError'),/记录已变化/);
  await ready();await click('#editor .dialogHead button');await clear();

  // A write has not started if the reviewer left during the last read.
  await open(a);await fill();
  await delay(path(a),()=>click('#save'),async()=>{
    await background(true);await clear();await background(false);
  });
  assert.deepEqual(posts,[]);assert.equal(pool.get(a).status,'review');
  console.log('PASS',mobile?'320px':'desktop','review races, wrong ID, changed context, offline and hidden preflight dropped');

  const submit=async(id,action)=>{
    await open(id);await fill();await ready();
    const before=reads.length;
    allow=resolve(id);intercept={part:allow,action};
    await click('#save');await ready();
    assert.deepEqual(posts.at(-1),{path:resolve(id),body:{note,expectedAttempt:1}});
    assert.deepEqual(reads.slice(before),[path(id),path(id)]);
  };
  // The server accepted the write, but no POST response reaches the browser.
  await submit(a,async route=>{
    const response=await route.fetch({maxRedirects:0});
    assert.equal(response.status(),200);await route.abort();
  });
  await clear();assert.match(await p.textContent('#toast'),/已核对结案记录/);
  assert.equal(pool.get(a).status,'cancelled');
  assert.equal(pool.sql('SELECT note FROM resolutions WHERE job=?').get(a).note,note);

  // If the write never arrived, pressing Save again must only look up status.
  await submit(b,route=>route.abort());
  assert.equal(pool.get(b).status,'review');
  assert.equal(await p.innerText('#save'),'仅查询结案状态');
  assert.match(await p.innerText('#editError'),/暂未确认/);
  assert.equal(await p.evaluate(()=>document.querySelector('#editor').scrollWidth<=document.querySelector('#editor').clientWidth+1),true);
  assert.equal(await p.isEditable('#editor [name=note]'),false);
  const before=reads.length;
  await click('#save');await ready();
  assert.deepEqual(reads.slice(before),[path(b)]);
  pool.resolve(b,{expectedAttempt:1,note:otherNote},'another-admin');
  await click('#save');await ready();await clear();
  assert.match(await p.textContent('#toast'),/其他结案记录/);
  assert.ok(!(await p.textContent('body')).includes(otherNote));

  // A superficially valid response for a different task is not an acknowledgement.
  await submit(c,route=>route.fulfill({json:{id:a,status:'cancelled'}}));
  assert.match(await p.innerText('#editError'),/暂未确认/);
  assert.equal(pool.get(c).status,'review');
  await click('#editor .dialogHead button');await clear();
  await open(d);await fill();allow=resolve(d);
  await delay(resolve(d),()=>click('#save'),async()=>{await go('nodes');await clear();});
  assert.equal(pool.get(d).status,'cancelled');await clear();
  assert.deepEqual(posts.map(x=>x.path),[a,b,c,d].map(resolve));
  assert.deepEqual(errors,[]);
  console.log('PASS',mobile?'320px':'desktop','dropped resolution, read-only checks, competing actor, wrong receipt and navigation during write');
  await p.close();
}
try{
  browser=await launchPhone(tmp);
  await exercise(true);await exercise(false);
}finally{
  await browser?.close();
  for(const server of servers){
    server.closeAllConnections();
    await new Promise(resolve=>server.close(resolve));
  }
  rmSync(tmp,{recursive:true,force:true});
}
