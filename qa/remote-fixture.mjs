import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';
import {digest,remoteScopes} from '../lib/remote-contract.mjs';
import {remoteCommand} from '../lib/remote-worker.mjs';
import {releaseVersion} from '../lib/protocol.mjs';

// Exercise the real enrollment boundary and receipt path against isolated
// inventories. No CLI, operating-system changes, model or cloud access.
export function remoteFixture(){
  const token=()=>randomBytes(32).toString('base64url');
  let now=Date.now();
  const admin=token(),workers={'mini-01':token(),'mini-02':token()};
  const {server,pool:p,fleet}=createPoolServer({file:':memory:',admin,workers,accountingEnv:{},recoveryEnv:{},clock:()=>now});
  const grants={},contexts={},plugins={};
  const beat=(id='mini-01',receipt,extra={})=>p.transaction(()=>fleet.heartbeat({
    id,instance:'qa',mock:false,cpu:8,memory:15,slots:3,agents:['main'],tags:[],running:[],
    remote:grants[id],workerVersion:releaseVersion,receipt,
    machine:{fingerprint:digest(id),hostname:id,agents:[{id:'main',name:'调研'}],version:'2026.12.18',
      checkedAt:now,skills:[],ready:true,gateway:true,managed:true},...extra
  }));
  for(const id of Object.keys(workers)){
    grants[id]={protocol:1,scopes:[...remoteScopes],revision:digest('test'+id)};
    plugins[id]=['日程助手','企业知识检索','项目文件','消息通知','表格导出','质量复核'].map((name,i)=>({
      id:['calendar','library','files','messages','export','review'][i],name,version:'1.2.'+i,origin:'bundled',enabled:i!==1&&i!==4
    }));
    contexts[id]={id,fingerprint:digest(id),env:{WORKER_TOKEN:workers[id]},grant:()=>grants[id],checkCurrent(){},
      allowed:new Set(['main']),clock:()=>now,configFile:async()=>({path:'fixture',bytes:Buffer.from('{}')}),
      readLocal:()=>Buffer.from('{}'),save:()=>'cfg-'+randomUUID(),
      json:async(...args)=>{
        if(args.join(' ')==='plugins list')return {plugins:structuredClone(plugins[id])};
        throw Error('unexpected query');
      },
      cli:async([t,op,k])=>{
        assert.equal(t,'plugins');assert(['enable','disable'].includes(op));
        plugins[id].find(x=>x.id===k).enabled=op==='enable';
      }};
    beat(id);
  }
  const view=()=>p.remote.read(master);
  const target=(node='mini-01')=>({node,identity:view().devices.find(x=>x.id===node).identity});
  const scan=(...ids)=>({targets:ids.length?ids.map(target):[target()],topic:'plugins',op:'scan',query:{}});
  const submit=(body=scan(),key=randomUUID(),user=master)=>p.transaction(()=>p.remote.submit(user,body,key));
  const run=async(id='mini-01')=>{
    const {command}=beat(id);
    assert(command,JSON.stringify(view().history[0]));
    const receipt=await remoteCommand(command,contexts[id]);
    assert.equal(beat(id,receipt).ack,command.id);
    return receipt;
  };
  return {p,server,admin,beat,grants,contexts,plugins,view,target,scan,submit,run,advance:ms=>now+=ms};
}
