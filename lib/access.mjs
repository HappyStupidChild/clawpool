import { randomBytes, createHash, randomUUID } from 'node:crypto';
import { check, validId } from './pool.mjs';
import {reference,validReferences} from './knowledge.mjs';
import {offboard,offboardingPreview} from './offboarding.mjs';
import {checkTargets,employeeTargets} from './employee-scopes.mjs';
import {checkDepartment,checkPositions} from './organization.mjs';
import {containsSensitiveText} from './templates.mjs';

const digest = text => createHash('sha256').update(text).digest();
export const documentLimit=512*1024*1024;
export const metadata = 'id,name,owner,department,kind,size,type,createdAt';
const field = (s,n=64) => typeof s==='string' && s===s.trim() && s.length<=n && !/[\x00-\x1f\x7f]/.test(s);
function checkName(value){
  check(field(value)&&value.isWellFormed()&&!/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value),
    '显示名限 64 字，请移除首尾空白和不可见字符');
  check(!containsSensitiveText(value)&&!/tk_[a-z0-9_-]{29}/i.test(value),'显示名不能包含邮箱或凭据');
}
const members=`SELECT id,role,department,agents,roles,revision
  FROM members LEFT JOIN employee_scopes USING(id) WHERE revokedAt IS NULL AND token IS NOT NULL`;
const decodeUser = x => ({id:x.id,role:x.role,department:x.department,agents:JSON.parse(x.agents),
  ...(x.role==='employee'?{roles:JSON.parse(x.roles??'[]'),revision:x.revision??1}:{})});
export const master = Object.freeze({id:'admin',role:'admin',department:'',agents:[]});
const isStaff = u => ['operator','admin'].includes(u.role);
const visible = (u,f) => isStaff(u) || (u.role==='employee' && f.department===u.department);

export class Access {
  constructor(pool) {
    this.p=pool;
    pool.db.exec(`CREATE TABLE IF NOT EXISTS members (
      id TEXT PRIMARY KEY COLLATE NOCASE, role TEXT NOT NULL, department TEXT NOT NULL, agents TEXT NOT NULL,
      token BLOB UNIQUE, createdAt INTEGER, revokedAt INTEGER
    );
    CREATE TABLE IF NOT EXISTS member_issuance (
      id TEXT PRIMARY KEY COLLATE NOCASE, issuedAt INTEGER NOT NULL, version INTEGER NOT NULL CHECK(version>1)
    );
    CREATE TABLE IF NOT EXISTS member_profiles (
      id TEXT PRIMARY KEY COLLATE NOCASE, displayName TEXT NOT NULL, revision INTEGER NOT NULL CHECK(revision>0)
    );
    CREATE TABLE IF NOT EXISTS employee_scopes (
      id TEXT PRIMARY KEY COLLATE NOCASE, roles TEXT NOT NULL, revision INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS documents (
      id TEXT PRIMARY KEY, name TEXT NOT NULL,owner TEXT NOT NULL,department TEXT NOT NULL,kind TEXT NOT NULL,
      size INTEGER NOT NULL,type TEXT NOT NULL,createdAt INTEGER NOT NULL,content BLOB NOT NULL,plain TEXT
    );
    CREATE INDEX IF NOT EXISTS documents_time ON documents(createdAt DESC);
    CREATE INDEX IF NOT EXISTS documents_kind_time ON documents(kind,createdAt);
    CREATE INDEX IF NOT EXISTS documents_department_time ON documents(department,kind,createdAt);
    CREATE INDEX IF NOT EXISTS documents_owner ON documents(owner,size);
    CREATE TABLE IF NOT EXISTS audits (
      seq INTEGER PRIMARY KEY,at INTEGER,actor TEXT,action TEXT,target TEXT
    );`);
    this.byId=pool.sql(members+' AND id=?');
    this.byToken=pool.sql(members+' AND token=?');
    this.activeMember=pool.sql('SELECT 1 FROM members WHERE id=? AND token IS NOT NULL AND revokedAt IS NULL');
    pool.access=this;
  }
  // Rebuild an authorization context at dispatch time, without retaining credentials.
  identity(id) {
    if(id===master.id)return master;
    if(!validId(id))return null;
    const row=this.byId.get(id);
    return row && row.id===id?decodeUser(row):null;
  }
  active(id) {
    return id===master.id || !!this.activeMember.get(id);
  }
  audit(u,action,target='') {
    this.p.sql('INSERT INTO audits(at,actor,action,target) VALUES(?,?,?,?)').run(this.p.clock(),u.id,action,target);
    this.p.event('操作记录',u.id+' · '+action+(target?' · '+target:''));
  }
  authenticate(header) {
    if(!/^Bearer [a-zA-Z0-9_-]{43}$/.test(header||'')) return null;
    const row=this.byToken.get(digest(header.slice(7)));
    return row?decodeUser(row):null;
  }
  users(profiles=false) {
    // Names are presentation metadata for the administrator roster only.
    // The identity used in permissions, department matching and audit stays unchanged.
    if(!profiles)return this.p.sql(members+' ORDER BY id').all().map(decodeUser);
    return this.p.sql(`SELECT u.*,m.displayName,m.revision profileRevision FROM (${members}) u
      LEFT JOIN member_profiles m USING(id) ORDER BY id`).all().map(row=>({
        ...decodeUser(row),displayName:row.displayName??'',profileRevision:row.profileRevision??0
      }));
  }
  #newAccount({id,role,department='',agents=[],roles=[],displayName=''},user) {
    check(!this.p.demo,'演示环境不发放用户凭据',403);
    check(validId(id)&&id.toLowerCase()!=='admin' && ['admin','employee','operator','viewer'].includes(role),'检查用户 ID 和角色');
    check(role!=='admin'||user.id===master.id,'仅主管理员可创建其他管理员',403);
    checkDepartment(this.p,department);
    checkName(displayName);
    check(role!=='employee'||department,'员工必须指定所属部门');
    if(role==='employee'){
      checkTargets(agents,roles);
      checkPositions(this.p,department,roles);
    }
    else check(Array.isArray(agents) && agents.length<=256 && agents.every(validId) &&
      Array.isArray(roles) && !roles.length,'请检查账号类型，只有员工需要分配岗位');
    check(!this.p.sql('SELECT 1 FROM members WHERE id=?').get(id),'此 ID 已使用，请使用新 ID 避免权限混淆',409);
    return {id,role,department,agents:[...new Set(agents)],roles:[...new Set(roles)],...(displayName?{displayName}:{})};
  }
  #issue({id,role,department,agents,roles,displayName}) {
    const token=randomBytes(32).toString('base64url');
    this.p.sql('INSERT INTO members VALUES(?,?,?,?,?,?,NULL)').run(id,role,department,JSON.stringify(agents),digest(token),this.p.clock());
    if(roles.length)this.p.sql('INSERT INTO employee_scopes VALUES(?,?,1)').run(id,JSON.stringify(roles));
    if(displayName)this.p.sql('INSERT INTO member_profiles VALUES(?,?,1)').run(id,displayName);
    return {token};
  }
  issue(body,user) {
    return this.p.transaction(()=>this.#issue(this.#newAccount(body,user)));
  }
  #managed(id,user,legacy=false) {
    check(!this.p.demo && user?.role==='admin' && this.identity(user.id)?.role==='admin',
      '仅正式环境的管理员可管理个人账号',403);
    check(validId(id),'账号 ID 无效');
    check(id.toLowerCase()!==master.id,'主管理员不使用个人令牌管理',403);
    const row=this.p.sql(`SELECT id,role,department,coalesce(i.issuedAt,m.createdAt) issuedAt,
      coalesce(i.version,1) version FROM members m LEFT JOIN member_issuance i USING(id)
      WHERE id=? AND token IS NOT NULL AND revokedAt IS NULL`).get(id);
    check(row && (legacy || row.id===id),'未找到在用账号',404);
    check(user.id!==row.id && (row.role!=='admin'||user.id===master.id),'不能管理当前账号或同级管理员',403);
    return row;
  }
  #review(account,user){
    const {impact,fingerprint}=offboardingPreview(this.p,account.id);
    // A different administrator, target, grant revision or set of affected
    // records requires a fresh review, even if all displayed counts match.
    const member=this.identity(account.id);
    const confirmation=digest(JSON.stringify([user.id,account,member.revision,impact,fingerprint])).toString('hex');
    return {...account,impact,confirmation};
  }
  lifecycle(id,user) {
    return this.p.transaction(()=>this.#review(this.#managed(id,user),user));
  }
  #profile(id) {
    return this.p.sql('SELECT displayName,revision FROM member_profiles WHERE id=?').get(id)??{displayName:'',revision:0};
  }
  profile(id,user,body) {
    return this.p.transaction(()=>{
      this.#managed(id,user);
      check(body && Object.keys(body).length===2 && Object.hasOwn(body,'displayName') && Object.hasOwn(body,'revision') &&
        Number.isSafeInteger(body.revision) && body.revision>=0,'请提交显示名及当前版本');
      const {displayName,revision}=body;
      checkName(displayName);
      const current=this.#profile(id);
      check(current.revision===revision,'显示名已变化，请刷新后重新核对',409);
      check(current.displayName!==displayName,'显示名没有变化');
      // Keep the revision on clear so a stale form can never replay revision 0.
      this.p.sql(`INSERT INTO member_profiles VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET
        displayName=excluded.displayName,revision=excluded.revision`).run(id,displayName,revision+1);
      return {id,displayName,revision:revision+1};
    });
  }
  #confirm(row,body,revoke=false) {
    const keys=revoke?['confirmId','version','confirmation']:['confirmId','version'];
    check(body && !Array.isArray(body) && Object.keys(body).length===keys.length &&
      keys.every(k=>Object.hasOwn(body,k)) && Number.isSafeInteger(body.version) && body.version>0 &&
      body.confirmId===row.id && (!revoke || typeof body.confirmation==='string'),
      '请核对完整的用户 ID、版本和确认信息');
    check(row.version===body.version,'令牌版本已变化，请重新核对账号',409);
  }
  rotate(id,user,body) {
    const p=this.p;
    return p.transaction(()=>{
      const current=this.#managed(id,user);
      this.#confirm(current,body);
      const issuedAt=p.clock(),version=current.version+1;
      const token=randomBytes(32).toString('base64url');
      const saved=p.sql('UPDATE members SET token=? WHERE id=? AND revokedAt IS NULL AND token IS NOT NULL')
        .run(digest(token),current.id);
      check(saved.changes===1,'账号状态已变化，请刷新后核对',409);
      p.sql(`INSERT INTO member_issuance(id,issuedAt,version) VALUES(?,?,?)
        ON CONFLICT(id) DO UPDATE SET issuedAt=excluded.issuedAt,version=excluded.version`)
        .run(current.id,issuedAt,version);
      return {token,version,issuedAt};
    });
  }
  #retire(id) {
    const saved=this.p.sql('UPDATE members SET token=NULL,revokedAt=? WHERE id=? AND token IS NOT NULL AND revokedAt IS NULL')
      .run(this.p.clock(),id);
    check(saved.changes===1,'账号状态已变化，请刷新后核对',409);
    offboard(this.p,id);
  }
  revoke(id,user,body={}) {
    const p=this.p;
    return p.transaction(()=>{
      // Earlier integrations send an empty object and rely on case-insensitive IDs.
      // Never treat malformed or partial confirmation data as a legacy request.
      const legacy=body && typeof body==='object' && !Array.isArray(body) && !Object.keys(body).length;
      const row=this.#managed(id,user,legacy);
      if(!legacy){
        this.#confirm(row,body,true);
        check(body.confirmation===this.#review(row,user).confirmation,
          '账号、权限或相关工作已变化，请重新核对影响',409);
      }
      this.#retire(row.id);
      return {ok:true};
    });
  }
  // A department or role change is an identity boundary. Preserve old ownership
  // and audit references, and never withdraw an account without its replacement.
  transfer(id,user,body,preview=false) {
    return this.p.transaction(()=>{
      const row=this.#managed(id,user);
      const fields=['id','role','department','agents','roles'];
      if(body&&Object.hasOwn(body,'displayName'))fields.push('displayName');
      if(!preview)fields.push('version','confirmation','confirmId');
      check(body && !Array.isArray(body) && Object.keys(body).length===fields.length &&
        fields.every(k=>Object.hasOwn(body,k)),'请提交完整的新账号、角色、部门和派单范围');
      const next=this.#newAccount(body,user);
      check(next.role==='employee'||!next.agents.length,'只有员工可以分配智能体');
      check(next.department!==row.department||next.role!==row.role,'部门和角色均未变化，请直接修改派单范围或换发令牌');
      const before=this.#review(row,user);
      const confirmation=digest(JSON.stringify(['transfer',before.confirmation,this.#profile(id).revision,next])).toString('hex');
      if(preview)return {...before,next,confirmation};
      this.#confirm(row,{confirmId:body.confirmId,version:body.version,confirmation:body.confirmation},true);
      check(confirmation===body.confirmation,'账号、转岗设置或相关工作已变化，请重新预览后确认',409);
      this.#retire(row.id);
      return {id:next.id,...this.#issue(next),impact:before.impact};
    });
  }
  fileList(u,recent=false) {
    if(u.role==='viewer') return [];
    if(recent){
      const dept=u.role==='employee';
      return this.p.sql('SELECT '+metadata+" FROM documents WHERE kind='knowledge'"+
        (dept?' AND department=?':'')+' ORDER BY createdAt DESC,rowid DESC LIMIT 12')
        .all(...(dept?[u.department]:[]));
    }
    return this.p.sql('SELECT '+metadata+' FROM documents WHERE ? OR department=? ORDER BY createdAt DESC LIMIT 500')
      .all(+isStaff(u),u.department);
  }
  read(u,id,full=false) {
    check(validId(id),'文件 ID 无效');
    const r=this.p.sql('SELECT '+metadata+(full?',content':'')+' FROM documents WHERE id=?').get(id);
    check(r && visible(u,r),'资料不存在或无权访问',404);
    if(!full) return r;
    const {content,...rest}=r;
    return {...rest,data:Buffer.from(content).toString('base64')};
  }
  upload(u,{name,kind,department='',data,type=''}) {
    if(u.role==='employee') department=u.department;
    checkDepartment(this.p,department);
    check(field(name,160) && name && !/[\\/]/.test(name) && !['.','..'].includes(name) &&
      ['file','knowledge'].includes(kind),'文件名或类型无效');
    check(typeof data==='string' && data.length>0 && data.length<=6990508,'文件不可为空，且不得超过 5 MiB');
    const content=Buffer.from(data,'base64');
    check(content.length<=5242880 && content.toString('base64')===data,'文件编码无效或超过限制');
    let plain=null;
    if(kind==='knowledge'){
      check(/\.(txt|md|csv|json)$/i.test(name) && content.length<=512*1024,'知识资料限 512 KiB 以内的 UTF-8 txt、md、csv 或 json 文件');
      try { plain=new TextDecoder('utf-8',{fatal:true}).decode(content); } catch { check(false,'需要 UTF-8 文本'); }
      check(plain.trim() && !plain.includes('\0'),'资料内容为空或包含非法字符');
    }
    const used=this.p.sql('SELECT coalesce(sum(size),0) used FROM documents WHERE owner=?').get(u.id).used;
    check(used+content.length<=documentLimit,'当前用户资料已满 512 MiB，请先清理旧文件',413);
    const id=randomUUID();
    this.p.sql('INSERT INTO documents VALUES(?,?,?,?,?,?,?,?,?,?)').run(id,name,u.id,department,kind,content.length,
      field(type,80)&&/^[\w+.-]+\/[\w+.-]+$/.test(type)?type:'application/octet-stream',this.p.clock(),content,plain);
    return {id};
  }
  remove(u,id) {
    const r=this.read(u,id);
    check(u.role==='admin'||u.id===r.owner,'只有上传者或管理员能删除',403);
    this.p.transaction(()=>{
      this.p.sql('DELETE FROM documents WHERE id=?').run(id);
      this.p.handoffs?.withdraw(id,false);
    });
    return {ok:true};
  }
  search(u,q) {
    check(field(q,100) && q,'请输入查询词');
    const hits=this.p.sql(`SELECT id,name,substr(plain,max(1,instr(lower(plain),lower(?))-70),240) snippet
      FROM documents WHERE kind='knowledge' AND (? OR department=?)
      AND (instr(lower(plain),lower(?)) OR instr(lower(name),lower(?))) ORDER BY createdAt DESC LIMIT 40`)
      .all(q,+isStaff(u),u.department,q,q);
    return {hits};
  }
  allowed(u,{agent,byRole=false,pin,tag}) {
    if(!u)return false;
    if(isStaff(u))return true;
    return u.role==='employee' && !!u.department && !pin && !tag &&
      !!(byRole?u.roles:u.agents)?.includes(agent);
  }
  job(u,input,key) {
    const {agent,byRole=false,knowledge=[],prompt}=input;
    const employee=u.role==='employee';
    check(typeof byRole==='boolean','派单方式无效');
    check(this.allowed(u,input),'岗位或指派范围超出授权',403);
    check(validReferences(knowledge) && typeof prompt==='string' && prompt.trim(),'请填写任务，最多引用 3 份知识资料');
    let text=prompt;
    for(const item of knowledge)text+=reference(this,u,item).text;
    const scope={owner:'user:'+u.id,department:employee?u.department:null,employeeRole:employee&&byRole};
    return this.p.create(employee?{agent,byRole,prompt:text}:{...input,prompt:text},key,false,scope);
  }
  owns(owner,id) {
    return !!this.p.sql('SELECT 1 FROM grants WHERE owner=? AND job=?').get(owner,id);
  }
  receipt(u,key){
    check(isStaff(u)||u.role==='employee','当前角色无权执行此操作',403);
    check(validId(key),'需要有效的 Idempotency-Key');
    const owner='user:'+u.id;
    const row=this.p.sql(`SELECT id,status,createdAt FROM jobs JOIN grants ON grants.job=jobs.id
      WHERE requestKey=? AND owner=?`).get('scope:'+owner+':'+key,owner);
    check(row,'暂未查到本人的任务回执',404);
    return row;
  }
  history(u,opts) {
    const staff=isStaff(u);
    check(staff||u.role==='employee','当前角色无权执行此操作',403);
    check(!(opts.appRequestId||opts.appId)||u.role==='admin','仅管理员可按应用或原请求号查找',403);
    const result=this.p.history({...opts,owner:staff?'':'user:'+u.id});
    if(!staff) result.jobs=result.jobs.map(({id,agent,byRole,prompt,priority,status,attempts,maxAttempts,timeoutSec,createdAt,updatedAt,outputWarning})=>
      ({id,agent,byRole,prompt,priority,status,attempts,maxAttempts,timeoutSec,createdAt,updatedAt,node:'',pin:'',tag:'',
        ...(outputWarning?{outputWarning}:{})}));
    return result;
  }
  scopeJobs(u,state) {
    if (u.role==='viewer') {
      state.jobs=state.jobs.map(({retryBlocked,outputWarning,...j})=>({...j,prompt:'已隐藏'}));
      state.events=[];
    }
    if(u.role==='employee'){
      const owner='user:'+u.id;
      Object.assign(state,this.history(u,{limit:200}));
      state.counts=Object.fromEntries(this.p.sql('SELECT status,count(*) n FROM jobs JOIN grants ON grants.job=jobs.id WHERE owner=? GROUP BY status').all(owner).map(r=>[r.status,r.n]));
      state.employeeTargets=employeeTargets(u,state.nodes,this.p.enabled);
      state.nodes=[]; state.events=[];
    }
  }
}
