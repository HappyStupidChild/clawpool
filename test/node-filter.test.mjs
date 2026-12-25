import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {capacity} from '../lib/monitoring.mjs';

const source=readFileSync(new URL('../web/node-filter.js',import.meta.url),'utf8');
const {values,query,free,select,status,capacity:inspect,workerStatus}=runInNewContext(source+'\nnodeFilter');
const node=(id,extra={})=>({id,lastSeen:123,online:true,ready:true,agents:['main'],tags:[],active:1,slots:4,freeSlots:3,...extra});
const ids=(nodes,criteria,version)=>query(nodes,criteria,version).map(n=>n.id);

test('node filters preserve search fields and use exact raw values for visible departments, tags, agents and versions',()=>{
  const a=node('mac01',{name:'运维 一号',group:'A',department:'财务',agents:['Main','audit'],tags:['vpn','east'],
    machine:{chip:'M4 Pro',hostname:'Mini01',version:'2026.12.14',agents:[{id:'hidden-by-policy',name:'隐藏岗位'},{id:'Main',name:'总助'}]},
    reportedAgents:['hidden-by-policy'],workerVersion:'1.0.0-rc.34'});
  const b=node('mac02',{group:'a',department:'财务二部',agents:['audit2'],tags:['vpn2'],machine:null});
  const c=node('mac03',{department:'',group:'',agents:[],machine:{version:''}});
  const nodes=[a,b,c];
  const expected={
    department:['','财务','财务二部'],group:['','A','a'],tag:['','east','vpn','vpn2'],
    agent:['','Main','audit','audit2'],claw:['','2026.12.14'],worker:['','1.0.0-rc.34']
  };
  for(const [key,options] of Object.entries(expected)){
    assert.deepEqual([...values([...nodes,a],key)],options);
    assert.deepEqual(ids(nodes,{[key]:undefined}),['mac01','mac02','mac03']);
    assert.deepEqual(ids(nodes,{[key]:''}),['claw','worker'].includes(key)?['mac02','mac03']:['mac03']);
  }
  const exact={department:'财务',group:'A',tag:'vpn',agent:'Main',claw:'2026.12.14',worker:'1.0.0-rc.34'};
  for(const q of ['  MaC01 ','运维 一号','Mini01','m4 PRO','财务','main','eAst','2026.12','RC.34','总助']){
    assert.deepEqual(ids(nodes,{...exact,q}),['mac01']);
  }
  assert.deepEqual(ids(nodes,{q:'hidden-by-policy'}),[]);
  assert.deepEqual(ids(nodes,{q:'隐藏岗位'}),[]);
  assert.deepEqual(ids(nodes,{...exact,agent:'main'}),[]);
  assert.deepEqual(ids(nodes,{q:'财务',group:'a',tag:'vpn'}),[]);
  assert.deepEqual(ids(nodes,{q:'财务',group:'a',tag:'vpn2'}),['mac02']);
});

test('node availability uses effective agent limits and preserves status precedence',()=>{
  const limited=node('limited',{machine:{agents:[{id:'main',active:1,policy:{limit:1}}]}});
  limited.freeSlots=capacity(limited);
  assert.equal(limited.freeSlots,0);
  const nodes=[
    node('off',{online:false,paused:true,maintenance:true}),node('down',{paused:true,maintenance:true}),
    node('hold',{ready:false,paused:true}),node('wait',{ready:false}),node('open',{freeSlots:2}),limited,
    node('unknown',{freeSlots:undefined}),node('bad',{freeSlots:-1})
  ];
  assert.deepEqual(nodes.map(status),['offline','maintenance','paused','unhealthy','online','online','online','online']);
  for(const n of nodes) assert.ok(query(nodes,{status:status(n)}).includes(n));
  assert.deepEqual(nodes.map(free),[0,0,0,0,2,0,0,0]);
  assert.deepEqual(ids(nodes,{signal:'free'}),['open']);
  assert.deepEqual(ids(nodes,{signal:'busy'}),['limited']);
  assert.deepEqual(ids(nodes,{signal:'busy',status:'maintenance'}),[]);
});

test('operator signals match alert thresholds without assuming missing telemetry or suppressed viewer fields',()=>{
  const nodes=[
    node('cpu',{cpu:92,paused:true,machine:{diskFreeGB:10},workerVersion:'v2',delivery:{expired:2}}),
    node('memory',{memory:88,workerVersion:'v1',machine:{diskFreeGB:9.99},delivery:{pending:1}}),
    node('offline',{online:false,cpu:100,memory:99,machine:{diskFreeGB:1},workerVersion:'v1',delivery:{blocked:true}}),
    node('fault',{cpu:91.9,memory:87.9,delivery:{fault:true},machine:{diskFreeGB:0}}),
    node('unknown',{machine:{diskFreeGB:null},workerVersion:'',delivery:{pending:0}})
  ];
  for(const [signal,expected] of Object.entries({
    pressure:['cpu','memory'],disk:['memory','fault'],different:['memory','offline'],
    unreported:['fault','unknown'],delivery:['memory','offline','fault']
  })) assert.deepEqual(ids(nodes,{signal},'v2'),expected);
  assert.deepEqual(ids(nodes,{signal:'different'}),[]);
  const viewer=nodes.map(({delivery,workerVersion,...n})=>n);
  assert.deepEqual(ids(viewer,{signal:'different'},'v2'),[]);
  assert.deepEqual(ids(viewer,{signal:'delivery'}),[]);
  assert.deepEqual(ids(viewer,{q:'v1'}),[]);
  assert.deepEqual([...values(viewer,'worker')],['']);
  assert.deepEqual(ids(viewer,{signal:'disk'}),['memory','fault']);
  assert.deepEqual(ids([],{signal:'unreported'}),[]);
  assert.deepEqual([...values([],'agent')],[]);
});

test('dispatch setup and Worker upgrades are independent, and unknown capabilities never count as denied',()=>{
  const nodes=[
    node('delegated',{slots:2,cap:5,slotCeiling:5,localSlots:4,machine:{managed:true,delegation:{skills:true,agents:true},
      workerUpdate:{enabled:false},startup:{worker:'ready',gateway:'unknown'}}}),
    node('fixed',{cap:6,slotCeiling:4,machine:{managed:true,delegation:{skills:false},
      workerUpdate:{enabled:true},startup:{worker:'ready',gateway:'stopped'}}}),
    node('legacy',{cap:3,localSlots:2,machine:{managed:true}}),
    node('disabled',{machine:{managed:false,startup:{worker:'mismatch'}}}),
    node('new',{setupPending:true})
  ];
  assert.deepEqual([...values(nodes,'grants')],['agents','delegated','fixed','skills','unknown','unmanaged']);
  assert.deepEqual(ids(nodes,{grants:'agents',updateMode:'disabled'}),['delegated']);
  assert.deepEqual(ids(nodes,{grants:'delegated',updateMode:'enabled'}),[]);
  assert.deepEqual(ids(nodes,{grants:'fixed',updateMode:'enabled'}),['fixed']);
  assert.deepEqual(ids(nodes,{grants:'unknown',updateMode:'unknown'}),['legacy','new']);
  assert.deepEqual(ids(nodes,{grants:'unmanaged'}),['disabled']);
  assert.deepEqual(ids(nodes,{signal:'ceiling'}),['fixed','legacy']);
  assert.deepEqual(ids(nodes,{signal:'startup'}),['fixed','disabled']);
  assert.deepEqual(ids(nodes,{signal:'commissioning'}),['new']);
});

test('rankings return original rows without mutating the source or treating an offline measurement as live',()=>{
  const nodes=Object.freeze([
    node('z',{online:false,cpu:100,memory:100,active:6}),
    node('b',{cpu:4,memory:50,slots:5,active:1,freeSlots:4}),
    node('a',{cpu:4,memory:60,active:1,freeSlots:2}),
    node('d',{cpu:0,memory:0,slots:7,active:3,freeSlots:4}),
    node('c',{cpu:70,memory:40,active:2,freeSlots:0})
  ].map(Object.freeze));
  for(const [sort,order] of Object.entries({
    cpu:'cabdz',memory:'abcdz',free:'bdacz',active:'zdcab','':'zbadc'
  })){
    const result=query(nodes,{sort});
    assert.equal(result.map(n=>n.id).join(''),order);
    assert.ok(result.every(n=>nodes.includes(n)));
    assert.notEqual(result,nodes);
  }
});

test('large multi-agent fleets filter before ranking and batch selection is atomic across hidden pages',()=>{
  const nodes=Array.from({length:150},(_,i)=>node('mac-'+String(i).padStart(3,'0'),{
    group:['A','B','C'][i%3],tags:['east','office'],cpu:i%97,workerVersion:'v1',
    agents:Array.from({length:20},(_,j)=>'writer-'+j)
  }));
  const criteria={group:'B',agent:'writer-19',tag:'east',status:'online',signal:'different',q:' MAC-',sort:'cpu'};
  const ranked=ids(nodes,criteria,'v2');
  assert.equal(ranked.length,50);
  assert.equal(new Set(ranked).size,50);
  assert.ok(ranked.every(id=>Number(id.slice(4))%3===1));
  assert.equal(ranked[0],'mac-094');
  const chosen=new Set(['mac-000']);
  assert.ok(select(chosen,ranked.slice(20,40),true));
  const before=[...chosen];
  assert.equal(select(chosen,ranked,true),false);
  assert.deepEqual([...chosen],before);
  assert.ok(select(chosen,['mac-000'],false));
  assert.ok(select(chosen,[...ranked,...ranked],true));
  assert.deepEqual([...chosen].sort(),[...ranked].sort());
  assert.equal(select(chosen,['mac-000'],true),false);
  assert.equal(chosen.size,50);
  assert.ok(select(chosen,ranked.slice(0,10),false));
  assert.deepEqual([...chosen].sort(),ranked.slice(10).sort());
  assert.ok(select(chosen,nodes.map(n=>n.id),false));
  assert.equal(chosen.size,0);
});

test('connection diagnosis separates absent and restored nodes, offline, held, unverified and busy',()=>{
  const state=extra=>inspect(node('mini',{lastSeen:123,...extra})).state;
  assert.equal(inspect(null).state,'missing');
  assert.equal(state({lastSeen:0,paused:true,online:false}),'missing');
  assert.equal(state({paused:true,online:false}),'offline');
  assert.equal(state({ready:false,maintenance:true}),'held');
  assert.equal(state({ready:false,paused:true}),'held');
  assert.equal(state({ready:false}),'unhealthy');
  assert.equal(state({freeSlots:0,active:5}),'busy');
  for(const bad of [{ready:undefined},{freeSlots:4},{freeSlots:NaN},{freeSlots:-2},{freeSlots:undefined},{active:-1},{slots:null}]){
    assert.equal(state(bad),'unverified');
    const unknown=node('unknown',bad);
    assert.equal(free(unknown),0);
    for(const signal of ['free','busy'])assert.deepEqual(ids([unknown],{signal}),[]);
  }
});

test('machine totals never add overlapping agent slots or count blocked capacity as a member limit',()=>{
  const a={id:'main',active:1,policy:{limit:1}},b={id:'editor',active:0,policy:{limit:2}};
  const fixture=(members,extra={})=>{
    const n=node('mini',{lastSeen:123,slots:6,machine:{agents:members},agents:members.map(m=>m.id),...extra});
    n.freeSlots=capacity(n);
    return {...inspect(n)};
  };
  assert.deepEqual(fixture([a]),{state:'busy',free:0,room:5,limited:true});
  assert.deepEqual(fixture([a,b]),{state:'ready',free:2,room:5,limited:true});
  assert.deepEqual(fixture([a,b],{slots:2}),{state:'ready',free:1,room:1,limited:false});
  assert.deepEqual(fixture([a,b],{slots:1}),{state:'busy',free:0,room:0,limited:false});
  for(const hold of [{paused:true},{maintenance:true},{online:false},{ready:false}]){
    const info=fixture([a,b],hold);
    assert.equal(info.free,0);assert.equal(info.room,null);assert.equal(info.limited,false);
  }
});

test('Worker version guidance distinguishes the controller from a verified catalog snapshot',()=>{
  const a='1.0.0-rc.99',b='1.0.0-rc.100';
  assert.equal(workerStatus(a,b,a),'与已验签包一致 · 低于调度端');
  assert.equal(workerStatus(a,b,b),'低于调度端 · 已验签包 '+b);
  assert.equal(workerStatus(a,b,null),'低于调度端 · 升级包待核实');
  assert.equal(workerStatus(b,b,b),'与调度端一致');
  assert.equal(workerStatus('1.0.0',b,b),'高于调度端');
  assert.equal(workerStatus('unknown',b,a),'版本待核实');
});
