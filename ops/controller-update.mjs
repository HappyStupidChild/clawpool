// Run on the Docker host. The web service never receives a Docker socket.
// Build contexts are Git archives of an explicit runtime file list.
import {execFileSync} from 'node:child_process';
import {mkdirSync,rmdirSync,existsSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {pathToFileURL} from 'node:url';

const root=resolve(import.meta.dirname,'..');
const compose=['compose','-f','ops/compose.yaml'];
const replica=process.env.CLAWPOOL_REPLICA_PATH;
if(replica)compose.push('-f','ops/replica.yaml');
const latest='clawpool-pool:latest';
const revision='{{index .Config.Labels "org.opencontainers.image.revision"}}';
const imageId=/^sha256:[a-f0-9]{64}$/;
const commit=/^[a-f0-9]{40}$/;
const check=(ok,reason)=>{if(!ok)throw Error(reason);};
const files=['Dockerfile','.dockerignore','LICENSE','NOTICE','THIRD_PARTY_NOTICES.md','package.json',
  'server.mjs','ops/recovery.mjs','web','lib','integrations/openapi.json','upstream/sources.lock.json'];
function execute(bin,args,{input,raw=false,timeout=30000}={}){
  try{
    const result=execFileSync(bin,args,{cwd:root,input,timeout,maxBuffer:64*1024*1024,stdio:['pipe','pipe','pipe']});
    return raw?result:result.toString().trim();
  }catch{throw Error(bin+' '+args[0]+' 执行未通过，请核对本地仓库、镜像和 Docker 状态');}
}
const observe=`
import {DatabaseSync} from 'node:sqlite';
const db=new DatabaseSync(process.env.DB_PATH,{readOnly:true});
db.exec('PRAGMA busy_timeout=5000');
const any=sql=>!!db.prepare(sql).get();
const busy=(any("SELECT 1 FROM sqlite_master WHERE name='rehearsals'")&&any("SELECT 1 FROM rehearsals WHERE stage='running'"))||
 any("SELECT 1 FROM jobs WHERE status IN ('running','queued')")||
 any("SELECT 1 FROM operations WHERE status IN ('queued','running')")||
 any("SELECT 1 FROM workflows WHERE status='running'")||
 (any("SELECT 1 FROM sqlite_master WHERE name='studio_runs'")&&
  any("SELECT 1 FROM studio_runs r,json_each(r.states) s WHERE json_extract(s.value,'$.status')='sending' AND r.status IN ('active','failed')"))||
 (any("SELECT 1 FROM sqlite_master WHERE name='update_plans'")&&any("SELECT 1 FROM update_plans WHERE state IN ('applying','observing')"));
console.log(JSON.stringify({busy,replica:process.env.SNAPSHOT_REPLICA_DIR||'',marker:process.env.SNAPSHOT_REPLICA_ID||'',backup:!!process.env.SNAPSHOT_DIR&&/^[a-f0-9]{64}$/i.test(process.env.SNAPSHOT_KEY||'')}));db.close();
`;
const backup=`
import {DatabaseSync} from 'node:sqlite';
import {join,basename} from 'node:path';
import {lstatSync} from 'node:fs';
import {snapshot,recover} from '/app/lib/snapshot.mjs';
const directory=lstatSync(process.env.SNAPSHOT_DIR);
if(!directory.isDirectory()||directory.uid!==process.getuid()||(directory.mode&0o077))process.exit(2);
const env={...process.env,SNAPSHOT_DIR:join(process.env.SNAPSHOT_DIR,'pre-upgrade'),SNAPSHOT_KEEP:'7'};
const db=new DatabaseSync(env.DB_PATH,{readOnly:true});
try{
  const file=await snapshot(db,env);
  await recover(file,undefined,env);
  console.log(basename(file));
}finally{db.close();}
`;
const inspectCandidate=`
import {releaseVersion} from '/app/lib/protocol.mjs';
import '/app/lib/http.mjs';
import {readFileSync} from 'node:fs';
const pkg=JSON.parse(readFileSync('/app/package.json','utf8'));
if(pkg.name!=='clawpool'||pkg.version!==releaseVersion)process.exit(1);
console.log(releaseVersion);`;

export function hostTools(run=execute){
  const git=(...args)=>run('git',args),docker=(...args)=>run('docker',args);
  const image=tag=>{
    const [id,rev]=docker('image','inspect','-f','{{.Id}} '+revision,tag).split(' ');
    check(imageId.test(id)&&commit.test(rev),'镜像缺少有效的源码修订标记');
    return {id,rev};
  };
  const current=()=>{
    const cid=docker(...compose,'ps','-q','pool');
    check(/^[a-f0-9]{12,64}$/.test(cid),'未找到唯一的本机 pool 容器');
    const [id,health,service,project]=docker('inspect','-f',
      '{{.Image}} {{.State.Health.Status}} {{index .Config.Labels "com.docker.compose.service"}} {{index .Config.Labels "com.docker.compose.project"}}',cid).split(' ');
    check(imageId.test(id)&&health==='healthy'&&service==='pool'&&project==='clawpool','调度端未健康或并非标准 Compose 部署');
    const live=image(id);
    check(image(latest).id===id,'当前镜像与 latest 标签不一致，请先核对容器和标签');
    const status=JSON.parse(docker('exec',cid,'node','--input-type=module','-e',observe));
    if(status.replica||status.marker||replica){
      check(replica&&status.replica==='/run/clawpool-replica'&&status.marker&&status.marker===process.env.CLAWPOOL_REPLICA_ID,
        '请加载原部署的副本路径与标识，避免升级移除挂载');
      const source=docker('inspect','-f','{{range .Mounts}}{{if eq .Destination "/run/clawpool-replica"}}{{.Source}}{{end}}{{end}}',cid);
      check(source===replica,'当前挂载与升级配置不一致，请使用原部署配置');
    }
    return {...live,cid,busy:status.busy,backup:status.backup};
  };
  return {
    current,
    head:()=>git('rev-parse','HEAD'),
    ancestor:(base,next)=>git('merge-base','--is-ancestor',base,next),
    build(rev,tag){
      const archive=run('git',['archive',rev,...files],{raw:true});
      run('docker',['build','--build-arg','CLAWPOOL_SOURCE_REVISION='+rev,'-t',tag,'-'],{input:archive,timeout:1800000});
    },
    candidate(tag){
      const artifact=image(tag);
      const version=docker('run','--rm','--pull','never','--network','none','--read-only','--no-healthcheck',
        '--cap-drop','ALL','--security-opt','no-new-privileges','--user','node','--entrypoint','node',artifact.id,
        '--input-type=module','-e',inspectCandidate);
      check(version===JSON.parse(git('show',artifact.rev+':package.json')).version,'版本与 Git 提交不符');
      return {...artifact,version};
    },
    backup(cid){
      return run('docker',['exec',cid,'node','--input-type=module','-e',backup],{timeout:300000});
    },
    tag:(id,target)=>docker('tag',id,target),
    launch:()=>run('docker',[...compose,'up','-d','--no-build','--no-deps','--pull','never',
      '--wait','--wait-timeout','120','pool'],{timeout:180000}),
    locked:()=>existsSync(join(root,'.local/controller-update.lock')),
    lock(){
      mkdirSync(join(root,'.local'),{recursive:true,mode:0o700});
      const dir=join(root,'.local/controller-update.lock');
      try{mkdirSync(dir,{mode:0o700});}catch{throw Error('已有升级锁，请先核对是否存在未结束的升级');}
      return ()=>rmdirSync(dir);
    }
  };
}
export function updateController(args,host=hostTools()){
  const [action='check',expect,...extra]=args;
  const change=['apply','apply-local','rollback'].includes(action);
  check(!extra.length&&(change?commit.test(expect):action==='check'&&!expect),
    '用法 check | apply <当前提交> | apply-local <当前提交> | rollback <当前提交>');
  const unlock=change?host.lock():()=>{};
  try{
    const old=host.current(),head=host.head();
    check(commit.test(head)&&commit.test(old.rev),'缺少 Git 版本标记');
    if(!change)return {current:old.rev,target:head,busy:old.busy,backupConfigured:old.backup,locked:host.locked()};
    check(old.rev===expect,'当前运行提交已变化，未切换镜像');
    check(old.backup&&!old.busy,'请先配置加密备份、暂停提交并排空任务及升级计划');
    const back=action==='rollback',tag=back?'clawpool-pool:before-'+old.rev.slice(0,7):'clawpool-pool:source-'+head.slice(0,7);
    if(!back){
      check(old.rev!==head,'当前已是本次提交');
      host.ancestor(old.rev,head);
      if(action==='apply')host.build(head,tag);
    }
    const candidate=host.candidate(tag);
    check(commit.test(candidate.rev)&&candidate.rev!==old.rev&&(back||candidate.rev===head),'目标镜像修订不一致');
    if(back)host.ancestor(candidate.rev,old.rev);
    const saved=host.backup(old.cid);
    check(/^clawpool-[a-f0-9]+-\d+-[a-f0-9]+\.cps$/.test(saved),'升级前快照验证未通过');
    const before=host.current();
    check(before.cid===old.cid&&before.id===old.id&&!before.busy&&before.backup&&host.head()===head,'准备期间有新任务或容器变化，未替换服务');
    if(!back)host.tag(old.id,'clawpool-pool:before-'+candidate.rev.slice(0,7));
    const switchTo=artifact=>{
      host.tag(artifact.id,latest);
      host.launch();
      const fresh=host.current();
      check(fresh.id===artifact.id&&fresh.rev===artifact.rev,'启动后运行镜像不符');
    };
    try{switchTo(candidate);}
    catch{
      try{switchTo(old);}
      catch{throw Error('新旧镜像均未通过健康检查，保留原数据卷。请核对容器日志与升级前快照 '+saved);}
      throw Error('目标镜像未通过检查，已恢复原镜像。数据库未回滚，请复核运行记录。');
    }
    return {current:candidate.rev,version:candidate.version,previous:old.rev,verifiedSnapshot:saved};
  }finally{unlock();}
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  try{console.log(JSON.stringify(updateController(process.argv.slice(2)),null,2));}
  catch(e){console.error(e.message);process.exitCode=1;}
}
