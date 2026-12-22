import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';

test('private workflow templates reject source data, stale edits and implicit execution',async t=>{
  const admin=randomBytes(32).toString('base64url');
  const {server,pool}=createPoolServer({admin,workers:{},file:':memory:',accountingEnv:{},recoveryEnv:{}});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const token=role=>pool.access.issue({id:'user-'+role,role},master).token;
  const op=token('operator'),viewer=token('viewer');
  async function api(path='',body,status=200,as=admin){
    const r=await fetch('http://127.0.0.1:'+server.address().port+'/api/workflow-templates'+path,
      {method:body?'POST':'GET',headers:{authorization:'Bearer '+as,'content-type':'application/json'},body:JSON.stringify(body)});
    const data=await r.json();
    assert.equal(r.status,status,data.error);
    return data;
  }
  const step={agent:'writer',prompt:'private-instruction',handoff:{steps:[]}};
  const body={name:'模板',steps:[step,{...step,handoff:{steps:[1],includeShared:false}}]};
  await api('',undefined,403,viewer);
  for(const bad of [{shared:{}},{steps:[step,{...step,handoff:{jobs:['secret']}}]},
    {steps:[step,{...step,handoff:{files:['a']}}]},{steps:[step,{...step,handoff:{steps:[2]}}]}])
    await api('',{...body,...bad},400);
  const row=await api('',body,201),path='/'+row.id;
  assert.equal(row.revision,1);
  assert.deepEqual((await api(path)).steps[1].handoff,body.steps[1].handoff);
  assert.doesNotMatch(JSON.stringify(await api()),/private-instruction/);
  assert.deepEqual(await api('',undefined,200,op),[]);
  await api(path,undefined,404,op);
  await api('',body,201,op);
  await api('',body,409);
  assert.equal((await api(path,{...body,revision:1,name:'已更新'})).revision,2);
  await api(path,{...body,revision:1},409);
  await api(path+'/delete',{revision:1},409);
  await api(path+'/delete',{revision:2});
  assert.deepEqual(await api(),[]);
  assert.equal(pool.sql('SELECT count(*) n FROM jobs').get().n,0);
  assert.doesNotMatch(JSON.stringify(pool.sql('SELECT * FROM events').all()),/private-instruction/);
});
