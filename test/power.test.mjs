import test from 'node:test';
import assert from 'node:assert/strict';
import { createPower, powerPolicy } from '../lib/power.mjs';

// Every instance has a fake runner. No host configuration, sudo or real power utilities are used.
const now=new Date(2028,0,17,11,34,55).valueOf();
const minute=60000;
const at=new Date(2028,0,19,15,20,0).valueOf();
const opts={id:'mini-01',platform:'darwin',uid:501,clock:()=>now};
const env={WORKER_MANAGED:'1',WORKER_POWER:'restart,shutdown,schedule,autorestart',WORKER_TOKEN:'do-not-leak'};
const owner='org.clawpool.power';
const pm='/usr/bin/pmset';

function fixture(options={},sim={}) {
  const calls=[],changes=[];
  let ac=sim.ac??'0', events=sim.events??[];
  async function runFile(file,args,o) {
    calls.push({file,args,o});
    assert.equal(o.shell,false);
    assert.deepEqual(Object.keys(o.env).sort(),['LANG','LC_ALL','PATH']);
    if (sim.readError && file!=='/usr/bin/sudo') throw Error('private-read-failure');
    if (file==='/usr/bin/fdesetup') return {stdout:sim.vault??'FileVault is On.\n'};
    if (file===pm && args.join(' ')==='-g custom') return {
      stdout:'Battery Power:\n autorestart 1\nAC Power:\n autorestart '+ac+'\nUPS Power:\n autorestart 0\n'
    };
    if (file===pm && args.join(' ')==='-g sched') {
      const repeats=sim.repeating?'Repeating power events:\n  '+sim.repeating+'\n':'';
      const once=events.length?'Scheduled power events:\n'+events.map((e,i)=>
        ` [${i}]  ${e.kind} at ${e.when}`+(e.by?` by '${e.by}'`:'')+(e.suffix??'')).join('\n'):'';
      return {stdout:repeats+once||(sim.emptyOutput?'':'No scheduled events.\n')};
    }
    assert.equal(file,'/usr/bin/sudo');
    assert.deepEqual(args.slice(0,4),['-n','-k','--',pm]);
    changes.push(args.slice(4));
    if (sim.deny) throw Error('private-denial');
    if (!sim.noUpdate && args[4]==='-c') ac=args[6];
    if (!sim.noUpdate && args[4]==='schedule')
      events.push({kind:args[5],when:args[6].replace('/28 ','/2028 '),by:args[7]});
    return {stdout:''};
  }
  return {power:createPower({...opts,env,...options,runFile}),calls,changes};
}

test('power is disabled without both explicit local gates, and on mock, root or non-Mac',async()=>{
  for(const options of [{mock:true},{uid:0},{platform:'linux'},{env:{}},{env:{WORKER_MANAGED:'1'}},
    {env:{WORKER_POWER:'restart'}},{env:{...env,WORKER_POWER:'restart,invalid'}}]) {
    const {power,calls}=fixture(options);
    const data=await power.inspect();
    assert.deepEqual(data.operations,[]);
    assert.equal(data.autoRestart,null);
    assert.equal(data.fileVault,'unknown');
    assert.equal((await power.run({kind:'power.restart'})).ok,false);
    assert.equal(calls.length,0);
  }
});

test('read-only power inspection filters other schedules and private metadata',async()=>{
  const {power,calls,changes}=fixture({env:{...env,WORKER_POWER:'status'}},{events:[
    {kind:'shutdown',when:'01/18/2028 01:00:00',by:'sensitive-app'},
    {kind:'wakeorpoweron',when:'01/19/28 15:20:00',by:owner}]});
  const data=await power.inspect();
  assert.deepEqual(data,{autoRestart:false,fileVault:'on',operations:[],nextStart:at,pendingPower:null});
  assert.equal((await power.run({kind:'power.autorestart',args:{enabled:true}})).ok,false);
  assert.equal(calls.length,3);
  assert.equal(changes.length,0);
  const failed=fixture({}, {readError:true});
  assert.equal((await failed.power.inspect()).fileVault,'unknown');
  assert.equal((await failed.power.run({kind:'power.shutdown'})).ok,false);
  assert.equal(failed.changes.length,0);
});

test('scheduled reboot and shutdown are delayed, verified and never issue a direct shutdown',async()=>{
  for(const operation of ['restart','shutdown']) {
    const {power,changes}=fixture();
    const kind='power.'+operation;
    const result=await power.run({kind,args:{}});
    assert.equal(result.ok,true);
    assert.match(result.message,/请求已交给系统，请核实实际结果/);
    assert.match(result.message,/控制台无法撤销/);
    assert.deepEqual(changes,[['schedule',operation,'01/17/28 11:37:00',owner]]);
    assert.equal((await power.inspect()).pendingPower,kind);
    assert.equal((await power.run({kind})).ok,false);
    assert.equal(changes.length,1);
  }
});

test('one-time start is site-local, idempotent, restricted to reviewed parameters, and no automatic cancellation',async()=>{
  const {power,changes}=fixture({env:{...env,WORKER_POWER:'schedule'}});
  const kind='power.schedule';
  for (const args of [{at:now},{at:at+1},{at:at+31*86400000},{at,extra:'x'},
    {at:'01/17/28 11:37:00; echo unsafe'},null]) {
    assert.equal((await power.run({kind,args})).ok,false);
  }
  for (const other of ['power.restart','power.cancel','power.schedule;id','system.run'])
    assert.equal((await power.run({kind:other})).ok,false);
  assert.equal(changes.length,0);
  for(let i=0;i<2;i++) assert.equal((await power.run({kind,args:{at}})).ok,true);
  assert.equal((await power.inspect()).nextStart,at);
  assert.equal((await power.run({kind,args:{at:at+10*minute}})).ok,false);
  assert.deepEqual(changes,[['schedule','wakeorpoweron','01/19/28 15:20:00',owner]]);
  const unconfirmed=fixture({}, {noUpdate:true});
  assert.equal((await unconfirmed.power.run({kind,args:{at}})).ok,false);
});

test('AC failure restart toggles only AC values, reads back results, and never infers an unknown setting',async()=>{
  const {power,changes}=fixture({}, {vault:'FileVault is Off.'});
  const kind='power.autorestart';
  assert.equal((await power.inspect()).fileVault,'off');
  assert.equal((await power.run({kind,args:{enabled:'1'}})).ok,false);
  for(const enabled of [true,true,false]) {
    assert.equal((await power.run({kind,args:{enabled}})).ok,true);
    assert.equal((await power.inspect()).autoRestart,enabled);
  }
  assert.deepEqual(changes,[['-c','autorestart','1'],['-c','autorestart','0']]);
  const unsupported=fixture({}, {ac:'2'});
  assert.equal((await unsupported.power.inspect()).autoRestart,null);
  assert.equal((await unsupported.power.run({kind,args:{enabled:true}})).ok,false);
  assert.equal(unsupported.changes.length,0);
  const denied=fixture({}, {deny:true});
  const result=await denied.power.run({kind,args:{enabled:true}});
  assert.equal(result.ok,false);
  assert.doesNotMatch(result.message,/private/);
});

test('explicit TZ prevents local clock scheduling and hides unreliable timestamps, preserving AC controls',async()=>{
  for (const TZ of ['UTC','']) {
    const {power,changes}=fixture({env:{...env,TZ}},{events:[
      {kind:'wakeorpoweron',when:'01/19/2028 15:20:00',by:owner},
      {kind:'shutdown',when:'01/17/2028 10:34:00',by:owner}
    ]});
    const info=await power.inspect();
    assert.equal(info.nextStart,null);
    assert.equal(info.pendingPower,'power.shutdown');
    assert.deepEqual(info.operations,['power.autorestart']);
    for(const kind of ['power.restart','power.shutdown','power.schedule']) {
      const result=await power.run({kind,args:kind==='power.schedule'?{at}:{}});
      assert.equal(result.ok,false);
      assert.match(result.message,/TZ/);
    }
    assert.equal(changes.length,0);
    assert.equal((await power.run({kind:'power.autorestart',args:{enabled:true}})).ok,true);
  }
});

test('an optional top-level deadline must be within 30 seconds, including after system reads',async()=>{
  for(const command of [{kind:'power.restart'},{kind:'power.schedule',args:{at}},
    {kind:'power.autorestart',args:{enabled:true}}]) {
    for (const expiresAt of [now-1,now+30001,null,'soon',now+0.5]) {
      const {power,calls}=fixture();
      assert.equal((await power.run({...command,expiresAt})).ok,false);
      assert.equal(calls.length,0);
    }
    for (const expiresAt of [now,now+30000]) {
      const {power,changes}=fixture();
      assert.equal((await power.run({...command,expiresAt})).ok,true);
      assert.equal(changes.length,1);
    }
    const {power,calls,changes}=fixture({clock:()=>calls.length?now+2000:now});
    const result=await power.run({...command,expiresAt:now+1000});
    assert.equal(result.ok,false);
    assert.match(result.message,/过期/);
    assert.equal(changes.length,0);
  }
});

test('one-time macOS power events conflict with shutdown, compatible system wakes do not block a wake',async()=>{
  for(const kind of ['sleep','wake','poweron','wakeorpoweron','shutdown','restart']) {
    const {power,changes}=fixture({}, {events:[{kind,when:'01/17/2028 11:39:59'}]});
    assert.equal((await power.run({kind:'power.shutdown'})).ok,false,kind);
    assert.equal(changes.length,0);
  }
  const {power,changes}=fixture({}, {events:[
    {kind:'wake',when:'01/19/2028 15:19:50',by:'com.apple.alarm',suffix:' leeway secs: 60 User visible: true'},
    {kind:'sleep',when:'01/19/2028 15:23:00'}
  ]});
  assert.equal((await power.run({kind:'power.schedule',args:{at}})).ok,true);
  assert.equal(changes.length,1);
});

test('repeating events interpret Apple day masks, AM/PM, midnight rollover and mixed schedules',async()=>{
  const beforeMidnight=new Date(2028,0,19,23,59).valueOf(); // Wednesday
  for(const [repeating,time,ok] of [
    ['sleep at 3:20PM every day',at,false],
    ['shutdown at 3:21PM Some days',at,false],
    ['restart at 3:19PM weekdays only',at,false],
    ['sleep at 3:20PM weekends only',at,true],
    ['sleep at 3:20AM Wednesday',at,true],
    ['wakepoweron at 3:20PM weekdays only',at,true],
    ['shutdown at 0:00AM Thursday',beforeMidnight,false],
    ['shutdown at 0:00AM Wednesday',beforeMidnight,true],
    ['shutdown at 12:00PM every day',new Date(2028,0,19,12,0).valueOf(),false]
  ]) {
    const {power,changes}=fixture({}, {repeating,events:[{kind:'wake',when:'01/18/2028 00:00:00'}]});
    assert.equal((await power.run({kind:'power.schedule',args:{at:time}})).ok,ok,repeating);
    assert.equal(changes.length,Number(ok));
  }
});

test('policy is scoped to a named local account, host, literal binary and anchored arguments',()=>{
  for(const bad of [['root','mini','restart'],['worker','ALL','restart'],['worker\n','mini','restart'],
    ['worker','mini','*'],['worker','mini','schedule;id'],['worker','mini','status']])
    assert.throws(()=>powerPolicy(...bad));
  const rules=powerPolicy('worker','mini-01','schedule,autorestart').split('\n');
  assert.equal(rules.length,3);
  assert.ok(rules.every(s=>s.startsWith('worker mini-01=(root) NOPASSWD: NOSETENV: /usr/bin/pmset ')));
  const expression=new RegExp(rules[0].split('/usr/bin/pmset ')[1]);
  assert.ok(expression.test('schedule wakeorpoweron 01/19/28 15:20:00 '+owner));
  assert.ok(!expression.test('schedule wakeorpoweron 01/19/28 15:20:00 '+owner+' any'));
  assert.ok(!expression.test('schedule shutdown 01/19/28 15:20:00 '+owner));
  assert.ok(!expression.test('schedule cancelall'));
});

test('an initially empty pmset report accepts the first plan only after positive readback',async()=>{
  const {power}=fixture({},{emptyOutput:true});
  assert.equal((await power.run({kind:'power.schedule',args:{at}})).ok,true);
  const missing=fixture({},{emptyOutput:true,noUpdate:true});
  assert.equal((await missing.power.run({kind:'power.schedule',args:{at}})).ok,false);
});
