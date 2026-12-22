import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {processCertificateAction} from '../ops/certificate-bridge.mjs';

const now=Date.now(),hour=3600000;
const scopeKey='a'.repeat(64);
const leaf={from:now-4*hour,until:now+8*hour};
const base={scopeKey,leaf,mode:'auto',root:{until:now+365*24*hour},trusted:true,pausedUntil:null};
const paused={...base,mode:'paused',pausedUntil:now+hour};
const newChain={...base,leaf:{from:now,until:now+12*hour}};
async function cycle(action,before,after,override={},outcome='ok'){
  const calls=[],id=randomUUID();
  const task={action,id,scopeKey,checkedAt:now-60000,expiresAt:now+120000,
    leafFrom:before.leaf?.from??null,leafUntil:before.leaf?.until??null,...override};
  const report={certificateMonitor:before,checkedAt:now};
  await processCertificateAction(report,{
    now:()=>now,
    api:async(verb,body)=>{
      if(verb==='claim'){assert.deepEqual(body,{});calls.push(verb);return {task}}
      assert.equal(verb,'finish');assert.equal(body.id,id);
      assert.deepEqual(Object.keys(body).sort(),['id','result']);
      calls.push(body.result);
    },
    control:async cmd=>{calls.push(cmd);return {ok:outcome==='ok',code:outcome}},
    refresh:()=>{calls.push('recheck');return {certificateMonitor:after,checkedAt:now+1000}}
  });
  return calls;
}
test('host bridge requires a verified postcondition before acknowledging any control',async()=>{
  assert.deepEqual(await cycle('pause',base,paused),['claim','pause','recheck','ok']);
  assert.deepEqual(await cycle('enable',paused,base),['claim','resume','recheck','ok']);
  assert.deepEqual(await cycle('renew',base,newChain),['claim','renew','recheck','ok']);
  assert.deepEqual(await cycle('renew',{...base,leaf:null,trusted:false,reason:'expired'},newChain),
    ['claim','renew','recheck','ok']);
  for(const after of [base,paused,{...newChain,trusted:false},{...newChain,scopeKey:'b'.repeat(64)}])
    assert.deepEqual(await cycle('renew',base,after),['claim','renew','recheck','failed']);
  assert.deepEqual(await cycle('renew',base,newChain,{},'unsupported'),['claim','renew','recheck','unavailable']);
});
test('host rejects mismatched commands and restores automatic mode locally when a pause ends',async()=>{
  for(const override of [{action:'restart'},{action:'constructor'},{expiresAt:now},{scopeKey:'x'},
    {leafFrom:0},{checkedAt:now+60000}]){
    assert.deepEqual(await cycle('pause',base,paused,override),['claim','changed']);
  }
  for(const m of [{...paused,pausedUntil:now},{...paused,leaf:{...leaf,until:now+hour}}]){
    assert.deepEqual(await cycle('renew',m,newChain),['resume','recheck']);
  }
  assert.deepEqual(await cycle('renew',{...base,mode:'unknown'},newChain),[]);
  assert.deepEqual(await cycle('pause',{...base,leaf:{...leaf,until:now+hour}},paused),['claim','changed']);
  assert.deepEqual(await cycle('pause',base,paused,{id:'invalid'}),['claim']);
});
