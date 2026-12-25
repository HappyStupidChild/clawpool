import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {EventEmitter} from 'node:events';
import {copyFileSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {controlManagedEdge} from '../ops/caddy-control.mjs';

const ip='192.168.33.42',id='6'.repeat(64),project='clawpool-worker-lan';
const mounted='/etc/caddy/Caddyfile',source='Caddyfile.worker-lan';
const digest=value=>createHash('sha256').update(value).digest('hex');
function setup(t){
  const root=join(import.meta.dirname,'..'),tmp=join(root,'.local/tmp');
  mkdirSync(tmp,{recursive:true,mode:0o700});
  const dir=mkdtempSync(join(tmp,'control-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  copyFileSync(join(root,'ops',source),join(dir,source));
  writeFileSync(join(dir,'worker-lan.env'),'CLAWPOOL_PRIVATE_IP='+ip,{mode:0o600});
  const fields=[id,true,false,'caddy:2-alpine',null,['caddy','run','--config',mounted,'--adapter','caddyfile'],
    project,'edge',{'9443/tcp':[{HostIp:ip,HostPort:'9443'}]},[
      {Destination:mounted,Source:join(dir,source),Type:'bind',RW:false},
      {Destination:'/data',Name:project+'_certificates',Type:'volume',RW:true},
      {Destination:'/config',Name:project+'_config',Type:'volume',RW:true}
    ]];
  const base=JSON.stringify({apps:{tls:{automation:{policies:[{issuers:[{module:'internal'}],subjects:[ip]}]}}}});
  const state={base,current:base,attempts:0,watches:0,fields,dir,etag:'"/config/ ff"'};
  state.io={dir,addresses:[ip],docker:async args=>{
    if(args[0]==='inspect'){
      assert.equal(args.at(-1),project+'-edge-1');
      return state.fields.map(f=>JSON.stringify(f)).join('\t');
    }
    assert.equal(args[0],'exec');
    if(args[1]==='-d'){
      assert.equal(args[2],id);
      assert.ok(['3600','15'].includes(args.at(-3)));
      assert.equal(args.at(-1),base);
      state.watches++;
      return '';
    }
    assert.equal(args[1],id);
    if(args.includes('verify'))return base;
    if(args[2]==='sha256sum')return digest(readFileSync(join(dir,'worker-lan-root.crt')))+'  '+args.at(-1);
    if(args.includes('update')){
      state.attempts++;
      assert.equal(args.at(-2),state.etag);
      if(state.custom){
        state.current='{}';
        throw Error('412 Precondition Failed');
      }
      state.current=args.at(-1);
      return '';
    }
    const tag=JSON.parse(state.current).apps?.tls?.['@id']||'';
    return [state.etag,digest(state.current),tag].join('\n');
  }};
  return state;
}
function tls(state,expired){
  const {dir}=state;
  copyFileSync(join(import.meta.dirname,'../ops/lan.mjs'),join(dir,'lan.mjs'));
  execFileSync(process.execPath,['lan.mjs',ip],{cwd:dir,env:{HOME:dir,TMPDIR:dir,PATH:process.env.PATH},stdio:'pipe'});
  copyFileSync(join(dir,'lan/root.crt'),join(dir,'worker-lan-root.crt'));
  state.io.dial=opts=>{
    assert.equal(opts.host,ip);
    assert.equal(opts.port,9443);
    assert.equal(opts.rejectUnauthorized,true);
    if(expired&&!state.renewed)throw Object.assign(Error(),{code:'CERT_HAS_EXPIRED'});
    const cert={fingerprint256:state.renewed?'new':'old',checkIP:host=>host===ip,
      validFromDate:new Date(Date.now()-120000),validToDate:new Date(Date.now()+(state.remaining??43200000))};
    const socket=Object.assign(new EventEmitter(),{authorized:true,getPeerX509Certificate:()=>cert,destroy(){}});
    queueMicrotask(()=>socket.emit('secureConnect'));
    return socket;
  };
}

test('the target is fixed to the local private address, canonical file and exact container profile',async t=>{
  const s=setup(t),{io,fields}=s;
  const expected={code:'ok',mode:'auto',pauseUntil:null,ok:true};
  assert.deepEqual(await controlManagedEdge('status',io),expected);
  for(const action of ['restart','renew; echo changed',[],null])
    assert.equal((await controlManagedEdge(action,io)).code,'unsupported');
  for(const modify of [r=>r[2]=true,r=>r[3]='other',r=>r[5].push('--resume'),r=>r[6]='other',
    r=>r[8]['2019/tcp']=[{}],r=>r[8]['9443/tcp'][0].HostIp='0.0.0.0',r=>r[9][0].RW=true,
    r=>r[9][1].Name='other',r=>r[9].push({})]){
    s.fields=structuredClone(fields);
    modify(s.fields);
    assert.equal((await controlManagedEdge('pause',io)).code,'unsupported');
  }
  s.fields=fields;
  assert.equal((await controlManagedEdge('renew',{...io,addresses:['192.168.33.43']})).code,'unsafe');
  writeFileSync(join(s.dir,source),'custom');
  assert.equal((await controlManagedEdge('resume',io)).code,'unsupported');
  assert.equal(s.watches+s.attempts,0);
});

test('unrecognized live config and unexpected Docker responses are read-only and redacted',async t=>{
  const {io,...s}=setup(t);
  const custom={...io,docker:async args=>{
    if(args[0]==='inspect'||args.includes('verify'))return io.docker(args);
    assert.ok(!args.includes('update'));
    return s.etag+'\n'+digest('custom');
  }};
  for(const action of ['status','pause','renew','resume'])
    assert.equal((await controlManagedEdge(action,custom)).code,'unsupported');
  const broken={...io,docker:async()=>{throw Error('private-server-and-diagnostics')}};
  assert.deepEqual(await controlManagedEdge('renew',broken),
    {mode:'unknown',code:'unavailable',ok:false,pauseUntil:null});
});

test('pause refuses a short lifetime, does not extend itself, and retains concurrent edits',async t=>{
  const s=setup(t);
  tls(s,false);
  s.remaining=7199000;
  assert.equal((await controlManagedEdge('pause',s.io)).code,'unsafe');
  assert.equal(s.watches+s.attempts,0);
  s.remaining=43200000;
  const paused=await controlManagedEdge('pause',s.io);
  assert.equal(paused.mode,'paused');
  assert.deepEqual(await controlManagedEdge('pause',s.io),paused);
  assert.equal(s.watches,1);
  assert.equal(s.attempts,1);
  assert.equal((await controlManagedEdge('resume',s.io)).mode,'auto');
  s.custom=true;
  assert.equal((await controlManagedEdge('pause',s.io)).ok,false);
  assert.equal(s.current,'{}');
  assert.equal(s.attempts,3);
});

test('an expired leaf may be renewed only if the result verifies against the same pinned CA',async t=>{
  const s=setup(t);
  tls(s,true);
  assert.equal((await controlManagedEdge('pause',s.io)).code,'unsafe');
  s.io.openssl=(bin,args)=>{
    assert.equal(bin,'/usr/bin/openssl');
    assert.deepEqual(args.slice(0,5),['s_client','-connect',ip+':9443','-servername',ip]);
    assert.ok(args.includes('-verify_return_error'));
    const policy=JSON.parse(s.current).apps.tls.automation.policies[0];
    assert.deepEqual(policy.subjects,[ip]);
    assert.equal(policy.on_demand,true);
    s.renewed=true;
  };
  assert.deepEqual(await controlManagedEdge('renew',s.io),{mode:'auto',ok:true,code:'ok',pauseUntil:null});
  assert.equal(s.renewed,true);
  assert.equal(s.current,s.base);
  assert.equal(s.attempts,2);
});

test('the release check rejects changes to the reviewed Worker ingress in either file',async()=>{
  const {verifyIngressTemplate}=await import('../ops/verify-ingress.mjs');
  const read=path=>readFileSync(join(import.meta.dirname,'..',path));
  verifyIngressTemplate(read);
  for(const target of ['ops/Caddyfile.worker-lan','ops/caddy-control.mjs']){
    assert.throws(()=>verifyIngressTemplate(path=>path===target?Buffer.from('changed'):read(path)),/不匹配/);
  }
});
