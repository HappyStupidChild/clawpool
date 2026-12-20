import { randomBytes,randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createPoolServer } from './lib/http.mjs';
import { master } from './lib/access.mjs';
import { changeFollows } from './lib/follows.mjs';
import { check } from './lib/pool.mjs';
import { startWorker } from './lib/worker.mjs';

const token = () => randomBytes(32).toString('base64url');
const configs = [
  {id:'mini-01', agents:['main','research'], tags:['web','research'], slots:3},
  {id:'mini-02', agents:['main','writer'], tags:['docs','report'], slots:2},
  {id:'mini-03', agents:['main','research','writer'], tags:['web','docs'], slots:4},
];
const workers = Object.fromEntries(configs.map(n => [n.id, token()]));
// This self-contained environment never uses real rates or usage.
const accountingEnv={
  NODE_AGENT_DEPARTMENTS:JSON.stringify({'mini-01/main':'调研组','mini-02/main':'运营组','mini-03/main':'客服组'}),
  AGENT_DEPARTMENTS:JSON.stringify({research:'调研组',writer:'运营组'}),
  MODEL_RATES:JSON.stringify({'demo/assistant':{input:2,output:8}})
};
// Optional, once per local demonstration. The three requests pass through the
// normal application quota, grants, approval and queue path. Never return a key.
function approvalDemo(pool,apps){
  const id='approval-lab';
  check(!pool.sql('SELECT 1 FROM apps WHERE id=?').get(id),'演练应用已存在，请在应用接入中核对原任务',409);
  const jobs=[
    {id:'report',agent:'brief',byRole:true,nodes:['mini-03'],description:'汇总三条模拟调研结论'},
    {id:'translate',agent:'writer',nodes:['mini-02'],description:'将模拟会议摘要译成英文'},
    {id:'layout',agent:'research',desktop:true,nodes:['mini-01'],description:'模拟核对报告的桌面排版'}
  ];
  const {token}=apps.issue({id,name:'审批演练 · 模拟业务平台',days:1,
    capabilities:jobs.map(cap=>({...cap,approval:true})),maxActive:3,dailyLimit:3});
  const app=apps.authenticate('Bearer '+token);
  for(const cap of jobs){
    apps.submit(app,{requestId:'demo-'+cap.id,capability:cap.id,prompt:'仅供演练。'+cap.description+'，输出一条示例结果。'});
  }
  pool.access.audit(master,'创建审批演练',id);
  return {id,count:jobs.length};
}
// Only the first mock run of this specific job fails. Use the normal claim,
// reporting and retry paths so the two assignees reflect actual availability.
let failOnce='';
function executionDemo(pool){
  failOnce=pool.transaction(()=>{
    const {id}=pool.create({agent:'brief',byRole:true,maxAttempts:2,prompt:'演练自动重试，整理一份模拟团队简报。'});
    pool.access.audit(master,'演练自动重试',id);
    return id;
  });
  return failOnce;
}
function failDemoAttempt(id){
  if(id!==failOnce)return false;
  failOnce='';
  return true;
}
const { server, pool, fleet, budgets, jobInputs, targetGuides } = createPoolServer({demo:true,admin:token(),workers,accountingEnv,approvalDemo,executionDemo});
server.listen(Number(process.env.PORT ?? 4311), '127.0.0.1');
await once(server, 'listening');
const url = 'http://127.0.0.1:' + server.address().port;
const started = configs.map((n,i) => startWorker({...n, url, token:workers[n.id], mock:true,
  mockFailure:failDemoAttempt,
  mockUsage:{provider:'demo',model:'assistant',input:1200+300*i,output:450+150*i},
  intervalMs:500, mockDelayMs:3500+1000*i}));
// Seed only the in-memory demo after discovery so a role can be tried on one Mac.
for (let turn=0;turn<60 && pool.nodes().length<configs.length;turn++)
  await new Promise(resolve=>setTimeout(resolve,50));
for (const n of pool.nodes()) {
  fleet.settings(n.id,{department:n.id==='mini-01'?'调研组':'运营组'});
  for (const id of n.agents) {
    const roles=id==='main'?['office']:id==='writer'?['office','brief']:['brief'];
    fleet.agentSettings(n.id,id,{limit:id==='main'?null:1,paused:false,roles},'demo');
  }
}
for(const [department,agent,byRole,name,description] of [
  ['运营组','writer',false,'文案撰写','整理产品周会纪要，提取负责人和截止日期。'],
  ['运营组','brief',true,'门店简报','对比各门店本周和上周客流，列出缺货风险。'],
  ['调研组','brief',true,'市场调研简报','整理公开的产品动态，附上信息来源。']
])targetGuides.save(master,{department,agent,byRole,name,description,revision:0});
const {month}=budgets.summary();
for(const [department,limitUsd,limitTokens] of [['调研组',0.05,9000],['运营组',0.0195,5500]])
  budgets.change(master,{action:'set',month,department,limitUsd,limitTokens,warningPct:80,revision:0,confirm:true});
// Let first-time users compare a body hit outside the actual quote with a
// short extract they can send, without uploading any real business data.
const stores=['门店,本周客流,上周客流,缺货天数','星桥,2470,2200,2','湖滨,1920,2180,0','南园,3430,3150,1'];
const storeRefs=[];
for(const [name,department,plain] of [
  ['华东门店巡检记录.md','门店运营',Array.from({length:180},(_,i)=>
    '巡检 '+(i+1)+' · 核对货架、盘点余量，确认当班交接记录。').join('\n')+'\n附表\n'+stores.join('\n')+
    '\n复核记录\n星桥店本周缺货天数为 2 天，建议周三前补充 30 件。\n南园店本周缺货天数为 1 天，建议周五前补充 15 件。'],
  ['华东门店周报.csv','门店运营',stores.join('\n')],
  ['华东门店周报.csv','客户服务','门店,咨询量,退换货\n星桥,104,3\n湖滨,82,1\n南园,141,4'],
  ['本周简报要求.md','门店运营','对比各店本周和上周客流，列出影响最大的两项变化。请单列缺货风险与补货建议。'],
]){
  const {id}=pool.access.upload(master,{name,department,kind:'knowledge',data:Buffer.from(plain).toString('base64')});
  if(department==='门店运营'&&name!=='华东门店巡检记录.md')storeRefs.push(id);
}
// An in-memory example to reopen on first use. This does not enqueue any work.
jobInputs.drafts.save(master,randomUUID(),{
  title:'华东门店回访 · 待补充',prompt:'结合两份资料，按门店列出客流变化，标记需要跟进的缺货问题。',
  agent:'brief',byRole:true,knowledge:storeRefs,tag:'',pin:'mini-03',skill:'',desktop:false,
  priority:0,timeoutSec:300,revision:0,missing:0
});
for (const [agent,prompt,title] of [
  ['research','汇总本周公开产品更新，列出信息来源','产品动态 · 本周更新'],
  ['writer','整理产品周会纪要，提取负责人和截止日期','产品周会 · 行动清单'],
  ['main','把上周的售后问题按主题分类','售后反馈分类'],
  ['writer','根据周报草拟下周工作计划','运营周报 · 下周计划'],
]){
  const {id}=jobInputs.submit(master,{agent,prompt,title});
  // Follow the two writing tasks before the mock Workers can claim them.
  if(agent==='writer')changeFollows(pool,master,{action:'follow',id});
}
console.log('ClawPool 本机演示 · 模拟节点、用量与单价，不调用模型 ·', url);
async function stop() {
  await Promise.all(started.map(w=>w.stop()));
  server.close();
}
for (const signal of ['SIGINT','SIGTERM']) process.once(signal,stop);
