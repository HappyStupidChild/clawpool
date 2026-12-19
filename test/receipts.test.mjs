import {test} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomBytes,randomUUID} from 'node:crypto';
import {master} from '../lib/access.mjs';
import {createPoolServer} from '../lib/http.mjs';

async function setup(t){
  const admin=randomBytes(32).toString('hex');
  const {pool,server}=createPoolServer({admin,workers:{},recoveryEnv:{}});
  const member=(id,role='employee')=>pool.access.issue({id,role,department:'人事',agents:['main']},master).token;
  const staff=member('op','operator'),a=member('a'),b=member('b'),viewer=member('view','viewer');
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(done=>server.close(done)));
  const api=async(token,key,status,body,route=body?'jobs':'jobs/receipt')=>{
    const response=await fetch('http://127.0.0.1:'+server.address().port+'/api/'+route,{
      headers:{authorization:'Bearer '+token,'content-type':'application/json',...(key?{'Idempotency-Key':key}:{})},
      method:body?'POST':'GET',body:body?JSON.stringify(body):undefined
    });
    assert.equal(response.status,status,route);
    return response.json();
  };
  return {api,pool,admin,staff,a,b,viewer};
}
const job={agent:'main',prompt:'只汇总本周销售进展'};
test('receipt lookups use a scoped request ID and never create, replay or disclose instructions',async t=>{
  const {api,pool,admin,staff,a,b,viewer}=await setup(t);
  const key=randomUUID();
  await api(a,null,400);
  await api(a,'a'.repeat(65),400);
  await api(a,key,404);
  await api(viewer,key,403);
  assert.equal(pool.state().jobs.length,0);
  const own=await api(a,key,201,job);
  for(const token of [admin,staff,b])await api(token,key,404);
  for(const token of [admin,staff,b]){
    const another=await api(token,key,201,job);
    assert.notEqual(another.id,own.id);
    assert.equal((await api(token,key,200)).id,another.id);
  }
  const j=pool.get(own.id);
  assert.deepEqual(await api(a,key,200),{id:own.id,status:'queued',createdAt:j.createdAt});
  pool.action(own.id,'cancel');
  assert.equal((await api(a,key,200)).status,'cancelled');
  pool.access.revoke('a',master);
  await api(a,key,401);
});
test('retry after a lost reply preserves a single job and a single submission audit event',async t=>{
  const {api,pool,a}=await setup(t);
  const key=randomUUID();
  const first=await api(a,key,201,job);
  const retries=await Promise.all(Array.from({length:6},()=>api(a,key,200,job)));
  assert.ok(retries.every(r=>r.id===first.id && r.duplicate));
  await api(a,key,409,{...job,prompt:'另一个任务'});
  for(let i=0;i<3;i++)assert.equal((await api(a,key,200)).id,first.id);
  assert.equal(pool.state().jobs.length,1);
  const rows=pool.sql("SELECT * FROM audits WHERE action='jobs'").all();
  assert.equal(rows.length,1);
  assert.equal(rows[0].target,first.id);
  assert.ok(!JSON.stringify(rows).includes(key));
});
test('receipt lookup works after a referenced knowledge document is removed',async t=>{
  const {api,a}=await setup(t);
  const doc=await api(a,null,201,{kind:'knowledge',name:'memo.txt',data:Buffer.from('参考信息').toString('base64')},'files');
  const key=randomUUID();
  const original=await api(a,key,201,{...job,knowledge:[doc.id]});
  await api(a,null,200,{},'files/'+doc.id+'/delete');
  assert.equal((await api(a,key,200)).id,original.id);
});
