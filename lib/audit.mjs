import {check} from './pool.mjs';

export function prepareAudit(pool){
  pool.db.exec('CREATE INDEX IF NOT EXISTS audit_by_actor ON audits(actor,seq); CREATE INDEX IF NOT EXISTS audit_by_time ON audits(at);');
}

// This list deliberately never reads a request body as a whole. In particular the
// result of a remote connection may carry a RustDesk ID, and invitations include codes.
export function auditWrite(access,user,path,body,result){
  const [, ,group,id,action]=path.split('/');
  // The vault adapter already records the purpose without the item reference.
  if(group==='nodes'&&action==='vault'&&path.endsWith('/open'))return;
  const record=target=>access.audit(user,path.slice(5),target);
  if(group==='invitations'){
    for(const {id} of result.invitations) record(id);
  }else if(group==='commands' && !id) {
    result.ids.forEach((command,i)=>record(body.nodes[i]+' / '+command));
  }else if(group==='nodes'&&action==='enrollment'&&path.endsWith('/expectation')){
    const fields={agents:'智能体',tags:'标签',slots:'默认并发'};
    record(id+' · 第 '+result.revision+' 次 · '+(body.action==='reset'?'恢复签发预期':body.fields.map(k=>fields[k]).join('、')));
  }else if(group==='nodes'){
    record(id);
  }else if(group==='apps' && action==='settings'){
    record(id+' · '+({pause:'暂停新单',resume:'恢复新单',profile:'修改应用资料'})[result.action]+' · 版本 '+result.settingsVersion);
  }else if(group==='apps' && !id && body.submissionsPaused===true){
    record(result.id+' · 创建时暂停新单');
  }else if(group==='apps' && action==='jobs'){
    record(id+' / '+result.id);
  }else if(group==='users' && !id)record(body.id);
  else if(group==='users' && action==='rotate')record(id+' · 个人令牌版本 '+result.version);
  else if(group==='users' && action==='transfer')record(id+' → '+result.id+' · '+body.role);
  else if(group==='users' && action==='scope'){
    const {queued,running,schedules}=result.impact;
    record(`${id} · 版本 ${result.revision} · 撤回 ${queued} · 继续执行 ${running} · 暂停计划 ${schedules}`);
  }
  else if(group==='policies')record(body.name);
  else record(id||result?.id||'');
}

export function auditHistory(pool,params){
  const keys=['actor','action','target','from','until','before','limit'];
  for(const key of params.keys())check(keys.includes(key)&&params.getAll(key).length===1,'未知或重复的筛选条件');
  const conditions=[],values=[];
  const add=(clause,value)=>{conditions.push(clause);values.push(value);};
  for(const key of ['actor','action','target']){
    const value=params.get(key)??'';
    check(value.length<=160&&!/[\x00-\x1f\x7f]/.test(value),'筛选条件过长或包含控制字符');
    if(!value.trim())continue;
    add(key==='actor'?'actor=?':'instr(lower('+key+'),lower(?))>0',value.trim());
  }
  const number=(key,min,max=Number.MAX_SAFE_INTEGER)=>{
    if(!params.has(key))return null;
    const raw=params.get(key),n=Number(raw);
    check(/^\d{1,16}$/.test(raw)&&Number.isSafeInteger(n)&&n>=min&&n<=max,'时间或分页参数有误');
    return n;
  };
  const from=number('from',0),until=number('until',1),before=number('before',1),limit=number('limit',1,200)??50;
  check(from===null||until===null||until>from,'结束时间必须晚于开始时间');
  if(from!==null)add('at>=?',from);
  if(until!==null)add('at<?',until);
  if(before!==null)add('seq<?',before);
  const where=conditions.length?' WHERE '+conditions.join(' AND '):'';
  const rows=pool.sql('SELECT seq,at,actor,action,target FROM audits'+where+' ORDER BY seq DESC LIMIT ?').all(...values,limit+1);
  const more=rows.length>limit;
  if(more)rows.pop();
  return {rows,nextBefore:more?rows.at(-1).seq:null};
}
