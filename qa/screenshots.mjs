// Generate the two GitHub product screenshots using only disposable local demo data.
import {chromium} from 'playwright-core';
import {createPoolServer} from '../lib/http.mjs';
import {createHash,randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';

const root=join(import.meta.dirname,'../.local/tmp'), images=join(import.meta.dirname,'../docs/images');
for(const folder of [root,images]) mkdirSync(folder,{recursive:true});
const tmp=mkdtempSync(join(root,'tour-'));
process.env.TMPDIR=tmp;
const ids=['mini-01','mini-02','mini-03','mini-04'];
const key=()=>randomBytes(32).toString('hex');
const digest=id=>createHash('sha256').update(id).digest('hex');
const workers=Object.fromEntries(ids.map(id=>[id,key()]));
const {server,pool,fleet}=createPoolServer({admin:key(),workers,demo:true});
let browser;
try {
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port;
  browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    env:{PATH:process.env.PATH,HOME:tmp,TMPDIR:tmp,XDG_CACHE_HOME:tmp,XDG_CONFIG_HOME:tmp},
    args:['--disk-cache-dir='+tmp,'--disable-background-networking','--no-first-run','--disable-sync','--no-default-browser-check']});
  const page=await browser.newPage({viewport:{width:1380,height:870},deviceScaleFactor:1.5});
  await page.route('**/*',r=>r.request().url().startsWith(origin+'/')?r.continue():r.abort());
  const roster=[['research','writer','editor'],['report','data'],['review','research'],['design','writer']];
  for(const [i,id] of ids.entries()){
    const tags=[['web','office'],['finance'],['web'],['studio']][i];
    const agents=roster[i];
    for(let j=0;j<24;j++){
      fleet.heartbeat({id,mock:true,agents,tags,slots:[5,4,3,4][i],instance:id,running:[],
        cpu:Math.round(27+i*7+10*Math.sin(j/2+i)+6*Math.sin(j*5+i)),
        memory:Math.round(43+i*4+5*Math.sin(j/4+i)+2*Math.sin(j+i)),
        machine:{hostname:id,chip:'Apple M4'+(i===0?' Pro':''),os:'macOS · arm64',cores:i?10:12,ramGB:i?24:48,
          fingerprint:digest(id),diskFreeGB:329-i*45,version:'2026.12.14',gateway:true,managed:true,ready:true,
          model:'mock/demo',agents:agents.map(id=>({id,model:'mock/demo'})),skills:tags.map(name=>({name,enabled:true,eligible:true})),checkedAt:Date.now()}});
    }
    fleet.settings(id,{name:['市场调研组','数据分析组','内容审核组','设计协作组'][i],group:'上海办公室',department:i===1?'运营部':'市场部'});
  }
  for(const [i,prompt] of ['整理客户访谈纪要','生成周销售报告','核查文档引用来源','提炼设计需求','分析新产品反馈','对比本周销售趋势','复核外发材料','整理发布计划','整理行业动态与来源'].entries()){
    const index=i%4,node=ids[index];
    const {id}=pool.create({agent:roster[index][0],prompt,pin:node});
    const {job}=pool.claim(node);
    if(i<5)pool.finish({id:node,jobId:id,lease:job.lease,ok:true,output:'模拟任务已完成'});
  }
  await page.goto(origin);
  await page.waitForSelector('button[data-action="node"]');
  await page.screenshot({path:join(images,'overview.png'),fullPage:true});
  await page.locator('button[data-action="node"]').first().click();
  await page.waitForSelector('.machine');
  await page.screenshot({path:join(images,'device.png'),fullPage:true});
} finally {
  await browser?.close();
  server.close();
  rmSync(tmp,{recursive:true,force:true,maxRetries:3});
}
