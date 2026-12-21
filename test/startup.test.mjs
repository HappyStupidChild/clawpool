import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdirSync,mkdtempSync,rmSync,writeFileSync,chmodSync,unlinkSync} from 'node:fs';
import {join} from 'node:path';
import {inspectStartup,startupSummary} from '../lib/startup.mjs';
import {createMachine} from '../lib/machine.mjs';
import {Fleet} from '../lib/fleet.mjs';
import {Pool} from '../lib/pool.mjs';

const worker='local.clawpool.worker',gateway='ai.openclaw.gateway';
const empty={worker:'unknown',gateway:'unknown',remote:'unknown'};
function fixture(t){
  const tmp=join(import.meta.dirname,'../.local/tmp');
  mkdirSync(tmp,{recursive:true});
  const home=mkdtempSync(join(tmp,'startup-'));
  t.after(()=>rmSync(home,{recursive:true,force:true}));
  const folder=join(home,'Library/LaunchAgents'),directory=join(home,'Worker folder');
  mkdirSync(folder,{recursive:true});
  mkdirSync(join(directory,'ops'),{recursive:true});
  const env=join(directory,'ops','sample.env'),entry=join(directory,'worker.mjs');
  for(const f of [env,entry])writeFileSync(f,'private-token',{mode:0o600});
  for(const name of [worker,gateway])writeFileSync(join(folder,name+'.plist'),'test',{mode:0o600});
  const args={Label:worker,KeepAlive:'true','ProgramArguments.0':process.execPath,
    'ProgramArguments.1':'--env-file='+env,'ProgramArguments.2':entry};
  const agent={Label:gateway,KeepAlive:'true','ProgramArguments.0':process.execPath};
  const state={disabled:'',running:true,alive:true};
  const run=async (bin,argv)=>{
    if(bin==='/usr/bin/plutil'){
      const target=argv.at(-1).endsWith(worker+'.plist')?args:agent;
      assert.equal(argv[0],'-extract');
      assert.ok(Object.hasOwn(target,argv[1]));
      return target[argv[1]];
    }
    if(bin==='/usr/bin/pgrep'){
      if(!state.alive)throw Object.assign(Error('not running'),{code:1});
      return '987';
    }
    assert.equal(bin,'/bin/launchctl');
    if(argv[0]==='print-disabled')return state.disabled;
    assert.equal(argv[0],'print');
    return state.running?'state = running\n  pid = 456\n  private-token':'state = waiting\n';
  };
  const opts={platform:'darwin',run,client:process.execPath};
  const inspect=()=>inspectStartup({home,id:'sample',directory,pid:456},opts);
  return {inspect,opts,state,args,agent,home,directory,folder,env};
}
test('startup only publishes enums and distinguishes running, idle, disabled and missing services',async t=>{
  const {inspect,state,opts,folder,agent}=fixture(t);
  assert.deepEqual(await inspect(),{worker:'ready',gateway:'ready',remote:'running'});
  state.alive=false;
  state.running=false;
  assert.deepEqual(await inspect(),{worker:'stopped',gateway:'stopped',remote:'installed'});
  state.disabled='"'+worker+'" => disabled';
  agent.KeepAlive='false';
  opts.client=join(folder,'not-an-app');
  assert.deepEqual(await inspect(),{worker:'disabled',gateway:'disabled',remote:'missing'});
  unlinkSync(join(folder,worker+'.plist'));
  assert.equal((await inspect()).worker,'missing');
  opts.platform='linux';
  assert.deepEqual(await inspect(),empty);
});
test('wrong label, missing executable, wrong env, wrong script, wrong PID or nonprivate env cannot pass',async t=>{
  const {inspect,args,agent,env,home,directory,opts}=fixture(t);
  for(const [key,value] of [['Label','other'],['ProgramArguments.0',env],
      ['ProgramArguments.1','--env-file=/tmp/wrong.env'],['ProgramArguments.2','/tmp/worker.mjs']]){
    const old=args[key];args[key]=value;
    assert.equal((await inspect()).worker,'mismatch');
    args[key]=old;
  }
  agent['ProgramArguments.0']='/missing/path/node';
  assert.equal((await inspect()).gateway,'mismatch');
  assert.equal((await inspectStartup({home,id:'sample',directory,pid:457},opts)).worker,'mismatch');
  chmodSync(env,0o644);
  assert.equal((await inspect()).worker,'mismatch');
});
test('a failed launchd probe exposes no arguments or credentials',async t=>{
  const {opts,inspect}=fixture(t);
  opts.run=async()=>{throw Error('private-token')};
  assert.deepEqual(await inspect(),empty);
  assert.deepEqual(startupSummary({worker:[],gateway:true,remote:'ready',info:'private-token'}),empty);
});
test('each full inspection refreshes startup, without changing scheduling on probe failure',async t=>{
  const {directory}=fixture(t);
  let passes=0;
  const machine=createMachine({id:'sample',agents:['main'],directory,env:{},
    identify:async()=>({fingerprint:'a'.repeat(64)}),
    startup:async()=>{if(++passes>1)throw Error('private-token');return {worker:'ready',gateway:'missing',remote:'installed',raw:'private-token'}},
    runFile:async (_,args)=>{
      const commands={'--version':'OpenClaw 2026.12.14',health:{ok:true},agents:[{id:'main'}],
        models:{defaultModel:'provider/model'},skills:{agentId:'main',skills:[]}};
      return {stdout:JSON.stringify(commands[args[0]])};
    }});
  const first=await machine.refresh();
  assert.equal(first.ready,true);
  assert.deepEqual(first.startup,{worker:'ready',gateway:'missing',remote:'installed'});
  const next=await machine.refresh();
  assert.equal(next.ready,true);
  assert.deepEqual(next.startup,empty);
  assert.equal(passes,2);
  const pool=new Pool({});
  t.after(()=>pool.close());
  const fleet=new Fleet(pool);
  function beat(startup){
    fleet.heartbeat({id:'sample',instance:'fixture',agents:machine.roster,machine:{...first,startup},
      mock:false,cpu:1,memory:1,slots:2,tags:[],running:[]});
    return JSON.parse(pool.sql('SELECT machine FROM inventory WHERE node=?').get('sample').machine);
  }
  assert.deepEqual(beat({...first.startup,raw:'private-token'}).startup,first.startup);
  assert.deepEqual(beat({worker:'private-token',gateway:/secret/,remote:12}).startup,empty);
  assert.equal(Object.hasOwn(beat(undefined),'startup'),false);
});
