// Only synthetic loopback Workers. No public services or application adapters.
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';
import {trackClaim,finishDelivery} from '../lib/deliveries.mjs';
import {launchPhone} from './phone-browser.mjs';

const dir=join(import.meta.dirname,'../.local/tmp');
mkdirSync(dir,{recursive:true});
const tmp=mkdtempSync(join(dir,'analytics-'));
const key=()=>randomBytes(32).toString('base64url'),admin=key();
const ids=['mini-01','mini-02','mini-03','mini-04'],names=['市场调研','技术文档','质量复核','数据分析'];
const agents=['main','writer','main','analyst'];
const departments=['市场部','研发部','质量部','市场部'];
const at=Date.parse('2027-04-12T01:00:00Z');
let now=at-14*86400000;
const accountingEnv={MODEL_RATES:JSON.stringify({'sample/reasoning':{input:4,output:9},'sample/writer':{input:2,output:6}}),
  NODE_AGENT_DEPARTMENTS:JSON.stringify(Object.fromEntries(ids.map((id,i)=>[id+'/'+agents[i],departments[i]])))};
const {server,pool:p,fleet,ledger}=createPoolServer({file:':memory:',admin,workers:Object.fromEntries(ids.map(id=>[id,key()])),
  clock:()=>now,recoveryEnv:{},accountingEnv});
function beat(i){
  const id=ids[i];
  fleet.heartbeat({id,instance:id,slots:4,agents:[agents[i]],tags:[],running:[],cpu:24,
    memory:47,mock:false,machine:{managed:true,gateway:true,checkedAt:now,ready:true,hostname:id,skills:[],
    fingerprint:String(i+1).repeat(64),agents:[{id:agents[i],name:names[i],skills:[]}]}});
}
let browser;
try{
  ids.forEach((_,i)=>beat(i));
  const days=[19,32,34,42,38,28,26,24,33,40,31,45,48,37];
  for(let d=0;d<days.length;d++)for(let n=0;n<days[d];n++){
    now=at-(14-d)*86400000+(n+1)*1200000;
    const i=(n+2*d)%4,id=ids[i];
    beat(i);
    p.access.job(master,{agent:agents[i],pin:id,prompt:'内部样例'});
    now+=500+n*150;
    const {job}=p.claim(id);assert.ok(job);
    trackClaim(p,id,job);
    now+=5700+n*640+i*1800;
    const usage=n===12?{total:3970}:{provider:'sample',model:n===5?'archive':i%2?'writer':'reasoning',
      input:50000+n*230,output:10000+i*400};
    finishDelivery(p,ledger.accounting,{id,instance:id,jobId:job.id,lease:job.lease,ok:n!==16&&n!==33,usage,output:'内部交付'});
    if(n%3===0){
      const {identity}=p.sql('SELECT identity FROM staff_attempts WHERE jobId=?').get(job.id);
      p.staff.rate(master,{identity,jobId:job.id,attempt:1,score:5-((n+i)%3===2?0:n%2),note:'内部评价',revision:'initial'});
    }
  }
  now=at;ids.forEach((_,i)=>beat(i));
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const touch=process.argv.includes('--webkit'),preview=process.argv.includes('--preview');
  browser=await launchPhone(tmp);
  const page=await browser.newPage({hasTouch:touch,viewport:{width:1440,height:1120},timezoneId:'Asia/Shanghai',serviceWorkers:'block',acceptDownloads:true});
  const origin='http://127.0.0.1:'+server.address().port;
  await page.route('**/*',r=>r.request().url().startsWith(origin+'/')?r.continue():r.abort());
  const errors=[];
  page.on('pageerror',e=>{console.error(e.message);errors.push(e.message);});
  page.on('response',r=>{if(r.url().includes('/analytics/')&&r.status()!==200)errors.push(String(r.status()));});
  page.setDefaultTimeout(6000);
  const press=s=>touch?page.locator(s).first().tap():page.locator(s).first().click();
  const wait=async s=>page.waitForSelector(s).catch(async e=>{throw Error(s+' '+(await page.locator('#axWarning,#axDetailState').allTextContents()).join(' ')+e.message);});
  const fit=async width=>{
    await page.setViewportSize({width,height:width<600?930:1220});
    await page.evaluate(()=>{document.activeElement?.blur();scrollTo(0,0);});
    await page.waitForTimeout(130);
    const bad=await page.evaluate(()=>[document.documentElement,...document.querySelectorAll('#axHome,#axBoard,#axChart,.axTable,#axDialog,.axBox,#axHome button,.axKey,.axBars,.axFacts')].filter(el=>el.clientWidth&&el.scrollWidth>el.clientWidth+2).map(el=>el.id||el.className||el.tagName));
    assert.deepEqual(bad,[],String(width)+' '+bad.join(','));
  };
  await page.goto(origin+'/#analytics');
  await page.fill('#login [name=token]',admin);await press('#login [type=submit]');
  await wait('#axRows [data-row]');
  assert.equal(await page.innerText('#axMetrics strong:first-of-type >> nth=0'),'258');
  for(const [suffix,heading,defaultGroup] of [['','使用分析','node'],['cost','成本分析','department'],['staff','员工绩效','person']]){
    if(suffix)await page.goto(origin+'/#analytics/'+suffix);
    await wait('#title:has-text("'+heading+'")');await wait('#axRows [data-row]');
    assert.equal(await page.inputValue('#axGroup'),defaultGroup);
    for(const w of [320,768,1024,1440,390]){
      await fit(w);
      assert.equal(await page.locator('.axPanels').evaluate(el=>getComputedStyle(el).gridTemplateColumns.split(' ').length),w>950?2:1);
      if(preview&&[1440,390].includes(w)){
        const path=join(import.meta.dirname,'../docs/images/main');
        mkdirSync(path,{recursive:true});
        await page.screenshot({animations:'disabled',path:join(path,'analytics'+(suffix?'-'+suffix:'')+(w===390?'-mobile':'')+'.png')});
      }
    }
    assert.equal(await page.locator('.axPanels').evaluate(el=>getComputedStyle(el).gridTemplateColumns.split(' ').length),1);
    if(suffix==='cost')assert.match(await page.innerText('#axInsights'),/缺单价/);
    if(suffix==='staff')assert.match(await page.innerText('#axRows'),/质量复核/);
  }
  await press('[data-bin="1"]');
  await wait('[data-bin="1"][aria-pressed=true]');
  await page.selectOption('#axMetric','wait');
  await wait('#axTip:has-text("首次等待")');
  await press('#axRows [data-row]');
  await wait('#axDetail [data-action=job]');await fit(320);
  await press('#axDetailPager [data-move="1"]');await wait('#axDetailPager[data-page="2"] small');
  await press('#axClose');
  await press('#axMore');await fit(320);
  await page.selectOption('#axNode','vmini-01');
  await page.selectOption('#axQuality','missing');
  await press('#axFilters [type=submit]');
  await wait('#axWindow:has-text("计价缺口")');
  assert.doesNotMatch(await page.innerText('#axRows'),/mini-02/);
  await press('#axClear');await wait('#axRows:has-text("mini-02")');
  await page.selectOption('#axGroup','model');await wait('#axRows:has-text("sample/writer")');
  await page.selectOption('#axSort','gaps');await wait('#axBoard:not([inert])');
  await page.selectOption('#axPeriod','custom');await fit(320);
  await page.fill('#axFrom','2027-04-11T09:00');await page.fill('#axUntil','2027-04-12T09:00');
  await press('#axFilters [type=submit]');await wait('#axWindow:has-text("2027-04-11")');
  if(!touch){
    const [download]=await Promise.all([page.waitForEvent('download'),press('#axCsv')]);
    assert.match(download.suggestedFilename(),/^ClawPool-model-\d+\.csv$/);
    await download.delete();
  }
  await press('[data-ax="all"]');await press('#axDetail [data-action=job]');await wait('#detail[open]');
  assert.deepEqual(errors,[]);
  console.log('PASS usage, cost, staff, trends, five widths, filters, detail paging and custom range'+(!touch?', CSV':''));
}finally{
  await browser?.close();
  server.closeAllConnections();await new Promise(r=>server.close(r));
  rmSync(tmp,{recursive:true,force:true});
}
