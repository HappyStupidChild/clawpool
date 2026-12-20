import {randomUUID} from 'node:crypto';
import {check,validId} from './pool.mjs';

const metadata='id,name,createdAt';
const limit=50;

// These checks catch common accidental pastes. They cannot certify arbitrary prose as secret-free.
const sensitive=[
  /(?:账号|帐号|用户名|密码|口令|令牌|密钥|接入码|验证码|(?:^|[^a-z])(?:account|username|password|passwd|api[_ -]?key|token|secret|authorization|cookie))["']?\s*[:=]\s*\S/i,
  /\bbearer\s+[a-z0-9._~+/-]{8,}/i,
  /(?:^|[^a-z0-9])(?:cp_|sk-|gh[pousr]_|github_pat_|xox[baprs]-)[a-z0-9_-]{16,}/i,
  /-----BEGIN (?:[A-Z0-9 ]{1,24} )?PRIVATE KEY-----/i,
  /(?:^|[^a-z0-9_-])(?:[a-z0-9_-]{43}|[a-f0-9]{64})(?![a-z0-9_-])/i,
  /[a-z0-9._%+-]{1,64}@[a-z0-9.-]{1,253}\.[a-z]{2,63}/i,
  /:\/\/[^/\s@]{1,256}@/
];

export function containsSensitiveText(text){
  const normalized=text.normalize('NFKC').replace(/\p{Cf}/gu,'');
  return sensitive.some(rule=>rule.test(normalized));
}

export function validateTemplate(body){
  check(body && typeof body==='object' && !Array.isArray(body) &&
    Object.keys(body).length===2 && Object.hasOwn(body,'name') && Object.hasOwn(body,'prompt'),
    '模板仅允许名称和指令，请重新选择岗位、节点和资料');
  const {name,prompt}=body;
  check(typeof name==='string' && name.length<=40 && name.isWellFormed() && name.trim() &&
    !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(name),'模板名称应为 1 到 40 个字符的单行文字');
  check(typeof prompt==='string' && prompt.length<=16000 && prompt.isWellFormed() &&
    prompt.replace(/\p{Cf}/gu,'').trim() && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/.test(prompt),
    '请填写 1 到 16000 个字符的模板指令');
  for(const text of [name,prompt]) {
    check(!containsSensitiveText(text),'请移除模板中的账号、邮箱或凭据信息');
  }
  const nameKey=name.normalize('NFKC').trim().replace(/\s+/gu,' ').toLowerCase();
  return {name:name.trim(),nameKey,prompt:prompt.trim()};
}

// A template is private draft text. Reading it grants no dispatch rights and creates no job.
export class Templates {
  constructor(pool,access) {
    this.pool=pool;
    this.access=access;
    pool.db.exec(`CREATE TABLE IF NOT EXISTS job_templates (
      id TEXT PRIMARY KEY, owner TEXT NOT NULL, name TEXT NOT NULL, nameKey TEXT NOT NULL,
      prompt TEXT NOT NULL, createdAt INTEGER NOT NULL, UNIQUE(owner,nameKey)
    )`);
  }
  owner(user) {
    check(validId(user?.id) && ['admin','operator','employee'].includes(user.role) &&
      this.access.active(user.id),'当前用户无权使用派单模板',403);
    return user.id;
  }
  list(user) {
    const owner=this.owner(user);
    return this.pool.sql('SELECT '+metadata+' FROM job_templates WHERE owner=? ORDER BY createdAt DESC,rowid DESC')
      .all(owner).map(row=>({...row}));
  }
  get(user,id) {
    const owner=this.owner(user);
    const row=validId(id) && this.pool.sql('SELECT '+metadata+',prompt FROM job_templates WHERE owner=? AND id=?').get(owner,id);
    check(row,'模板不存在',404);
    return {...row};
  }
  create(user,body) {
    const owner=this.owner(user);
    const {name,nameKey,prompt}=validateTemplate(body);
    const p=this.pool;
    return p.transaction(()=>{
      check(p.sql('SELECT count(*) n FROM job_templates WHERE owner=?').get(owner).n<limit,
        '每人最多保存 50 个模板，请先删除不再使用的模板',409);
      const id=randomUUID(),createdAt=p.clock();
      const result=p.sql(`INSERT INTO job_templates(id,owner,name,nameKey,prompt,createdAt)
        VALUES(?,?,?,?,?,?) ON CONFLICT(owner,nameKey) DO NOTHING`).run(id,owner,name,nameKey,prompt,createdAt);
      check(result.changes,'已有同名模板，请更换名称',409);
      return {id,name,createdAt};
    });
  }
  remove(user,id) {
    const owner=this.owner(user);
    check(validId(id) && this.pool.sql('DELETE FROM job_templates WHERE owner=? AND id=?').run(owner,id).changes,
      '模板不存在',404);
    return {ok:true};
  }
}
