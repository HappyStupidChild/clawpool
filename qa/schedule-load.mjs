// Synthetic deadlines, loopback storage and simulated Workers. No gateway or models.
import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import {master} from '../lib/access.mjs';
import {createPoolServer} from '../lib/http.mjs';

const token=()=>randomBytes(32).toString('base64url');
const workers=Object.fromEntries(Array.from({length:30},(_,i)=>['mini-'+i,token()]));
const nodes=Object.keys(workers);
const agents=['writer','analyst','editor','reviewer','researcher'];
const day=86_400_000;
let now=Date.parse('2027-01-04T00:59:59Z');
const {pool,fleet,schedules,server}=createPoolServer({admin:token(),workers,clock:()=>now,recoveryEnv:{}});
const pulse=()=>nodes.forEach(id=>fleet.heartbeat({id,instance:id,mock:false,tags:[],slots:5,cpu:5,memory:20,running:[],
  agents,machine:{gateway:true,ready:true,fingerprint:createHash('sha256').update(id).digest('hex'),checkedAt:now,agents:agents.map(id=>({id})),skills:[]}}));
try{
  pulse();
  const owners=[],plans=[];
  for(const id of nodes){
    for(const agent of agents)fleet.agentSettings(id,agent,{paused:false,limit:1,roles:['brief']},master.id);
    const {token}=pool.access.issue({id:'operator-'+id,role:'operator'},master);
    const user=pool.access.authenticate('Bearer '+token);
    owners.push(user);
    for(let i=0;i<agents.length;i++){
      const draft={agent:'brief',byRole:true,pin:id,name:'周报 '+i,prompt:'汇总 {{date}}',
        time:'09:00',days:[1,2,3,4,5],limit:5,zone:'Asia/Shanghai'};
      const [expectedNextAt]=schedules.preview(user,draft).slots;
      assert.equal(expectedNextAt,now+1000);
      plans.push(schedules.create(user,{...draft,confirm:true,expectedNextAt},'plan-'+i));
    }
  }
  const tick=()=>{
    for(let i=0;i<plans.length+1;i++){
      schedules.tick();
      if(!pool.sql("SELECT 1 FROM schedules WHERE status='active' AND nextAt<=? LIMIT 1").get(now))return;
    }
    assert.fail('overdue plans failed to drain');
  };
  const count=()=>pool.sql('SELECT count(*) n FROM jobs').get().n;
  assert.equal(count(),0);
  now+=1000;
  tick();
  tick();
  assert.equal(count(),plans.length);
  const attempts=[];
  for(const id of nodes){
    const seen=new Set();
    for(let i=0;i<agents.length;i++){
      const {job}=pool.claim(id);
      assert.ok(job);
      assert.equal(job.prompt,'汇总 2027-01-04');
      assert.ok(!seen.has(job.agent));
      seen.add(job.agent);
      attempts.push({id,jobId:job.id,lease:job.lease,ok:true,output:'synthetic'});
    }
    assert.equal(pool.claim(id).job,null);
  }
  for(const result of attempts)pool.finish(result);
  assert.equal(new Set(attempts.map(a=>a.jobId)).size,plans.length);
  assert.equal(pool.state().counts.succeeded,plans.length);
  // A two-day outage crosses two deadlines. Tuesday and Wednesday each
  // consume one slot. Only Thursday at 09:00 may produce new work.
  now+=2*day+600_000;
  tick();
  assert.equal(count(),plans.length);
  assert.equal(pool.sql('SELECT count(*) n FROM schedule_runs WHERE jobId IS NULL').get().n,plans.length*2);
  now+=day-600_000;
  tick();
  assert.equal(count(),2*plans.length);
  now+=30*60_000;
  pulse();
  for(const id of nodes)assert.equal(pool.claim(id).job,null);
  assert.equal(pool.state().counts.cancelled,plans.length);
  for(const owner of owners){
    const mine=schedules.list(owner);
    assert.equal(mine.total,agents.length);
    assert.ok(mine.items.every(item=>item.used===4));
  }
  console.log(JSON.stringify({syntheticSchedules:plans.length,nodes:nodes.length,uniqueJobs:attempts.length,
    skipped:plans.length*2,expired:pool.state().counts.cancelled}));
}finally{
  server.close();
}
