import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {createPoolServer} from '../lib/http.mjs';
import {heartbeatDiagnostics} from '../lib/worker.mjs';

const matchHeader='x-clawpool-device-match';
const key=()=>randomBytes(32).toString('hex');

function advice({status,headers}){
  const lines=[];
  heartbeatDiagnostics(line=>lines.push(line)).failed({status,headers});
  assert.equal(lines.length,1);
  return lines[0];
}

test('a rapid Worker reload receives a private device match hint without displacing the old instance',async t=>{
  let now=Date.UTC(2026,10,1);
  const token=key(),fingerprint=key(),old=key(),next=key();
  const {server}=createPoolServer({admin:key(),workers:{mini:token},file:':memory:',
    clock:()=>now,accountingEnv:{},recoveryEnv:{}});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const url='http://127.0.0.1:'+server.address().port+'/api/worker/heartbeat';
  async function beat(instance,status,options={}){
    const body={id:'mini',instance,agents:['main'],tags:[],cpu:1,memory:2,slots:2,running:[],
      mock:options.mock??false,machine:{fingerprint:options.fingerprint??fingerprint,checkedAt:now,
        agents:[{id:'main'}],skills:[],gateway:true,ready:true}};
    const r=await fetch(url,{method:'POST',redirect:'error',body:JSON.stringify(body),
      headers:{Authorization:'Bearer '+(options.token??token),'Content-Type':'application/json'}});
    const response=await r.text();
    assert.equal(r.status,status);
    for(const value of [token,fingerprint,old,next]){
      assert.ok(!JSON.stringify([...r.headers]).includes(value)&&!response.includes(value));
    }
    if(!options.match)assert.equal(r.headers.get(matchHeader),null);
    return r;
  }
  await beat(old,200);
  now+=6_001;
  await beat(next,401,{token:key()});
  const changed=await beat(next,409,{fingerprint:key()});
  assert.match(advice(changed),/指纹已变化/);
  assert.doesNotMatch(advice(changed),/本机旧实例/);
  await beat(next,409,{mock:true});
  const busy=await beat(next,409,{match:true});
  assert.equal(busy.headers.get(matchHeader),'1');
  assert.equal(busy.headers.get('x-clawpool-heartbeat'),'instance_busy');
  assert.equal(busy.headers.get('retry-after'),'14');
  const message=advice(busy);
  assert.match(message,/设备指纹与本机一致.*本机旧实例.*约 14 秒.*自动重试/);
  for(const value of [token,fingerprint,old,next])assert.ok(!message.includes(value));
  now+=13_999;
  assert.equal((await beat(next,409,{match:true})).headers.get('retry-after'),'1');
  now++;
  await beat(next,200);
});

test('absent or malformed device match does not identify a previous Worker as local',()=>{
  for(const marker of [null,'0','1, 1','private-value']){
    const headers=new Headers({'X-ClawPool-Heartbeat':'instance_busy'});
    if(marker!==null)headers.set(matchHeader,marker);
    const message=advice({status:409,headers});
    assert.match(message,/快速重载.*20 秒.*自动重试/);
    assert.doesNotMatch(message,/本机旧实例|指纹与本机一致|private/);
  }
});

test('missing hardware identity does not masquerade as an unreachable controller',()=>{
  for(const platform of ['linux','darwin']){
    const out=[];
    heartbeatDiagnostics(line=>out.push(line),{platform}).failed({code:'DEVICE_ID_UNAVAILABLE',message:'private'});
    assert.match(out[0],platform==='linux'?/machine-id/:/UUID/);
    assert.doesNotMatch(out[0],/控制端连接|private/);
  }
});
