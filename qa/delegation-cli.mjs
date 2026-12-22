// Optional integration with the installed OpenClaw CLI. Launch only local
// config/agent subcommands inside a new private home. No live Worker, Gateway,
// model, platform account or network connection is required.
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {randomBytes,randomUUID} from 'node:crypto';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,statSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {promisify} from 'node:util';
import {createMachine} from '../lib/machine.mjs';
import {readDelegation,saveDelegation} from '../lib/worker-delegation.mjs';
import {readConfig} from '../ops/worker-settings.mjs';
import {localDispatch} from '../lib/dispatch-settings.mjs';

const parent=join(import.meta.dirname,'../.local/tmp');
mkdirSync(parent,{recursive:true,mode:0o700});
const directory=mkdtempSync(join(parent,'delegation-'));
const id='mini-qa',agent='clawpoolqa',existing='alreadyhere';
const ops=join(directory,'ops'),state=join(directory,'.openclaw');
const file=join(state,'openclaw.json'),profile=join(ops,id+'.env');
const token=randomBytes(32).toString('base64url');
const registration={WORKER_ID:id,WORKER_TOKEN:token,POOL_URL:'https://controller.example.invalid',
  WORKER_MANAGED:'1',AGENTS:'main',TAGS:'office',SLOTS:'2',WORKER_SLOT_CEILING:'2',WORKER_FOLLOW_AGENTS:'0'};
const workspace=name=>join(state,'workspace-clawpool-'+name);
const childEnv={HOME:directory,PATH:process.env.PATH,TMPDIR:directory,
  OPENCLAW_CONFIG_PATH:file,OPENCLAW_STATE_DIR:state};
const run=promisify(execFile);
let additions=0,reads=0;
function invoke(exe,args,opts){
  assert.equal(exe,'openclaw');
  assert.equal(opts.shell,false);
  for(const [key,value] of Object.entries(childEnv))assert.equal(opts.env[key],value);
  assert(!('WORKER_TOKEN' in opts.env));
  assert(!args.some(arg=>arg.includes(token)));
  if(args[0]==='agents'&&args[1]==='add'){
    assert([existing,agent].includes(args[2]));
    assert.deepEqual(args.slice(3),['--workspace',workspace(args[2]),'--non-interactive','--json']);
    additions++;
  }else if(args.join(' ')==='agents list --json')reads++;
  else if(!['--version','config file --json'].includes(args.join(' '))){
    // Only unrelated diagnostics have fixtures. Never ask the host service
    // about its health, credentials, installed skills or live model routes.
    const diagnostic={health:{ok:true},models:{defaultModel:'unit/basic',auth:{providers:[]}},
      skills:{skills:[],agentId:args.includes('--agent')?args[args.indexOf('--agent')+1]:'main'}};
    assert(Object.hasOwn(diagnostic,args[0]),'Unhandled diagnostic');
    return Promise.resolve({stdout:JSON.stringify(diagnostic[args[0]])});
  }
  return run(exe,args,{...opts,cwd:directory,env:{...childEnv,OPENCLAW_INTERNAL_WORKER_TMPDIR:join(directory,'oc-tmp'),
    OPENCLAW_NODE_UPDATE_RESPAWNED:'1',XDG_CONFIG_HOME:join(directory,'.config'),XDG_CACHE_HOME:join(directory,'.cache')}});
}
const read=()=>{
  const {env}=readConfig(ops,id);
  assert.equal(statSync(profile).mode&0o777,0o600);
  for(const [key,value] of Object.entries(registration)){
    if(key!=='AGENTS'&&key!=='WORKER_SLOT_CEILING')assert(env[key]===value,key+' changed');
  }
  return localDispatch(env);
};
const create=()=>{
  const env={...childEnv,...readConfig(ops,id).env};
  return createMachine({id,directory,env,agents:localDispatch(env).agents,
    delegateDispatch:true,inspectConfiguration:true,startup:null,
    identify:async()=>({fingerprint:'b'.repeat(64),hostname:'QA'}),runFile:invoke});
};
try{
  for(const path of [ops,state])mkdirSync(path,{mode:0o700});
  writeFileSync(profile,Object.entries(registration).map(([k,v])=>k+'='+v+'\n').join(''),{mode:0o600});
  writeFileSync(file,JSON.stringify({logging:{file:join(directory,'qa.log')},update:{checkOnStart:false},
    agents:{defaults:{workspace:join(state,'workspace'),skipBootstrap:true}}}),{mode:0o600});
  // This extra agent exists in OpenClaw before enrollment but is not allowed
  // to receive work. Its workspace is inside the same isolated test directory.
  const seed=invoke('openclaw',['agents','add',existing,'--workspace',workspace(existing),'--non-interactive','--json'],
    {env:childEnv,shell:false,timeout:90000});
  seed.child.stdin.end();
  await seed;
  let machine=create();
  const command=async(kind,args,expected)=>{
    const receipt=await machine.command({id:randomUUID(),kind,args});
    assert(!JSON.stringify(receipt).includes(token));
    assert.equal(receipt.ok,expected,kind+' '+receipt.message);
    read();
  };
  const defaults=readDelegation(ops,id);
  assert(!Object.values(defaults.grants).some(Boolean));
  const initial=readFileSync(file);
  await command('agent.add',{agent},false);
  await command('dispatch.extend',{agents:[existing],slots:5},false);
  assert.equal(additions,1);
  assert.deepEqual(read().agents,['main']);
  assert.equal(read().slotCeiling,2);
  assert(readFileSync(file).equals(initial));
  assert(!existsSync(workspace(agent)));
  console.log('PASS ungranted operations leave the isolated Worker and OpenClaw configuration intact');

  saveDelegation(ops,id,defaults.revision,{create:true,agents:true,slots:true,models:false,skills:false,upgrades:false});
  await command('agent.add',{agent},true);
  assert.equal(additions,2);
  assert.deepEqual(read().agents,['main',agent]);
  assert(machine.snapshot.agents.some(a=>a.id===agent));
  assert(statSync(workspace(agent)).isDirectory());
  assert.equal(machine.snapshot.backups.length,1);
  const afterAdd=readFileSync(file);
  assert(!afterAdd.equals(initial));
  await command('agent.add',{agent},false);
  assert.equal(additions,2);
  assert(readFileSync(file).equals(afterAdd));
  console.log('PASS signed-off creation invokes OpenClaw agents add once and grants only the new ID');

  await command('dispatch.extend',{agents:[existing],slots:null},true);
  assert.deepEqual(read().agents,['main',agent,existing]);
  await command('dispatch.extend',{agents:[],slots:5},true);
  assert.equal(read().slots,2);
  assert.equal(read().slotCeiling,5);
  assert(readFileSync(file).equals(afterAdd));

  const active=readDelegation(ops,id);
  saveDelegation(ops,id,active.revision,defaults.grants);
  await command('dispatch.extend',{agents:[],slots:6},false);
  assert.equal(read().slotCeiling,5);
  machine=create();
  await machine.refresh();
  assert.deepEqual(machine.roster.sort(),['main',existing,agent].sort());
  assert(reads>1);
  console.log('PASS isolated membership, capacity, revocation and restart, registration preserved',reads,'real agent list calls');
}finally{
  rmSync(directory,{recursive:true,force:true});
}
