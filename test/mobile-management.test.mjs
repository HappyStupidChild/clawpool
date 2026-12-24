import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {copyFileSync,mkdirSync,mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {request} from 'node:https';
import {checkServerIdentity} from 'node:tls';
import {join} from 'node:path';
import {createPoolServer} from '../lib/http.mjs';
import {createMobileListener,mobileManagementPath} from '../lib/listeners.mjs';
import {master} from '../lib/access.mjs';

test('Only console operations reach the phone listener, including the controller-only certificate request',()=>{
  for(const path of ['chat/view','chat/create','chat/edit','chat/send','chat/convert','chat/star','certificate-actions','snapshots/backup','snapshots/drill-policy','device-config/reconcile',
    'organization/positions/targets','agent-transfers/advance','runtime-templates/adjust','worker-releases/check',
    'rollouts/create','ha/handoff','handoff/files','network-regions','reliability/resume','resource-policy/preview'])
    assert.equal(mobileManagementPath('/api/'+path),true,path);
  for(const path of ['chat/admin','integration/jobs','worker/claim','worker/hello','worker-releases/install','v1/jobs','enroll','mcp',
    'certificate-actions/claim','certificate-actions/finish','snapshots/restore','resource-policy/other','agent-transfers/../list'])
    assert.equal(mobileManagementPath('/api/'+path),false,path);
});

test('An HTTPS phone session reaches actual management modules with unchanged admin checks',async t=>{
  const temp=join(import.meta.dirname,'../.local/tmp');
  mkdirSync(temp,{recursive:true,mode:0o700});
  const dir=mkdtempSync(join(temp,'mobile-ops-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  copyFileSync(join(import.meta.dirname,'../ops/lan.mjs'),join(dir,'lan.mjs'));
  const ip='192.168.1.50';
  execFileSync(process.execPath,['lan.mjs',ip],{cwd:dir,env:{HOME:dir,PATH:process.env.PATH,TMPDIR:dir}});
  const load=file=>readFileSync(join(dir,'lan',file));
  const admin=randomBytes(32).toString('hex');
  const {server,pool}=createPoolServer({admin,workers:{},file:':memory:',accountingEnv:{},recoveryEnv:{},workerReleases:{
    status:()=>({checking:false}),get:()=>null,current:()=>null
  }});
  const viewer=pool.access.issue({id:'reader',role:'viewer'},master).token;
  const edge=createMobileListener(server,{cert:load('server.crt'),key:load('server.key')});
  edge.listen(0,'127.0.0.1');await once(edge,'listening');
  t.after(async()=>{
    edge.closeAllConnections();await new Promise(r=>edge.close(r));
    server.close();
  });
  const port=edge.address().port,ca=load('root.crt');
  const call=(path,body,status=200,key=admin,origin='https://127.0.0.1:'+port)=>new Promise((resolve,reject)=>{
    const r=request({hostname:'127.0.0.1',port,path:'/api/'+path,ca,checkServerIdentity:(_,cert)=>checkServerIdentity(ip,cert),
      method:body?'POST':'GET',headers:{authorization:'Bearer '+key,origin,'content-type':'application/json'}},res=>{
      let raw='';res.on('data',chunk=>raw+=chunk);res.on('end',()=>{
        try{const data=JSON.parse(raw);assert.equal(res.statusCode,status,path+' '+(data.error||''));resolve(data);}
        catch(e){reject(e);}
      });
    });
    r.on('error',reject);r.end(JSON.stringify(body));
  });
  for(const [path,body] of [
    ['services'],['healing'],['elastic'],['snapshots'],['outage-policy'],['resource-policy'],['worker-releases'],
    ['runtime-templates/list',{}],['agent-transfers/list',{}],['rollouts/list',{}],
    ['reliability/list',{view:'attention'}],['device-config/overview',{nodes:['lab']}]
  ]){
    await call(path,body);
    await call(path,body,403,viewer);
  }
  await call('handoff/catalog',{kind:'jobs'});
  await call('healing',{},403,admin,'https://external.invalid');
  const steps=['分析','校验'].map(prompt=>({prompt,agent:'main'}));
  const template=await call('workflow-templates',{name:'手机模板',steps},201);
  const id='workflow-templates/'+template.id;
  assert.equal((await call(id)).steps.length,2);
  await call(id+'/delete',{revision:template.revision});
  assert.deepEqual(await call('workflow-templates'),[]);
});
