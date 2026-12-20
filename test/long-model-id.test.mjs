import test from 'node:test';
import assert from 'node:assert/strict';
import {Pool} from '../lib/pool.mjs';
import {Access,master} from '../lib/access.mjs';
import {Fleet} from '../lib/fleet.mjs';
import {Workflows} from '../lib/business.mjs';
import {prepareTrials,startTrials,getTrial} from '../lib/trials.mjs';
import {evaluateConsole} from '../lib/readiness.mjs';
import {releaseVersion} from '../lib/protocol.mjs';

// Only the last character of each valid provider/model ID differs.
const model=suffix=>'p'.repeat(64)+'/'+'m'.repeat(126)+suffix;
const node='mac';
function fixture(t){
  const p=new Pool({clock:()=>100000});
  t.after(()=>p.close());
  new Access(p);
  const fleet=new Fleet(p);
  new Workflows(p);
  prepareTrials(p);
  p.event('备份完成','fixture');
  const heartbeat=({defaultId='a',mainId='b'}={})=>fleet.heartbeat({
    id:node,instance:'worker',workerVersion:releaseVersion,agents:['main','editor'],
    mock:false,cpu:1,memory:1,slots:2,running:[],tags:[],
    delivery:{pending:0,oldestAt:null,expired:0,blocked:false,fault:false},
    machine:{ready:true,gateway:true,checkedAt:p.clock(),version:'2026.12.14',fingerprint:'a'.repeat(64),
      model:model(defaultId),skills:[],agents:[{id:'main',model:model(mainId)},{id:'editor',model:'fixture/editor'}]}
  });
  heartbeat();
  const report=()=>evaluateConsole({demo:false,now:p.clock(),nodes:p.nodes(),counts:{},user:master,
    controllerVersion:releaseVersion,evidence:p.evidence()},{requireTrials:true});
  const preview=()=>({confirm:true,targets:report().nodes[0].agents.map(({id,version})=>({node,agent:id,version}))});
  const submit=(id,body=preview())=>startTrials(p,master,body,id);
  const finish=()=>{
    const {job}=p.claim(node);
    p.finish({id:node,jobId:job.id,lease:job.lease,ok:true,output:'CLAWPOOL_OK'});
    return job.agent;
  };
  return {p,heartbeat,report,preview,submit,finish};
}

test('a full-length member model change invalidates only that member’s proof and consent',t=>{
  const {p,heartbeat,report,preview,submit,finish}=fixture(t);
  const original=preview();
  submit('first');finish();finish();
  assert.equal(report().automaticPass,true);
  heartbeat({mainId:'c'});
  assert.equal(report().automaticPass,false);
  assert.deepEqual(p.trials.successes().map(x=>x.agent),['editor']);
  assert.equal(p.nodes()[0].machine.agents[0].model,model('c'));
  assert.throws(()=>submit('stale',original),{status:409});
  const current=preview();
  assert.notEqual(current.targets[0].version,original.targets[0].version);
  assert.equal(current.targets[1].version,original.targets[1].version);
  submit('pending',current);
  heartbeat({mainId:'d'});
  assert.deepEqual(getTrial(p,master,'pending').items.map(x=>x.status),['cancelled','queued']);
  assert.equal(finish(),'editor');
  assert.equal(p.claim(node).job,null);
});

test('a full-length default model change revokes proofs and queued trials across the Mac',t=>{
  const {p,heartbeat,report,preview,submit,finish}=fixture(t);
  const original=preview();
  submit('first');finish();finish();
  heartbeat();
  assert.equal(report().automaticPass,true);
  heartbeat({defaultId:'c'});
  assert.deepEqual(p.trials.successes(),[]);
  assert.ok(getTrial(p,master,'first').items.every(x=>x.matched));
  assert.equal(p.nodes()[0].machine.model,model('c'));
  assert.throws(()=>submit('stale',original),{status:409});
  submit('pending');
  heartbeat({defaultId:'d'});
  assert.deepEqual(getTrial(p,master,'pending').items.map(x=>x.status),['cancelled','cancelled']);
  assert.equal(p.claim(node).job,null);
});
