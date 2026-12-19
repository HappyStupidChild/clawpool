import {test} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {createPoolServer} from '../lib/http.mjs';

test('staff job pages keep stable ties and older review records while arrivals continue',async t=>{
  const admin=randomBytes(32).toString('hex');
  const {pool,server}=createPoolServer({workers:{},admin,clock:()=>1767225600000});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(done=>server.close(done)));
  const api=async(path,role=admin,expected=200,body)=>{
    const response=await fetch('http://127.0.0.1:'+server.address().port+'/api/'+path,{
      headers:{authorization:'Bearer '+role,'content-type':'application/json'},
      method:body?'POST':'GET',body:JSON.stringify(body)
    });
    assert.equal(response.status,expected);
    return response.json();
  };
  const ids=Array.from({length:317},(_,i)=>pool.create({agent:'main',prompt:'Private '+i}).id);
  pool.sql("UPDATE jobs SET status='review' WHERE id=?").run(ids[0]);
  const {jobs,nextBefore,reviewJobs}=await api('state');
  assert.equal(jobs.length,200);
  assert.equal(nextBefore,jobs.at(-1).id);
  assert.deepEqual(reviewJobs.map(j=>j.id),[ids[0]]);
  pool.create({agent:'main',prompt:'Just arrived'});
  const member=async role=>(await api('users',admin,201,{role,id:'test-'+role,agents:['main'],department:'office'})).token;
  const op=await member('operator');
  const second=await api('jobs?limit=80&before='+nextBefore,op);
  const third=await api('jobs?limit=80&before='+second.nextBefore,op);
  assert.equal(third.nextBefore,null);
  assert.deepEqual([...jobs,...second.jobs,...third.jobs].map(j=>j.id),ids.toReversed());
  const review=await api('jobs?status=review');
  assert.equal(review.jobs.length,1);
  assert.equal(review.jobs[0].id,ids[0]);
  for(const q of ['status=unknown','limit=0','limit=201','limit=1.5','before=missing'])await api('jobs?'+q,admin,400);
  for(const role of ['viewer','employee']){
    const user=await member(role);
    if(role==='viewer') await api('jobs?status=review',user,403);
    else assert.deepEqual(await api('jobs?status=review',user),{jobs:[],nextBefore:null});
    const state=await api('state',user);
    assert.equal(state.reviewJobs,undefined);
    assert.equal(state.nextBefore,role==='viewer'?undefined:null);
    assert.ok(!JSON.stringify(state).includes('Private '));
  }
});
