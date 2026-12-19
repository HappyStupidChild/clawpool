// Local, in-memory fixtures only. Keep sessions, browser downloads and caches inside the project.
import {chromium} from 'playwright-core';
import {createPoolServer} from '../lib/http.mjs';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';

const root=join(import.meta.dirname,'../.local/tmp');
mkdirSync(root,{recursive:true,mode:0o700});
const tmp=mkdtempSync(join(root,'ui-audit-'));
process.env.TMPDIR=tmp;
const admin=randomBytes(32).toString('base64url');
const {server,pool}=createPoolServer({admin,workers:{},file:':memory:',recoveryEnv:{}});
let browser;
try{
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  const operator=await fetch(base+'/api/users',{method:'POST',headers:{
    Authorization:'Bearer '+admin,'Content-Type':'application/json'
  },body:JSON.stringify({role:'operator',id:'operations'})}).then(r=>r.json());
  assert.ok(operator.token);
  const stamp=Date.parse('2026-12-18T08:00:00+08:00');
  const insert=pool.sql('INSERT INTO audits(at,actor,action,target) VALUES(?,?,?,?)');
  const at=i=>stamp+i*60000;
  const sample='cp_'+'q'.repeat(43),canary='private-fixture-never-export';
  const rows=[
    ['admin','nodes/mini-03/agents/writer','writer'],
    ['app:research','应用申请 · summarize','report-053'],
    ['operations','下载资料','market-report'],
    ['admin','apps/research/rotate','research'],
    ['app:weekly','应用申请 · draft','weekly-031'],
    ['operations','nodes/mini-02/capacity','mini-02'],
    ['admin','申请远程开机','mini-01 / automation']
  ];
  pool.transaction(()=>{
    for(let i=0;i<32;i++)insert.run(at(i),'app:research','应用申请 · SumMary','report-'+i);
    for(const fields of [
      ['app:researcher','应用申请 · SumMary','report-15'],
      ['app:research','应用申请 · SumMary','other-15'],
      ['app:research','应用撤回','report-15'],
      ['literal','<b>仅作文本</b>','<i>无需解析</i>'],
      ['literal','授权检查',sample],
      ['literal','下载资料','X'.repeat(150)]]){
      insert.run(at(15),...fields);
    }
    for(let i=0;i<224;i++)insert.run(at(i+40),...rows[i%rows.length]);
  });
  browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    downloadsPath:tmp,env:{PATH:process.env.PATH,HOME:tmp,TMPDIR:tmp,XDG_CACHE_HOME:tmp,XDG_CONFIG_HOME:tmp},
    args:['--disk-cache-dir='+tmp,'--disable-background-networking','--no-first-run','--disable-sync','--no-default-browser-check']});
  const p=await browser.newPage({viewport:{width:1440,height:1000},acceptDownloads:true,locale:'zh-CN',timezoneId:'Asia/Shanghai'});
  p.setDefaultTimeout(6500);
  const errors=[];
  p.on('pageerror',e=>errors.push(e.name));
  let held;
  const pause=new Promise(resolve=>{held=resolve});
  await p.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if(url.origin!==base)return route.abort();
    if(url.pathname==='/api/audit/history'){
      if(url.searchParams.get('actor')==='waiting'){
        await pause;
        return route.fulfill({json:{rows:[{seq:1,at:stamp,actor:'waiting',action:'read',target:canary}],nextBefore:null}});
      }
      if(url.searchParams.get('actor')==='literal'){
        const response=await route.fetch();
        const result=await response.json();
        result.rows=result.rows.map(row=>({...row,prompt:canary,token:sample}));
        return route.fulfill({response,json:result});
      }
    }
    return route.continue();
  });
  const visible=sel=>p.waitForSelector(sel,{state:'visible'});
  const login=async token=>{
    await p.fill('#login [name=token]',token);
    await p.press('#login [name=token]','Enter');
    await visible('#shell');
    await p.waitForSelector('nav [aria-current][href="#events"]',{state:'attached'});
  };
  const fits=async()=>{
    const issues=await p.evaluate(()=>{
      const selectors='#auditDialog,.auditBody,.auditTitle,.auditTools,.auditFoot,#auditSearch,#auditFilters,.auditRecord';
      return [...document.querySelectorAll(selectors)].filter(e=>e.clientWidth && e.scrollWidth>e.clientWidth+2)
        .map(e=>[e.id||e.className,e.clientWidth,e.scrollWidth]).slice(0,3);
    });
    assert.deepEqual(issues,[],'Responsive layout at '+p.viewportSize().width);
  };
  const perform=async selector=>{
    const response=p.waitForResponse(r=>r.url().startsWith(base+'/api/audit/history?'));
    await p.click(selector);
    const result=await response;
    assert.equal(result.status(),200);
    await p.waitForFunction(()=>document.querySelector('#auditResults')?.getAttribute('aria-busy')===null);
    return new URL(result.url()).searchParams;
  };
  const exportPage=async()=>{
    const ready=p.waitForEvent('download');
    await p.click('#auditExport');
    const download=await ready;
    assert.match(download.suggestedFilename(),/^clawpool-audit-\d+-\d+\.json$/);
    const stream=await download.createReadStream();
    const chunks=[];
    for await(const chunk of stream)chunks.push(chunk);
    await download.delete();
    const body=Buffer.concat(chunks).toString('utf8');
    assert.ok([canary,sample,admin,operator.token].every(value=>!body.includes(value)));
    const data=JSON.parse(body);
    assert.ok(data.rows.every(row=>Object.keys(row).sort().join(',')==='action,actor,at,seq,target'));
    return data;
  };
  const fill=(key,value)=>p.fill('#auditSearch [name='+key+']',value);
  const submit='#auditSearch button[type=submit]';
  const count=()=>p.locator('.auditRecord').count();
  await p.goto(base+'/#events');
  await login(admin);
  await perform('#openAudit');
  assert.equal(await count(),50);
  await fits();
  if(process.argv.includes('--screenshots')){
    await p.mouse.move(5,5);
    await p.waitForTimeout(600);
    await p.screenshot({path:join(import.meta.dirname,'../docs/images/audit.png')});
  }
  const last=Number((await p.locator('.auditSeq').last().textContent()).slice(1));
  const next=await perform('#auditNext');
  assert.equal(Number(next.get('before')),last);
  assert.equal(await p.locator('.auditSeq').first().textContent(),'#'+(last-1));
  await perform('#auditPrev');
  assert.equal(await p.isDisabled('#auditPrev'),true);
  for(const [name,value] of Object.entries({actor:'app:research',action:'申请 · summary',target:'REPORT',
    from:'2026-12-18T08:04',until:'2026-12-18T08:27'}))await fill(name,value);
  await p.selectOption('#auditSearch [name=limit]','20');
  assert.equal(await p.isDisabled('#auditExport'),true);
  const q=await perform(submit);
  assert.equal(Number(q.get('from')),at(4));
  assert.equal(Number(q.get('until')),at(27));
  assert.equal(await count(),20);
  const first=await exportPage();
  assert.equal(first.count,20);
  assert.equal(first.page,1);
  assert.equal(first.scope,'currentPage');
  assert.equal(first.timeMs.max,at(26));
  await perform('#auditNext');
  const second=await exportPage();
  assert.equal(second.count,3);
  assert.deepEqual([...first.rows,...second.rows].map(row=>row.target),Array.from({length:23},(_,i)=>'report-'+(26-i)));
  assert.ok(await p.isDisabled('#auditNext'));
  console.log('PASS administrator audit, exact actor, partial keywords, local time bounds, cursor and current-page export');
  await fill('until','2026-12-18T08:00');
  await p.click(submit);
  assert.match(await p.textContent('#auditError'),/结束时间/);
  assert.ok(await p.isDisabled('#auditExport'));
  await perform('#auditClear');
  await fill('actor','none');
  await perform(submit);
  assert.equal(await count(),0);
  assert.ok(await p.isDisabled('#auditExport'));
  await fill('actor','literal');
  await perform(submit);
  assert.equal(await count(),3);
  assert.equal(await p.locator('.auditRecord b,.auditRecord i').count(),0);
  assert.ok(!(await p.content()).includes(sample));
  const literal=await exportPage();
  assert.equal(literal.rows[2].action,'<b>仅作文本</b>');
  for(const [width,height] of [[320,640],[375,812],[390,844],[768,1024],[844,390]]){
    await p.setViewportSize({width,height});await fits();
  }
  await p.setViewportSize({width:375,height:812});
  await p.keyboard.press('Escape');
  await p.waitForSelector('#auditDialog',{state:'detached'});
  await perform('#openAudit');
  await fits();
  assert.ok(!(await p.locator('#auditFilters').evaluate(e=>e.open)));
  await p.click('#auditFilters summary');
  await fill('actor','literal');
  await perform(submit);
  await fits();
  assert.equal(await count(),3);
  console.log('PASS invalid/empty filters, escaping, export whitelist, keyboard close, compact filters and responsive widths');
  await p.click('#auditFilters summary');
  await fill('actor','waiting');
  const pending=p.waitForRequest(r=>r.url().startsWith(base+'/api/audit/history?') && new URL(r.url()).searchParams.get('actor')==='waiting');
  await p.click(submit);
  await pending;
  await p.evaluate(()=>signOut());
  held();
  await login(operator.token);
  assert.ok(!await p.isVisible('#openAudit'));
  await p.evaluate(()=>openAudit());
  assert.equal(await p.locator('#auditDialog').count(),0);
  assert.ok(!(await p.content()).includes(canary));
  const unauthorized=await fetch(base+'/api/audit/history',{headers:{Authorization:'Bearer '+operator.token}});
  assert.equal(unauthorized.status,403);
  assert.deepEqual(errors,[]);
  console.log('PASS logout clears a pending audit, late results discarded, operator denied in UI and API');
}finally{
  await browser?.close();
  server.closeAllConnections();
  server.close();
  rmSync(tmp,{recursive:true,force:true,maxRetries:3});
}
