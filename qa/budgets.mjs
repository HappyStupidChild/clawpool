import {navTarget} from './nav-target.mjs';
// Run against a disposable controller. All usage comes from synthetic worker
// claims and receipts, so the monthly ledger and the budget see the same data.
import {launchPhone} from './phone-browser.mjs';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';

const root=join(import.meta.dirname,'../.local/tmp');
mkdirSync(root,{recursive:true,mode:0o700});
const tmp=mkdtempSync(join(root,'budgets-'));
process.env.TMPDIR=tmp;
const key=()=>randomBytes(32).toString('base64url');
const admin=key(),month='2027-03',previous='2027-02',now=Date.parse('2027-03-18T08:12:00Z');
const phone={width:402,height:874},small={width:320,height:653},desktop={width:1360,height:924};
const departments=['市场运营部','产品研发部','客户服务部','数据分析部','品牌设计部','内容工作室'];
const agents=['writer','engineer','support','analyst','designer','editor'];
const ids=departments.map((_,i)=>'mini-0'+(i+1)),workers=Object.fromEntries(ids.map(id=>[id,key()]));
const accountingEnv={MODEL_RATES:JSON.stringify({'sim/pro':{input:12,output:40}})};
const {server,pool,fleet}=createPoolServer({admin,workers,file:':memory:',clock:()=>now,accountingEnv,recoveryEnv:{}});
function signal(){
  const {promise,resolve}=Promise.withResolvers();
  const wait=async()=>{
    let timer;
    const timeout=new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Delayed response timeout')),8000);});
    try{await Promise.race([promise,timeout]);}finally{clearTimeout(timer);}
  };
  return {resolve,wait};
}
const privateText='测试任务正文不应出现在预算中';
let browser,hold;
try{
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  const op=pool.access.issue({id:'ops',role:'operator'},master).token;
  const viewer=pool.access.issue({id:'reader',role:'viewer'},master).token;
  const staff=pool.access.issue({id:'editor',role:'employee',department:departments[0],agents:[agents[0]]},master).token;
  const api=async(path,token=admin,body,status)=>{
    const r=await fetch(base+'/api/'+path,{method:body?'POST':'GET',redirect:'error',
      headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:body?JSON.stringify(body):undefined});
    const result=await r.json();
    assert.ok(status?r.status===status:r.ok,path+' HTTP '+r.status+' '+(result.error||''));
    return result;
  };
  const run=async(i,input,output,model='pro')=>{
    const id=ids[i],instance='fixture-'+i;
    pool.access.job(master,{agent:agents[i],pin:id,prompt:privateText});
    const {job}=await api('worker/claim',workers[id],{id,instance});
    assert.ok(job);
    await api('worker/finish',workers[id],{id,instance,jobId:job.id,lease:job.lease,
      ok:true,output:privateText,usage:{provider:'sim',model,input,output}});
  };
  const setBudget=(department,limitUsd,limitTokens,revision=0,period=month,warningPct=80)=>
    api('budgets',admin,{action:'set',month:period,department,limitUsd,limitTokens,warningPct,revision,confirm:true});
  const history=async department=>(await api('budgets/history?'+new URLSearchParams({month,department}))).items;
  const samples=[
    [36,880000,140000,520,42_500_000],
    [52,750000,120000,850,50_000_000],
    [19,460000,80000,450,null],
    [13,400000,96000,400,10_000_000],
    [17,350000,70000,null,12_000_000],
    [18,490000,96000,null,null]
  ];
  for(const [i,[count,input,output,usd,tokens]] of samples.entries()){
    const id=ids[i],agent=agents[i];
    fleet.heartbeat({id,instance:'fixture-'+i,agents:[agent],mock:false,tags:[],slots:3,cpu:10,memory:30,running:[],
      machine:{fingerprint:String(i+1).repeat(64),hostname:id,ready:true,managed:true,gateway:true,checkedAt:now,
        agents:[{id:agent,skills:[]}],skills:[]}});
    fleet.settings(id,{department:departments[i]});
    for(let j=0;j<count;j++)await run(i,input,output);
    if(usd||tokens)await setBudget(departments[i],usd,tokens);
  }
  await run(3,69000,7000,'unpriced');
  const extra=departments[5];
  await setBudget(extra,360.25,16_500_000,0,previous,75);
  const initial=await api('budgets');
  assert.deepEqual(initial.summary,{configured:5,warning:1,exceeded:1,incomplete:1,unconfigured:1});
  assert.deepEqual((await api('state',op)).attention.budgets,{month,...initial.summary});
  assert.equal(initial.items[0].usage.knownTokens,36_720_000);
  assert.deepEqual((await api('budgets',op)).items,initial.items);
  await api('budgets',op,{action:'remove',month,department:extra,revision:0,confirm:true},403);
  for(const token of [viewer,staff]){
    await api('budgets',token,undefined,403);
    await api('budgets/history?'+new URLSearchParams({month,department:extra}),token,undefined,403);
    assert.equal((await api('state',token)).attention?.budgets,undefined);
  }

  browser=await launchPhone(tmp);
  for(const mobile of [false,true]){
    const viewport=mobile?phone:desktop,errors=[],posts=[];
    const p=await browser.newPage({viewport,isMobile:mobile,hasTouch:mobile,timezoneId:'Asia/Shanghai'});
    p.setDefaultTimeout(8000);
    p.on('pageerror',e=>errors.push(e.message));
    let mode='';
    await p.route('**/*',async route=>{
      const r=route.request();
      if(!r.url().startsWith(base+'/'))return route.abort();
      if(!['/api/budgets','/api/budgets/history'].includes(new URL(r.url()).pathname))return route.continue();
      if(r.method()==='POST')posts.push(r.postDataJSON());
      const failure=mode;
      mode='';
      if(!failure)return route.continue();
      if(failure==='offline')return route.abort();
      const response=await route.fetch({maxRedirects:0});
      assert.ok(response.ok());
      if(failure==='lost')return route.abort(); // mutation reached the controller
      const pending=hold;
      pending.enter.resolve();
      await pending.release.wait();
      await route.fulfill({response});
      pending.done.resolve();
    });
    const delay=()=>{hold={enter:signal(),release:signal(),done:signal()};mode='delay';};
    const resume=async()=>{hold.release.resolve();await hold.done.wait();};
    const wait=s=>p.locator(s).first().waitFor({state:'visible'});
    const hidden=s=>p.locator(s).first().waitFor({state:'hidden'});
    const click=s=>p.locator(s).first()[mobile?'tap':'click']();
    const text=s=>p.locator(s).first().innerText();
    const count=s=>p.locator(s).count();
    const card=d=>'.bdCard[data-department="'+d+'"]';
    const action=(d,verb)=>card(d)+' [data-bd-'+verb+']';
    const field=name=>'#bdForm [name='+name+']';
    const period='#bdPeriod [name=month]';
    const login=async token=>{
      await p.fill('#login [name=token]',token);
      await click('#login [type=submit]');await wait('#shell');
      await p.waitForFunction(()=>!syncing&&!submitting);
    };
    const usage=async()=>{
      if(!(await p.isVisible('#openBudgets'))){
        if(await p.isVisible('#more')){await click('#more');await click('#moreLinks a[href="#usage"]');}
        else await click(await navTarget(p,'nav a[href="#usage"]'));
      }
      await wait('#openBudgets');
    };
    const fit=async label=>{
      const bad=await p.evaluate(()=>[document.documentElement,...document.querySelectorAll(
        '#workspace,header,.actions,.duty,#budgetsDialog[open],#budgetsDialog[open] :is(form,div,article,section,p,button,label,h3,span,strong,small)')]
        .filter(e=>e.clientWidth&&e.scrollWidth>e.clientWidth+2).map(e=>[e.id||e.className||e.tagName,e.scrollWidth,e.clientWidth]));
      assert.deepEqual(bad,[],label+' overflow');
    };
    const drill=async d=>{
      const request=p.waitForRequest(r=>r.url().startsWith(base+'/api/ledger?'));
      await click(action(d,'ledger'));await wait('#lgReport');
      const params=new URL((await request).url()).searchParams;
      for(const [name,value] of Object.entries({month,zone:'Asia/Shanghai',group:'agent',department:d}))
        assert.equal(params.get(name),value);
      assert.equal(await p.inputValue('#lgPeriod [name=month]'),month);
      assert.equal(await p.inputValue('#lgPeriod [name=zone]'),'Asia/Shanghai');
      await wait('[data-lg-remove=department]');
      if(d)assert.ok((await text('[data-lg-remove=department]')).includes(d));
      await click('#lgClose');await hidden('#ledgerDialog');await wait(card(d));
    };
    const edit=async d=>{await click(action(d,'edit'));await wait('#bdForm');};
    const review=async(selector='#bdNext')=>{
      const before=posts.length;
      await click(selector);await wait('#bdReview');
      assert.equal(posts.length,before);
      assert.equal(await p.isChecked('#bdConsent'),false);
      assert.equal(await p.isDisabled('#bdConfirm'),true);
      await click('#bdConsent');await wait('#bdConfirm:enabled');
      assert.equal(posts.length,before);
    };
    const submit=()=>click('#bdConfirm');
    const close=async()=>{await click('#bdClose');await hidden('#budgetsDialog');};
    await p.goto(base);
    await login(admin);await wait('.duty [data-action=budgets]');
    const duty=await text('.duty');
    for(const note of ['1 个部门达到预算','1 个部门预警','1 个部门用量不完整'])assert.ok(duty.includes(note));
    await click('.duty [data-action=budgets]');await wait(card(departments[0]));
    await drill(departments[0]);await close();
    await usage();await fit('usage actions');
    await click('#openBudgets');await wait(card(departments[0]));
    assert.equal(await p.inputValue(period),month);
    assert.equal(await count('.bdCard'),6);
    for(const {department,status} of initial.items)await wait(card(department)+'[data-status='+status+']');
    assert.ok((await text(card(departments[0]))).includes('581.76'));
    assert.ok((await text(card(departments[1]))).includes('717.60'));
    await fit('budget summary');
    if(process.argv.includes('--screenshots')){
      await p.evaluate(()=>document.activeElement?.blur());
      await p.mouse.move(1,1);await p.waitForTimeout(430);
      const visible=await p.innerText('body');
      for(const value of [privateText,admin,op,staff,viewer,...Object.values(workers)])assert.ok(!visible.includes(value));
      await p.screenshot({path:join(import.meta.dirname,'../docs/images/budgets'+(mobile?'-mobile':'')+'.png')});
    }
    if(mobile){
      for(const size of [small,{width:375,height:813},{width:390,height:844},{width:716,height:380},{width:810,height:980},small]){
        await p.setViewportSize(size);await fit(size.width+' px');
      }
    }
    for(const value of ['warning','exceeded','ok','incomplete','unconfigured']){
      await p.selectOption('#bdFilter',value);
      assert.equal(await count('.bdCard:visible'),initial.items.filter(x=>x.status===value).length);
      await wait('.bdCard[data-status='+value+']');
    }
    await p.selectOption('#bdFilter','all');
    await p.fill('#bdSearch','数据');
    assert.equal(await count('.bdCard:visible'),1);
    await drill(departments[3]);
    assert.equal(await p.inputValue('#bdSearch'),'数据');
    await p.fill('#bdSearch','');
    await click('#bdEarlier');await wait(card(extra)+'[data-status=ok]');
    assert.equal(await p.inputValue(period),previous);
    await click('#bdLater');await wait(card(extra)+'[data-status=unconfigured]');
    await p.fill(period,previous);await wait('#bdDirty');await hidden('#bdList');
    await click('#bdQuery');await wait(card(extra)+'[data-status=ok]');await wait('#bdFoot');
    await click('#bdCurrent');await wait(card(extra)+'[data-status=unconfigured]');
    assert.equal(await p.inputValue(period),month);
    await edit(extra);await fit('edit');
    await click('#bdCopy');
    await p.waitForFunction(()=>document.querySelector('#bdForm [name=limitUsd]')?.value==='360.25');
    assert.equal(await p.inputValue(field('limitTokens')),'16500000');
    assert.equal(await p.inputValue(field('warningPct')),'75');
    await review();await fit('confirm');
    assert.equal(posts.length,0);
    await click('#bdEditBack');await wait('#bdForm');await fit('returned edit');
    assert.equal(await p.inputValue(field('limitUsd')),'360.25');
    console.log('PASS '+(mobile?'touch':'desktop')+' budget entry, attention, ledger drill-down, filters, previous month and preview');
    if(!mobile){
      // Invalid limits must never progress to the confirmation screen or
      // create server-side history, including unsafe and over-precise values.
      for(const [name,bad,reason] of [
        ['limitUsd','5.1234567','美元'],['limitTokens','9007199254740992','Token'],['warningPct','100','预警线']
      ]){
        const old=await p.inputValue(field(name));
        await p.fill(field(name),bad);await click('#bdNext');await wait('#bdError');
        assert.ok((await text('#bdError')).includes(reason));
        assert.equal(await count('#bdReview'),0);
        await p.fill(field(name),old);
      }
      assert.equal(posts.length,0);
      assert.deepEqual(await history(extra),[]);
      await close();
      assert.deepEqual(errors,[]);
      await p.close();
      continue;
    }

    // The previous month's policy is still a draft. Change it and verify the
    // exact month and department in the confirmed write, not just the toast.
    await p.fill(field('limitUsd'),'380.123456');
    await review();
    assert.ok((await text('#bdReview')).includes(extra));
    delay();await submit();await hold.enter.wait();
    for(const id of ['bdConfirm','bdConsent','bdEditBack','bdClose'])assert.equal(await p.isDisabled('#'+id),true);
    await p.keyboard.press('Escape');await wait('#bdReview');
    await resume();await wait(card(extra)+'[data-status=ok]');
    assert.deepEqual(posts,[{month,department:extra,action:'set',revision:0,confirm:true,
      limitUsd:380.123456,limitTokens:16_500_000,warningPct:75}]);
    assert.equal((await history(extra)).length,1);
    await click(action(extra,'history'));await wait('#bdHistory');await fit('history');
    assert.ok((await text('#bdHistory')).includes('380.123456'));
    await click('#bdBack');
    // A second manager commits after the first manager reviews the policy.
    await edit(extra);await p.fill(field('limitUsd'),'440');await review();
    await setBudget(extra,250,16_500_000,1);
    await submit();await wait('#bdConflict');await fit('conflict');
    assert.equal((await history(extra))[0].limitUsd,250);
    assert.equal(posts.length,2);
    await click('#bdReload');await wait(card(extra));
    await edit(extra);
    assert.equal(await p.inputValue(field('limitUsd')),'250');
    await p.fill(field('limitTokens'),'20500000');
    await review();
    mode='lost';await submit();await wait('#bdConflict');
    assert.equal(posts.length,3);
    assert.equal((await history(extra))[0].limitTokens,20_500_000);
    await click('#bdReload');await wait(card(extra));
    assert.equal(posts.length,3);
    await edit(extra);
    assert.equal(await p.inputValue(field('limitTokens')),'20500000');
    await review('#bdRemove');await fit('remove');
    await submit();await wait(card(extra)+'[data-status=unconfigured]');
    assert.deepEqual(posts.at(-1),{month,department:extra,action:'remove',revision:3,confirm:true});
    assert.deepEqual((await history(extra)).map(r=>r.action),['remove','set','set','set']);
    await click(action(extra,'history'));await wait('#bdHistory');
    assert.match(await text('#bdHistory'),/移除|删除/);
    await click('#bdBack');await wait(card(extra));
    console.log('PASS explicit set/remove, history, competing edit and lost write response with no automatic resubmission');

    const longName='Research&Design <海外> '+'team'.repeat(19);
    await click('#bdAdd');await wait('#bdForm');
    await p.fill(field('department'),longName);
    await p.fill(field('limitTokens'),'5000000');
    await review();await fit('long name preview');await submit();
    await wait(card(longName));await fit('long name');
    assert.equal((await history(longName))[0].limitUsd,null);
    await close();
    mode='offline';await click('#openBudgets');await wait('#bdRetry');await fit('retry');
    await click('#bdRetry');await wait(card(extra));
    assert.equal(posts.length,5);

    // A department over its dollar limit can also have unpriced usage. A
    // historical row without a department must allow drill-down, not editing.
    await close();
    await run(0,9500,1200,'unpriced');
    pool.sql('INSERT INTO usage_runs(jobId,attempt,agent,ok,recordedAt,tokens) VALUES(?,?,?,?,?,?)')
      .run('legacy',1,'earlier',1,now,3800);
    await click('#openBudgets');await wait(card(''));
    assert.equal(await count(action('','edit')),0);
    await drill('');
    await p.selectOption('#bdFilter','incomplete');
    assert.equal(await count('.bdCard:visible'),2);
    await wait(card(departments[0])+'[data-status=exceeded]');
    await close();
    for(let i=1;i<=14;i++)await setBudget('协作组-'+i,null,700_000);
    await click('#openBudgets');await wait('#bdMore');
    assert.equal(await count('.bdCard'),12);
    await click('#bdMore');await hidden('#bdMore');
    assert.equal(await count('.bdCard'),22);
    await p.fill('#bdSearch','协作组-');
    await wait('#bdMore');await click('#bdMore');
    assert.equal(await count('.bdCard'),14);
    await close();
    console.log('PASS long name, GET retry, overlap, unassigned ledger drill-down, progressive list and search');

    await p.setViewportSize(phone);
    await click('#logout');await login(op);await usage();
    await click('#openBudgets');await wait(card(departments[0]));
    assert.equal(await count('#bdAdd,[data-bd-edit]'),0);
    await drill(departments[0]);
    await p.fill('#bdSearch',extra);await wait(card(extra));
    await click(action(extra,'history'));await wait('#bdHistory');
    assert.ok((await text('#bdHistory')).includes('380.123456'));
    assert.equal(await count('#bdRemove,#bdConfirm'),0);
    await click('#bdBack');await wait(card(extra));
    // Hold a real history response across logout. It must not reopen the dialog
    // or reveal the previous user's details in the next session.
    delay();await p.fill('#bdSearch','Research');
    await click(action(longName,'history'));await hold.enter.wait();
    await p.evaluate(()=>signOut());await login(viewer);
    await resume();await p.waitForTimeout(150);
    assert.equal(await count('#budgetsDialog,#ledgerDialog'),0);
    assert.equal(await p.textContent('#title'),'用量统计');
    assert.equal(await p.isVisible('#openBudgets'),false);
    assert.ok(!(await p.innerText('body')).includes(longName));
    assert.equal(await count('[data-action=budgets]'),0);
    await click('#logout');await login(staff);
    assert.equal(await p.isVisible('#openBudgets'),false);
    assert.equal(await count('#budgetsDialog,[data-action=budgets]'),0);
    assert.equal(posts.length,5);
    assert.deepEqual(errors,[]);
    console.log('PASS operator read-only history and ledger, no delayed budget response across roles');
  }
}finally{
  hold?.release.resolve();
  await browser?.close();
  server.closeAllConnections();
  await new Promise(resolve=>server.close(resolve));
  rmSync(tmp,{recursive:true,force:true});
}
