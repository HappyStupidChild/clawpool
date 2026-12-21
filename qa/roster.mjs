// Two isolated controllers exercise the same inventory with a pointer or touch.
// Nothing here talks to a real Worker, model or an existing ClawPool service.
import {once} from 'node:events';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {randomBytes} from 'node:crypto';
import {join} from 'node:path';
import assert from 'node:assert/strict';
import {launchPhone} from './phone-browser.mjs';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';
import {releaseVersion,trialPrompt} from '../lib/protocol.mjs';
import {startTrials} from '../lib/trials.mjs';

const parent=join(import.meta.dirname,'../.local/tmp');
mkdirSync(parent,{recursive:true,mode:0o700});
const tmp=mkdtempSync(join(parent,'roster-'));
process.env.TMPDIR=tmp;
const key=()=>randomBytes(32).toString('base64url');
const first='mini-01',second='mini-02',long='analyst-'+'x'.repeat(56);
const modelPrefix='f'.repeat(64)+'/'+'x'.repeat(126);
const all=['main','writer','research','summary','translate','audit','paused','outside','restricted',
  ...Array.from({length:38},(_,i)=>'member-'+String(i+1).padStart(2,'0')),long];
const excluded=['paused','outside','restricted'];
const active=all.filter(id=>!excluded.includes(id));
const others=(rows,...except)=>rows.filter(id=>!except.includes(id));
const machinePath=(node,agent='')=>'nodes/'+node+'/agents'+(agent?'/'+agent:'');
const hostSkills=['apple-notes','apple-reminders','市场验证.agent','review-content'.padEnd(100,'w'),
  'automation-agent-with-custom-triggers-and-weekly-reports','camsnap','canvas','clawhub','coding-agent',
  'discord','eightctl','gemini','gh-issues','github','本地'.repeat(50),'weather']
  .map((name,i)=>({name,enabled:i%3!==1,eligible:i%4?i%3===0:null}));
const servers=[];
let browser;

async function fixture(){
  let now=Date.now();
  const admin=key(),workers={[first]:key(),[second]:key()};
  const {pool,fleet,jobInputs,server}=createPoolServer({
    file:':memory:',clock:()=>now,admin,workers,accountingEnv:{},recoveryEnv:{}
  });
  servers.push(server);
  const account=(id,role,scope={})=>pool.access.issue({id,role,...scope},master).token;
  const viewer=account('observer','viewer'),operator=account('ops','operator');
  const employee=account('employee','employee',{department:'运营部',agents:['writer']});
  const tokens=[admin,viewer,employee,operator,...Object.values(workers)];
  const jobs=new Map();
  function beat({node=first,slots=4,reverse=false,model='demo/editor'}={}){
    const local=node===first;
    let ids=local?[...all]:['writer'];
    if(reverse)ids.reverse();
    const members=ids.map(id=>({
      id,isDefault:id==='main',
      model:['member-01','member-02'].includes(id)?modelPrefix+id.at(-1):id===long?'fixture/analysis-v2':id==='writer'?model:'demo/assistant',
      skills:id==='audit'?null:id==='writer'?
        ['report.export','text.polish','docs.compare'].map(name=>({name,enabled:true,eligible:true})):
        id===long?[{name:'archive.scan',enabled:true,eligible:true}]:[]
    }));
    const running=[...jobs.values()].map(({id,lease})=>({id,lease}));
    fleet.heartbeat({id:node,instance:'fixture',workerVersion:releaseVersion,slots,mock:false,cpu:18,memory:39,
      agents:others(ids,'outside'),tags:['reports'],running:local?running:[],
      delivery:{pending:0,oldestAt:null,expired:0,blocked:false,fault:false},
      machine:{fingerprint:(local?'a':'b').repeat(64),ready:true,gateway:true,managed:true,
        checkedAt:++now,version:'2026.12.14',chip:'Apple M4',os:'macOS',ramGB:24,cores:10,diskFreeGB:208,
        hostname:node,model:'demo/assistant',skills:local?hostSkills:[],agents:members}});
  }
  function writer(paused){
    fleet.agentSettings(first,'writer',{paused,roles:['brief','editorial'],limit:2},master.id);
  }
  beat();beat({node:second});
  const scope=(allowedAgents=others(all,'restricted'))=>fleet.settings(first,{
    department:'运营部',group:'内容团队',name:'华东运营',allowedAgents
  });
  scope();
  fleet.settings(second,{department:'运营部',name:'西南运营'});
  writer(false);
  fleet.agentSettings(first,'main',{roles:['office'],limit:null,paused:false},master.id);
  fleet.agentSettings(first,'research',{roles:['brief','market'],limit:1,paused:false},master.id);
  fleet.agentSettings(first,'paused',{roles:['desk'],limit:null,paused:true},master.id);
  fleet.agentSettings(first,long,{roles:['strategy'],limit:null,paused:false},master.id);
  const submit=(agent,prompt)=>jobInputs.submit(master,{agent,prompt,pin:first}).id;
  const claim=(id,agent)=>{
    const {job}=pool.claim(first);
    assert.equal(job?.id,id);assert.equal(job.agent,agent);
    jobs.set(id,job);
    return job;
  };
  const finish=(id,output)=>{
    const job=jobs.get(id);
    pool.finish({id:first,jobId:id,lease:job.lease,ok:true,output});
    jobs.delete(id);
  };
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  return {base,pool,beat,writer,submit,claim,finish,tokens,admin,viewer,employee,operator,scope};
}

async function exercise(mobile){
  const {base,pool,beat,writer,submit,claim,finish,tokens,admin,viewer,employee,operator,scope}=await fixture();
  const desktop={width:1440,height:1024},narrow={width:320,height:640};
  const p=await browser.newPage({viewport:mobile?narrow:desktop,isMobile:mobile,hasTouch:mobile,
    timezoneId:'Asia/Shanghai',serviceWorkers:'block'});
  p.setDefaultTimeout(6000);
  const errors=[],writes=[],reports=[];
  let allowSubmit=false,offline=false;
  p.on('pageerror',err=>errors.push(err.message));
  p.on('dialog',async d=>{errors.push('Unexpected confirmation');await d.dismiss();});
  await p.route('**/*',route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==base||tokens.some(value=>decodeURIComponent(req.url()).includes(value))){
      errors.push('Unexpected URL');return route.abort();
    }
    if(offline&&url.pathname==='/api/state')return route.abort();
    if(req.method()==='GET'){
      if(url.pathname==='/api/readiness')reports.push(url.searchParams);
      return route.continue();
    }
    if(!allowSubmit||writes.length||req.method()!=='POST'||url.pathname!=='/api/jobs'){
      errors.push('Unexpected mutation '+url.pathname);return route.abort();
    }
    writes.push(req.postDataJSON());
    return route.continue();
  });
  const click=selector=>p.locator(selector).first()[mobile?'tap':'click']();
  const text=selector=>p.locator(selector).first().innerText();
  const wait=selector=>p.locator(selector).first().waitFor({state:'visible'});
  const hidden=selector=>p.locator(selector).first().waitFor({state:'hidden'});
  const ready=()=>p.waitForFunction(()=>!syncing&&!submitting);
  const refresh=async()=>{await ready();await p.evaluate(()=>refresh(false));await ready();};
  const login=async token=>{
    await p.fill('#login [name=token]',token);
    await click('#login [type=submit]');await wait('#shell');await ready();
  };
  const switchTo=async token=>{await p.evaluate(()=>signOut());await login(token);};
  const navigate=async path=>{
    await p.evaluate(path=>{location.hash=path;},path);
    await p.waitForFunction(path=>location.hash==='#'+path&&page===path.split('/')[0]&&
      (page!=='nodes'||deviceId===path.split('/')[1]),path);
    await ready();
  };
  const fit=async label=>{
    const wide=await p.evaluate(()=>[document.documentElement,...document.querySelectorAll(
      '#workspace,.agentWorkspace,.agentRoster,#roSummary,.roster,.roster a,.agentPanel,.agentPanel .tools,.agentPanel h2,dialog[open],#jobForm,#testNote')]
      .filter(e=>e.clientWidth&&e.scrollWidth>e.clientWidth+2)
      .map(e=>[e.id||e.className||e.tagName,e.scrollWidth,e.clientWidth]));
    assert.deepEqual(wide,[],label+' overflows');
    if(mobile){
      const tiny=await p.evaluate(()=>[...document.querySelectorAll(
        '#firstAgent,#roFields :is(input,select,button),.roster a,#roTrial,#roBack,.roProfile [data-action=agentTask]')]
        .filter(e=>e.clientHeight&&e.getBoundingClientRect().height<43.99)
        .map(e=>[e.id||e.className,e.getBoundingClientRect().height]));
      assert.deepEqual(tiny,[],label+' touch height');
    }
  };
  const globalList='[data-scroll-key="host-skills"]';
  const checkSkills=async()=>{
    const label='host skills at '+p.viewportSize().width;
    const layout=await p.locator(globalList).evaluate(list=>{
      const rows=[...list.querySelectorAll('.entry')],buttons=rows.map(row=>row.querySelector('button'));
      const right=list.getBoundingClientRect().left+list.clientWidth;
      const measure=buttons.map(b=>{
        const box=b.getBoundingClientRect(),description=b.previousElementSibling;
        const text=document.createRange();
        text.selectNodeContents(b);
        return {gap:box.left-description.getBoundingClientRect().right,gutter:right-box.right,
          height:box.height,width:box.width,lines:text.getClientRects().length};
      });
      const overflow=[list,...list.querySelectorAll('.entry, .entry > *, p')].some(el=>el.scrollWidth>el.clientWidth+1);
      list.scrollTop=list.scrollHeight;
      const visible=list.scrollTop>0&&buttons.at(-1).getBoundingClientRect().bottom<=list.getBoundingClientRect().bottom;
      list.scrollTop=0;
      return {measure,overflow,visible,presets:buttons.map(b=>b.dataset.preset)};
    });
    assert.deepEqual(layout.presets,hostSkills.map(s=>s.name),label+' action targets');
    assert.ok(layout.visible&&!layout.overflow,label+' scroll and bounds');
    for(const {gap,gutter,height,width,lines} of layout.measure){
      assert.ok(gap>=7.9&&gutter>=12&&width>=68&&lines===1,label+' action spacing');
      if(mobile)assert.ok(height>=44,label+' touch target');
    }
  };
  const member=id=>'.roster a[data-id="'+id+'"]';
  const rowIds=()=>p.locator('.roster a[data-id]:visible').evaluateAll(rows=>rows.map(a=>a.dataset.id));
  async function expectRows(expected,total=all.length){
    const ids=await rowIds();
    assert.deepEqual(ids.sort(),[...expected].sort(),'visible member IDs');
    assert.ok((await text('#roCount')).replace(/\s/g,'').includes(expected.length+'/'+total));
  }
  const filter=async(value,expected)=>{
    await p.selectOption('#roFilter',value);
    await expectRows(expected);
  };
  const search=async(value,expected)=>{
    await p.fill('#roSearch',value);
    await expectRows(expected);
  };
  const chosen=async id=>{
    await wait(member(id)+'[aria-current=page]');
    assert.equal(await p.getAttribute(member(id),'href'),'#'+machinePath(first,id));
    assert.equal(await text('.agentPanel h2'),id);
  };
  const screenshot=async()=>{
    if(!process.argv.includes('--screenshots')||process.argv.includes('--webkit'))return;
    await p.setViewportSize(mobile?{width:414,height:896}:{width:1440,height:1280});
    await search('brief',['writer','research']);
    await p.evaluate(async mobile=>{
      await document.fonts.ready;
      document.activeElement?.blur();
      const top=document.querySelector('.agentWorkspace').getBoundingClientRect().top+scrollY;
      scrollTo(0,mobile?top-12:0);
    },mobile);
    await p.mouse.move(1,1);
    await hidden('#toast');
    await fit('screenshot');
    const displayed=await p.innerText('body');
    assert.ok(tokens.every(value=>!displayed.includes(value)));
    await p.screenshot({path:join(import.meta.dirname,'../docs/images/roster'+(mobile?'-mobile':'')+'.png')});
    await p.fill('#roSearch','');
    await p.setViewportSize(mobile?narrow:desktop);
  };

  // First connection. Prompt editing, consent and control of the target are
  // independent. Neither a heartbeat nor a new policy can pick a substitute.
  scope(['writer']);
  await p.goto(base+'/');await login(admin);
  const firstJob='[data-action=firstJob][data-id="'+first+'"]';
  await click(firstJob);
  await wait('#firstAgent');
  assert.equal(await p.inputValue('#firstAgent'),'writer');
  assert.equal(await p.inputValue('#jobForm [name=agent]'),'writer');
  await click('#composer .dialogHead button');await hidden('#composer');
  scope();await refresh();
  await click(firstJob);
  await wait('#firstAgent');
  assert.equal(await p.inputValue('#firstAgent'),'');
  assert.equal(await p.inputValue('#jobForm [name=agent]'),'');
  assert.equal(await p.inputValue('#jobForm [name=pin]'),first);
  assert.ok(await p.isDisabled('#jobPreflight'));
  const options=()=>p.locator('#firstAgent option').evaluateAll(rows=>rows.filter(a=>a.value&&!a.disabled).map(a=>a.value).sort());
  assert.deepEqual(await options(),[...active].sort());
  assert.deepEqual(await p.locator('#jobForm :invalid').evaluateAll(fields=>fields.map(f=>f.id)),['firstAgent']);
  await p.evaluate(()=>document.querySelector('#jobForm').requestSubmit());
  await ready();
  assert.deepEqual(writes,[]);await wait('#firstAgent');
  await p.selectOption('#firstAgent','writer');
  assert.equal(await p.inputValue('#jobForm [name=agent]'),'writer');
  assert.ok(await p.isEnabled('#jobPreflight'));
  beat({reverse:true});await refresh();
  assert.equal(await p.inputValue('#firstAgent'),'writer');
  writer(true);await refresh();
  assert.equal(await p.inputValue('#firstAgent'),'');
  assert.equal(await p.inputValue('#jobForm [name=agent]'),'');
  assert.ok(await p.isDisabled('#jobPreflight'));
  assert.deepEqual(await options(),others(active,'writer').sort());
  scope(['research']);await refresh();
  assert.deepEqual(await options(),['research']);
  assert.equal(await p.inputValue('#firstAgent'),'');
  scope();
  writer(false);beat();await refresh();
  assert.equal(await p.inputValue('#firstAgent'),'');
  await p.selectOption('#firstAgent','writer');
  beat({model:'demo/editor-v2'});await refresh();
  assert.equal(await p.inputValue('#firstAgent'),'');
  await p.selectOption('#firstAgent','writer');
  offline=true;
  await p.evaluate(()=>window.dispatchEvent(new Event('offline')));
  await wait('#warning');
  assert.equal(await p.inputValue('#firstAgent'),'');
  assert.ok(await p.isDisabled('#jobPreflight'));
  offline=false;beat();await refresh();await hidden('#warning');
  assert.equal(await p.inputValue('#firstAgent'),'');
  await p.selectOption('#firstAgent',long);await fit('first task, long member');
  await p.selectOption('#firstAgent','writer');
  allowSubmit=true;
  const [sent]=await Promise.all([p.waitForResponse(r=>r.url()===base+'/api/jobs'),click('#jobForm [type=submit]')]);
  allowSubmit=false;
  assert.equal(sent.status(),201);
  assert.equal(writes.length,1);
  assert.equal(writes[0].pin,first);assert.equal(writes[0].agent,'writer');
  assert.equal(writes[0].byRole,false);
  const receipt=await sent.json();
  await wait('#detail[open] #detailBody pre');await ready();
  await click('#detail .dialogHead button');await hidden('#detail');
  const guided=claim(receipt.id,'writer');
  assert.equal(guided.prompt,writes[0].prompt);
  finish(guided.id,'CLAWPOOL_OK');
  await click('#clearReceipt');await hidden('#receiptBar');
  console.log('PASS',mobile?'touch':'desktop','first Mac, explicit Agent selection, changed order, paused choice cleared, exact direct dispatch');

  const writerJob=submit('writer','准备下周的门店简报');
  claim(writerJob,'writer');
  const marketJob=submit('research','整理本周行业动态');
  claim(marketJob,'research');
  const waiting=submit('research','对照上月市场数据');
  beat();await refresh();
  await navigate(machinePath(first,'writer'));
  await wait('#roSearch');await chosen('writer');
  await expectRows(all);
  await fit('48 members');
  const summary=async free=>{
    const compact=(await text('#roSummary')).replace(/\s+/g,'');
    for(const [label,value] of [['已发现',48],['参与调度',45],['空闲并发',free]]){
      assert.ok(compact.includes(label+value)||compact.includes(value+label),compact);
    }
  };
  await summary(2);
  await screenshot();
  const sizes=mobile?[[658,320],[390,844],[820,940],[320,640]]:[[900,900],[741,840],[1440,1024]];
  for(const [width,height] of sizes){
    await p.setViewportSize({width,height});
    await fit('resize '+width);
    await checkSkills();
  }
  console.log('PASS host skill controls, long names, scroll and touch bounds at',sizes.map(([w])=>w).join(', '));
  await filter('busy',['research']);await hidden('[data-action=agentTask]');await hidden('#roTrial');
  assert.match(await text(member('research')),/成员已满/);
  await click('#roLocate');await chosen('writer');await expectRows(all);
  assert.equal(await p.inputValue('#roFilter'),'');
  await filter('free',others(active,'research'));
  await filter('waiting',['research']);await filter('inactive',excluded);
  await filter('unknown',['audit']);
  // Ordinary success, even with the standard response, is not a standard trial.
  await filter('untested',active);await filter('',all);
  await search('bRieF',['writer','research']);
  await search('EXport',['writer']);
  await search(modelPrefix+'2',['member-02']);
  assert.equal(await p.inputValue('#roSearch'),modelPrefix+'2');
  await search('Analysis-v2',[long]);
  await hidden('[data-action=agentTask]');await hidden('#roTrial');
  await search('archive.scan',[long]);
  await p.press('#roSearch','Enter');
  assert.equal(await p.evaluate(()=>document.activeElement.dataset.id),long);
  await click(member(long));await chosen(long);
  assert.equal(await p.inputValue('#roSearch'),'archive.scan');
  await fit('long ID');
  await click('[data-action=agentTask]');await wait('#composer');
  assert.equal(await p.inputValue('#composer [name=pin]'),first);
  assert.equal(await p.inputValue('#composer [name=agent]'),long);
  await hidden('#firstAgent');
  assert.ok(await p.isEditable('#composer [name=agent]'));
  await click('#composer .dialogHead button');await hidden('#composer');
  await search('unknown_member',[]);await hidden('[data-action=agentTask]');
  await click('#roLocate');await chosen(long);await expectRows(all);
  await search('strategy',[long]);
  await click('#roReset');await expectRows(all);
  await search('brief',['writer','research']);
  await p.focus('#roSearch');
  await p.evaluate(()=>document.querySelector('#roSearch').setSelectionRange(1,3));
  for(const reverse of [true,false]){
    beat({reverse});await refresh();
    assert.deepEqual(await p.evaluate(()=>{
      const el=document.activeElement;return [el.id,el.value,el.selectionStart,el.selectionEnd];
    }),['roSearch','brief',1,3]);
    await expectRows(['writer','research']);
  }
  await click(member('writer'));await chosen('writer');
  assert.equal(await p.inputValue('#roSearch'),'brief');
  await click('#roReset');
  beat({slots:2});await refresh();
  await summary(0);
  await filter('busy',active);
  assert.match(await text(member('translate')),/整机已满/);
  await filter('free',[]);await hidden('[data-action=agentTask]');
  await click('#roLocate');await chosen('writer');
  beat();await refresh();await summary(2);
  assert.equal(pool.get(waiting).status,'queued');
  pool.action(waiting,'cancel');
  finish(marketJob,'市场数据已整理');finish(writerJob,'简报已整理');
  beat();await refresh();
  await summary(4);await filter('waiting',[]);await click('#roReset');
  offline=true;
  await p.evaluate(()=>window.dispatchEvent(new Event('offline')));
  await wait('#warning');
  await hidden('[data-action=agentTask]');
  assert.ok(await p.isDisabled('#roTrial'));
  assert.ok(!(await text(member('writer'))).includes('可接单'));
  await filter('free',[]);
  offline=false;await refresh();await hidden('#warning');
  await expectRows(active);await click('#roReset');
  await chosen('writer');
  console.log('PASS 48 members, exact role/model/skill and availability filters, shared vs individual caps, focus and selection across heartbeats');

  // Waiting for the readiness response by URL proves that only the selected
  // pair is assessed. The user has not approved or sent anything.
  const [report]=await Promise.all([
    p.waitForResponse(r=>new URL(r.url()).pathname==='/api/readiness'),click('#roTrial')
  ]);
  assert.equal(report.status(),200);
  assert.equal(reports.length,1);
  assert.equal(reports[0].get('nodes'),first);
  assert.equal(reports[0].get('agent'),'writer');
  assert.equal(reports[0].get('requireTrials'),'1');
  const {nodes}=await report.json();
  assert.deepEqual(nodes.map(n=>[n.id,n.agents.map(a=>a.id)]),[[first,['writer']]]);
  const checkbox='#readinessDialog input[data-node][data-agent]';
  await wait(checkbox);
  assert.equal(await p.locator(checkbox).count(),1);
  assert.equal(await p.isChecked(checkbox),false);
  assert.ok(await p.isDisabled('#rdReview'));
  await click('#rdClose');await hidden('#readinessDialog');
  assert.equal(pool.sql('SELECT count(*) n FROM trial_items').get().n,0);
  // A separately authorized batch supplies the actual evidence. Matching
  // one member on Mac 01 must not verify its namesake on Mac 02.
  const target={node:first,agent:'writer',version:nodes[0].agents[0].version};
  const batch=startTrials(pool,master,{confirm:true,targets:[target]},'fixture-trial');
  const trial=claim(batch.items[0].jobId,'writer');
  assert.equal(trial.prompt,trialPrompt);finish(trial.id,'CLAWPOOL_OK');beat();await refresh();
  await filter('untested',others(active,'writer'));
  await navigate(machinePath(second,'writer'));
  await wait('#roFilter');
  assert.equal(await p.inputValue('#roFilter'),'');
  assert.equal(await p.inputValue('#roSearch'),'');
  await expectRows(['writer'],1);
  await p.selectOption('#roFilter','untested');
  await expectRows(['writer'],1);

  await navigate(machinePath(first,'writer'));await chosen('writer');
  await search('editorial',['writer']);
  await switchTo(viewer);await wait('#roSearch');
  assert.equal(await p.inputValue('#roSearch'),'');
  await expectRows(all);
  await hidden('#roTrial');await hidden('[data-action=agentTask]');await hidden('[data-action=profile]');
  assert.equal(await p.locator('#roFilter option[value=untested]').count(),0);
  assert.equal(await p.locator(globalList+' button').count(),0);
  await search('strategy',[long]);await fit('viewer');
  await switchTo(operator);await wait('#roTrial');await wait('[data-action=agentTask]');
  await hidden('[data-action=profile]');await chosen('writer');await checkSkills();
  await switchTo(employee);await hidden('#roSearch');await hidden('.agentPanel');
  assert.equal(await p.locator('.roster a').count(),0);
  assert.equal(writes.length,1);assert.deepEqual(errors,[]);
  console.log('PASS scoped standard trial check without consent or creation, matching evidence by pair, filter reset across Macs and four roles');
  await p.close();
}

try{
  browser=await launchPhone(tmp);
  await exercise(false);
  await exercise(true);
}finally{
  await browser?.close();
  for(const server of servers){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
  rmSync(tmp,{recursive:true,force:true});
}
