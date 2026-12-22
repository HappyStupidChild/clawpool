// Real loopback controller and synthetic identities. The browser may follow
// links and read metadata or details. No Worker or model runs in this exercise.
import {launchPhone} from './phone-browser.mjs';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';
import {releaseVersion} from '../lib/protocol.mjs';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import assert from 'node:assert/strict';

const root=join(import.meta.dirname,'../.local/tmp');
mkdirSync(root,{recursive:true,mode:0o700});
const tmp=mkdtempSync(join(root,'quick-'));
process.env.TMPDIR=tmp;
const key=()=>randomBytes(32).toString('base64url');
const desktop={width:1280,height:800},phone={width:390,height:790},small={width:320,height:568};
const nodes=['mini-01','mini-02','mini-03','mini-04'];
const names=['上海编辑室','杭州简报组 · Brief','深圳数据中心','北京创意中心'];
const department='内容运营部',target='office-review',appId='weekly-hub',requestId='Sales-Q4_108';
const prompt='仅在详情中显示的模拟正文',other='其他账号的任务正文',appPrompt='演练应用请求原文';
const description='仅供应用接入管理员核对的说明';
const long='helper-'.padEnd(64,'x');
const servers=[];
let browser;

async function fixture(){
  let now=Date.parse('2027-04-22T10:35:40+08:00');
  const admin=key(),workers=Object.fromEntries(nodes.map(id=>[id,key()]));
  const {server,pool,fleet,apps}=createPoolServer({admin,workers,file:':memory:',clock:()=>now,
    accountingEnv:{},recoveryEnv:{}});
  servers.push(server);
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  const secrets=[admin,...Object.values(workers),prompt,other,appPrompt,description,'private-host-','test-private-result'];
  const clean=value=>secrets.every(secret=>!value.includes(secret)&&!value.includes(encodeURIComponent(secret)));
  const issue=(id,role)=>{
    const grant=role==='employee'?{department,agents:['daily',target],roles:[target]}:{};
    const {token}=pool.access.issue({id,role,...grant},master);
    secrets.push(token);
    return token;
  };
  const employee=issue('lin-xia','employee'),operator=issue('shift','operator'),viewer=issue('reader','viewer');
  issue('zhou-wei','employee');
  const rosters=[['writer','editor'],['writer','translator'],['brief','analyst'],['designer']];
  const beat=(i,agents)=>{
    const id=nodes[i];
    fleet.heartbeat({id,instance:'fixture-'+id,workerVersion:releaseVersion,mock:false,
      agents,slots:3,tags:['office'],memory:30+i*4,cpu:16+i*3,running:[],machine:{
        fingerprint:String(i+1).repeat(64),hostname:'private-host-'+i,ready:true,gateway:true,managed:true,
        checkedAt:now,skills:[],agents:agents.map(id=>({id,...(id==='writer'?{name:'中文撰稿'}:{}),skills:[]}))
      }});
  };
  for(const [i,id] of nodes.entries()){
    beat(i,rosters[i]);
    fleet.settings(id,{name:names[i],department:i===2?'数据分析部':department});
    if(i<2)fleet.agentSettings(id,'writer',{roles:['brief'],limit:2,paused:false},master.id);
  }
  const app=(id,name,capability)=>{
    const {token}=apps.issue({id,name,maxActive:150,dailyLimit:150,capabilities:[{
      id:capability,description,nodes:nodes.slice(0,2),agent:'writer',approval:true
    }]});
    secrets.push(token);
    return apps.authenticate('Bearer '+token);
  };
  const weekly=app(appId,'周报工作台','brief'),sales=app('sales-desk','销售工作台','summary');
  const helpers=Array.from({length:23},(_,i)=>'helper-'+(i+1)).concat(long);
  const extend=()=>{
    beat(3,['designer',...helpers]);
    fleet.settings(nodes[3],{name:'标记 <b>field-test</b>',department});
    // Both same-number requests must fall outside the 100-item approval
    // preview as well as the recent jobs on the dashboard.
    for(let i=0;i<100;i++)apps.submit(weekly,{requestId:'early-'+i,capability:'brief',prompt:appPrompt});
    now++;
    const requests=[weekly,sales].map(app=>apps.submit(app,{requestId,capability:app.capabilities[0].id,prompt:appPrompt}));
    const own=pool.access.identity('lin-xia'),peer=pool.access.identity('zhou-wei');
    const foreign=pool.access.job(peer,{agent:target,prompt:other});
    const jobs=[];
    // The interesting rows should be older than even the employee's 200-row
    // dashboard. Only the explicit search can find them.
    pool.transaction(()=>{
      for(let i=0;i<22;i++){
        now++;
        const byRole=i%2===0;
        const job=pool.access.job(own,{agent:target,byRole,prompt});
        jobs.push({id:job.id,byRole});
      }
      for(let i=0;i<201;i++){
        now++;
        const {id}=pool.access.job(own,{agent:'daily',prompt});
        pool.action(id,'cancel');
      }
    });
    return {jobs,foreign,requests};
  };
  const marker=()=>({
    jobs:pool.sql('SELECT id,status,attempts,node FROM jobs ORDER BY id').all(),
    apps:pool.sql('SELECT id,lastUsedAt,dailyLimit,maxActive FROM apps ORDER BY id').all(),
    nodes:pool.nodes().map(n=>[n.id,n.paused,n.maintenance,n.active]),
    audit:pool.sql('SELECT count(*) n FROM audits').get().n
  });
  return {base,admin,operator,viewer,employee,clean,marker,extend,helpers};
}

const jobRows='[data-quick-kind="job"]';
const row=(kind,id,node)=>'[data-quick-kind="'+kind+'"][data-quick-id="'+id+'"]'+(node?'[data-quick-node="'+node+'"]':'');
const mode=kind=>'[data-quick-mode="'+kind+'"]';
async function timed(promise){
  let timer;
  try{
    return await Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Lookup timeout')),8000);})]);
  }finally{clearTimeout(timer);}
}
async function exercise(mobile){
  const {base,admin,operator,viewer,employee,clean,marker,extend,helpers}=await fixture();
  const p=await browser.newPage({viewport:mobile?phone:desktop,hasTouch:mobile,isMobile:mobile,
    timezoneId:'Asia/Shanghai',serviceWorkers:'block'});
  p.setDefaultTimeout(8500);
  const url=base+'/api/jobs/lookup',errors=[],reads=[];
  let fail=false,delayed=null,offline=false;
  p.on('pageerror',e=>errors.push(e.message));
  await p.route('**/*',async route=>{
    const req=route.request(),address=req.url();
    if(!address.startsWith(base+'/')){errors.push('Off-origin request');return route.abort();}
    if(!clean(address+' '+(req.postData()||''))||address.includes(requestId)||address.startsWith(url+'?'))
      errors.push('Search query or private data sent in unexpected request');
    if(offline&&address===base+'/api/state')return route.abort();
    if(req.method()==='POST'&&address===url){
      reads.push(req.postDataJSON());
      if(fail){fail=false;return route.abort();}
    }else if(req.method()==='POST'&&address===base+'/api/jobs/results'){
      if(JSON.stringify(req.postDataJSON())!==JSON.stringify({page:1,q:'',period:'',source:'',starred:false,warning:'any'}))
        errors.push('Unexpected results filter');
    }else if(req.method()!=='GET'){
      errors.push('Unexpected write '+new URL(address).pathname);return route.abort();
    }
    if(delayed?.url===address){
      const hold=delayed;delayed=null;
      const reply=await route.fetch({maxRedirects:0});
      hold.arrived.resolve(reply.ok());await hold.release.promise;
      await route.fulfill({response:reply});hold.done.resolve();return;
    }
    return route.continue();
  });
  const click=s=>p.locator(s).first()[mobile?'tap':'click']();
  const wait=s=>p.locator(s).first().waitFor({state:'visible'});
  const hidden=s=>p.locator(s).first().waitFor({state:'hidden'});
  const ready=()=>p.waitForFunction(()=>!syncing&&!submitting);
  const navigate=hash=>p.evaluate(hash=>{location.hash=hash;},hash);
  const event=type=>p.evaluate(type=>window.dispatchEvent(new Event(type)),type);
  const login=async token=>{
    await p.fill('#login [name=token]',token);await click('#login [type=submit]');await wait('#shell');await ready();
  };
  const fit=async label=>{
    const bad=await p.evaluate(()=>[document.documentElement,...document.querySelectorAll(
      '.topbar,.foot,#quickOpen,#quickDialog[open],#quickDialog[open] :is(form,div,p,section,button,a,small,span,b,strong,label,ul,li)')]
      .filter(e=>e.clientWidth&&e.scrollWidth>e.clientWidth+2).map(e=>[e.id||e.className||e.tagName,e.scrollWidth,e.clientWidth]));
    assert.deepEqual(bad,[],label+' overflows at '+p.viewportSize().width);
  };
  const shot=async()=>{
    if(!process.argv.includes('--screenshots'))return;
    if(!mobile){await p.keyboard.press('ArrowDown');await p.keyboard.press('ArrowDown');}
    await p.mouse.move(1,1);await p.waitForTimeout(420);
    assert.ok(clean(await p.innerText('body')));
    await p.screenshot({path:join(import.meta.dirname,'../docs/images/quick'+(mobile?'-mobile':'')+'.png')});
  };
  const open=async()=>{
    await click('#quickOpen');await wait('#quickDialog[open]');await wait('#quickQ');
    assert.equal(await p.inputValue('#quickQ'),'');
  };
  const close=async()=>{await click('#quickClose');await hidden('#quickDialog');};
  const fill=q=>p.fill('#quickQ',q);
  const checkModes=async allowed=>{
    for(const kind of ['local','job','request'])assert.equal(await p.isVisible(mode(kind)),allowed.includes(kind),kind);
  };
  const shown=()=>p.locator(jobRows).evaluateAll(rows=>rows.map(el=>el.dataset.quickId));
  const lookup=async(q,mode='job',page=1,trigger='#quickSubmit')=>{
    const expected={q,mode,page};
    const [reply]=await Promise.all([p.waitForResponse(r=>r.url()===url),
      typeof trigger==='string'?click(trigger):trigger()]);
    assert.equal(reply.status(),200);
    assert.deepEqual(reply.request().postDataJSON(),expected);
    const body=await reply.json();
    assert.ok(clean(JSON.stringify(body)));
    assert.equal(body.page,page);assert.equal(body.pageSize,20);
    assert.equal(body.mode,mode);
    if(body.items.length)await wait(row('job',body.items[0].id));
    else await p.waitForFunction(()=>document.querySelector('#quickStatus')?.textContent.includes('未找到'));
    assert.deepEqual(await shown(),body.items.map(j=>j.id));
    assert.ok(clean(await p.textContent('#quickDialog')));
    return body;
  };
  const delay=async(inspect,id)=>{
    const hold=delayed={url:id?base+'/api/jobs/'+id:url,
      arrived:Promise.withResolvers(),release:Promise.withResolvers(),done:Promise.withResolvers()};
    try{await click(id?row('job',id):'#quickSubmit');assert.ok(await timed(hold.arrived.promise));await inspect();}
    finally{hold.release.resolve();}
    await timed(hold.done.promise);await p.waitForTimeout(100);
  };
  const detail=async(id,expected)=>{
    await click(row('job',id));await hidden('#quickDialog');
    await wait('#detail[open]');
    await p.waitForFunction(id=>document.querySelector('#detailBody').textContent.includes(id),id);
    const text=await p.innerText('#detailBody');
    assert.ok(text.includes(id)&&text.includes(expected));
    await click('#detail .dialogHead button');await hidden('#detail');
    await p.waitForFunction(()=>!document.querySelector('#detailBody').childElementCount);
  };
  const fresh=async()=>{
    assert.ok(await p.isHidden('#quickDialog'));
    assert.deepEqual(await shown(),[]);
    assert.ok(!(await p.evaluate(()=>document.getElementById('quickQ')?.value)));
  };

  const jump=async(selector,hash,visible)=>{
    await click(selector);await hidden('#quickDialog');
    await p.waitForFunction(hash=>location.hash==='#'+hash,hash);
    await wait(visible);
  };
  const before=marker();
  await p.goto(base+'/#nodes');await login(admin);
  await fit('top bar');await open();
  await checkModes(['local','job','request']);
  await wait(row('feature','enroll'));
  await fit('suggestions');
  await fill('试单覆盖');
  await jump(row('feature','trialCoverage'),'nodes','#tcView');
  assert.equal(await p.isDisabled('#rdReview'),true);
  await click('#rdClose');await hidden('#readinessDialog');
  await open();await fill('空白');
  await jump(row('feature','resultAttention'),'results/?warning=any','#rsAttention');
  await open();await fill('brief');
  await wait(row('node',nodes[1]));
  await wait(row('app',appId));
  await wait(row('agent','brief',nodes[2]));
  for(const id of nodes.slice(0,2))await wait(row('agent','writer',id));
  await fit('cross-category results');await shot();
  if(mobile)await p.setViewportSize(small);
  await fit('small phone');
  await p.evaluate(()=>document.querySelector('#quickQ').setSelectionRange(1,3));
  await p.evaluate(()=>refresh(false));
  assert.deepEqual(await p.evaluate(()=>{
    const q=document.querySelector('#quickQ');return [q.value,q.selectionStart,q.selectionEnd];
  }),['brief',1,3]);
  await fill('中文撰稿');
  for(const id of nodes.slice(0,2)){
    const result=row('agent','writer',id);
    await wait(result);
    const label=await p.innerText(result);
    assert.ok(label.includes('中文撰稿（writer）')&&label.includes(id)&&label.includes(names[nodes.indexOf(id)]));
  }
  await fit('same display name and ID on different Macs');
  await fill('中文撰稿 杭州');
  await hidden(row('agent','writer',nodes[0]));
  await jump(row('agent','writer',nodes[1]),'nodes/mini-02/agents/writer','.agentPanel h2');
  assert.equal(await p.innerText('.agentPanel h2'),'中文撰稿（writer）');
  await open();await fill('上海');
  await jump(row('node',nodes[0]),'nodes/mini-01','.machineTitle h2');
  assert.equal(await p.innerText('.machineTitle h2'),names[0]);
  await open();await fill('BRIEF');
  await jump(row('app',appId),'apps/'+appId,'.appIdentity');
  assert.ok((await p.innerText('.appIdentity')).includes(appId));

  await open();await fill('Dify');await wait(row('feature','apps'));
  await click(row('feature','guide'));await wait('#editor[open] #platformMode');await hidden('#quickDialog');
  assert.equal(await p.inputValue('#platformMode'),'mcp');
  await click('#editor .dialogHead button');await hidden('#editor');

  if(!mobile){
    await p.keyboard.press('Control+k');await wait('#quickDialog[open]');
    await p.waitForFunction(()=>document.activeElement.id==='quickQ');
    await fill('接入诊断');await wait(row('feature','connections'));
    await p.dispatchEvent('#quickQ','keydown',{key:'Enter',isComposing:true});
    assert.equal(await p.isVisible('#quickDialog'),true);
    await p.keyboard.press('ArrowDown');await p.keyboard.press('Enter');
    await hidden('#quickDialog');await wait('#cnPage');
    await p.keyboard.press('Meta+k');await wait('#quickDialog[open]');
    await p.keyboard.press('Escape');await hidden('#quickDialog');
  }
  await open();await fill('接入设备');
  await click(row('feature','enroll'));await wait('#enrollForm');
  await p.keyboard.press('Control+k');await hidden('#quickDialog');
  await click('#enroll [data-action=close]');await hidden('#enroll');
  await navigate('nodes');await wait('#cvNodes');
  assert.deepEqual(marker(),before);
  const {jobs,foreign,requests}=extend();
  const after=marker();
  await p.evaluate(()=>refresh(false));
  assert.ok(await p.evaluate(id=>pool.jobs.length===200&&!pool.jobs.some(j=>j.id===id),jobs[0].id));
  await open();await fill('field-test');await wait(row('node',nodes[3]));
  assert.ok((await p.innerText(row('node',nodes[3]))).includes('<b>field-test</b>'));
  await fill('helper-');await wait('#quickNext');
  const first=await p.locator('[data-quick-kind="agent"]').evaluateAll(a=>a.map(e=>e.dataset.quickId));
  assert.equal(first.length,20);
  await fit('long list');
  await click('#quickNext');await wait('#quickPrev');
  const second=await p.locator('[data-quick-kind="agent"]').evaluateAll(a=>a.map(e=>e.dataset.quickId));
  assert.deepEqual([...first,...second].sort(),[...helpers].sort());
  await click('#quickPrev');await wait(row('agent',first[0],nodes[3]));
  await fill(long);await wait(row('agent',long,nodes[3]));
  if(!mobile){
    for(const width of [365,390,560,668,740,741,768,820,1024,1080,1081,1150,1280,1321,1322]){
      await p.setViewportSize({width,height:760});
      await fit('top bar and long result');
    }
    await p.setViewportSize(desktop);
  }else{
    await p.setViewportSize({width:667,height:320});await fit('landscape');
    await p.setViewportSize(small);
  }
  await click('#quickClear');
  assert.equal(await p.inputValue('#quickQ'),'');
  await fill('  OFFICE-REVIEW  ');
  await click(mode('job'));await wait('#quickSubmit');
  assert.equal((await p.inputValue('#quickQ')).trim(),'OFFICE-REVIEW');
  await p.dispatchEvent('#quickQ','keydown',{key:'Enter',isComposing:true});
  assert.deepEqual(reads,[]);
  const address=p.url();
  const firstJobs=await lookup('OFFICE-REVIEW');
  assert.equal(firstJobs.total,23);
  assert.equal(firstJobs.items.length,20);
  await fit('older jobs');
  const older=await lookup('OFFICE-REVIEW','job',2,'#quickNext');
  assert.equal(older.items.length,3);
  const all=[...firstJobs.items,...older.items];
  assert.deepEqual(all.map(j=>j.id),[...jobs].reverse().map(j=>j.id).concat(foreign.id));
  assert.deepEqual(all.slice(0,22).map(j=>j.byRole),[...jobs].reverse().map(j=>j.byRole));
  await lookup('OFFICE-REVIEW','job',1,'#quickPrev');
  assert.equal(p.url(),address);
  await fill(jobs[0].id);await hidden(jobRows);
  const exact=await lookup(jobs[0].id,'job',1,()=>p.press('#quickQ','Enter'));
  assert.equal(exact.total,1);
  await detail(jobs[0].id,prompt);
  assert.equal(p.url(),address);
  await open();await click(mode('job'));await fill(jobs[0].id);
  await lookup(jobs[0].id);await click(row('job',jobs[0].id));
  await click('#detail [data-action=attempts]');await wait('#runsList .runsEmpty');
  await event('pagehide');
  assert.equal(await p.locator('#attemptsDialog,#detail[open]').count(),0);
  assert.equal(await p.textContent('#detailBody'),'');
  await open();await click(mode('job'));await fill(jobs[0].id);
  await lookup(jobs[0].id);
  await delay(async()=>{
    await wait('#detail[open]');await click('#detail .dialogHead button');await hidden('#detail');await open();
  },jobs[0].id);
  await wait('#quickDialog[open]');assert.ok(await p.isHidden('#detail'));
  assert.equal(await p.innerText('#detailBody'),'');await close();

  await open();await click(mode('request'));await fill(requestId.toLowerCase());
  assert.equal((await lookup(requestId.toLowerCase(),'request')).total,0);
  await fill(requestId);
  const byRequest=await lookup(requestId,'request');
  assert.equal(byRequest.total,2);
  assert.deepEqual(byRequest.items.map(r=>r.id).sort(),requests.map(r=>r.id).sort());
  for(const item of byRequest.items){
    const text=await p.innerText(row('job',item.id));
    assert.ok(text.includes(item.appId)&&text.includes(item.capability));
  }
  await fit('shared request ID');assert.equal(p.url(),address);
  await detail(requests[0].id,appPrompt);
  for(const item of byRequest.items){
    assert.ok(await p.evaluate(id=>pool.appApprovals.length===100&&
      !pool.appApprovals.some(j=>j.id===id)&&!pool.jobs.some(j=>j.id===id),item.id));
    await open();await click(mode('request'));await fill(requestId);await lookup(requestId,'request');
    await click(row('job',item.id));await click('#detail [data-action=appReview]');
    await wait('#apReview');await hidden('#detail');
    const review=await p.innerText('#apReview');
    for(const value of [item.id,item.appId,item.capability,requestId])assert.ok(review.includes(value));
    assert.equal(await p.isDisabled('#save'),true);
    await click('#editor .dialogHead button');await hidden('#editor');await ready();
  }
  assert.ok(!(await p.evaluate(()=>JSON.stringify([localStorage,sessionStorage]))).includes(requestId));

  await open();await click(mode('job'));
  const readCount=reads.length;
  await fill('cp_'+'x'.repeat(43));await p.press('#quickQ','Enter');
  await fill('中文');await p.press('#quickQ','Enter');
  await fill(target);
  assert.equal(reads.length,readCount);
  fail=true;await click('#quickSubmit');await wait('#quickError');await hidden(jobRows);
  await lookup(target);
  await delay(async()=>{await fill('other');await hidden(jobRows);});
  assert.deepEqual(await shown(),[]);
  await fill(target);
  await delay(close);await fresh();
  await open();await click(mode('job'));await fill(target);
  await delay(async()=>{offline=true;await event('offline');await wait('#warning');});
  await fresh();await ready();offline=false;await event('online');await hidden('#warning');
  await open();await fill('mini-01');
  await event('pagehide');await fresh();
  await p.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true})));
  await ready();

  const switchAccount=async token=>{
    await p.evaluate(()=>signOut());await login(token);await fresh();
  };
  await open();await click(mode('request'));await fill(requestId);
  await delay(()=>switchAccount(operator));await fresh();
  await open();await checkModes(['local','job']);
  await fill('brief');await wait(row('agent','brief',nodes[2]));await hidden('[data-quick-kind="app"]');
  await fill('补测');await wait(row('feature','trialCoverage'));
  await fill('授权覆盖');await hidden(row('feature','coverage'));
  await fill('Dify');await hidden(row('feature','guide'));
  await click(mode('job'));await fill(target);
  assert.equal((await lookup(target)).total,23);
  await close();
  await switchAccount(viewer);
  await open();await checkModes([]);
  await fill('brief');await wait(row('node',nodes[1]));await wait(row('agent','brief',nodes[2]));
  await fill('试单覆盖');await hidden(row('feature','trialCoverage'));
  await fill('核对结果');await hidden(row('feature','resultAttention'));
  await hidden('[data-quick-kind="app"]');await fill('接入设备');await hidden(row('feature','enroll'));
  await close();
  await switchAccount(employee);
  await open();await fill('核对结果');
  await jump(row('feature','resultAttention'),'results/?warning=any','#rsAttention');
  for(const byRole of [true,false]){
    await open();await checkModes(['local','job']);
    await fill('试单覆盖');await hidden(row('feature','trialCoverage'));
    await fill('brief');
    assert.equal(await p.locator('#quickRows :is([data-quick-kind="node"],[data-quick-kind="agent"],[data-quick-kind="app"])').count(),0);
    await fill(target);
    const route=row('target',target)+'[data-quick-role="'+byRole+'"]';
    await click(route);await wait('#composer[open]');await hidden('#quickDialog');
    assert.equal(await p.inputValue('#jobForm [name=agent]'),target);
    assert.equal(await p.inputValue('#jobForm [name=byRole]'),byRole?'role':'agent');
    await p.keyboard.press('Control+k');await hidden('#quickDialog');
    await click('#composer [data-action=close]');await hidden('#composer');
  }
  await open();await click(mode('job'));await fill(foreign.id);
  assert.equal((await lookup(foreign.id)).total,0);
  await fill(target);
  assert.equal((await lookup(target)).total,22);
  const oldPersonal=await lookup(target,'job',2,'#quickNext');
  assert.deepEqual(oldPersonal.items.map(j=>j.id),[jobs[1].id,jobs[0].id]);
  await detail(jobs[0].id,prompt);
  await hidden('#pgDetail');
  const employeeView=await p.innerText('body');
  for(const part of [other,appPrompt,appId,requestId,...nodes])assert.ok(!employeeView.includes(part),'cross-account disclosure');
  assert.deepEqual(marker(),after);assert.deepEqual(errors,[]);
  await p.close();
}

try{
  browser=await launchPhone(tmp);
  await exercise(false);await exercise(true);
  console.log('快速查找通过。桌面与 320px 触控、键盘与输入法、跨入口定位、历史任务、同号应用请求、四类账号隔离、断线与延迟响应。');
}finally{
  await browser?.close();
  for(const server of servers){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
  rmSync(tmp,{recursive:true,force:true,maxRetries:3});
}
