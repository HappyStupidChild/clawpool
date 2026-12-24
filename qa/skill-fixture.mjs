import {mkdirSync,mkdtempSync,rmSync,existsSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import {remoteFixture} from './remote-fixture.mjs';
import {remoteCommand} from '../lib/remote-worker.mjs';
import {master} from '../lib/access.mjs';

export const reportSkill={slug:'cp-weekly',title:'经营周报',description:'根据本周工作记录整理进展、风险和下周计划，标出需要负责人确认的事项。',category:'运营',
  origin:'运营部',license:'内部使用',changes:'统一周报格式',body:'# 经营周报\n\n按目标、结果和风险整理输入。标明每项数据的来源和缺口，不推测未提供的数据。'};
export const first='mini-01',second='mini-02';
export function skillFixture(){
  const f=remoteFixture(),{p,contexts}=f;
  mkdirSync('.local/tmp',{recursive:true});
  const home=mkdtempSync(resolve('.local/tmp/skill-'));
  const groups={},listed={};
  for(const [id,c] of Object.entries(contexts)){
    groups[id]=['main','qc'].map(agent=>{
      const workspace=join(home,id,agent);
      mkdirSync(workspace,{mode:0o700,recursive:true});return {id:agent,workspace};
    });
    listed[id]={};
    c.workspaces=()=>groups[id];c.allowed=new Set(['main','qc']);
    c.json=async(...args)=>{
      assert.equal(args.slice(0,3).join(' '),'skills list --agent');
      const workspaceDir=groups[id].find(a=>a.id===args[3]).workspace;
      const skills=p.sql('SELECT DISTINCT slug FROM skill_editions').all().filter(({slug})=>existsSync(join(workspaceDir,'skills',slug,'SKILL.md')))
        .map(({slug:name})=>({name,source:'openclaw-workspace',eligible:true,blockedByAgentFilter:false}));
      return {workspaceDir,skills,...listed[id]};
    };
  }
  const beat=(id=first,receipt)=>f.beat(id,receipt,{agents:['main','qc'],machine:{...p.nodes().find(n=>n.id===id).machine,
    agents:[{id:'main',name:'调研助理'},{id:'qc',name:'质量审核'}]}});
  beat();beat(second);
  const call=(verb,d,key=randomUUID(),u=master)=>p.market.handle(u,verb,d,key);
  const view=(slug=reportSkill.slug,version)=>call('view',{slug,...(version?{version}:{})});
  const save=(spec=reportSkill,base=0)=>call('propose',{spec,base,confirmed:true});
  const decide=(item,op='release')=>call(op,{slug:item.slug,version:item.version,expected:item.status,checksum:item.checksum,confirmed:true});
  const publish=(spec=reportSkill,base=0)=>{save(spec,base);decide(view(spec.slug).item);return view(spec.slug).item;};
  const payload=(op='scan',ids=[first],agents=['main'],slug=reportSkill.slug,version)=>{
    const {devices,item}=view(slug,version);
    return {slug,op,...(op!=='scan'?{confirmed:true}:{}),...(op==='install'?{version:item.version,checksum:item.checksum}:{}),
      targets:ids.map(node=>{const d=devices.find(a=>a.id===node);
        return {node,agents,identity:d.identity,...(op!=='scan'?{source:d.report?.source}:{})};})};
  };
  const run=async(id=first)=>{
    const {command}=beat(id);assert(command,'no command');
    const receipt=await remoteCommand(command,contexts[id]);
    assert.equal(beat(id,receipt).ack,command.id);
    return receipt;
  };
  const pass=async(...args)=>{
    const d=payload(...args);
    call('dispatch',d);
    for(const {node} of d.targets){
      const result=await run(node);
      assert(result.ok,result.message);
      assert.equal(view(d.slug).operations.find(r=>r.node===node).status,'done');
    }
    return view(d.slug).devices;
  };
  return {...f,call,beat,run,view,groups,listed,publish,payload,pass,save,decide,home,
    close(){f.server.close();rmSync(home,{recursive:true,force:true});}};
}
