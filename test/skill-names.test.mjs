import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {validSkillName} from '../lib/protocol.mjs';
import {createMachine} from '../lib/machine.mjs';
import {executeAssignment} from '../lib/worker.mjs';
import {createPoolServer} from '../lib/http.mjs';

const names=[...Array.from({length:107},(_,i)=>'skill-'+i),'市场调研','文案编写'];
const invalid=['../文案','文案/汇总','文件\\夹','文案..汇总','汉字[0]','汉字：工具','文案.工具/读取',
  ' 空格','汉字\n','🖥️','--skill','constructor','Prototype','__proto__','调'.repeat(101),null,123];

function machine(skills){
  const rows=skills.map(name=>({name,eligible:true,modelVisible:true,blockedByAgentFilter:name==='文案编写'}));
  return createMachine({id:'mini',agents:['main'],directory:tmpdir(),
    env:{WORKER_MANAGED:'1',WORKER_SKILLS:'市场调研'},
    identify:async()=>({fingerprint:'c'.repeat(64)}),storage:()=>({bavail:5,bsize:2**30}),
    runFile:async(_command,[cmd])=>{
      const result={health:{ok:true},models:{defaultModel:'demo/small'},agents:[{id:'main'}],skills:{agentId:'main',skills:rows}};
      if(cmd==='--version')return {stdout:'OpenClaw 2026.12.16'};
      assert.ok(Object.hasOwn(result,cmd),'discovery only');
      return {stdout:JSON.stringify(result[cmd])};
    }});
}

test('Han names are valid in inventories and the UI without broadening IDs, paths or reserved keys',()=>{
  for(const name of ['市场调研','A_产品.V2','𠀀-报表','汉'.repeat(100)])assert.ok(validSkillName(name));
  for(const name of invalid)assert.equal(validSkillName(name),false,String(name));
  const portal=readFileSync(new URL('../web/portal.js',import.meta.url),'utf8');
  assert.ok(portal.includes(validSkillName.toString()),'UI and protocol validators must agree');
});

test('large skill lists stay intact, malformed or duplicate names never yield partial grants',async()=>{
  const large=[...names,...Array.from({length:500},(_,i)=>'测试'+i)];
  const full=await machine(large).refresh();
  assert.deepEqual(full.skills.map(s=>s.name),large);
  assert.deepEqual(full.agents[0].skills.map(s=>s.name),large);
  for(const value of ['../文案','市场调研']){
    const bad=await machine([...names,value]).refresh();
    assert.equal(bad.agents[0].skills,null);
    assert.match(bad.error,/技能范围待确认/);
  }
});

test('109 skills including two Chinese names survive real HTTP heartbeat, routing and Worker checks',async t=>{
  const worker=machine(names),inventory=await worker.refresh();
  assert.equal(inventory.error,'');
  const admin='a'.repeat(48),key='b'.repeat(48);
  const {server}=createPoolServer({file:':memory:',admin,workers:{mini:key},accountingEnv:{},recoveryEnv:{}});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  async function api(path,body,status=200){
    const token=path.startsWith('worker/')?key:admin;
    const response=await fetch('http://127.0.0.1:'+server.address().port+'/api/'+path,{
      method:body?'POST':'GET',redirect:'error',signal:AbortSignal.timeout(5000),
      headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify(body)});
    const result=await response.json();
    assert.equal(response.status,status,result.error??path);
    return result;
  }
  const identity={id:'mini',instance:'unit'};
  const beat=machine=>api('worker/heartbeat',{...identity,agents:worker.roster,tags:[],slots:1,running:[],
    cpu:1,memory:2,mock:false,machine});
  await beat(inventory);
  const state=async()=>(await api('state')).nodes.find(n=>n.id==='mini').machine;
  const saved=await state();
  assert.deepEqual(saved.skills.map(s=>s.name),names);
  const scope=saved.agents[0].skills;
  assert.deepEqual(scope.map(s=>s.name),names);
  assert.equal(scope.at(-2).editable,true);
  assert.equal(scope.at(-1).editable,false);
  assert.equal(scope.at(-1).enabled,false);
  const query=skill=>api('agents/directory',{skill});
  assert.equal((await query('市场调研')).items.length,1);
  assert.equal((await query('文案编写')).items.length,0);
  const submit=(skill,status)=>api('jobs',{agent:'main',prompt:'测试',skill},status);
  await submit('文案/编写',400);
  await submit('文案编写',201);
  const enabled=await submit('市场调研',201);
  const {job}=await api('worker/claim',identity);
  assert.equal(job.id,enabled.id);
  assert.equal(executeAssignment(worker,job,()=>job.skill),'市场调研');
  assert.throws(()=>executeAssignment(worker,{...job,skill:'文案编写'},()=>true),/技能/);
  await api('worker/finish',{...identity,jobId:job.id,lease:job.lease,ok:true,output:'测试'});
  await beat({...inventory,agents:[{id:'main',skills:[...scope,{name:'../文案'}]}]});
  assert.equal((await state()).agents[0].skills,null);
});
