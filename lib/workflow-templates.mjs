import {randomUUID} from 'node:crypto';
import {check,validId} from './pool.mjs';
import {controls} from './workflow-groups.mjs';
import {stepsOf} from './business.mjs';
import {flowHandoff} from './handoff.mjs';

const fields=(v,keys)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).every(k=>keys.includes(k));
const columns='id,name,revision,updatedAt,json_array_length(definition) total';

export class WorkflowTemplates {
  constructor(pool){
    this.p=pool;
    pool.db.exec(`CREATE TABLE IF NOT EXISTS workflow_templates(
      id TEXT PRIMARY KEY,owner TEXT NOT NULL,name TEXT NOT NULL,revision INTEGER NOT NULL,
      updatedAt INTEGER NOT NULL,definition TEXT NOT NULL,UNIQUE(owner,name)
    ) WITHOUT ROWID;`);
  }
  read(user,id){
    const p=this.p;
    if(!id)return p.sql('SELECT '+columns+' FROM workflow_templates WHERE owner=? ORDER BY updatedAt DESC,id').all(user.id);
    const row=p.sql('SELECT '+columns+',definition FROM workflow_templates WHERE id=? AND owner=?').get(id,user.id);
    check(row,'流程模板不存在或无权查看',404);
    const {definition,...meta}=row;
    return {...meta,steps:JSON.parse(definition)};
  }
  write(user,id,remove,body){
    const p=this.p;
    return p.transaction(()=>{
      check(fields(body,remove?['revision']:id?['name','steps','revision']:['name','steps']),'模板不能保存共享背景、历史结果或资料');
      if(id){
        check(validId(id),'请核对模板编号');
        const old=this.read(user,id);
        check(body.revision===old.revision,'流程模板已变更，请重新打开后核对',409);
        if(remove){
          p.sql('DELETE FROM workflow_templates WHERE owner=? AND id=?').run(user.id,id);
          p.access.audit(user,'删除流程模板',id);
          return {ok:true};
        }
      }
      const name=typeof body.name==='string'?body.name.trim():'';
      check(name&&name.length<=64&&name.isWellFormed()&&!/[\p{Cc}\p{Cf}]/u.test(name),'模板名称限 1 至 64 个字符');
      const steps=stepsOf(body.steps);
      check(body.steps.every(s=>fields(s,['agent','byRole','tag','pin','desktop','prompt','skill','handoff',...controls])&&
        s.prompt.isWellFormed()&&(s.handoff===undefined||fields(s.handoff,['steps','includeShared','publish']))),
      '流程模板只能保存步骤指令、路由、前序步骤选择和产出文件名，请移除历史结果和资料');
      const plans=flowHandoff({...body,shared:{}});
      for(const [i,step] of steps.entries()){
        const {steps:refs,includeShared,publish}=plans[i];
        step.handoff={steps:refs,includeShared,...(publish?{publish}:{})};
      }
      check(!p.sql('SELECT id FROM workflow_templates WHERE owner=? AND name=? AND id<>?').get(user.id,name,id||''),
        '已有同名流程模板，请换一个名称或打开原模板修改',409);
      const data=JSON.stringify(steps);
      if(id){
        p.sql('UPDATE workflow_templates SET name=?,definition=?,updatedAt=?,revision=revision+1 WHERE id=? AND owner=?')
          .run(name,data,p.clock(),id,user.id);
        p.access.audit(user,'修改流程模板',id);
      }else{
        check(this.read(user).length<50,'最多保存 50 个个人流程模板',409);
        id=randomUUID();
        p.sql('INSERT INTO workflow_templates VALUES(?,?,?,1,?,?)').run(id,user.id,name,p.clock(),data);
        p.access.audit(user,'保存流程模板',id);
      }
      return this.read(user,id);
    });
  }
}
