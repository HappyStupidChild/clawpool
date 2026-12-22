// Private loopback controller, synthetic Mac identities and clock. Exercise
// actual claim/finish history. No browser action may mutate the workload.
import {launchPhone} from './phone-browser.mjs';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import assert from 'node:assert/strict';

const root=join(import.meta.dirname,'../.local/tmp');
mkdirSync(root,{recursive:true,mode:0o700});
const tmp=mkdtempSync(join(root,'load-'));
process.env.TMPDIR=tmp;
const key=()=>randomBytes(32).toString('base64url');
const desktop={width:1440,height:1138},phone={width:390,height:844},small={width:320,height:568};
const hour=3600000,day=24*hour,end=Date.parse('2027-04-22T18:00:00+08:00');
const nodes=Array.from({length:32},(_,i)=>'mini-'+String(i+1).padStart(2,'0'));
nodes[31]='standby-'.padEnd(64,'z');
const shared='writer',retired='archive-'.padEnd(64,'x'),members=[shared,'analyst','editor'];
const names=['上海编辑室','杭州内容中心','北京数字工坊','深圳设计组','成都产品组','广州企划组'];
const writerNames=['市场文案','技术文案'];
const peaks=[6,9,7,5,4,2,1,0,2,3,5,11,18,26,31,24,15,21,29,36,31,24,17,12];
const admin=key(),workers=Object.fromEntries(nodes.map(id=>[id,key()]));
let now=end-20*day,browser,base,priorJob;
const {server,pool,fleet}=createPoolServer({admin,workers,file:':memory:',clock:()=>now,recoveryEnv:{},accountingEnv:{}});
const issue=(id,role,extra={})=>pool.access.issue({id,role,...extra},master).token;
const operator=issue('shift','operator'),viewer=issue('observer','viewer');
const employee=issue('lin','employee',{agents:[shared],department:'编辑部'});
const prompt='合成指令正文',output='合成执行结果';
const privateFields=[admin,operator,viewer,employee,prompt,output,'private-machine-',...Object.values(workers)];
const safe=s=>privateFields.every(v=>!s.includes(v)&&!s.includes(encodeURIComponent(v)));
const mark=()=>pool.sql('SELECT id,node,status,attempts,updatedAt FROM jobs ORDER BY rowid').all();
const endpoint='/api/executions/load',historyPath='/api/executions/history';

function seed(){
  const payload=(i,running=[],agents=i===0?[...members,retired]:members)=>({
    id:nodes[i],instance:nodes[i],mock:false,slots:4,agents,running,tags:[],cpu:18,memory:35});
  function beat(i,current=false){
    const data=payload(i,[],current?members:undefined);
    fleet.heartbeat({...data,machine:{fingerprint:(i+1).toString(16).padStart(64,'0'),
      hostname:'private-machine-'+i,managed:true,ready:true,gateway:true,checkedAt:now,
      skills:[],agents:data.agents.map(id=>({id,skills:[],...(id===shared&&writerNames[i]?{name:writerNames[i]}:{})}))}});
  }
  function claim(i,agent){
    const pin=nodes[i],{id}=pool.create({pin,agent,prompt,timeoutSec:3600});
    const {job}=pool.claim(pin);
    assert.equal(job?.id,id);
    privateFields.push(job.lease);
    return {id,lease:job.lease};
  }
  // Keep leases renewed with real heartbeats while the synthetic clock moves.
  function batch(start,count,index){
    now=start;
    const running=new Map();
    for(let k=0;k<count;k++){
      const i=k%26;
      if(!running.has(i)){beat(i);running.set(i,[]);}
      const agent=index===0&&k===0?retired:k>=26?'analyst':shared;
      const finish=49-(i%10)*2-((index+k)%5)-Math.floor(k/26)*8;
      const run=claim(i,agent);
      if(agent===retired)priorJob=run.id;
      running.get(i).push({...run,finish,uncertain:k===2&&index===12});
    }
    for(let tick=1;running.size;tick++){
      now=start+tick*30000;
      for(const [i,runs] of running){
        for(const run of runs)if(run.finish===tick/2){
          pool.finish({id:nodes[i],jobId:run.id,lease:run.lease,output,...(run.uncertain?{uncertain:true}:{ok:true})});
        }
        const left=runs.filter(run=>run.finish>tick/2);
        if(!left.length){running.delete(i);continue;}
        running.set(i,left);
        assert.ok(!pool.heartbeat(payload(i,left)).invalidated);
      }
    }
  }
  pool.transaction(()=>{
    batch(end-16*day,1,-2);batch(end-3*day,2,-1);
    peaks.forEach((n,i)=>batch(end-day+i*hour+60000,n,i));
    now=end-10000;
    for(let i=0;i<nodes.length;i++){
      if(i===30)continue; // Registered, no first heartbeat or member list yet.
      beat(i,true);
      fleet.settings(nodes[i],{name:names[i]||'办公节点 '+(i+1),department:'编辑部'});
    }
    for(const i of [0,1])claim(i,'editor');
    now=end;
  });
}

const tab=(type,id)=>'[data-ld-'+type+'="'+id+'"]';
const bin=i=>tab('bin',i),metric=id=>tab('metric',id),period=id=>tab('period',id);
const view=id=>tab('view',id),filter=id=>tab('filter',id);
const row=(i,agent)=>'.ldRow[data-node="'+nodes[i]+'"]'+(agent?'[data-agent="'+agent+'"]':'');
const start={view:'nodes',filter:'all',sort:'busy',page:1,node:'',q:'',period:'24h'};

async function exercise(mobile){
  const p=await browser.newPage({viewport:mobile?phone:desktop,hasTouch:mobile,isMobile:mobile,
    timezoneId:'Asia/Shanghai',serviceWorkers:'block'});
  p.setDefaultTimeout(8000);
  const errors=[],queries=[],url=base+endpoint;
  let delayed=null,invalid=false,disconnected=false;
  p.on('pageerror',e=>errors.push(e.message));
  await p.route('**/*',async route=>{
    const req=route.request(),address=req.url(),path=new URL(address).pathname;
    if(!address.startsWith(base+'/')||!safe(address+' '+(req.postData()||''))||
       !(req.method()==='GET'||req.method()==='POST'&&[endpoint,historyPath].includes(path))){
      errors.push('Unexpected browser request '+path);return route.abort();
    }
    if(disconnected&&path==='/api/state')return route.abort();
    if(address===url){
      queries.push(req.postDataJSON());
      if(delayed||invalid){
        const hold=delayed;delayed=null;
        const response=await route.fetch({maxRedirects:0});
        if(hold){
          hold.start.resolve();await hold.release.promise;
          await route.fulfill({response});hold.done.resolve();return;
        }
        invalid=false;
        const json=await response.json();
        json.items[1]=json.items[0];
        return route.fulfill({response,json});
      }
    }
    return route.continue();
  });
  const click=s=>p.locator(s).first()[mobile?'tap':'click']();
  const wait=s=>p.locator(s).first().waitFor({state:'visible'});
  const hidden=s=>p.locator(s).first().waitFor({state:'hidden'});
  const text=s=>p.locator(s).first().innerText();
  const event=type=>p.evaluate(type=>window.dispatchEvent(new Event(type)),type);
  const go=hash=>p.evaluate(hash=>{location.hash=hash;},hash);
  const back=()=>p.evaluate(()=>history.back());
  const ready=()=>p.waitForFunction(()=>!syncing&&!submitting);
  const login=async token=>{
    await p.fill('#login [name=token]',token);
    await click('#login [type=submit]');await wait('#shell');await ready();
  };
  const fit=async label=>{
    const bad=await p.evaluate(()=>[document.documentElement,...document.querySelectorAll(
      '#workspace,#ldPage,#ldPage :is(form,section,article,div,button,label,span,a,h2)')]
      .filter(el=>el.clientWidth&&el.scrollWidth>el.clientWidth+2)
      .map(el=>[el.id||el.className||el.tagName,el.scrollWidth,el.clientWidth]));
    assert.deepEqual(bad,[],label+' overflow '+p.viewportSize().width);
  };
  async function query(trigger,patch={}){
    const [r]=await Promise.all([p.waitForResponse(url),typeof trigger==='string'?click(trigger):trigger()]);
    assert.equal(r.status(),200);
    assert.deepEqual(r.request().postDataJSON(),{...start,...patch});
    const data=await r.json();
    assert.ok(safe(JSON.stringify(data)));
    await wait('#ldSummary');await ready();
    assert.ok(safe(await text('#ldResults')));
    const rows=await p.locator('.ldRow').evaluateAll(els=>els.map(el=>[el.dataset.node,
      el.dataset.agent||null,Number(el.querySelector('.ldRank').textContent),el.querySelector('progress').value]));
    assert.deepEqual(rows,data.items.map((item,i)=>[item.node,item.agent,(data.page-1)*20+i+1,item.busyMs]));
    assert.equal(await p.locator('[data-ld-bin]').count(),data.series.length);
    return data;
  }
  async function delay(inspect){
    const hold=delayed={start:Promise.withResolvers(),release:Promise.withResolvers(),done:Promise.withResolvers()};
    let timer;
    try{
      await click('#ldRefresh');
      await Promise.race([hold.start.promise,new Promise((_,reject)=>{
        timer=setTimeout(()=>reject(Error('No delayed response')),8000);
      })]);
      await inspect();
    }finally{clearTimeout(timer);hold.release.resolve();}
    await hold.done.promise;await p.waitForTimeout(130);
  }
  async function screenshot(){
    if(!process.argv.includes('--screenshots')||process.argv.includes('--webkit'))return;
    await p.evaluate(async mobile=>{
      await document.fonts.ready;document.activeElement?.blur();
      if(mobile)document.querySelector('#ldSummary').scrollIntoView({block:'start'});
      else scrollTo(0,0);
    },mobile);
    await p.mouse.move(1,1);await p.waitForTimeout(350);
    await p.screenshot({path:join(import.meta.dirname,'../docs/images/load'+(mobile?'-mobile':'')+'.png')});
  }

  await p.goto(base+'/#overview');await login(admin);await wait('[data-load]');
  const all=await query('[data-load]');
  assert.deepEqual(all.counts,{all:32,used:26,unused:6,history:0});
  assert.equal(all.summary.active,2);assert.equal(all.summary.uncertain,1);
  assert.equal(all.summary.peak,36);assert.equal(all.summary.attempts,peaks.reduce((a,b)=>a+b,2));
  assert.deepEqual(all.series.map(b=>b.peak),peaks);
  await wait(bin(19)+'[aria-pressed=true]');
  await screenshot();await fit('initial report');
  if(mobile){await p.setViewportSize(small);await fit('narrow report');}
  else{
    for(const width of [1024,768]){
      await p.setViewportSize({width,height:900});await fit('tablet');
    }
    await p.setViewportSize(desktop);
  }
  const selected=i=>bin(i)+'[aria-pressed=true]';
  await click('#ldEarlier');await wait(selected(18));
  await click('#ldLater');await wait(selected(19));
  assert.match(await text('#ldPoint'),/峰值\s*36/);
  await click(bin(7));await wait(selected(7));assert.match(await text('#ldPoint'),/耗时\s*0 秒/);
  await p.press(bin(7),'ArrowRight');await wait(selected(8));
  await p.press(bin(8),'Home');await wait(selected(0));assert.ok(await p.isDisabled('#ldEarlier'));
  await p.press(bin(0),'End');await wait(selected(23));assert.ok(await p.isDisabled('#ldLater'));
  for(const name of ['attempts','workMs','peak']){
    await click(metric(name));await wait(metric(name)+'[aria-pressed=true]');
    const heights=await p.locator('[data-ld-bin] rect').evaluateAll(els=>els.map(e=>+e.getAttribute('height')));
    const values=all.series.map(b=>b[name]),high=Math.max(...values);
    assert.deepEqual(heights,values.map(n=>n?Math.max(1,n*100/high):0));
  }
  assert.equal(queries.length,1);
  const second=await query('#ldNext',{page:2});
  assert.equal(second.items.length,12);await fit('second page with long IDs');
  assert.ok(await p.isDisabled('#ldNext'));
  assert.equal(new Set([...all.items,...second.items].map(r=>r.node)).size,32);
  assert.deepEqual(second.summary,all.summary);
  // Reset changes #load/<node> back to #load. Both adjacent history entries
  // now have the same hash, so Back must restore page two on popstate alone.
  await query(row(31)+' .ldMembers',{node:nodes[31],view:'agents'});
  await fit('long ID member list');
  await query('#ldClear');
  assert.equal(new URL(p.url()).hash,'#load');
  const restored=await query(back,{page:2});
  assert.deepEqual(restored.items,second.items);
  await query('#ldPrev');
  const unused=await query(filter('unused'),{filter:'unused'});
  assert.equal(unused.total,6);assert.ok(unused.items.every(r=>!r.busyMs&&!r.attempts));
  assert.equal(unused.summary.peak,0);
  assert.equal(await text(row(30)+' .ldState'),'未报到');
  assert.equal(await p.locator(row(30)+' .ldMembers').count(),0);
  await click(row(30)+' .ldConnect');
  await wait('.cnRow[data-id="'+nodes[30]+'"] .cnMissing');
  await query(back,{filter:'unused'});
  assert.ok(await p.locator('[data-ld-bin] rect').evaluateAll(els=>els.every(el=>+el.getAttribute('height')===0)));
  const used=await query(filter('used'),{filter:'used'});
  assert.equal(used.total,26);assert.ok(used.items.every(r=>r.busyMs>0));
  await query(filter('all'));
  for(const sort of ['least','attempts','peak','busy']){
    const result=await query(()=>p.selectOption('#ldSort',sort),{sort});
    const score=row=>sort==='busy'?row.busyMs:sort==='least'?-row.busyMs:row[sort];
    assert.ok(result.items.every((r,i,a)=>!i||score(a[i-1])>=score(r)));
  }
  for(const [value,bins,more] of [['7d',28,2],['30d',30,3]]){
    const data=await query(period(value),{period:value});
    assert.equal(data.summary.attempts,all.summary.attempts+more);
    assert.equal(data.series.length,bins);await fit(value);
  }
  if(mobile){
    await p.setViewportSize({width:667,height:320});await fit('landscape');
    await p.setViewportSize(small);
  }
  // The node breakdown keeps the original period and sort. Back restores
  // the node filters, which must not be applied to the member roster.
  const ranked={period:'30d',sort:'peak',q:names[0]};
  await p.fill('#ldQ',ranked.q);
  await query(()=>p.selectOption('#ldSort',ranked.sort),ranked);
  const scopedMac=await query(filter('used'),{...ranked,filter:'used'});
  const breakdown=await query(row(0)+' .ldMembers',{period:'30d',sort:'peak',node:nodes[0],view:'agents'});
  assert.equal(breakdown.summary.attempts,scopedMac.summary.attempts);
  assert.equal(breakdown.counts.history,1);
  await query(back,{...ranked,filter:'used'});
  await query('#ldClear');
  console.log('PASS',mobile?'touch':'desktop','32 Macs, 3 intervals, charts, keyboard, rankings, idle devices and pagination');

  const byMember={view:'agents'},mac={...byMember,node:nodes[0]};
  const executions=async(trigger,node,agent)=>{
    const [r]=await Promise.all([p.waitForResponse(base+historyPath),click(trigger)]);
    assert.equal(r.status(),200);
    const scope=r.request().postDataJSON();
    assert.deepEqual([scope.node,scope.agent,scope.period],[node,agent,'']);
    const data=await r.json();
    assert.ok(data.items.length&&data.items.every(item=>item.node===node&&item.agent===agent));
    await wait('.exRow');await ready();
    assert.ok(safe(await text('#exPage')));
    return data;
  };
  const one=await query(row(0)+' .ldMembers',mac);
  assert.equal(new URL(p.url()).hash,'#load/'+nodes[0]);
  assert.equal(one.total,4);assert.equal(one.counts.history,1);
  assert.equal(one.summary.busyMs,all.items.find(r=>r.node===nodes[0]).busyMs);
  assert.ok(one.summary.workMs>one.summary.busyMs);
  assert.equal(await p.locator(row(0,retired)+' .ldName a').count(),0);
  await fit('retired agent');
  assert.equal((await executions(row(0,retired)+' .ldExecutions',nodes[0],retired)).items[0].id,priorJob);
  await query(back,mac);await query(back);
  await query(view('agents'),byMember);
  const old=await query(filter('history'),{...byMember,filter:'history'});
  assert.deepEqual(old.items.map(item=>item.agent),[retired]);
  await query(filter('all'),byMember);
  for(const [i,q] of writerNames.entries()){
    await p.fill('#ldQ',q);
    const found=await query(()=>p.press('#ldQ','Enter'),{...byMember,q});
    assert.deepEqual(found.items.map(r=>[r.node,r.agent,r.agentName]),[[nodes[i],shared,q]]);
    assert.equal(await text(row(i,shared)+' .ldName a'),q+'（'+shared+'）');
  }
  const keyword={...byMember,q:'WRITER'};
  await p.fill('#ldQ','  WRITER  ');await hidden('#ldSummary');
  const named=await query(()=>p.press('#ldQ','Enter'),keyword);
  assert.equal(named.total,31);
  assert.ok(named.items.every(item=>item.agent===shared));
  assert.equal(new Set(named.items.map(item=>item.node)).size,20);
  const next=await query('#ldNext',{...keyword,page:2}),actual=next.items.find(r=>r.attempts>0);
  await click(metric('workMs'));
  await executions(row(nodes.indexOf(actual.node),shared)+' .ldExecutions',actual.node,shared);
  await query(back,{...keyword,page:2});
  await wait(metric('workMs')+'[aria-pressed=true]');
  assert.equal(await p.inputValue('#ldQ'),keyword.q);
  assert.ok(!await p.evaluate(()=>JSON.stringify([location.href,history.state,sessionStorage,localStorage]).includes('WRITER')));
  await p.fill('#ldNode',nodes[1]);
  const match=await query('#ldSubmit',{...keyword,node:nodes[1]});
  assert.deepEqual(match.items.map(r=>[r.node,r.agent]),[[nodes[1],shared]]);
  await query('#ldClear');
  console.log('PASS same agent on different Macs, retired member, execution history and restored query, metric and page');
  const shortcut='[data-quick-kind=feature][data-quick-id=load]';
  await click('#ldBack');await wait('[data-load]');
  assert.equal(new URL(p.url()).hash,'#nodes');
  await query('[data-load]');
  await go('nodes/'+nodes[0]);await wait('[data-load][href="#load/'+nodes[0]+'"]');
  await query('[data-load]',mac);
  await click('#ldBack');await wait('[data-load]');
  await click('#quickOpen');await p.fill('#quickQ','负载分析');
  await query(shortcut);
  const before=queries.length;
  for(const [field,value] of [['Q','x'.repeat(121)],['Q','cp_'+'x'.repeat(43)],['Node','invalid/01']]){
    await p.fill('#ld'+field,value);await click('#ldSubmit');
    await wait('#ldError');await hidden('#ldRows');
    assert.equal(await p.inputValue('#ld'+field),'');
  }
  await go('load/invalid/path');
  await p.waitForFunction(()=>location.hash==='#load'&&document.querySelector('#ldRetry'));
  await hidden('#ldRows');
  assert.equal(queries.length,before);
  await query('#ldClear');
  invalid=true;await click('#ldRefresh');await wait('#ldRetry');await hidden('#ldRows');
  await query('#ldRetry');
  await p.fill('#ldQ','未接入设备');
  const empty=await query('#ldSubmit',{q:'未接入设备'});
  assert.equal(empty.total,0);await hidden('.ldRow');await fit('empty report');
  await query('#ldClear');
  await delay(()=>p.fill('#ldQ',names[1]));
  await hidden('#ldRows');
  const scoped=await query('#ldSubmit',{q:names[1]});
  assert.deepEqual(scoped.items.map(r=>r.node),[nodes[1]]);
  console.log('PASS overview, nodes, Mac and quick links, private input rejection, malformed results and dirty queries');

  await delay(async()=>{
    disconnected=true;
    await event('offline');await wait('#warning');await hidden('#ldRows');
  });
  await hidden('#ldSummary');await ready();
  disconnected=false;
  await query(()=>event('online'),{q:names[1]});await hidden('#warning');
  // A bare pagehide leaves document.hidden false in automation. A real
  // backgrounded tab must not resume polling while its old reply arrives.
  const visible=show=>p.evaluate(show=>{
    if(show)delete document.hidden;
    else Object.defineProperty(document,'hidden',{configurable:true,value:true});
    document.dispatchEvent(new Event('visibilitychange'));
  },show);
  await delay(async()=>{await visible(false);await event('pagehide');});
  await hidden('#ldRows');await ready();
  await query(()=>visible(true),{q:names[1]});
  await delay(async()=>{
    await p.evaluate(()=>signOut());
    await query(()=>login(operator));
  });
  assert.equal(await p.inputValue('#ldQ'),'');
  assert.equal(await p.locator('.ldRow').count(),20);
  assert.ok(!(await text('#ldResults')).includes('检查网络'));
  await query(row(0)+' .ldMembers',mac);
  await query(filter('history'),{...mac,filter:'history'});
  await executions(row(0,retired)+' .ldExecutions',nodes[0],retired);
  await query(back,{...mac,filter:'history'});
  const count=queries.length;
  for(const token of [viewer,employee]){
    await p.evaluate(()=>signOut());await login(token);await go('load');
    await p.waitForFunction(()=>pool&&!canOperate()&&page!=='load');
    assert.equal(await p.locator('#ldPage,[data-load]').count(),0);
    await click('#quickOpen');await p.fill('#quickQ','负载分析');
    assert.equal(await p.locator(shortcut).count(),0);
    await p.evaluate(()=>renderLoad());await hidden('#ldPage');
    assert.equal(await p.evaluate(()=>loadHistory.size),0);
  }
  assert.equal(queries.length,count);
  console.log('PASS delayed loads after disconnect, background and account switch, viewer and employee excluded');
  assert.deepEqual(errors,[]);
  await p.close();
}

try{
  seed();
  server.listen(0,'127.0.0.1');await once(server,'listening');
  base='http://127.0.0.1:'+server.address().port;
  const before=mark();
  browser=await launchPhone(tmp);
  await exercise(false);await exercise(true);
  assert.deepEqual(mark(),before);
}finally{
  await browser?.close();server.closeAllConnections();
  await new Promise(resolve=>server.close(resolve));
  rmSync(tmp,{recursive:true,force:true,maxRetries:3});
}
