// Optional real OpenClaw configuration integration. No production home,
// network model invocation, real credential, Gateway or login service.
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {once} from 'node:events';
import {randomBytes,randomUUID} from 'node:crypto';
import {readFileSync,writeFileSync,mkdtempSync,statSync,mkdirSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import assert from 'node:assert/strict';
import {createPoolServer} from '../lib/http.mjs';
import {createMachine} from '../lib/machine.mjs';
import {releaseVersion} from '../lib/protocol.mjs';

const sandbox=join(import.meta.dirname,'../.local/tmp');
mkdirSync(sandbox,{recursive:true,mode:0o700});
const directory=mkdtempSync(join(sandbox,'configuration-'));
const id='mini-qa',path=join(directory,'openclaw.json'),ops=join(directory,'ops');
const random=()=>randomBytes(32).toString('base64url');
const admin=random(),worker=random(),old=random(),fresh=random();
const {server}=createPoolServer({file:':memory:',admin,workers:{[id]:worker}});
const env={HOME:directory,PATH:process.env.PATH,TMPDIR:directory,OPENCLAW_CONFIG_PATH:path,
  OPENCLAW_STATE_DIR:join(directory,'state'),WORKER_MANAGED:'1',WORKER_MODELS:'unit/basic,clawpool-qa/quick'};
const local='https://example.invalid/v1',next='https://example.invalid/v2';
const permissions={runtime:true,mac:false,providers:[{id:'unit',urls:[local,next],keys:true},{id:'clawpool-qa',urls:[next],keys:true}]};
const file=()=>JSON.parse(readFileSync(path));
const run=promisify(execFile);
let commands=0;
const machine=createMachine({id,directory,env,agents:['main'],inspectConfiguration:true,
  identify:async()=>({fingerprint:'a'.repeat(64),hostname:'QA'}),startup:null,
  runFile(exe,args,opts){
    if(args[0]==='config'){
      commands++;
      assert.equal(opts.env.HOME,directory);
      assert(opts.env.OPENCLAW_CONFIG_PATH.startsWith(directory+'/'));
      assert(!JSON.stringify(args).includes(fresh));
      return run(exe,args,opts);
    }
    const probe={'--version':'OpenClaw 2026.12.17',health:{ok:true},
      agents:[{id:'main',isDefault:true,workspace:directory,model:'unit/basic'}],
      models:{defaultModel:'unit/basic',auth:{providers:[]}},skills:{workspaceDir:directory,skills:[]}};
    return Promise.resolve({stdout:args[0]==='--version'?probe[args[0]]:JSON.stringify(probe[args[0]]??{})});
  }});
async function seal({publicKey,revision},change){
  const {subtle}=crypto;
  const label=Buffer.from(JSON.stringify(['clawpool-key-v1',id,revision,change.id,change.baseUrl||'',change.api||'']));
  const rsa=await subtle.importKey('spki',Buffer.from(publicKey,'base64'),{name:'RSA-OAEP',hash:'SHA-256'},false,['encrypt']);
  const aes=await subtle.generateKey({name:'AES-GCM',length:256},true,['encrypt']);
  const iv=randomBytes(12);
  const data=await subtle.encrypt({name:'AES-GCM',iv,additionalData:label},aes,Buffer.from(fresh));
  const wrapped=await subtle.encrypt({name:'RSA-OAEP',label},rsa,await subtle.exportKey('raw',aes));
  return {wrapped:Buffer.from(wrapped).toString('base64'),iv:iv.toString('base64'),data:Buffer.from(data).toString('base64')};
}
try{
  mkdirSync(join(ops,'.device-policy'),{recursive:true,mode:0o700});
  writeFileSync(join(ops,'.device-policy',id+'.json'),JSON.stringify({id,protocol:1,permissions}),{mode:0o600});
  writeFileSync(path,JSON.stringify({models:{providers:{unit:{baseUrl:local,apiKey:old,api:'openai-completions',
    models:[{id:'basic',name:'Basic',api:'openai-completions',maxTokens:1024}]}}},agents:{defaults:{model:'unit/basic'}}}),{mode:0o600});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  async function api(route,body,expected=200){
    const r=await fetch('http://127.0.0.1:'+server.address().port+'/api/'+route,{
      method:body?'POST':'GET',headers:{'content-type':'application/json',authorization:'Bearer '+(route.startsWith('worker/')?worker:admin)},
      body:body?JSON.stringify(body):undefined});
    const raw=await r.text();
    assert(![old,fresh,directory].some(s=>raw.includes(s)));
    assert.equal(r.status,expected,'request '+route+' '+(r.ok?'':JSON.parse(raw).error));
    return JSON.parse(raw);
  }
  const beat=receipt=>api('worker/heartbeat',{id,instance:'fixture',mock:false,cpu:5,memory:10,slots:2,tags:[],
    agents:['main'],machine:machine.snapshot,workerVersion:releaseVersion,running:[],receipt,
    delivery:{pending:0,expired:0,oldestAt:null,fault:false,blocked:false}});
  const report=async()=>(await api('device-config/read',{nodes:[id]})).items[0].configuration;
  await machine.refresh();
  await beat();
  assert.equal((await report()).claw.providers[0].keySource,'inline');
  const changes=[
    {type:'runtime',maxConcurrent:3,subagentConcurrency:2,timeoutSeconds:150},
    {type:'provider',id:'unit',baseUrl:next,api:'openai-responses',keyAction:'rotate',model:{id:'basic',maxTokens:2048}},
    {type:'provider',id:'clawpool-qa',baseUrl:next,api:'openai-completions',keyAction:'rotate',model:{id:'quick',contextWindow:8192}},
    {type:'runtime',model:'clawpool-qa/quick',fallbacks:['unit/basic']},
    {type:'provider',id:'unit',keyAction:'clear'}
  ];
  for(const [index,change] of changes.entries()){
    const r=await report(),target={node:id,revision:r.revision};
    if(change.keyAction==='rotate')target.seal=await seal(r,change);
    const body={targets:[target],change,requestId:randomUUID()};
    const result=await api('device-config/apply',body);
    assert((await api('device-config/apply',body)).duplicate);
    const {command}=await beat();assert.equal(command.id,result.ids[0]);
    const receipt=await machine.command(command);
    assert(receipt.ok,receipt.message);
    await beat(receipt);
    assert.equal((await api('commands/'+command.id)).status,'done');
    const after=await report();
    assert.notEqual(after.revision,r.revision);
    const data=file();
    if(index===0)assert.equal(data.agents.defaults.subagents.maxConcurrent,2);
    if(change.keyAction==='rotate'){
      const ref=data.models.providers[change.id].apiKey;
      assert.equal(ref.source,'file');
      assert(!JSON.stringify(data).includes(fresh));
      const keyfile=data.secrets.providers[ref.provider].path;
      assert.equal(statSync(keyfile).mode&0o777,0o600);
      assert(JSON.parse(readFileSync(keyfile)).value===fresh);
      assert.equal(after.claw.providers.find(p=>p.id===change.id).keySource,'managed');
    }
    if(index===1)assert.equal(data.models.providers.unit.models[0].api,'openai-responses');
    if(index===3)assert.equal(after.claw.defaults.model,'clawpool-qa/quick');
    if(index===4)assert.equal(data.models.providers.unit.apiKey,undefined);
    const state=JSON.stringify(await api('state'));
    assert(!state.includes('example.invalid')&&!state.includes(r.publicKey)&&!state.includes('wrapped'));
    console.log('PASS actual CLI config validation, atomic apply and verified receipt',index+1,change.type,change.keyAction||'');
  }
  assert.equal(machine.snapshot.backups.length,changes.length);
  console.log('PASS isolated controller + Worker + OpenClaw CLI',commands,'configuration invocations');
}finally{
  if(server.listening){server.close();await once(server,'close');}
  rmSync(directory,{recursive:true,force:true});
}
