// Read-only navigation through the real in-memory UI. The external application
// integration pages are outside this test. Only follow known local destinations.
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {master} from '../lib/access.mjs';
import {createPoolServer} from '../lib/http.mjs';
import {launchPhone} from './phone-browser.mjs';

const allowed=new Set(('overview workbench messages sent following results progress '+
  'chat chat/groups management/oncall staff agents teams users/positions skillMarket '+
  'jobs queue teams/projects workflows studio automation nodes openclaw remote commands '+
  'connections models drive knowledge files marketplace analytics analytics/cost analytics/staff '+
  'usage load executions management users users/departments management/backups certificates events').split(' '));
// Wait for the empty-state or device tools before checking links in async pages.
const checkLinks={
  remote:['#rcLinks','#nodes/mini-test'],results:['#rsRows','#jobs'],progress:['#pgSummary','#jobs'],
  analytics:['#axGuide','#load','#usage'],'analytics/cost':['#axGuide','#load','#usage'],
  'analytics/staff':['#axGuide','#staff','#load','#usage']
};
const root=join(import.meta.dirname,'../.local/tmp');
mkdirSync(root,{recursive:true,mode:0o700});
const tmp=mkdtempSync(join(root,'tour-'));
process.env.TMPDIR=tmp;
const key=()=>randomBytes(32).toString('base64url');
const admin=key(),workers={'mini-test':key()};
const {server,pool,fleet}=createPoolServer({admin,workers,file:':memory:',accountingEnv:{},recoveryEnv:{}});
const failures=[],covered=new Set();
const widths=process.argv.includes('--breakpoints')?[1366,1024,820,741,740,390,320]:[1366,320];
let browser;
try{
  fleet.heartbeat({id:'mini-test',instance:'qa',mock:false,cpu:10,memory:20,slots:2,tags:[],agents:['main'],running:[],
    machine:{fingerprint:'a'.repeat(64),hostname:'Mac',checkedAt:Date.now(),ready:true,gateway:true,
      transport:'loopback',agents:[{id:'main'}],skills:[]}});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  browser=await launchPhone(tmp);
  for(const role of ['admin','operator','employee','viewer']){
    const token=role==='admin'?admin:pool.access.issue({id:'qa-'+role,role,...(role==='employee'?{department:'甲组',agents:['main']}:{})},master).token;
    const p=await browser.newPage({viewport:{width:1366,height:900},hasTouch:true,serviceWorkers:'block'});
    let context=role;
    const fail=reason=>{const note=context+' '+reason;console.error(note);failures.push(note);};
    p.on('pageerror',e=>fail(e.message));
    p.setDefaultTimeout(6500);
    await p.route('**/*',r=>r.request().url().startsWith(base+'/')?r.continue():r.abort());
    await p.goto(base+'/#'+(role==='employee'?'workbench':'overview'));
    await p.fill('#login [name=token]',token);
    const activate=selector=>process.argv.includes('--touch')?p.tap(selector):p.click(selector);
    await activate('#login [type=submit]');
    await p.waitForSelector('#moduleBar button:not([hidden])');
    const destinations=await p.locator('#destinations a:not([hidden])').evaluateAll(links=>links.map(a=>({
      path:a.hash.slice(1),group:a.dataset.section,title:moduleNavigation.title(a.hash.slice(1))
    })));
    const listed=destinations.filter(entry=>allowed.has(entry.path));
    const routes=destinations.map(item=>item.path);
    assert.equal(new Set(routes).size,routes.length,'duplicate route');
    assert.ok(listed.length>=4);
    for(const item of listed)covered.add(item.path);
    assert.deepEqual(routes.filter(path=>!allowed.has(path)&&!['apps','appOrders','apiCenter'].includes(path)),[],'Review new routes before including them');
    const landing=listed[0];
    const quick=await p.evaluate(()=>quickFeatures().map(entry=>entry.destination));
    assert.deepEqual(routes.filter(path=>!quick.includes(path)),[],role+' missing quick navigation');
    for(const width of widths){
      await p.setViewportSize({width,height:width===320?690:900});
      for(const item of [...listed,landing]){
        context=role+' '+width+' '+item.path;
        const link='a[href="#'+item.path+'"]';
        if(width>=741){
          const button='#moduleBar [data-module="'+item.group+'"]';
          if(await p.getAttribute(button,'aria-pressed')!=='true')await activate(button);
          await activate('#destinations '+link);
        }else if(await p.isVisible('#destinations '+link)){
          await p.tap('#destinations '+link);
        }else{
          await p.tap('#more');
          await p.tap('#moreLinks '+link);
        }
        await p.waitForFunction(path=>location.hash==='#'+path&&
          document.querySelector('#destinations [aria-current="page"]')?.hash==='#'+path,item.path);
        await p.waitForFunction(()=>document.querySelector('#content').innerText.trim().length>0);
        const [ready,...links]=checkLinks[item.path]||[];
        if(ready)await p.waitForSelector(ready);
        for(const target of links){
          if(await p.locator('#content a[href="'+target+'"]').count()!==1)fail('expected one link to '+target);
        }
        const issues=await p.evaluate(({path,group,title})=>{
          const issues=[],q=s=>document.querySelector(s);
          const current=[...document.querySelectorAll('#destinations [aria-current="page"]')];
          const content=q('#content');
          const ids=[...content.querySelectorAll('[id]')].map(x=>x.id).filter(Boolean);
          if(new Set(ids).size!==ids.length)issues.push('duplicate id in current view');
          if(!title||q('#title').textContent!==title)issues.push('title '+q('#title').textContent+' expected '+title);
          if(current.length!==1||current[0].hash!=='#'+path)issues.push('current '+current.map(a=>a.hash));
          if(q('#routeNotice')&&!q('#routeNotice').hidden)issues.push('unexpected fallback');
          if(!content.innerText.trim())issues.push('empty');
          if(q('#moreMenu').open)issues.push('navigation menu did not close');
          for(const link of content.querySelectorAll('.mgTabs a,button')){
            if(!link.offsetWidth||link.closest('dialog'))continue;
            if(link.clientWidth&&link.scrollWidth>link.clientWidth+5)issues.push('clipped '+(link.id||link.className));
          }
          if(q('#moduleBar [aria-pressed=true]')?.dataset.module!==group)issues.push('group');
          if(innerWidth<741&&current.length===1&&current[0].classList.contains('pocket')===q('#more').classList.contains('current'))issues.push('mobile selection');
          if(document.documentElement.scrollWidth>innerWidth+1)issues.push('width '+document.documentElement.scrollWidth);
          return issues;
        },item);
        for(const issue of issues)fail(issue);
      }
    }
    console.log(role,listed.length,'destinations');
    await p.close();
  }
  assert.deepEqual([...covered].sort(),[...allowed].sort(),'untested local destination');
  assert.deepEqual(failures,[]);
  console.log('PASS',covered.size,'distinct local routes at '+widths.join(', ')+' pixels');
}finally{
  await browser?.close();
  server.close();
  rmSync(tmp,{recursive:true,force:true});
}
