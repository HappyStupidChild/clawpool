import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';

test('late delivery binds the authenticated instance and limits evidence to audited staff access',async t=>{
  const token=()=>randomBytes(32).toString('base64url');
  const admin=token(),mini=token();
  let now=Date.now();
  const {server,pool}=createPoolServer({admin,workers:{mini},clock:()=>now,recoveryEnv:{}});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(done=>server.close(done)));
  const base='http://127.0.0.1:'+server.address().port+'/api/';
  async function call(key,path,body,code=200){
    const res=await fetch(base+path,{headers:{authorization:'Bearer '+key,'content-type':'application/json'},
      ...(body&&{method:'POST',body:JSON.stringify(body)})});
    assert.equal(res.status,code,path);
    if(path.endsWith('/late'))assert.match(res.headers.get('cache-control'),/no-store/);
    return res.json();
  }
  const issue=(role,extra={})=>pool.access.issue({id:'user-'+role,role,...extra},master).token;
  const employee=issue('employee',{department:'editorial',agents:['main']});
  const viewer=issue('viewer'),ops=issue('operator');
  const delivery={pending:0,expired:0,oldestAt:null,fault:false,blocked:false};
  const beat=instance=>({id:'mini',instance,delivery,agents:['main'],tags:[],mock:false,
    running:[],slots:2,cpu:10,memory:20,machine:{fingerprint:'a'.repeat(64),ready:true,
      gateway:true,checkedAt:now,agents:[{id:'main'}],skills:[]}});
  const finish='worker/finish';
  const output='late-only-'+token();
  const data={id:'mini',output,durable:true,ok:true,usage:{total:19}};
  await call(mini,finish,data,409);
  assert.equal((await call(mini,'worker/heartbeat',beat('first'))).deliveryProtocol,1);
  await call(mini,'worker/heartbeat',{...beat('first'),delivery:{...delivery,pending:1}},400);
  const {id}=pool.create({agent:'main',prompt:'test',pin:'mini'});
  for(const fault of [false,true]) {
    const pending={pending:1,oldestAt:now,expired:0,fault,blocked:!fault};
    await call(mini,'worker/heartbeat',{...beat('first'),delivery:pending});
    const diagnostic=await call(ops,'jobs/'+id+'/diagnostics');
    assert.equal(diagnostic.availability,'unavailable');
    assert.match(diagnostic.reason,fault?/回传队列异常/:/正在补传/);
    assert.equal(diagnostic.options[0].reason,diagnostic.reason);
    assert.ok(!(await call(mini,'worker/claim',{id:'mini',instance:'first'})).job);
  }
  await call(mini,'worker/heartbeat',beat('first'));
  const {job}=await call(mini,'worker/claim',{id:'mini',instance:'first'});
  now+=46000;
  await call(mini,'worker/heartbeat',beat('second'));
  const report={...data,jobId:id,instance:'second',lease:job.lease};
  await call(admin,finish,report,401);
  await call(mini,finish,{...report,instance:'first'},409);
  await call(mini,finish,{...report,lease:'different'},409);
  await call(mini,finish,{...report,durable:false},409);
  assert.deepEqual(await call(mini,finish,report),{ok:true,late:true});
  now+=21000;
  await call(mini,'worker/heartbeat',beat('third'));
  await call(mini,finish,report,409);
  assert.deepEqual(await call(mini,finish,{...report,instance:'third'}),{ok:true,duplicate:true});
  const path='jobs/'+id+'/attempts/1/late';
  for(const key of [employee,viewer,ops,admin]){
    const staff=key===admin||key===ops;
    const state=await call(key,'state');
    assert.ok(!JSON.stringify(state).includes(output));
    assert.equal(state.nodes.some(n=>n.delivery!==undefined),staff);
    assert.ok(!state.nodes.some(n=>n.machine?.delivery));
    assert.equal(state.attention?.late?.total,staff?1:undefined);
    const list=await call(key,'jobs/late',null,staff?200:403);
    assert.ok(!JSON.stringify(list).includes(output));
    if(staff){
      assert.equal(list.items[0].id,id);
      const runs=await call(key,'jobs/'+id+'/attempts');
      assert.ok(!JSON.stringify(runs).includes(output));
      assert.equal(runs.runs[0].late.outcome,'succeeded');
    }
    if(key!==admin)await call(key,path,null,403);
  }
  const audits=()=>pool.sql("SELECT target FROM audits WHERE action='查看补传原文'").all();
  assert.equal(audits().length,0);
  await call(admin,path+'?format=raw',null,400);
  assert.equal((await call(admin,path)).output,output);
  assert.deepEqual(audits().map(a=>a.target),[id+' / 1']);
  assert.equal(pool.get(id).status,'review');
  assert.equal(pool.sql('SELECT sum(tokens) n FROM usage_runs').get().n,19);
});
