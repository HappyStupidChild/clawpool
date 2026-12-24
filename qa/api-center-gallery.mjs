// Documentation only. Render fixed sample data. No app endpoint, trial submission or external call.
import {launchPhone} from './phone-browser.mjs';
import {releaseVersion} from '../lib/protocol.mjs';
import {createPoolServer} from '../lib/http.mjs';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
const stamp=Date.parse('2026-12-22T10:25:00+08:00'), day=86400000,rand=()=>randomBytes(32).toString('hex');
const template=(id,name,platform,ownerLabel,age,i)=>({
  id,name,platform,ownerLabel,environment:i===1?'staging':'production',tokenVersion:2,settingsVersion:1,revision:3,
  createdAt:stamp-20*day,expiresAt:stamp+age*day,submissionsPaused:i===1,
  catalogReadAt:i===1?null:stamp-8*day,lastUsedAt:i===1?null:stamp-12*60000,
  dailyLimit:80,maxActive:6,stats:{today:[28,0,80,18][i],active:i===0?2:0,succeeded:[218,0,188,125][i],failed:i===1?0:1,tokens:i===1?0:158700,costUsd:i===1?0:1.82},
  capabilities:[{id:'brief',agent:'writer',description:'将销售周报提炼成三条重点与下周行动清单。',byRole:false,approval:true,desktop:false,skill:'',tag:'office',nodes:['mini-01','mini-02'],timeoutSec:300,availability:i===1?'busy':'ready'}]
});
const apps=[template('sales-hub','销售周报助手','dify','销售运营组',24,0),template('weekly-news','市场资讯归档','n8n','市场部',4,1),template('product-brief','产品简报','openclaw','产品组',0.25,2),template('report-desk','运营月报','paperclip','运营支持',-0.15,3)];
const definition={mode:'optional',instruction:'请整理本周重点、风险和下周行动。按选择的报告形式输出，不添加未核实数据。',
 fields:[{id:'week',label:'统计周期',type:'text',required:true,maxLength:80},
  {id:'notes',label:'销售进展',type:'text',required:true,maxLength:1500},
  {id:'format',label:'交付形式',type:'choice',required:true,options:['管理摘要','详细报告']}]};
apps[0].capabilities[0].form={mode:'optional',version:2,stale:false};
const view={appId:'sales-hub',capability:'brief',revision:3,settingsVersion:1,tokenVersion:2,base:2,
 versions:[{version:2,definition,createdAt:stamp-10*day,actor:'admin',revision:3}],openapi:{servers:[]}};
const dir=mkdtempSync(join(import.meta.dirname,'../.local/tmp/api-gallery-')),browser=await launchPhone(dir),admin=rand();
const {server,fleet}=createPoolServer({admin,demo:false,workers:{'mini-01':rand(),'mini-02':rand()},file:':memory:',clock:()=>stamp,accountingEnv:{},recoveryEnv:{}});
for(const id of ['mini-01','mini-02']){
 fleet.heartbeat({id,instance:id,mock:false,workerVersion:releaseVersion,agents:['writer'],tags:['office'],slots:4,running:[],cpu:34,memory:50,machine:{fingerprint:rand(),skills:[],ready:true,managed:true,gateway:true,checkedAt:stamp,version:'2026.12.17',agents:[{id:'writer',name:'中文撰稿',skills:[]}]}});
 fleet.settings(id,{name:id==='mini-01'?'上海编辑室':'杭州简报组',department:'内容运营部'});
}
server.listen(0,'127.0.0.1');await once(server,'listening');
const base='http://127.0.0.1:'+server.address().port;
try{
for(const mobile of [false,true]){
 const p=await browser.newPage({viewport:mobile?{width:414,height:916}:{width:1440,height:1024},isMobile:mobile,hasTouch:mobile,timezoneId:'Asia/Shanghai',locale:'zh-CN',serviceWorkers:'block'});
 p.on('pageerror',e=>console.log(e.message));p.setDefaultTimeout(4000);
 await p.route('**/*',async r=>{
  const u=new URL(r.request().url());
  if(u.origin===base&&u.pathname==='/api/app-forms/view')return r.fulfill({json:view});
  if(u.origin!==base||r.request().method()!=='GET'||(u.pathname.startsWith('/api/')&&u.pathname!=='/api/state'))return r.abort();
  if(u.pathname==='/api/state'){
    const response=await r.fetch(),json=await response.json();
    return r.fulfill({response,json:{...json,apps,appUrl:'https://apps.example.com',appApprovals:[],appApprovalCount:0}});
  }
  return r.continue();
 });
 for(const form of [false,true]){
   await p.goto(base+'/#apiCenter/sales-hub/brief'+(form?'/form':''));
   if(!form){await p.fill('#login [name=token]',admin);await p.click('#login [type=submit]');}
   await p.waitForSelector(form?'#acEdit':'#acKit pre');
   await p.evaluate(async mobile=>{await document.fonts.ready;document.activeElement?.blur();
     scrollTo(0,mobile?document.querySelector('#acMenu').getBoundingClientRect().top+scrollY-8:0);
   },mobile);
   await p.waitForTimeout(250);
   const name='api-center'+(form?'-form':'')+(mobile?'-mobile':'');
   const dest=process.argv.includes('--preview')?'docs/images/main':dir;
   await p.screenshot({path:join(dest,name+'.png'),animations:'disabled',fullPage:false});
   console.log(name);
 }
 await p.close();
}
}finally{await browser.close();server.close();rmSync(dir,{recursive:true,force:true});}
