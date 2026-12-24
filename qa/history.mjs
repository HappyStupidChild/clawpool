import {navTarget} from './nav-target.mjs';
// Run against an authenticated loopback controller and an in-memory queue.
// Chromium, temporary profiles and caches stay inside this project's .local/tmp.
import {chromium} from 'playwright-core';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,rmSync} from 'node:fs';
import {join} from 'node:path';

const root=join(import.meta.dirname,'../.local/tmp');
mkdirSync(root,{recursive:true,mode:0o700});
const tmp=mkdtempSync(join(root,'ui-history-'));
process.env.TMPDIR=tmp;
const key=()=>randomBytes(32).toString('base64url');
const admin=key(),now=Date.now();
const {server,pool,fleet,apps}=createPoolServer({admin,workers:{mini:key()},file:':memory:',clock:()=>now,recoveryEnv:{}});
let browser;
try {
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  const user=(id,role='employee')=>{
    const config={id,role,department:'office',agents:['main']};
    return {...config,...pool.access.issue(config,master)};
  };
  const alice=user('alice'),bob=user('bob'),ops=user('ops','operator'),viewer=user('reader','viewer');
  fleet.heartbeat({id:'mini',instance:'fixture',agents:['main'],slots:2,mock:false,running:[],cpu:1,memory:20,tags:['reports'],
    machine:{fingerprint:'c'.repeat(64),ready:true,managed:true,gateway:true,checkedAt:now,skills:[],agents:[{id:'main'}]}});
  const app=apps.issue({id:'outside-app',name:'回环示例',capabilities:[{
    id:'summarize',description:'仅供验证',nodes:['mini'],agent:'main',approval:true
  }]});
  const full='模拟审批 · '+'确认'.repeat(200);
  const pending=apps.submit(apps.authenticate('Bearer '+app.token),{requestId:'finance-Order_109',capability:'summarize',prompt:full});
  const keyword='简报_% +QA';
  const create=(member,prompt)=>pool.access.job(member,{agent:'main',prompt}).id;
  const cross=create(bob,keyword+' 他人资料');
  const roleJob=pool.create({agent:'copydesk',byRole:true,prompt:'回环示例',tag:'case-tag',skill:'story.edit'}).id;
  const ids=[];
  pool.transaction(()=>{
    for(let i=0;i<241;i++){
      const id=create(alice,keyword+' #'+i);
      ids.push(id);
      if(i%2===0)pool.action(id,'cancel');
    }
    const hidden=create(bob,'示例'.repeat(160)+'正文隐藏标识');
    pool.sql("UPDATE jobs SET status='succeeded',output=? WHERE id=?").run('结果隐藏标识',hidden);
    create(alice,'正常记录 retry-test');
    create(bob,'不应出现的记录 slow-query');
    create(alice,'<i>摘要转义</i>');
    for(const reviewed of [true,false]){
      const {id}=pool.create({agent:'archive',byRole:true,prompt:'历史派单示例'});
      pool.sql("UPDATE jobs SET status=?,node='archive-host',attempts=1 WHERE id=?").run(reviewed?'review':'cancelled',id);
      pool.sql("UPDATE routing SET assignedAgent='archive-worker' WHERE job=?").run(id);
      if(reviewed)pool.resolve(id,{expectedAttempt:1,note:'模拟核查已完成'},'admin');
    }
  });
  browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    env:{PATH:process.env.PATH,HOME:tmp,TMPDIR:tmp,XDG_CONFIG_HOME:tmp,XDG_CACHE_HOME:tmp},
    args:['--disk-cache-dir='+tmp,'--disable-background-networking','--no-first-run','--disable-sync','--no-default-browser-check']});
  const p=await browser.newPage({viewport:{width:1360,height:900},hasTouch:true,isMobile:true});
  p.setDefaultTimeout(7500);
  const errors=[];
  let failOnce=true,release,requests=0;
  const pendingResponse=new Promise(resolve=>{release=resolve});
  p.on('pageerror',event=>errors.push(event.name));
  p.on('dialog',dialog=>dialog.accept());
  const historyURL=url=>url.startsWith(base+'/api/jobs?');
  await p.route('**/*',async route=>{
    const url=route.request().url();
    if(!url.startsWith(base+'/'))return route.abort();
    if(historyURL(url)){
      requests++;
      const q=new URL(url).searchParams.get('q');
      if(q==='retry-test' && failOnce){
        failOnce=false;
        return route.abort();
      }
      if(q==='slow-query'){
        const old=await route.fetch();
        await pendingResponse;
        return route.fulfill({response:old});
      }
    }
    return route.continue();
  });
  const wait=selector=>p.waitForSelector(selector,{state:'visible'});
  const click=selector=>p.locator(selector).first().click();
  const count=()=>p.locator('#content tbody tr').count();
  const row=id=>'#content [data-action=job][data-id="'+id+'"]';
  const pager=direction=>'[data-action=jobHistory][data-id='+direction+']';
  const login=async token=>{
    await p.fill('#login [name=token]',token);
    await p.press('#login [name=token]','Enter');
    await wait('#shell');
    if(await p.evaluate(()=>page!=='jobs'))await click(await navTarget(p,'nav [href="#jobs"]'));
    await wait('#search');
    await p.waitForFunction(()=>page==='jobs');
  };
  const query=async action=>{
    const response=p.waitForResponse(r=>historyURL(r.url()));
    await action();
    const result=await response;
    assert.equal(result.status(),200);
    await p.waitForFunction(()=>!historyRequest && !!jobHistory && !historyFailure);
    return new URL(result.url()).searchParams;
  };
  const search=async text=>{
    await p.fill('#search',text);
    const q=await query(()=>p.press('#search','Enter'));
    assert.equal(q.get('q'),text);
  };
  const fits=async()=>{
    const issues=await p.evaluate(()=>{
      const items=[document.documentElement,...document.querySelectorAll('#filters,.jobPaging,.jobPaging .tools,.historyMessage,.jobNote,.table')];
      return items.filter(el=>el.clientWidth>0 && el.scrollWidth>el.clientWidth+2).map(el=>el.id||el.className);
    });
    assert.deepEqual(issues,[],'Horizontal overflow at '+p.viewportSize().width);
  };
  await p.goto(base+'/#jobs');
  await login(admin);
  assert.equal(await count(),200);
  await p.fill('#search','cp_'+'x'.repeat(43));
  assert.ok(await p.isDisabled('#searchHistory'));
  await p.press('#search','Enter');
  await p.fill('#search',keyword);
  await p.locator('#search').dispatchEvent('keydown',{key:'Enter',isComposing:true});
  assert.equal(requests,0,'drafts remain local until submit');
  assert.ok(await count()<200);
  const state=p.waitForResponse(r=>r.url()===base+'/api/state');
  await p.evaluate(()=>document.querySelector('#search').setSelectionRange(1,3));
  await state;
  await p.waitForFunction(()=>!syncing);
  assert.ok(await p.evaluate(()=>document.activeElement.id==='search' && document.activeElement.selectionStart===1 && document.activeElement.selectionEnd===3));
  assert.equal(requests,0);
  await query(()=>click('#searchHistory'));
  assert.equal(await count(),100);
  const firstLast=await p.locator('tbody tr td:first-child button').last().getAttribute('data-id');
  const second=await query(()=>click(pager('older')));
  assert.equal(second.get('q'),keyword);
  assert.equal(second.get('before'),firstLast);
  assert.equal(await count(),100);
  await query(()=>click(pager('older')));
  assert.equal(await count(),42);
  await wait(row(cross));
  await query(()=>click(pager('newer')));
  const status=await query(()=>p.selectOption('#status','cancelled'));
  assert.equal(status.get('status'),'cancelled');
  assert.equal(status.has('before'),false);
  await query(()=>click(pager('older')));
  assert.equal(await count(),21);
  assert.equal(await p.locator('.pill.cancelled').count(),21);
  await click('#clearHistory');
  assert.equal(await p.inputValue('#status'),'');
  assert.equal(await p.inputValue('#search'),'');
  assert.equal(await count(),200);
  console.log('PASS local draft, poll-safe selection, literal search, older/newer pages, status and reset');

  for(const text of ['COPYDESK','case-tag','story.edit',roleJob]){
    await search(text);
    await wait(row(roleJob));
    assert.equal(await count(),1);
  }
  for(const text of ['archive-host','archive-worker']){
    await p.fill('#search',text);
    assert.equal(await count(),1);
    await query(()=>p.press('#search','Enter'));
    assert.equal(await count(),1);
    assert.match(await p.innerText('#content'),/已核查结案/);
  }
  for(const text of ['正文隐藏标识','结果隐藏标识']){
    await search(text);
    assert.equal(await count(),0);
  }
  await search('<i>摘要转义</i>');
  assert.equal(await count(),1);
  assert.equal(await p.locator('tbody i').count(),0);
  await search('finance-order_109');
  assert.equal(await count(),0);
  await click('#requestLookup');
  const lookup=async value=>{
    await p.fill('#search',value);
    const request=await query(()=>p.press('#search','Enter'));
    assert.equal(request.get('appRequestId'),value);
    assert.ok(!request.has('q'));
  };
  await lookup('finance-order_109');
  assert.equal(await count(),0);
  await lookup('finance-Order_109');
  await wait(row(pending.id));
  assert.match(await p.innerText('tbody'),/原请求号 finance-Order_109/);
  await p.setViewportSize({width:320,height:650});
  await fits();
  await click('#clearHistory');
  assert.ok(!await p.isChecked('#requestLookup'));
  await p.setViewportSize({width:1360,height:900});
  await search('outside-app');
  await wait(row(pending.id));
  await click('[data-action=appReview]');
  await wait('.approvalText');
  assert.equal(await p.textContent('.approvalText'),full);
  await query(()=>click('[data-action=appReject]'));
  await wait('tbody .pill.cancelled');
  for(const [width,height] of [[320,640],[375,812],[390,844],[740,920],[844,390],[1024,768]]){
    await p.setViewportSize({width,height});await fits();
  }
  await p.setViewportSize({width:375,height:812});
  await p.fill('#search','retry-test');
  await p.tap('#searchHistory');
  await wait(pager('retryPage'));
  await fits();
  await query(()=>click(pager('retryPage')));
  assert.equal(await count(),1);
  console.log('PASS routing and application metadata, excerpt privacy, approval, escaping, mobile layout and retry');

  const held=p.waitForRequest(r=>historyURL(r.url()) && new URL(r.url()).searchParams.get('q')==='slow-query');
  await p.fill('#search','slow-query');
  await click('#searchHistory');
  await held;
  await click('#logout');
  const late=p.waitForResponse(r=>historyURL(r.url()) && new URL(r.url()).searchParams.get('q')==='slow-query');
  await login(alice.token);
  release();
  await late;
  assert.equal(await p.inputValue('#search'),'');
  await query(()=>click(pager('older')));
  await wait(row(ids[0]));
  await click(pager('latest'));
  await search(keyword);
  await query(()=>click(pager('older')));
  await query(()=>click(pager('older')));
  assert.equal(await count(),41);
  await wait(row(ids[0]));
  assert.ok(!(await p.content()).includes(cross));
  assert.ok(!(await p.content()).includes('slow-query'));
  await search('outside-app');
  assert.equal(await count(),0);
  await search(ids[1]);
  await wait(row(ids[1]));
  await query(()=>click('tbody [data-action=cancel]'));
  await wait('tbody .pill.cancelled');
  await fits();
  await click('#logout');
  await login(ops.token);
  assert.equal(await p.locator('#requestLookup').count(),0);
  await search('finance-order_109');
  assert.equal(await count(),0);
  await search('summarize');
  assert.doesNotMatch(await p.innerText('tbody'),/finance-Order_109/);
  await wait(row(pending.id));
  assert.equal(await p.locator('[data-action=appReview]').count(),0);
  await click('#logout');
  await login(viewer.token);
  assert.equal(await p.isVisible('#searchHistory'),false);
  assert.equal(await p.isVisible('#clearHistory'),false);
  const before=requests;
  const visibleId=await p.locator('tbody td:first-child button').first().getAttribute('data-id');
  await p.fill('#search',visibleId);
  assert.equal(await count(),1);
  await p.press('#search','Enter');
  await p.fill('#search','摘要转义');
  assert.equal(await count(),0);
  await p.fill('#search','main');
  assert.ok(await count()>0);
  assert.equal(requests,before);
  await click(await navTarget(p,'nav [href="#nodes"]'));
  await wait('nav [href="#nodes"][aria-current]');
  assert.equal(await p.inputValue('#search'),'');
  assert.equal(await p.getAttribute('#search','maxlength'),null);
  assert.deepEqual(errors,[]);
  console.log('PASS late-response isolation, employee-owned history and cancellation, operator search and viewer local-only search');
} finally {
  await browser?.close();
  server.closeAllConnections();
  server.close();
  rmSync(tmp,{recursive:true,force:true,maxRetries:3});
}
