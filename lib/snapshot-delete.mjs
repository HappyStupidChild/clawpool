// Called synchronously with a fresh private inventory, after authorization.
// The API accepts an opaque revision and an ID, never a filesystem path.
import {createHash} from 'node:crypto';
import {closeSync,constants,fstatSync,linkSync,lstatSync,mkdirSync,mkdtempSync,openSync,
  readdirSync,renameSync,rmdirSync,unlinkSync} from 'node:fs';
import {join} from 'node:path';
import {check} from './pool.mjs';

// Local verification, deletion and rotation claim the same private workspace atomically.
// A busy or interrupted verification is a reason to retain the copy, not erase it.
export function claimSnapshot(dir,name){
  const path=join(dir,'.verify-'+name);
  try{mkdirSync(path,{mode:0o700});return path;}
  catch(e){if(e.code==='EEXIST')return null;throw e;}
}

export function snapshotRevision({id,createdAt,manual,signature}){
  return createHash('sha256').update(JSON.stringify([id,createdAt,manual,signature])).digest('hex').slice(0,32);
}

const changed='快照或目录已变化，请刷新列表后重新确认';
const conflict=ok=>check(ok,changed,409);
const owned=st=>st.uid===BigInt(process.getuid())&&!(st.mode&0o077n);
const privateFile=st=>st.isFile()&&owned(st)&&st.nlink===1n;
const inspect=file=>lstatSync(file,{bigint:true});
const identity=st=>[st.dev,st.ino].join('/');
const contents=st=>[st.dev,st.ino,st.size,st.mtimeNs].join('/');
const signature=st=>contents(st)+'/'+st.ctimeNs;
function directory(dir,files){
  const st=inspect(dir);
  conflict(st.isDirectory()&&owned(st)&&identity(st)===files.dirIdentity);
  return st.ctimeNs;
}

// Run after moving the selected entry out of the catalog. A second request
// or an external rotation must not turn a regular deletion into a last-copy
// deletion. Ignore unrelated keys, untrusted files and the staging directory.
function checkRemaining({dir,pattern},files,id,lastCopy){
  const before=directory(dir,files);
  let other=false;
  for(const name of readdirSync(dir)){
    const match=name.match(pattern);
    if(!match)continue;
    conflict(match[3]!==id);
    if(!other&&privateFile(inspect(join(dir,name))))other=true;
  }
  conflict(directory(dir,files)===before&&other===!lastCopy);
}

function remove(config,files,item,lastCopy){
  const {dir,pattern}=config,{id,file}=item;
  const name=config.prefix+(item.manual?'manual-':'')+String(item.createdAt).padStart(13,'0')+'-'+id+'.cps';
  conflict(pattern.test(name)&&file===join(dir,name));
  directory(dir,files);
  const fd=openSync(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  let stage,workspace;
  try{
    workspace=claimSnapshot(dir,name);
    check(workspace,'快照正在校验或轮换，请稍后刷新并重试',409);
    const original=fstatSync(fd,{bigint:true});
    conflict(privateFile(original)&&signature(original)===item.signature);
    stage=mkdtempSync(join(dir,'.delete-'));
    const pending=join(stage,name);
    directory(dir,files);
    conflict(signature(inspect(file))===item.signature);
    // Rename, rather than unlinking the public name after a stat. If a
    // same-name replacement won the race, do not destroy that replacement.
    renameSync(file,pending);
    try{
      checkRemaining(config,files,id,lastCopy);
      // A rename can change ctime. Check the original open descriptor,
      // owner, link count and unchanged content metadata after the move.
      const moved=inspect(pending);
      conflict(privateFile(moved)&&contents(moved)===contents(original)&&
        signature(moved)===signature(fstatSync(fd,{bigint:true})));
      unlinkSync(pending);
    }catch(error){
      // No overwrite on rollback. If another file has claimed the name,
      // retain both files for local inspection instead of replacing either.
      try{linkSync(pending,file);unlinkSync(pending)}
      catch{check(false,'快照目录出现冲突，请在调度端核对保留的隔离文件',409)}
      throw error;
    }
  }finally{
    closeSync(fd);
    if(workspace)rmdirSync(workspace);
    if(stage)try{rmdirSync(stage)}catch{/* Never recursively clean a conflicted directory. */}
  }
}

export function deleteSnapshot(pool,user,manager,files,{id,revision,confirm,lastCopy}){
  check(typeof id==='string'&&/^[a-f0-9]{24}$/.test(id)&&confirm===true&&typeof lastCopy==='boolean',
    '请核对快照删除参数');
  const item=files.items.find(row=>row.id===id);
  check(item,'快照不存在或已经轮换，请刷新列表',404);
  conflict(snapshotRevision(item)===revision&&lastCopy===(files.count===1));
  const audit=suffix=>pool.sql('INSERT INTO audits(at,actor,action,target) VALUES (?,?,?,?)')
    .run(pool.clock(),user.id,'snapshots/delete'+suffix,id);
  audit('');
  try{
    pool.transaction(()=>{
      // The literal "manual" cooldown marker can never match a snapshot ID.
      pool.sql('DELETE FROM snapshot_checks WHERE id=?').run(id);
      audit('/succeeded');
      if(!item.manual&&!files.items.some(other=>!other.manual&&other.id!==id))
        pool.event('定时副本已清空','最后一份定时或命令行快照已删除，请核对备份策略');
      remove(manager.config,files,item,lastCopy);
    });
  }catch(error){
    audit('/failed');
    if(error.status===409)throw error;
    if(error.code==='ENOENT')check(false,'快照不存在或已经轮换，请刷新列表',404);
    check(false,'快照删除失败，请刷新列表并核对目录权限及存储状态',409);
  }
  return {id,deleted:true};
}
