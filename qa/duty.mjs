import {navTarget} from './nav-target.mjs';
// A synthetic shift with an old queue, a disconnected worker and a second operator.
// Only the loopback controller is real. The laptop's OpenClaw and user profile are unused.
import {chromium} from 'playwright-core';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';
import {once} from 'node:events';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';

const tmp=join(import.meta.dirname,'../.local/tmp');
mkdirSync(tmp,{recursive:true,mode:0o700});
const dir=mkdtempSync(join(tmp,'duty-'));
process.env.TMPDIR=dir;
const key=()=>randomBytes(32).toString('base64url');
const admin=key(),nodes=['mini-01','mini-02','mini-03'];
let now=Date.now()-900000;
const workers=Object.fromEntries(nodes.map(id=>[id,key()]));
const {server,pool,fleet,apps}=createPoolServer({admin,workers,clock:()=>now,recoveryEnv:{}});
const beat=(i,skill=true)=>fleet.heartbeat({id:nodes[i],instance:'proc-'+i,mock:false,slots:6,agents:['research'],tags:['office'],
  memory:36,cpu:20,running:[],machine:{fingerprint:String(i+1).repeat(64),hostname:nodes[i],ready:true,managed:true,gateway:true,
    checkedAt:now,agents:[{id:'research',skills:[{name:'news.digest',enabled:skill,eligible:skill}]}],skills:[]}});
const make=(prompt,extra={})=>pool.create({agent:'research',prompt,...extra}).id;
let browser;
try{
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  for(const [i,id] of nodes.entries()){
    beat(i);
    fleet.agentSettings(id,'research',{limit:1,paused:false,roles:['news']},'admin');
    fleet.settings(id,{name:['上海办公室','北京办公室','深圳办公室'][i],department:'市场部',group:'内容中心'});
  }
  const user=pool.access.issue({role:'operator',id:'shift'},master);
  const viewer=pool.access.issue({role:'viewer',id:'viewer'},master);
  const first=make('请核对实际执行结果',{pin:nodes[0]});
  assert.equal(pool.claim(nodes[0]).job.id,first);
  const ids=Array.from({length:27},(_,i)=>make('汇总公开简报 '+(i+1),{agent:'news',byRole:true,skill:'news.digest'}));
  now+=890000;
  pool.expire();
  beat(0,false);beat(1);
  pool.action(nodes[1],'pause');
  pool.snapshotIntervalSeconds=3600;
  pool.event('备份失败','模拟记录');
  const {token}=apps.issue({id:'notes',name:'简报平台',days:1,capabilities:[{
    id:'digest',description:'内容整理',agent:'research',nodes:[nodes[0]]
  }]});
  apps.submit(apps.authenticate('Bearer '+token),{capability:'digest',prompt:'整理会议记录',requestId:'sample'});
  assert.equal(pool.get(first).status,'review');
  browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    env:{PATH:process.env.PATH,HOME:dir,TMPDIR:dir,XDG_CACHE_HOME:dir,XDG_CONFIG_HOME:dir},
    args:['--disk-cache-dir='+dir,'--disable-background-networking','--no-first-run','--disable-sync','--no-default-browser-check']});
  const p=await browser.newPage({viewport:{width:1380,height:960},hasTouch:true,isMobile:true});
  p.setDefaultTimeout(6500);
  const errors=[];
  p.on('pageerror',e=>errors.push(e.message));
  p.on('dialog',d=>d.accept());
  await p.route('**/*',r=>r.request().url().startsWith(base+'/')?r.continue():r.abort());
  const wait=selector=>p.waitForSelector(selector,{state:'visible'});
  const click=selector=>p.locator(selector).first().click();
  const close=async()=>{await p.keyboard.press('Escape');await p.waitForSelector('dialog[open]',{state:'hidden'});};
  const login=async token=>{
    await p.fill('#login input',token);
    await click('#login button');
    await wait('.capacity');
  };
  const fits=async()=>assert.deepEqual(await p.evaluate(()=>{
    const items=[document.documentElement,...document.querySelectorAll('dialog[open],.duty,.waitingList,.queuePager,#fields,.queueSummary')];
    return items.filter(n=>n.clientWidth && n.scrollWidth>n.clientWidth+2).map(n=>n.id||n.tagName);
  }),[]);
  await p.goto(base);
  await login(admin);
  await wait('.duty');
  assert.match(await p.innerText('.duty'),/27 项任务排队/);
  assert.match(await p.innerText('.duty'),/1 项任务结果待核查/);
  assert.match(await p.innerText('.duty'),/最近一次快照失败/);
  assert.match(await p.innerText('.duty'),/72 小时/);
  assert.match(await p.locator('.summary .figure').nth(1).innerText(),/^1\s*\/\s*6/);
  if(process.argv.includes('--screenshots'))await p.screenshot({path:join(import.meta.dirname,'../docs/images/duty.png')});
  await click('[data-action=snapshotInfo]');await wait('#fields .backupSteps');await close();
  await click('.duty a[href="#jobs/review"]');
  await wait('[data-action=resolveJob]');
  assert.equal(await p.inputValue('#status'),'review');
  await click(await navTarget(p,'nav a[href="#overview"]'));
  await wait('.duty');
  console.log('PASS shift dashboard uses agent limits, links to review and flags backups and expiring keys');

  await click('[data-action=waiting]');await wait('#queueNext');
  assert.equal(await p.locator('#waitingList li').count(),25);
  pool.action(ids[24],'cancel');
  await click('#queueNext');await wait('#queuePrev');
  assert.equal(await p.locator('#waitingList li').count(),2);
  await click('#queuePrev');await wait('#queueNext');
  await click('#waitingList button');await wait('#candidateList');
  assert.match(await p.innerText('.routeHealth'),/0 \/ 3/);
  const statuses=await p.innerText('#candidateList');
  for(const key of ['离线','技能','暂停'])assert.ok(statuses.includes(key),key);
  for(const [width,height] of [[320,650],[390,844],[740,900],[1024,768]]){
    await p.setViewportSize({width,height});
    await fits();
  }
  await p.setViewportSize({width:390,height:844});
  await click('#queueBack');await wait('#queueNext');await fits();
  await click('#waitingList button');await wait('#candidateList');
  beat(0,true);
  await click('#queueRecheck');await wait('#candidateList');
  assert.match(await p.innerText('.routeHealth'),/1 \/ 3/);
  assert.match(await p.innerText('#candidateList'),/research/);
  await click('#queueDetail');await wait('#detail [data-action=diagnose]');
  await click('#detail [data-action=diagnose]');await wait('#candidateList');
  const claimed=pool.claim(nodes[0]).job;
  assert.equal(claimed.id,ids[0]);
  await click('#queueRecheck');await wait('#queueDetail');
  assert.match(await p.innerText('#fields'),/已离开队列/);
  await close();await fits();
  console.log('PASS paged long waits, per-node diagnostics, recheck, stale claim and phone layout');

  pool.finish({id:nodes[0],jobId:claimed.id,lease:claimed.lease,ok:false,output:'retry fixture'});
  await click(await navTarget(p,'nav a[href="#jobs"]'));
  const retry='button[data-action=retry][data-id="'+claimed.id+'"]';
  await wait(retry);
  const redraw=await p.evaluateHandle(()=>document.querySelector('button[data-action=retry][data-attempt="1"]'));
  pool.action(claimed.id,'retry');
  for(const id of ids.slice(1))if(pool.get(id).status==='queued')pool.action(id,'cancel');
  const rerun=pool.claim(nodes[0]).job;
  pool.finish({id:nodes[0],jobId:rerun.id,lease:rerun.lease,ok:false,output:'second attempt'});
  const rejection=p.waitForResponse(r=>r.url().endsWith('/retry'));
  await redraw.evaluate(element=>element.click());
  assert.equal((await rejection).status(),409);
  assert.equal(pool.get(claimed.id).status,'failed');
  await click('#logout');await login(user.token);await wait('.duty');
  assert.doesNotMatch(await p.innerText('.duty'),/应用令牌|外部请求/);
  await click('#logout');await login(viewer.token);
  assert.equal(await p.locator('.duty').count(),0);
  assert.deepEqual(errors,[]);
  console.log('PASS stale retries are rejected, staff and viewer dashboard restrictions hold');
} finally {
  await browser?.close();
  await new Promise(resolve=>server.close(resolve));
  rmSync(dir,{force:true,recursive:true,maxRetries:3});
}
