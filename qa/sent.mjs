// Loopback only. All jobs, the competing operator, Worker and clock are synthetic.
// Delay real HTTP responses and reopen the account in a clean browser context.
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
const tmp=mkdtempSync(join(root,'sent-'));
process.env.TMPDIR=tmp;
const servers=[];
const secret=()=>randomBytes(32).toString('base64url');
const desktop={width:1440,height:1032},phone={width:390,height:844},small={width:320,height:658};
const endpoint='jobs/sent',row=id=>'.stRow[data-id="'+id+'"]',open=id=>row(id)+' .stOpen';
const bodyText='整理最近的门店订单，核对待补货数量，列出优先处理的三家门店。';
const output='示例数据中的南园店、星桥店和湖滨店需要补货。';
const title='华东补货单 · 复核 04',peerTitle='另一位同事的私人标题',clockBase=Date.parse('2027-04-19T10:30:00+08:00');
let browser;

async function fixture(mobile){
  let now=clockBase-10*86400000,serial=0;
  const admin=secret(),worker=secret(),node='private-worker',agent='main';
  const {server,pool,fleet,jobInputs}=createPoolServer({file:':memory:',admin,workers:{[node]:worker},
    clock:()=>now,accountingEnv:{},recoveryEnv:{}});
  servers.push(server);
  const issue=(id,role,scope={})=>pool.access.issue({id,role,...scope},master).token;
  const scope={department:'零售运营部',agents:[agent,'translate'],roles:['brief']};
  const employee=issue('editor','employee',scope),operator=issue('shift','operator');
  const viewer=issue('viewer','viewer'),other=issue('peer','employee',scope);
  const user=mobile?employee:admin;
  const owner=pool.access.identity(mobile?'editor':'admin');
  const peer=pool.access.identity('peer');
  const tokens=[admin,worker,employee,operator,viewer,other];
  const beat=()=>fleet.heartbeat({id:node,instance:'fixture',mock:false,slots:4,running:[],
    tags:[],agents:[agent,'translate'],memory:35,cpu:14,
    machine:{ready:true,gateway:true,managed:true,fingerprint:'1'.repeat(64),checkedAt:now,
      agents:[{id:agent},{id:'translate'}],skills:[]}});
  beat();fleet.settings(node,{department:scope.department});
  fleet.agentSettings(node,agent,{roles:['brief'],limit:2,paused:false},master.id);
  const add=(name,options={},actor=owner)=>{
    now++;
    return jobInputs.submit(actor,{agent,prompt:bodyText,title:name,...options},'fixture-'+(++serial)).id;
  };
  const run=(name,outcome,options={})=>{
    beat();
    const id=add(name,options);
    const {job}=pool.claim(node);
    assert.equal(job.id,id);assert.equal(job.prompt,bodyText);
    assert.ok(!('title' in job));
    now+=1500;
    if(outcome)pool.finish({id:node,jobId:id,lease:job.lease,output,...outcome});
    return id;
  };
  const old=run('月初重点门店巡检',{ok:true,output:'   '});
  now=clockBase-3600000;
  const failed=run('新品介绍 · 英文译稿',{ok:false},{agent:'translate'});
  now=clockBase-1800000;
  const cancelled=add('门店培训提纲');pool.action(cancelled,'cancel');
  const review=run('供应商到货清单',{uncertain:true});
  now=clockBase-600000;
  const done=run('华东零售周报',{ok:true},{agent:'brief',byRole:true});
  now=clockBase-12000;
  const running=run('四月门店销售复盘');
  now=clockBase;
  const queued=add('下周补货计划',{agent:'brief',byRole:true});
  const otherId=add(peerTitle,{},peer);
  // Insertions occur strictly after the original commit, before the browser
  // receives its 201. The first row must be a different job with identical text.
  const insert=(count,actor=owner)=>pool.transaction(()=>{
    const ids=[];
    for(let i=0;i<count;i++)ids.unshift(add('同名简报',{},actor));
    return ids;
  });
  const compete=()=>insert(205,mobile?owner:pool.access.identity('shift'));
  const initial=[queued,running,done,review,cancelled,failed,old];
  const marker=()=>pool.sql('SELECT id,status,attempts,updatedAt FROM jobs ORDER BY rowid').all();
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  return {base,user,operator,other,otherId,viewer,initial,compete,marker,insert,tokens,node,pool};
}

async function exercise(mobile){
  const {base,user,operator,other,otherId,viewer,initial,compete,marker,insert,tokens,node,pool}=await fixture(mobile);
  const [queued,running,done,review,cancelled,failed,old]=initial;
  const url=path=>base+'/api/'+path;
  const viewport=mobile?phone:desktop;
  const p=await browser.newPage({viewport,isMobile:mobile,hasTouch:mobile,serviceWorkers:'block',timezoneId:'Asia/Shanghai'});
  p.setDefaultTimeout(8500);
  await p.addInitScript(()=>{
    window.sentCopies=[];
    Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async value=>window.sentCopies.push(value)}});
  });
  const errors=[],reads=[],writes=[],dialogs=[];
  let allow='',accept=false,intercept=null,offline=false;
  p.on('pageerror',e=>errors.push(e.message));
  p.on('dialog',async d=>{
    dialogs.push(d.message());
    if(accept)await d.accept();else await d.dismiss();
  });
  await p.route('**/*',async route=>{
    const req=route.request(),address=req.url();
    if(!address.startsWith(base+'/'))return route.abort();
    const part=address.slice((base+'/api/').length),post=req.method()==='POST';
    if([title,peerTitle,bodyText,output,...tokens].some(s=>decodeURIComponent(address).includes(s)))errors.push('Unexpected URL field');
    if(post&&part===endpoint)reads.push(req.postDataJSON());
    else if(post&&part===allow){
      writes.push({path:part,key:req.headers()['idempotency-key'],body:req.postDataJSON()});allow='';
    }else if(req.method()!=='GET'&&part!=='jobs/knowledge'){
      errors.push('Unexpected write '+part);return route.abort();
    }
    if(offline&&[endpoint,'state','jobs/receipt'].includes(part))return route.abort();
    if(intercept?.part===part){
      const action=intercept.action;intercept=null;
      return action(route);
    }
    return route.continue();
  });
  const timed=async promise=>{
    let timer;
    try{return await Promise.race([promise,new Promise((_,reject)=>{
      timer=setTimeout(()=>reject(Error('Timed out awaiting delayed response')),8500);
    })]);}finally{clearTimeout(timer);}
  };
  const delay=async(part,trigger,inspect)=>{
    const started=Promise.withResolvers(),release=Promise.withResolvers(),sent=Promise.withResolvers();
    intercept={part,action:async route=>{
      const reply=await route.fetch({maxRedirects:0});assert.ok(reply.ok());
      started.resolve();await release.promise;
      await route.fulfill({response:reply});sent.resolve();
    }};
    try{await trigger();await timed(started.promise);await inspect();}
    finally{release.resolve();}
    await timed(sent.promise);await p.waitForTimeout(120);
  };
  const wait=s=>p.locator(s).first().waitFor({state:'visible'});
  const hidden=s=>p.locator(s).first().waitFor({state:'hidden'});
  const click=s=>p.locator(s).first()[mobile?'tap':'click']();
  const text=s=>p.locator(s).first().textContent();
  const ready=()=>p.waitForFunction(()=>!syncing&&!submitting);
  const visibility=hidden=>p.evaluate(hidden=>{
    if(hidden)Object.defineProperty(document,'hidden',{configurable:true,value:true});
    else delete document.hidden;
    document.dispatchEvent(new Event('visibilitychange'));
  },hidden);
  const event=name=>p.evaluate(name=>window.dispatchEvent(new Event(name)),name);
  const login=async token=>{
    await p.fill('#login [name=token]',token);
    await click('#login [type=submit]');await wait('#shell');await ready();
  };
  const switchTo=async token=>{await p.evaluate(()=>signOut());await login(token);};
  const navigate=async hash=>{
    await p.evaluate(hash=>{location.hash=hash;},hash);
    await p.waitForFunction(hash=>page===hash,hash);
  };
  const fit=async label=>{
    const issues=await p.evaluate(()=>[document.documentElement,...document.querySelectorAll(
      '#workspace,#sentPage,#sentPage :is(article,div,button,label,form,strong,p,section,small),#receiptBar,#receiptBar :is(div,button,a,strong),dialog[open]')]
      .filter(e=>e.clientWidth&&e.scrollWidth>e.clientWidth+2).map(e=>[e.id||e.className||e.tagName,e.scrollWidth,e.clientWidth]));
    assert.deepEqual(issues,[],label+' overflow');
    if(mobile){
      const short=await p.evaluate(()=>[...document.querySelectorAll(
        '#sentPage :is(button,select,input,a), #composer[open] select:not([multiple]):not([size]), #receiptBar :is(button,a)')]
        .filter(e=>e.clientHeight&&e.getBoundingClientRect().height<43.99)
        .map(e=>[e.id||e.name||e.className,e.getBoundingClientRect().height]));
      assert.deepEqual(short,[],label+' touch height');
    }
  };
  const screenshot=async()=>{
    if(!process.argv.includes('--screenshots')||process.argv.includes('--webkit'))return;
    if(mobile)await p.setViewportSize({width:414,height:896});
    await p.evaluate(async()=>{await document.fonts.ready;document.activeElement?.blur();scrollTo(0,0);});
    await p.mouse.move(1,1);await p.waitForTimeout(350);
    const visible=await p.innerText('body');
    assert.ok([node,peerTitle,bodyText,output,...tokens].every(s=>!visible.includes(s)));
    const last=p.locator('.stRow').nth(mobile?0:-1);
    const original=p.viewportSize();
    const height=Math.ceil(await last.evaluate(el=>el.getBoundingClientRect().bottom))+(mobile?88:28);
    if(height>original.height)await p.setViewportSize({...original,height});
    const rowBottom=await last.evaluate(el=>el.getBoundingClientRect().bottom);
    assert.ok(rowBottom<=p.viewportSize().height-(mobile?64:16),'Complete first phone card / desktop table');
    await p.screenshot({path:join(import.meta.dirname,'../docs/images/sent'+(mobile?'-mobile':'')+'.png')});
    if(height>original.height)await p.setViewportSize(original);
  };
  const response=async(part,trigger,status=200)=>{
    const [res]=await Promise.all([p.waitForResponse(r=>r.url()===url(part)),typeof trigger==='string'?click(trigger):trigger()]);
    assert.equal(res.status(),status,part);
    return res;
  };
  const ids=data=>data.items.map(j=>j.id);
  const query=async(trigger,conditions={})=>{
    const res=await response(endpoint,trigger);
    const sent=res.request().postDataJSON(),data=await res.json();
    const expected={q:'',status:'',period:'',page:1,anchor:'',...conditions};
    assert.deepEqual(sent,expected);
    assert.equal(data.page,expected.page);assert.equal(data.pageSize,20);
    if(expected.anchor)assert.equal(data.anchor,expected.anchor);
    const raw=JSON.stringify(data);
    assert.ok(![bodyText,output,peerTitle,node,'fixture-',...tokens].some(s=>raw.includes(s)));
    assert.ok(data.items.every(item=>!['prompt','output','owner','pin','node','requestKey','assignedAgent'].some(k=>k in item)));
    await p.waitForFunction(expected=>{
      const shown=[...document.querySelectorAll('.stRow')].map(el=>el.dataset);
      return shown.length===expected.length&&shown.every((el,i)=>el.id===expected[i].id&&el.status===expected[i].status);
    },data.items);
    await wait('#stSummary');await ready();
    const counts=await p.locator('#stSummary button').evaluateAll(items=>
      Object.fromEntries(items.map(el=>[el.dataset.status,el.querySelector('strong').textContent])));
    for(const state of ['all','queued','running','succeeded'])assert.equal(counts[state],String(data.counts[state]));
    assert.equal(p.url(),base+'/#sent');
    const shown=await text('#sentPage');
    assert.ok(![bodyText,output,peerTitle,node,...tokens].some(s=>shown.includes(s)));
    return data;
  };
  const search=async(filters={})=>{
    await p.fill('#stQ',filters.q||'');
    await p.selectOption('#stStatus',filters.status||'');
    await p.selectOption('#stPeriod',filters.period||'');
    return query('#stSearch',filters);
  };
  const inspect=async(id,trigger=open(id))=>{
    const data=await (await response('jobs/'+id,trigger)).json();
    assert.equal(data.id,id);
    assert.equal(data.prompt,bodyText);
    assert.ok(!('title' in data));
    await wait('#detail[open]');
    await p.waitForFunction(id=>document.querySelector('#detailBody').textContent.includes(id),id);
    assert.ok((await text('#detailBody')).includes(bodyText));
    if(mobile)assert.ok(!(await text('#detailBody')).includes(node));
  };
  const close=async()=>{await click('#detail [data-action=close]');await hidden('#detail');await ready();};
  const privacy=async()=>{
    const raw=await p.evaluate(()=>JSON.stringify([location.href,history.state,localStorage,sessionStorage]));
    assert.ok(![title,peerTitle,bodyText,output].some(s=>raw.includes(s)));
    assert.deepEqual(errors,[]);
  };

  await p.goto(base+'/#jobs');await login(user);
  await wait('[data-action="job"][data-id="'+old+'"]');
  assert.equal(await p.locator('#content .resultHint').count(),1);
  const start=marker();
  const first=await query('#sentLink');
  assert.deepEqual(ids(first),initial);
  assert.deepEqual(first.counts,{all:7,running:1,queued:1,review:1,succeeded:2,failed:1,cancelled:1});
  assert.equal(first.items.at(-1).outputWarning,'empty');
  assert.equal(await text(row(old)+' .resultHint'),'结果需核对');
  assert.equal(await p.locator(row(done)+' .resultHint').count(),0);
  assert.equal(first.anchor,queued);
  assert.ok(first.items[0].byRole&&first.items[0].agent==='brief');
  await fit('initial');await screenshot();
  if(mobile){
    for(const size of [small,{width:658,height:320},{width:820,height:940},small]){
      await p.setViewportSize(size);await fit('rotated '+size.width);
    }
  }
  await click(row(done)+' .stCopy');
  await p.waitForFunction(()=>window.sentCopies.length===1);
  assert.deepEqual(await p.evaluate(()=>window.sentCopies),[done]);
  await inspect(done);
  assert.ok((await text('#detailBody')).includes(output));
  const source=await (await response('jobs/'+done+'/draft','#detail [data-reuse]')).json();
  await wait('#composer');assert.equal(await p.inputValue('#jobTitle'),'');
  assert.equal(await p.inputValue('#jobForm textarea'),bodyText);assert.ok(!('title' in source));
  await click('#composer [data-action=close]');await hidden('#composer');
  await p.fill('#stQ','华东');
  assert.deepEqual(ids(await query(()=>p.press('#stQ','Enter'),{q:'华东'})),[done]);
  await p.locator('#stQ').blur();
  await inspect(done);await close();
  assert.deepEqual(ids(await search({q:'BRIEF'})),[queued,done]);
  assert.deepEqual(ids(await search({q:old})),[old]);
  assert.deepEqual(ids(await search({q:'门店订单'})),[]);
  for(const period of ['24h','7d','30d']){
    assert.deepEqual(ids(await search({period})),period==='30d'?initial:initial.slice(0,-1));
  }
  for(const [status,id] of [['review',review],['cancelled',cancelled],['failed',failed]]){
    assert.deepEqual(ids(await search({status})),[id]);
  }
  await query('#stReset');
  for(const [status,id] of [['queued',queued],['running',running]]){
    assert.deepEqual(ids(await query('#stSummary [data-status='+status+']',{status,anchor:queued})),[id]);
    assert.deepEqual(ids(await query('#stSummary [data-status=all]',{anchor:queued})),initial);
  }
  await p.fill('#stQ','待修改的查询');await hidden('.stRow');
  await p.evaluate(()=>refresh(false));await hidden('.stRow');
  assert.equal(await p.inputValue('#stQ'),'待修改的查询');
  assert.ok(await p.isDisabled('#stRefresh'));
  const prior=reads.length;
  await p.fill('#stQ','Bearer synthetic-only');await click('#stSearch');await wait('#stError');
  assert.equal(reads.length,prior);
  assert.equal(await p.inputValue('#stQ'),'');
  await query('#stReset');
  assert.deepEqual(marker(),start);
  console.log('PASS',mobile?'touch':'desktop','private sent jobs, titles, dates, targets, exact ID, status, clipboard and read-only filtering');

  await navigate('jobs');await wait('#create');
  const compose=async value=>{
    await click('#create');await wait('#composer[open]');
    assert.equal(await p.inputValue('#jobTitle'),'');
    assert.equal(await p.getAttribute('#jobTitle','maxlength'),'40');
    assert.equal(await p.inputValue('#jobForm [name=agent]'),'main');
    await p.fill('#jobForm textarea',bodyText);await p.fill('#jobTitle',value);
  };
  const submit='#jobForm [type=submit]';
  // The title must reject an accidental credential paste before dispatch.
  await compose('Bearer synthetic-only');
  await click(submit);await wait('#formError:not(:empty)');
  assert.equal(writes.length,0);assert.deepEqual(errors,[]);
  await p.fill('#jobTitle','  '+title+'  ');await fit('composer');
  let moved,receipt;
  intercept={part:'jobs',action:async route=>{
    const result=await route.fetch({maxRedirects:0});assert.equal(result.status(),201);
    receipt=(await result.json()).id;
    moved=compete();
    return route.fulfill({response:result});
  }};
  allow='jobs';await click(submit);await hidden('#composer');await wait('#receiptBar.confirmed');await ready();
  assert.equal(await text('#receiptId'),receipt);assert.equal(writes.length,1);
  assert.equal(writes[0].body.title,title);
  assert.equal(pool.get(receipt).prompt,bodyText);
  assert.equal(await p.locator('.table td [data-action=job]').first().getAttribute('data-id'),moved[0]);
  assert.ok(!(await p.evaluate(id=>pool.jobs.some(j=>j.id===id),receipt)));
  assert.equal(await p.locator('.table td [data-id="'+receipt+'"]').count(),0);
  assert.ok(!(await text('#content')).includes(title));
  await click('#copyReceipt');
  await p.waitForFunction(()=>window.sentCopies.length===2);
  assert.deepEqual(await p.evaluate(()=>window.sentCopies),[done,receipt]);
  await fit('exact receipt');await privacy();
  assert.ok(!(await text('#receiptHint')).includes('排队中'));
  await inspect(receipt,'#inspectReceipt');
  const cancel='#detail [data-action=cancel]';
  await click(cancel);await wait('#detail[open]');
  assert.equal(pool.get(receipt).status,'queued');
  assert.equal(writes.length,1);
  accept=true;allow='jobs/'+receipt+'/cancel';
  await response(allow,cancel);
  await hidden('#detail');await ready();accept=false;
  assert.equal(pool.get(receipt).status,'cancelled');
  assert.equal(pool.get(moved[0]).status,'queued');
  assert.equal(dialogs.length,2);
  assert.equal(writes.length,2);
  assert.equal(writes[1].path,'jobs/'+receipt+'/cancel');
  assert.deepEqual(writes[1].body,{expectedAttempt:0});
  assert.equal(await p.getAttribute('#receiptSent','href'),'#sent');
  const after=await query('#receiptSent');
  assert.equal(after.total,mobile?213:8);
  const exact=await search({q:title});
  assert.deepEqual(ids(exact),[receipt]);
  assert.equal(exact.items[0].title,title);assert.equal(exact.items[0].status,'cancelled');
  await inspect(receipt);await close();await privacy();
  await click('#clearReceipt');await hidden('#receiptBar');
  assert.equal(await text('#receiptId'),'');
  console.log('PASS precise accepted ID despite 205 newer same-text jobs, cancellation refused then confirmed on the original ID only');

  // Use a fresh context, not browser storage, as the second device.
  const second=await browser.newPage({viewport:mobile?desktop:phone,isMobile:!mobile,hasTouch:!mobile,serviceWorkers:'block'});
  second.setDefaultTimeout(8000);
  second.on('pageerror',e=>errors.push(e.message));
  await second.route('**/*',route=>{
    const r=route.request();
    if(!r.url().startsWith(base+'/'))return route.abort();
    if(r.method()!=='GET'&&(r.method()!=='POST'||r.url()!==url(endpoint))){
      errors.push('Unexpected cross-device write');return route.abort();
    }
    return route.continue();
  });
  await second.goto(base+'/#sent');await second.fill('#login input',user);
  await second.click('#login button');await second.waitForSelector('.stRow');
  await second.fill('#stQ',title);await second.click('#stSearch');
  await second.waitForSelector(row(receipt)+'[data-status=cancelled]');
  assert.ok((await second.textContent(row(receipt))).includes(title));
  assert.equal(await second.locator('.stRow').count(),1);
  await second.close();

  const ownNewer=mobile?moved:insert(205);
  const history=[...ownNewer,receipt,...initial];
  const pageOne=await query('#stReset');
  assert.equal(pageOne.total,history.length);assert.equal(pageOne.anchor,history[0]);
  const {anchor}=pageOne;
  const inserted=insert(1)[0];
  const all=ids(pageOne);
  for(let page=2;page<=11;page++){
    const data=await query('#stNext',{page,anchor});
    assert.equal(data.total,history.length);all.push(...ids(data));
  }
  assert.deepEqual(all,history);
  await inspect(receipt);await close();await fit('historical receipt');
  const previous=await query('#stPrev',{page:10,anchor});
  await visibility(true);await hidden('.stRow');await ready();
  const resumed=await query(()=>visibility(false),{page:10,anchor});
  assert.deepEqual(ids(resumed),ids(previous));
  assert.deepEqual(ids(await query('#stFirst',{anchor})),ids(pageOne));
  const latest=await query('#stRefresh');
  assert.equal(latest.anchor,inserted);assert.equal(latest.items[0].id,inserted);
  await p.reload();await wait(row(inserted));await ready();
  await hidden('#receiptBar');await privacy();
  pool.action(inserted,'cancel');
  await p.evaluate(()=>refresh(false));await wait('#stStamp.stOld');
  assert.equal(await p.getAttribute(row(inserted),'data-status'),'queued');
  const updated=await query('#stRefresh');
  assert.equal(updated.items[0].id,inserted);
  assert.equal(updated.items[0].status,'cancelled');
  await hidden('#stStamp.stOld');
  console.log('PASS fresh cross-device title lookup and reload, 213 records over 11 anchored pages while a newer job arrives');

  const stable=marker();
  const key={q:done};
  await search(key);
  intercept={part:endpoint,action:async route=>{
    const reply=await route.fetch({maxRedirects:0}),bad=await reply.json();
    bad.items[0].prompt='此处不得显示任务指令';
    await route.fulfill({response:reply,json:bad});
  }};
  await click('#stRefresh');await wait('#stError');await hidden('.stRow');
  assert.ok(!(await text('#sentPage')).includes('此处不得显示任务指令'));
  await click('#stRetry');await wait(row(done));
  intercept={part:endpoint,action:route=>route.abort()};
  await click('#stRefresh');await wait('#stError');await hidden('.stRow');
  await click('#stRetry');await wait(row(done));
  await delay(endpoint,()=>click('#stRefresh'),()=>search({q:review}));
  await wait(row(review));await hidden(row(done));
  await search(key);
  const wrong='这段内容来自错误的任务';
  intercept={part:'jobs/'+done,action:async route=>{
    const reply=await route.fetch({maxRedirects:0});
    await route.fulfill({response:reply,json:{...await reply.json(),id:otherId,prompt:wrong}});
  }};
  await response('jobs/'+done,open(done));
  await p.waitForFunction(()=>!document.querySelector('#detail[open]')||document.querySelector('#pgDetailError'));
  assert.ok(!(await text('#detailBody')).includes(wrong));
  if(await p.isVisible('#detail'))await close();
  await delay('jobs/'+done,()=>click(open(done)),close);
  await hidden('#detail');assert.ok(!(await text('#detailBody')).includes(output));
  await inspect(done);await visibility(true);
  await hidden('#detail');await hidden('.stRow');await ready();
  await visibility(false);await wait(row(done));await ready();
  await delay(endpoint,()=>click('#stRefresh'),async()=>{
    offline=true;await event('offline');await wait('#warning');await hidden('.stRow');
  });
  await hidden('.stRow');await ready();offline=false;
  await event('online');await hidden('#warning');await wait(row(done));await ready();
  await delay('jobs/'+done,()=>click(open(done)),async()=>{
    await switchTo(other);await wait(row(otherId));
  });
  await hidden('#detail');await hidden('#receiptBar');
  assert.ok(!(await text('#detailBody')).includes(output));await hidden(row(done));
  assert.equal(await p.locator('.stRow').count(),1);
  await switchTo(user);await wait(row(inserted));await search(key);
  await delay(endpoint,()=>click('#stRefresh'),async()=>{
    await switchTo(other);await wait(row(otherId));
  });
  await hidden(row(done));assert.equal(await p.locator('.stRow').count(),1);
  assert.equal(await p.inputValue('#stQ'),'');await privacy();
  const seen=reads.length;
  await switchTo(viewer);await hidden('#sentPage');await hidden('#receiptBar');
  await navigate('jobs');
  assert.equal(await p.locator('#sentLink,.stRow').count(),0);
  assert.equal(reads.length,seen);assert.deepEqual(marker(),stable);
  console.log('PASS rejected detail mismatch, slow responses, foreground, disconnect, account changes and viewer isolation');

  await switchTo(operator);await wait('#create');
  await compose('   ');
  let recovered;
  intercept={part:'jobs',action:async route=>{
    const reply=await route.fetch({maxRedirects:0});
    assert.equal(reply.status(),201);recovered=(await reply.json()).id;
    offline=true;
    return route.abort();
  }};
  allow='jobs';await click(submit);await hidden('#composer');await wait('#checkReceipt:enabled');
  assert.equal(writes.length,3);assert.ok(!('title' in writes[2].body));
  await click('#create');await hidden('#composer');
  await privacy();
  offline=false;await event('online');await wait('#inspectReceipt');await ready();
  assert.equal(await text('#receiptId'),recovered);
  await hidden('#repeatRequest');await inspect(recovered,'#inspectReceipt');await close();
  await query('#receiptSent');
  const own=await search({q:recovered});
  assert.deepEqual(ids(own),[recovered]);assert.equal(own.items[0].title,'');
  assert.equal(writes.length,3);assert.equal(marker().length,stable.length+1);
  await compose('回执核对');
  let accepted;
  intercept={part:'jobs',action:async route=>{
    const reply=await route.fetch({maxRedirects:0});
    assert.equal(reply.status(),201);accepted=(await reply.json()).id;
    return route.fulfill({response:reply,json:{id:'invalid-receipt'}});
  }};
  allow='jobs';
  const check=await response('jobs/receipt',submit);
  await hidden('#composer');await wait('#inspectReceipt');await ready();
  assert.ok(writes[3].key&&writes[3].key!==writes[2].key);
  assert.equal(check.request().headers()['idempotency-key'],writes[3].key);
  assert.equal((await check.json()).id,accepted);
  assert.equal(await text('#receiptId'),accepted);
  assert.equal(writes.length,4);assert.equal(marker().length,stable.length+2);
  assert.ok((await text('#receiptHint')).includes('排队中'));
  await switchTo(other);await wait(row(otherId));await hidden('#receiptBar');
  const visible=await text('body');
  assert.ok(![recovered,accepted].some(id=>visible.includes(id)));await privacy();
  console.log('PASS operator dropped response, blank title omitted, pending request blocks resubmit, original receipt recovered once');
  await p.close();
}
try{
  browser=await launchPhone(tmp);
  await exercise(false);await exercise(true);
}finally{
  await browser?.close();
  for(const server of servers){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
  rmSync(tmp,{recursive:true,force:true});
}
