import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID,generateKeyPairSync} from 'node:crypto';
import {createServer} from 'node:http';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';
import {inspectClaw} from '../lib/claw-config.mjs';
import {queueInspection} from '../lib/queue-analysis.mjs';
import {validSeal} from '../lib/device-settings.mjs';

const token=()=>randomBytes(32).toString('hex');
const base='https://gateway.example.invalid/v1';
const listen=async(t,s)=>{
  await new Promise(resolve=>s.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(r=>s.close(r)));
  return 'http://127.0.0.1:'+s.address().port;
};
async function lab(t,accountingEnv={}){
  const admin=token(),workers={left:token(),right:token()},secret=token();
  const {server,pool,fleet}=createPoolServer({file:':memory:',admin,workers,observerKey:token(),accountingEnv,recoveryEnv:{}});
  const operator=pool.access.issue({id:'reader',role:'operator'},master).token;
  const url=await listen(t,server);
  const api=async(verb,data={},status=200,user=admin,key=randomUUID())=>{
    const res=await fetch(url+'/api/'+(verb==='jobs'||verb.includes('/')?verb:'models/'+verb),{method:'POST',
      headers:{'Content-Type':'application/json',authorization:'Bearer '+user,'Idempotency-Key':key},body:JSON.stringify(data)});
    const raw=await res.text();
    assert(!raw.includes(secret));assert.equal(res.status,status,verb+' '+(res.ok?'':JSON.parse(raw).error));
    return JSON.parse(raw);
  };
  const models=['work/one','work/two'];
  const beat=(id,publicKey='',revision='a'.repeat(64))=>pool.transaction(()=>fleet.heartbeat({
    id,instance:'qa',mock:false,cpu:5,memory:10,slots:2,agents:['main'],tags:[],running:[],chatProtocol:1,
    machine:{fingerprint:(id==='left'?'b':'c').repeat(64),hostname:id,agents:[{id:'main',model:models[0]}],
      ready:true,checkedAt:Date.now(),skills:[],gateway:true,managed:true,
      delegation:{create:false,agents:false,slots:false,models:false,skills:false,upgrades:false,allowedAgents:['main'],
        allowedSkills:[],removable:[],availableModels:[],allowedModels:models},
      configuration:{protocol:1,checkedAt:Date.now(),revision,writable:true,publicKey,reason:'',
        permissions:{runtime:true,mac:false,providers:[{id:'work',urls:[base],keys:true}]},models,
        claw:inspectClaw({models:{providers:{work:{baseUrl:base,apiKey:token(),api:'openai-completions',models:[{id:'one'},{id:'two'}]}}}})}}}));
  beat('left');beat('right');
  const devices=(await api('view')).nodes.map(({id,identity})=>({id,identity}));
  assert.equal(devices.length,2);
  const channel={label:'业务专线',provider:'work',base,models:['one','two'],devices,enabled:true};
  return {api,pool,beat,channel,secret,operator,workers,admin};
}
test('channel credentials are write-only, bound to their destination and separate from duty',async t=>{
  const {api,channel,secret,pool,operator,workers}=await lab(t);
  await api('view',{},403,operator);
  await api('save',{...channel,secret:workers.left},400);
  await api('save',{...channel,devices:[{id:'right',identity:token()}]},409);
  const row=await api('save',{...channel,secret});
  assert(pool.modelCenter.matchesKey(secret));
  const {channels:[entry]}=await api('view');
  assert(entry.hasKey);assert(!('secret'in entry));
  const db=pool.sql('SELECT * FROM model_channels').get();
  assert(!Buffer.from(db.box).includes(secret));
  await api('save',{...channel,...row,keep:true,base:'https://other.invalid/v1'},400);
  const rotated=await api('save',{...channel,...row,secret:token()});
  assert(!pool.modelCenter.matchesKey(secret));
  await api('remove',{...row,confirmed:true},409);
  await api('remove',{...rotated,confirmed:true});
  assert.equal((await api('view')).channels.length,0);
});
test('discover and test use real compatible requests, reject redirects and never return response content',async t=>{
  const {api,channel,secret}=await lab(t);
  let redirect=false,calls=0;
  const host=await listen(t,createServer(async(req,res)=>{
    calls++;
    if(redirect){res.writeHead(302,{location:'/unexpected'});return res.end();}
    assert(!req.headers.authorization);
    if(req.url==='/v1/models')return res.end(JSON.stringify({data:['one','one','openclaw','openclaw/main','two'].map(id=>({id}))}));
    assert.equal(req.url,'/v1/chat/completions');
    let body='';for await(const chunk of req)body+=chunk;
    assert.equal(JSON.parse(body).model,'one');
    res.end(JSON.stringify({choices:[{message:{content:secret}}]}));
  }));
  const local={...channel,base:host+'/v1',devices:[]};
  await api('save',{...local,secret},400);
  const row=await api('save',local);
  assert.deepEqual((await api('discover',row)).models,['one','two']);
  assert((await api('test',{...row,model:'one'})).health.ok);
  redirect=true;
  assert.equal((await api('discover',row)).health.ok,false);
  assert.equal(calls,3);
});
test('preview binds device reports and channel grants, deploy two separate encrypted envelopes once',async t=>{
  const {api,channel,pool,beat,secret,admin}=await lab(t);
  const publicKey=generateKeyPairSync('rsa',{modulusLength:3072}).publicKey.export({type:'spki',format:'der'}).toString('base64');
  const row=await api('save',{...channel,secret});
  const plan={...row,nodes:['left','right'],model:'one'};
  await api('deploy',plan,403);
  beat('left',publicKey);beat('right',publicKey);
  const {preview}=await api('deploy',plan);
  beat('right',publicKey,token());
  await api('deploy',{...plan,confirmed:true,preview},409);
  const request=randomUUID(),body={...plan,confirmed:true,preview:(await api('deploy',plan)).preview};
  assert.equal((await api('deploy',body,200,admin,request)).ids.length,2);
  assert((await api('deploy',body,200,admin,request)).duplicate);
  const writes=pool.sql('SELECT payload FROM configuration_writes').all().map(r=>JSON.parse(r.payload));
  assert.equal(writes.length,2);assert(writes.every(r=>validSeal(r.seal)));
  assert.notEqual(writes[0].seal.wrapped,writes[1].seal.wrapped);
  assert(!JSON.stringify(writes).includes(secret));
  assert(!JSON.stringify(pool.sql('SELECT * FROM operations').all()).includes(base));
});
test('ordered fallback configuration and agent-specific operations use existing deployment paths',async t=>{
  const {api,channel,pool}=await lab(t);
  const row=await api('save',channel);
  await api('route',{id:'general',revision:'initial',chain:['two','one'].map(model=>({model,channel:row.id}))});
  const {routes:[r]}=await api('view');
  await api('remove',{...row,confirmed:true},409);
  const plan={route:r.id,routeRevision:r.revision,nodes:['left']};
  const {change,preview}=await api('deploy',plan);
  assert.deepEqual(change,{type:'runtime',model:'work/two',fallbacks:['work/one']});
  await api('deploy',{...plan,confirmed:true,preview});
  const agent={...row,nodes:['right'],agent:'main',model:'two'};
  await api('deploy',{...agent,confirmed:true,preview:(await api('deploy',agent)).preview});
  assert.equal(pool.sql("SELECT count(*) n FROM operations WHERE kind='model.set'").get().n,1);
});
test('auto routing on same-name agents rechecks grants before assigning queued work',async t=>{
  const {api,channel,workers}=await lab(t);
  const row=await api('save',channel);
  for(const [id,model] of [['general','one'],['code','two']])await api('route',{id,revision:'initial',chain:[{channel:row.id,model}]});
  const targets=['left/main','right/main'],{room}=await api('chat/create',{title:'研发',members:targets});
  const send={room,targets,revision:1,text:'编写 Python 脚本',strategy:'auto'};
  await api('chat/send',send);
  const claim=id=>api('worker/claim',{id,instance:'qa',chatProtocol:1},200,workers[id]);
  assert.equal((await claim('left')).job.chat.model,'work/two');
  await api('save',{...channel,...row,devices:channel.devices.filter(d=>d.id==='left')});
  assert(!(await claim('right')).job);
});

const limit=(type,subject,values)=>({type,subject,revision:'initial',runs:null,tokens:null,usd:null,...values});
test('user caps count in-flight attempts, distinguish owners in queue and permit unrelated work',async t=>{
  const {api,pool,workers,operator}=await lab(t);
  const rule=limit('user','admin',{runs:1});
  await api('limit',rule,403,operator);
  await api('limit',rule);
  await api('limit',rule,409);
  const post=token=>api('jobs',{agent:'main',pin:'left',prompt:'执行测试'},201,token);
  await post();
  const claim=async()=>(await api('worker/claim',{id:'left',instance:'qa'},200,workers.left)).job;
  assert(await claim());
  const next=await post();
  assert(!(await claim()));
  assert.equal(queueInspection(pool,next.id).cause,'quota');
  assert.equal((await api('dispatch/preview',{agent:'main',pin:'left'})).availability,'busy');
  const other=await post(operator);
  assert.equal((await claim()).id,other.id);
  const {items:[{revision}]}=await api('limits');
  await api('limit',{type:'user',subject:'admin',revision,remove:true});
  assert.equal(queueInspection(pool,next.id).cause,'capacity');
});
test('agent and department limits use device identity and settled price, rebuild exactly, roll over monthly',async t=>{
  const {api,pool,workers}=await lab(t,{MODEL_RATES:JSON.stringify({'work/one':{input:1,output:3}}),
    NODE_AGENT_DEPARTMENTS:JSON.stringify({'left/main':'设计部','right/main':'研究部'})});
  await api('limit',limit('agent','left/main',{tokens:20}));
  const post=pin=>api('jobs',{agent:'main',pin,prompt:'配额测试'},201);
  const claim=async id=>(await api('worker/claim',{id,instance:'qa'},200,workers[id])).job;
  await post('left');
  const job=await claim('left');
  await api('worker/finish',{id:'left',instance:'qa',lease:job.lease,jobId:job.id,ok:true,output:'已完成',
    usage:{provider:'work',model:'one',input:1000,output:1000,total:2000}},200,workers.left);
  await api('limit',limit('department','设计部',{usd:0.000001}));
  const data=await api('limits');
  for(const r of data.items){
    assert.equal(r.used.runs,1);
    assert.equal(r.used.tokens,2000);
    assert(r.used.usd>0);assert.equal(r.used.missingCost,0);
    assert.equal(r.reached.length,1);
  }
  pool.db.exec('DELETE FROM meter_ready');
  assert.deepEqual((await api('limits')).items,data.items);
  const pending=await post('left');assert(!(await claim('left')));
  await post('right');assert(await claim('right'));
  assert.equal(queueInspection(pool,pending.id).cause,'quota');
  assert.equal(pool.modelLimits.blocker(Date.now()+35*86400000),undefined);
});
test('existing month usage is included when setting caps and abandoned transactions consume nothing',async t=>{
  const {api,pool,workers}=await lab(t);
  await api('jobs',{agent:'main',pin:'left',prompt:'执行'},201);
  await api('worker/claim',{id:'left',instance:'qa'},200,workers.left);
  await api('limit',limit('user','admin',{runs:2}));
  await api('jobs',{agent:'main',pin:'left',prompt:'回滚'},201);
  assert.throws(()=>pool.transaction(()=>{
    assert(pool.claim('left').job);
    assert(pool.modelLimits.blocker(Date.now()));
    throw Error('rollback');
  }),/rollback/);
  const {items:[r]}=await api('limits');
  assert.equal(r.used.runs,1);assert.equal(r.used.missingTokens,1);
  assert(pool.claim('left').job);
  assert((await api('limits')).items[0].reached.includes('runs'));
});

test('duty model differences use scoped approved aliases without sending keys or scheduling writes',async t=>{
  const {api,channel,pool}=await lab(t);
  const row=await api('save',channel);
  await api('route',{id:'general',revision:'initial',chain:[{model:'two',channel:row.id}]});
  const v=await api('oncall/view');
  const scope=v.devices.filter(n=>n.id==='left').map(({id,identity})=>({id,identity}));
  await api('oncall/settings',{revision:v.revision,policy:{...v.policy,scope,enabled:true}});
  const {answer}=await api('oncall/chat',{text:'检查模型配置差异'});
  assert.match(answer,/left\/main · work\/one → work\/two/);
  assert(!answer.includes('right')&&!answer.includes(base));
  assert.equal(pool.sql('SELECT count(*) n FROM operations').get().n,0);
});

test('on-call alignment lists the entire roster and rejects stale scopes, substituted targets and baseline removal',async t=>{
  const {api,channel,operator,pool,admin}=await lab(t);
  const row=await api('save',channel);
  await api('route',{id:'general',revision:'initial',chain:[{channel:row.id,model:'two'}]});
  const scope=channel.devices;
  const select=async devices=>{
    const {policy,revision}=await api('oncall/view');
    return api('oncall/settings',{revision,policy:{...policy,scope:devices}});
  };
  await select(scope);
  const reply=await api('oncall/chat',{text:'找出所有没有使用最新模型配置的智能体，生成统一修改方案。'});
  assert.match(reply.answer,/建议调整 2/);
  assert.equal((await api('oncall/view')).messages.at(-1).source,'alignment');
  await api('alignment',{},403,operator);
  const report=await api('alignment');
  assert.equal(report.total,2);
  assert.equal(report.expected,'work/two');
  assert.equal((await api('alignment',{q:'left',mode:'change'})).items.length,1);
  const {id,revision,model,baseline}=report;
  const d={id,revision,model,baseline,agent:'main',nodes:['left','right']};
  const {preview}=await api('deploy',d);
  assert.equal(pool.sql("SELECT count(*) n FROM operations WHERE kind='model.set'").get().n,0);
  await api('deploy',{...d,model:'one'},409);
  await api('deploy',{...d,baseline:undefined,confirmed:true,preview},409);
  await select(scope.slice(0,1));
  await api('deploy',{...d,preview,confirmed:true},409);
  await select(scope);
  const k=randomUUID(),batch=await api('deploy',{...d,preview,confirmed:true},200,admin,k);
  assert.equal(batch.ids.length,2);
  assert.equal((await api('deploy',{...d,preview,confirmed:true},200,admin,k)).duplicate,true);
  assert.equal(pool.sql("SELECT count(*) n FROM operations WHERE kind='model.set'").get().n,2);
});
test('alignment pages include every reported agent above the previous sixty row summary',async t=>{
  const {api,pool,channel}=await lab(t);
  const row=await api('save',channel);
  await api('route',{id:'general',revision:'initial',chain:[{channel:row.id,model:'two'}]});
  const {policy,revision}=await api('oncall/view');
  await api('oncall/settings',{revision,policy:{...policy,scope:channel.devices}});
  const names=Array.from({length:80},(_,i)=>'acct'+String(i+1).padStart(2,'0'));
  const agents=names.map(id=>({id,model:'work/one'}));
  pool.transaction(()=>pool.fleet.heartbeat({id:'left',instance:'qa',mock:false,cpu:12,memory:32,slots:2,agents:names,tags:[],running:[],
    machine:{fingerprint:'b'.repeat(64),hostname:'left',agents,ready:true,checkedAt:Date.now(),skills:[],gateway:true,managed:false}}));
  const a=await api('alignment'),b=await api('alignment',{page:2});
  assert.equal(a.total,81);assert.equal(a.items.length,50);assert.equal(b.items.length,31);
  assert.equal(new Set([...a.items,...b.items].map(x=>x.node+'/'+x.agent)).size,81);
  assert.equal((await api('alignment',{mode:'blocked',q:'acct80'})).matches,1);
  const reply=await api('oncall/chat',{text:'检查模型配置差异'});
  assert.match(reply.answer,/完整方案/);
  assert.equal(pool.sql('SELECT count(*) n FROM operations').get().n,0);
});
