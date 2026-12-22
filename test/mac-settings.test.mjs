import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {inspectMac,cleanMac,validateMacAction,applyMacAction} from '../lib/mac-settings.mjs';

// All calls use synthetic processes and system reports. No host assertion,
// settings mutation, command or service is needed for the tests.
function fixture(id,patch={}){
  const children=[],reads=[];
  const defaults={
    id,allowed:true,platform:'darwin',uid:501,env:{WORKER_MANAGED:'1',WORKER_TOKEN:'never-return'},
    directory:'/unreported',age:()=>3661,architecture:()=>'arm64',
    storage:()=>({bavail:2,blocks:3,bsize:1024**3}),
    interfaces:()=>({en1:[{family:'IPv4',address:'private',internal:false},{family:'IPv6',internal:false}],
      en2:[],en3:[{family:'IPv4',internal:true}],utun1:[{family:'IPv4',internal:false}]}),
    clock:()=>1_800_000_000_000,
    delay:async()=>{},executable:()=>true,
    exec:async(file,args)=>{
      const command=file+' '+args.join(' ');
      reads.push(command);
      switch(command){
        case '/usr/bin/sw_vers -productVersion':return '26.6.2\n';
        case '/usr/bin/pmset -g custom':return [
          'Battery Power:',' sleep 42',' womp 0','AC Power:',' womp 1',' powernap 0',
          ' displaysleep 10',' disksleep 20',' sleep 0','UPS Power:',' sleep 55',' womp 0'].join('\n');
        case '/usr/bin/pmset -g batt':return "Now drawing from 'AC Power'\nprivate text";
        case '/usr/libexec/ApplicationFirewall/socketfilterfw --getglobalstate':return 'Firewall is enabled. (State = 1)';
        case '/usr/sbin/softwareupdate --schedule':return 'Automatic checking for updates is turned off';
        case '/usr/bin/pmset -g assertions':
          return 'pid '+children.at(-1).pid+'(caffeinate): [0xabc02] 00:00:00 PreventUserIdleSystemSleep named: "private"';
        default:throw Error('unknown read');
      }
    },
    launch:(file,args,opts)=>{
      const child=new EventEmitter();
      Object.assign(child,{file,args,opts,pid:45000+children.length,signals:[],
        kill(signal){this.signals.push(signal);this.emit('exit',null,signal);return true;},
        unref(){this.unreferenced=true}});
      children.push(child);
      return child;
    }
  };
  const options={...defaults,...patch};
  return {options,children,reads,
    inspect:()=>inspectMac(options),act:(awakeMinutes,guard=()=>{})=>applyMacAction({awakeMinutes},guard,options)};
}

test('Mac report distinguishes AC policy, zero timers and redacts device identifiers',async()=>{
  const {inspect,reads,children}=fixture('read');
  const result=await inspect();
  assert.deepEqual(result,{macOS:'26.6.2',arch:'arm64',uptimeMinutes:61,diskTotalGB:3,diskFreeGB:2,
    networkInterfaces:1,powerSource:'ac',sleepMinutes:0,displaySleepMinutes:10,diskSleepMinutes:20,
    wakeOnLan:true,powerNap:false,firewall:true,automaticChecks:false,canKeepAwake:true,awakeUntil:null});
  assert.deepEqual(cleanMac(result),result);
  assert.equal(reads.length,5);
  assert.equal(children.length,0);
  const hostile=cleanMac({macOS:'26.6.2 secret',arch:'arm64 secret',powerSource:'private',
    networkInterfaces:-1,diskTotalGB:Infinity,diskFreeGB:'9',firewall:'yes',automaticChecks:0,
    sleepMinutes:1.5,canKeepAwake:'1',awakeUntil:9e15,raw:'never-return',paths:['secret']});
  assert.deepEqual(hostile,cleanMac({}));
  for(const x of [null,[],undefined,'raw'])assert.equal(cleanMac(x),undefined);
});

test('missing Mac probes remain unknown rather than enabled or zero; mock and other OS do not run commands',async()=>{
  let count=0;
  const f=fixture('partial',{storage:()=>{throw Error('never-return')},interfaces:()=>{throw Error('private')},
    exec:async(file,args)=>{
      count++;
      if(args[1]==='custom')return 'Battery Power:\n sleep 60\n';
      if(args[1]==='batt')return "Now drawing from 'Battery Power'";
      throw Error('never-return');
    }});
  const data=await f.inspect();
  for(const key of ['sleepMinutes','networkInterfaces','firewall','automaticChecks','diskTotalGB','macOS'])assert.equal(data[key],null);
  assert.equal(data.powerSource,'battery');
  assert.equal(count,5);
  assert.equal(await inspectMac({...f.options,mock:true}),undefined);
  assert.equal(await inspectMac({...f.options,platform:'linux'}),undefined);
  assert.equal(count,5);
});

test('temporary sleep prevention rejects unsupported fields, untrusted commands and missing local consent',async()=>{
  for(const v of [null,'15',{},[],{awakeMinutes:'30'},{awakeMinutes:20},{awakeMinutes:-1},{awakeMinutes:481},
    {awakeMinutes:60,args:['-d']},{awakeMinutes:0,pid:123}])assert.equal(validateMacAction(v),false);
  for(const awakeMinutes of [0,15,30,60,120,240,480])assert(validateMacAction({awakeMinutes}));
  for(const patch of [{uid:0},{mock:true},{platform:'linux'},{allowed:false},{allowed:undefined},{allowed:'1'},
    {env:{}},{env:{WORKER_MANAGED:'0'}},{id:'../bad'},{executable:()=>false}]){
    const f=fixture('denied',patch);
    assert(!(await f.inspect())?.canKeepAwake);
    await assert.rejects(f.act(15),/未授权/);
    assert.equal(f.children.length,0);
  }
  const f=fixture('guarded');
  await assert.rejects(f.act(30,()=>false),/节点状态已变化/);
  await assert.rejects(f.act(30,()=>{throw Error('secret')}),/节点状态已变化/);
  await assert.rejects(f.act(30.5),/时长/);
  assert.equal(f.children.length,0);
});

test('temporary system idle assertion verifies its own process and cancels only this Worker',async()=>{
  const one=fixture('one'),other=fixture('other');
  assert.match(await one.act(30),/已核验/);
  const [child]=one.children;
  assert.equal(child.file,'/usr/bin/caffeinate');
  assert.deepEqual(child.args,['-i','-t','1800','-w',String(process.pid)]);
  assert.equal(child.opts.shell,false);
  assert.equal(child.opts.stdio,'ignore');
  assert(child.unreferenced);
  assert.deepEqual(Object.keys(child.opts.env).sort(),['LANG','LC_ALL','PATH']);
  assert.equal((await one.inspect()).awakeUntil,one.options.clock()+30*60000);
  assert.equal((await other.inspect()).awakeUntil,null);
  assert.match(await other.act(0),/没有/);
  assert.deepEqual(child.signals,[]);
  await one.act(60);
  assert.deepEqual(child.signals,['SIGTERM']);
  assert.equal((await one.inspect()).awakeUntil,one.options.clock()+60*60000);
  assert.match(await one.act(0),/已结束/);
  assert.deepEqual(one.children[1].signals,['SIGTERM']);
  assert.equal((await one.inspect()).awakeUntil,null);
  await one.act(15);
  one.children[2].emit('exit',0,null);
  assert.equal((await one.inspect()).awakeUntil,null);
});

test('lost connection, early exit and a different assertion never count as success',async()=>{
  const f=fixture('changed');
  let live=true;
  await f.act(15);
  await assert.rejects(f.act(30,()=>{if(!live)return false;live=false}),/节点状态已变化/);
  assert.deepEqual(f.children[1].signals,['SIGTERM']);
  assert.deepEqual(f.children[0].signals,[]);
  assert.equal((await f.inspect()).awakeUntil,f.options.clock()+15*60000);
  f.options.exec=async()=> 'pid 2(caffeinate): [0x44] 00:00:00 PreventUserIdleSystemSleep named: private\n'+
    'pid 45002(caffeinate): [0xf] 00:00:00 PreventUserIdleDisplaySleep';
  await assert.rejects(f.act(120),/系统未确认/);
  assert.deepEqual(f.children[2].signals,['SIGTERM']);
  f.options.delay=async()=>{f.children.at(-1).emit('exit',1,null)};
  await assert.rejects(f.act(30),/系统未确认/);
  assert.deepEqual(f.children[3].signals,[]);
  await f.act(0);
  f.options.launch=()=>{throw Error('private')};
  await assert.rejects(f.act(30),/未能启动/);
});

test('a concurrent action cannot replace an unconfirmed request',async()=>{
  let release;
  const pause=new Promise(r=>{release=r});
  const f=fixture('busy',{delay:()=>pause});
  const first=f.act(30);
  await assert.rejects(f.act(240),/等待回执/);
  assert.equal(f.children.length,1);
  release();
  await first;
  await f.act(0);
});
