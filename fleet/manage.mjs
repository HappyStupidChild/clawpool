import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';

const slug = /^[a-z][a-z0-9-]{0,47}$/;
const release = /^20\d{2}\.(?:[1-9]|1[0-2])\.(?:[1-9]|[12]\d|3[01])$/;
function check(ok, explanation) {
  if (!ok) throw new Error(explanation);
}
function localCLI(args) {
  try {
    return execFileSync('openclaw', args, { encoding:'utf8', stdio:['ignore','pipe','pipe'] });
  } catch (e) {
    throw new Error('本机 OpenClaw 执行失败，请检查安装与权限。状态 ' + (e.status ?? e.code));
  }
}
function readTemplate(root, name) {
  const templates = join(root,'templates');
  const base = join(templates,name);
  const skills = join(base,'skills');
  for (const dir of [templates,base,skills]) check(lstatSync(dir).isDirectory(), '模板目录不能是链接');
  const names = readdirSync(skills).sort();
  check(names.length<=64, '每份模板最多 64 项技能');
  const paths = ['AGENTS.md'];
  for (const skill of names) {
    check(slug.test(skill) && lstatSync(join(skills,skill)).isDirectory(), '技能目录不合法');
    paths.push('skills/'+skill+'/SKILL.md');
  }
  return paths.map(path=>{
    const source = join(base,path);
    const stat = lstatSync(source);
    check(stat.isFile() && stat.size>0 && stat.size<=65536, '仅允许 1 到 65536 字节的普通 Markdown 文件');
    return [path,readFileSync(source)];
  });
}
function update(version, apply, run) {
  check(release.test(version), '只接受明确的 OpenClaw 正式版本，例如 2026.12.14');
  const args = ['update','--tag',version,'--no-restart','--yes','--json'];
  if (!apply) return {dryRun:true, command:['openclaw',...args]};
  const current = () => {
    const v = run(['--version']).trim().match(/^(?:OpenClaw\s+)?v?(\d+\.\d+\.\d+)(?:\s|$)/)?.[1];
    check(v && release.test(v), '无法确认正式版本，停止更新');
    return v;
  };
  const before = current();
  if (before===version) return {unchanged:true,version};
  const rank = v => v.split('.').reduce((n,x)=>n*100+Number(x),0);
  check(rank(before)<rank(version), '不允许降级');
  run(args);
  check(current()===version, '版本未匹配，请人工检查，暂停后续批次');
  return {before,version};
}
export function manage(args, {root=import.meta.dirname, run=localCLI}={}) {
  const {positionals,values:{apply=false,approve}} = parseArgs({args,allowPositionals:true,
    options:{apply:{type:'boolean'},approve:{type:'string'}}});
  const [cmd,name,id] = positionals;
  if (apply && run===localCLI) check(process.getuid?.()!==0, '请切换到运行 OpenClaw 的普通用户后再应用');
  if (cmd==='update' && positionals.length===2 && approve===undefined) return update(name,apply,run);
  check(cmd==='agent' && positionals.length===3 && slug.test(name) && slug.test(id) && id!=='main',
    '用法 agent <模板名> <新 Agent ID> 或 update <精确版本>');
  const files = readTemplate(root,name);
  const hash = createHash('sha256');
  for (const [path,data] of files) hash.update(path+'\0'+data.length+'\0').update(data);
  const sha256 = hash.digest('hex');
  const parent = join(root,'.local');
  const workspace = join(parent,id);
  const plan = {id,workspace,sha256,files:files.map(([path])=>path)};
  if (!apply) return {dryRun:true,...plan};
  check(approve===sha256, '缺少 --approve 或模板内容发生了变化');
  const result = JSON.parse(run(['agents','list','--json']));
  const agents = Array.isArray(result) ? result : result?.agents;
  check(Array.isArray(agents) && agents.every(a=>typeof a?.id==='string' &&
    a.id.toLowerCase()!==id && a.workspace!==workspace), '已有相同 Agent、工作目录或无法识别现有 Agent 列表');
  if (!lstatSync(parent,{throwIfNoEntry:false})) mkdirSync(parent,{mode:0o700});
  check(lstatSync(parent).isDirectory(), '工作区父目录不能是链接');
  mkdirSync(workspace,{mode:0o700}); // Never merge with an existing workspace.
  for (const [path,data] of files) {
    if (path.startsWith('skills/')) mkdirSync(dirname(join(workspace,path)),{recursive:true,mode:0o700});
    writeFileSync(join(workspace,path),data,{flag:'wx',mode:0o600});
  }
  run(['agents','add',id,'--workspace',workspace,'--non-interactive','--json']);
  return {created:true,...plan};
}
if (import.meta.main) {
  try {
    console.log(JSON.stringify(manage(process.argv.slice(2)),null,2));
  } catch (error) {
    console.error(error instanceof SyntaxError ? '无法解析本机 Agent 列表' : error.message);
    process.exitCode=1;
  }
}
