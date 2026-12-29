import {createHash,randomUUID} from 'node:crypto';
import {check,validId} from './pool.mjs';
import {documentUsage,quotaText} from './resource-policy.mjs';
import {DriveChunks} from './drive-chunks.mjs';
import {transferPolicy} from './transfer-policy.mjs';

const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const privateId=u=>'mine-'+hash([u.id,u.role==='employee'?u.department:null]).slice(0,40);
const departmentId=d=>'dept-'+hash(d).slice(0,40);
const privilege=u=>u.role==='employee'?u.department:null;
const fail='文件不存在、已移动或没有权限';
const limit=5242880;
const validName=name=>typeof name==='string'&&name&&name===name.trim()&&name.length<=160&&
  name.isWellFormed()&&!/[\\\/:\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(name)&&!['.','..'].includes(name);
const key=name=>name.normalize('NFC').toLowerCase();
const fields='id,space,parent,name,owner,kind,head,revision,updated,trash';
const fileData=data=>{
  check(typeof data==='string'&&data.length>0&&data.length<=6990508,'请选择不超过 5 MiB 的非空文件');
  const b=Buffer.from(data,'base64');
  check(b.length&&b.length<=limit&&b.toString('base64')===data,'文件大小或编码无效');
  return b;
};

// Opaque IDs and immutable versions keep directory operations out of host paths.
// Grants are resolved again at attachment delivery, including employee transfers.
export class Drive{
  constructor(p){
    this.p=p;
    p.db.exec(`CREATE TABLE IF NOT EXISTS drive_projects(id TEXT PRIMARY KEY,name TEXT,revision INTEGER,grants TEXT);
      CREATE TABLE IF NOT EXISTS drive_items(id TEXT PRIMARY KEY,space TEXT,parent TEXT,name TEXT,folded TEXT,
        owner TEXT,kind TEXT,head TEXT,revision INTEGER,updated INTEGER,trash TEXT NOT NULL DEFAULT '');
      CREATE UNIQUE INDEX IF NOT EXISTS drive_siblings ON drive_items(space,parent,folded) WHERE trash='';
      CREATE INDEX IF NOT EXISTS drive_tree ON drive_items(parent);
      CREATE TABLE IF NOT EXISTS drive_versions(id TEXT PRIMARY KEY,item TEXT REFERENCES drive_items(id) ON DELETE CASCADE,
        name TEXT,owner TEXT,created INTEGER,size INTEGER,content BLOB);
      CREATE INDEX IF NOT EXISTS drive_history ON drive_versions(item);
      CREATE INDEX IF NOT EXISTS drive_space_used ON drive_versions(owner);
      CREATE TABLE IF NOT EXISTS drive_receipts(actor TEXT,request TEXT,fingerprint TEXT,result TEXT,at INTEGER,PRIMARY KEY(actor,request));`);
    this.chunks=new DriveChunks(this,limit);
    p.drive=this;
  }
  chunk(u,d,policy,guard){return this.chunks.handle(u,d,policy,guard);}
  sweep(){return this.chunks.sweep();}
  spaces(u){
    const p=this.p;
    const list=[{id:privateId(u),name:'个人文件',type:'private',role:'manage'}];
    const departments=u.role==='employee'?[{id:u.department,name:p.organization.department.get(u.department)?.name||u.department,
      archived:p.organization.department.get(u.department)?.archived}]:p.organization.list().departments;
    for(const d of departments){
      if(!d.id||d.archived)continue;
      list.push({id:departmentId(d.id),name:d.name||d.id,department:d.id,type:'department',role:u.role==='admin'?'manage':'edit'});
    }
    for(const r of p.sql('SELECT * FROM drive_projects ORDER BY name,id').iterate()){
      const grants=JSON.parse(r.grants),g=grants.find(x=>x.id===u.id&&x.department===privilege(u));
      if(u.role==='admin'||g)list.push({id:r.id,name:r.name,type:'project',role:u.role==='admin'?'manage':g.role,revision:r.revision,
        ...(u.role==='admin'?{grants}:{})});
    }
    return list;
  }
  space(u,id,write=false){
    const s=this.spaces(u).find(a=>a.id===id);
    check(s,fail,404);
    if(write)check(s.role!=='read','该空间为只读',403);
    return s;
  }
  item(u,id,trash=false){
    const r=validId(id)&&this.p.sql('SELECT '+fields+' FROM drive_items WHERE id=?').get(id);
    check(r&&(!r.trash||trash),fail,404);
    const s=this.space(u,r.space);
    return {...r,canEdit:s.role==='manage'||s.role==='edit'&&(s.type==='project'||u.id===r.owner)};
  }
  version(u,id,full=false,allowChunked=false){
    const r=validId(id)&&this.p.sql('SELECT id,item,name,owner,created,size,content IS NULL segmented'+
      (full?',content':'')+' FROM drive_versions WHERE id=?').get(id);
    check(r,fail,404);
    this.item(u,r.item);
    const {content,segmented,...info}=r;
    if(segmented){
      check(allowChunked&&!full,'超过 5 MiB 的文件请在文件管理中分块下载或传输，不能直接预览、解析或交给任务',413);
      return {...info,kind:'file',chunked:true,sha256:this.chunks.ref(id).sha256};
    }
    return {...info,kind:'file',...(full?{data:Buffer.from(content).toString('base64')}:{})};
  }
  readVersion(u,d,metadata){
    const v=this.version(u,d.version,!metadata,metadata);
    if(d.expected!==undefined){
      const item=this.item(u,v.item);
      check(item.head===v.id&&['id','revision','space','parent','name'].every(k=>item[k]===d.expected?.[k]),
        '源文件已变化，请刷新后重新选择',409);
    }
    return v;
  }
  checkDestination(u,d){
    const {type,name,revision}=this.space(u,d.space,true);
    const path=this.folder(u,d.space,d.parent);
    const e=d.expected;
    if(e!==undefined)check(e?.type===type&&e.name===name&&e.revision===revision&&
      Array.isArray(e.path)&&e.path.length===path.length&&path.every((f,i)=>e.path[i]?.id===f.id&&e.path[i].name===f.name),
      '共享范围或目录已变化，请核对后重新选择',409);
  }
  folder(u,space,parent=''){
    const path=[];
    while(parent!==''){
      const r=this.item(u,parent);
      check(r.space===space&&r.kind==='folder'&&path.length<32,'目标目录无效或超过 32 层');
      path.unshift({id:r.id,name:r.name});
      parent=r.parent;
    }
    return path;
  }
  listing(u,d){
    const p=this.p,spaces=this.spaces(u);
    const space=spaces.find(s=>s.id===(d.space??spaces[0].id)),{parent='',q='',trash=false,page=1}=d;
    check(space,fail,404);
    check(typeof trash==='boolean'&&typeof q==='string'&&q.length<=120&&Number.isSafeInteger(page)&&page>=1&&page<=100000,'请核对查询范围和页码');
    const path=this.folder(u,space.id,parent);
    if(d.parentRevision!==undefined)check(parent&&this.item(u,parent).revision===d.parentRevision,
      '源文件夹已变化，请刷新后重新选择',409);
    const condition=trash?'i.trash=i.id':q?"i.trash=''":"i.trash='' AND i.parent=?";
    const where=' FROM drive_items i WHERE i.space=? AND '+condition+' AND instr(i.folded,?)>0';
    const args=[space.id,...(trash||q?[]:[parent]),key(q.trim())];
    const total=p.sql('SELECT count(*) n'+where).get(...args).n;
    const rows=p.sql('SELECT '+fields+`,(SELECT size FROM drive_versions v WHERE v.id=i.head) size,
      (SELECT count(*) FROM drive_versions v WHERE v.item=i.id) versions`+where+
      " ORDER BY kind='folder' DESC,folded,id LIMIT 50 OFFSET ?").all(...args,(page-1)*50);
    const items=rows.map(r=>({...r,...(r.size>limit?{chunked:true}:{}),canEdit:space.role==='manage'||space.role==='edit'&&(space.type==='project'||u.id===r.owner)}));
    return {spaces,space,parent,path,items,total,page,quota:documentUsage(p,u.id),trash};
  }
  project(u,d){
    check(u.role==='admin','仅管理员可配置项目空间',403);
    const old=validId(d.id)&&this.p.sql('SELECT * FROM drive_projects WHERE id=?').get(d.id);
    check(d.id===undefined||old&&old.revision===d.revision,'项目权限已变更，请刷新',409);
    check(validName(d.name)&&d.name.length<=64&&Array.isArray(d.grants)&&d.grants.length<=500,'请核对项目名称和成员');
    check(new Set(d.grants.map(g=>g?.id)).size===d.grants.length,'成员不能重复');
    const grants=d.grants.map(g=>{
      const actor=validId(g?.id)&&this.p.access.identity(g.id);
      check(actor&&['operator','employee'].includes(actor.role)&&['read','edit'].includes(g.role),'请选择在职成员和有效权限');
      check(g.department===privilege(actor),'成员所属部门已变化，请重新核对',409);
      return {id:actor.id,role:g.role,department:g.department};
    });
    const id=old?.id||randomUUID();
    if(d.remove===true){
      check(!this.p.teams||!this.p.sql('SELECT 1 FROM team_projects WHERE space=? AND accepted=0').get(id),'仍有协作项目正在使用该空间',409);
      check(old&&!this.p.sql('SELECT 1 FROM drive_items WHERE space=?').get(id),'请先移除文件并清空回收站',409);
      this.p.sql('DELETE FROM drive_projects WHERE id=?').run(id);
      return {id};
    }
    this.p.sql('INSERT OR REPLACE INTO drive_projects VALUES(?,?,?,?)').run(id,d.name,(old?.revision||0)+1,JSON.stringify(grants));
    return {id,space:id};
  }
  // A folder confirmation covers its entire subtree, including queued handoffs.
  // Invalidate stale confirmations on both paths of a move, once per ancestor.
  touch(id,other=''){
    if(!id&&!other)return;
    this.p.sql(`WITH RECURSIVE changed(id) AS (VALUES(?),(?) UNION
      SELECT i.parent FROM drive_items i JOIN changed c ON i.id=c.id WHERE i.parent!='')
      UPDATE drive_items SET revision=revision+1,updated=? WHERE id IN (SELECT id FROM changed)`)
      .run(id,other,this.p.clock());
  }
  writeVersion(u,r,content){
    const p=this.p;
    const {used,limit}=documentUsage(p,u.id);
    const size=content.blob?content.size:content.length;
    check(size<=transferPolicy(p).storageBytes,'文件超过平台单文件存储上限',413);
    check(used+this.chunks.reserved(u)+size<=limit,'资料配额不足，上限 '+quotaText(limit/1048576)+'，请清理历史版本、回收站或未完成的传输',413);
    const id='dv-'+randomUUID(),at=p.clock();
    p.sql('INSERT INTO drive_versions VALUES(?,?,?,?,?,?,?)').run(id,r.id,r.name,u.id,at,size,content.blob?null:content);
    if(content.blob)this.chunks.attach(id,content);
    p.sql('UPDATE drive_items SET head=? WHERE id=?').run(id,r.id);
    this.touch(r.id);
    return {id:r.id,version:id};
  }
  free(space,parent,name,skip=''){
    check(validName(name),'名称限 160 字，不能包含路径、冒号或不可见字符');
    check(!this.p.sql("SELECT 1 FROM drive_items WHERE space=? AND parent=? AND folded=? AND trash='' AND id!=?")
      .get(space,parent,key(name),skip),'目标目录有同名文件或文件夹',409);
  }
  create(u,d,kind,content){
    const {space,parent='',name}=d,p=this.p,id=randomUUID();
    this.space(u,space,true);
    const path=this.folder(u,space,parent);
    check(kind!=='folder'||path.length<32,'目录最多 32 层');
    this.free(space,parent,name);
    p.sql(`INSERT INTO drive_items(id,space,parent,name,folded,owner,kind,revision,updated) VALUES(?,?,?,?,?,?,?,?,?)`)
      .run(id,space,parent,name,key(name),u.id,kind,1,p.clock());
    if(kind==='file')return this.writeVersion(u,{id,name},content);
    this.touch(parent);
    return {id};
  }
  tree(id){
    const tree=this.p.sql(`WITH RECURSIVE t(id,level) AS (SELECT ?,0 UNION ALL
      SELECT i.id,t.level+1 FROM drive_items i JOIN t ON i.parent=t.id)
      SELECT i.id,i.kind,i.owner,i.trash,t.level FROM t JOIN drive_items i ON t.id=i.id LIMIT 2001`).all(id);
    check(tree.length<=2000,'一次最多处理 2000 个文件和目录，请分批整理');
    return tree;
  }
  change(u,op,d){
    const p=this.p,at=p.clock();
    if(op==='project')return this.project(u,d);
    if(op==='mkdir'||op==='upload'){
      if(d.expected!==undefined)this.checkDestination(u,d);
      return op==='mkdir'?this.create(u,d,'folder'):this.create(u,d,'file',fileData(d.data));
    }
    if(op==='import'){
      const doc=p.access.read(u,d.document,true);
      return this.create(u,{...d,name:d.name??doc.name},'file',Buffer.from(doc.data,'base64'));
    }
    const r=this.item(u,d.id,['restore','purge'].includes(op));
    check(r.revision===d.revision,r.kind==='folder'?'文件夹或其中的内容已变更，请刷新并核对后再操作':'文件已变更，请刷新后再操作',409);
    const version=(large=false)=>{const v=this.version(u,d.version??r.head,false,large);check(v.item===r.id,'版本不属于该文件');return v;};
    if(op==='send'){
      const v=version(),c=p.conversations;
      const a=c.roster(u).find(a=>a.key===d.target);
      check(a&&(a.device??null)===d.device,'智能体授权或设备已变化',409);
      const {room}=c.change(u,'create',{title:('处理 · '+r.name).slice(0,64).toWellFormed(),members:[a.key]});
      return c.change(u,'send',{room,revision:1,text:d.text,targets:[a.key],files:[v.id]});
    }
    if(op==='copy')return this.create(u,d,'file',this.chunks.content(version(true)));
    check(r.canEdit,'只有文件所有者或空间编辑者可修改',403);
    if(op==='replace'||op==='revert'){
      check(r.kind==='file','请选择文件');
      return this.writeVersion(u,r,op==='revert'?this.chunks.content(version(true)):fileData(d.data));
    }
    if(op==='prune'){
      const v=version(true);
      check(d.confirm===true&&r.head!==v.id,'当前版本不可删除');
      p.handoffs.withdraw(v.id,false);
      p.sql('DELETE FROM drive_versions WHERE id=?').run(v.id);
      this.chunks.collect();
      this.touch(r.id);
      return {id:r.id};
    }
    const tree=r.kind==='folder'?this.tree(r.id):[r],s=this.space(u,r.space,true);
    check(s.role==='manage'||s.type==='project'||tree.every(a=>a.owner===u.id),'目录中含有其他成员的文件，请由管理员处理',403);
    if(op==='move'){
      const name=d.name??r.name,parent=d.parent??r.parent,path=this.folder(u,r.space,parent);
      check(!path.some(x=>x.id===r.id),'不能将目录移动到自身或其子目录');
      check(!tree.some(x=>x.kind==='folder'&&x.level+path.length>=32),'移动后将超过 32 层');
      this.free(r.space,parent,name,r.id);
      p.sql('UPDATE drive_items SET name=?,folded=?,parent=? WHERE id=?').run(name,key(name),parent,r.id);
      this.touch(r.id,r.parent);
      return {id:r.id};
    }
    if(op==='trash'||op==='restore'||op==='purge'){
      check(op==='trash'?!r.trash:r.trash===r.id,'请从回收站选择原始项目');
      check(tree.every(x=>x.trash===r.trash),'请先处理该目录下已单独删除的项目',409);
      if(op==='restore'){
        this.folder(u,r.space,r.parent);
        this.free(r.space,r.parent,r.name,r.id);
      }
      if(op==='purge')check(d.confirm===true,'请确认永久删除');
      if(op==='trash')p.handoffs.withdrawDrive(tree.filter(x=>x.kind==='file').map(x=>x.id));
      for(const x of tree){
        if(op==='purge'){
          p.sql('DELETE FROM drive_versions WHERE item=?').run(x.id);
          p.sql('DELETE FROM drive_items WHERE id=?').run(x.id);
        }else p.sql('UPDATE drive_items SET trash=?,revision=revision+1,updated=? WHERE id=?').run(op==='trash'?r.id:'',at,x.id);
      }
      if(op==='purge')this.chunks.collect();
      this.touch(r.parent);
      return {id:r.id,count:tree.length};
    }
    check(false,'不支持该文件操作',404);
  }
  handle(u,op,d,request){
    const p=this.p;
    check(!p.demo&&['admin','operator','employee'].includes(u.role),'无文件管理权限',403);
    check(d&&typeof d==='object'&&!Array.isArray(d),'请提供文件操作参数');
    if(op==='list')return this.listing(u,d);
    if(op==='targets')return {targets:p.conversations.roster(u)};
    if(op==='members'){
      check(u.role==='admin','需要管理员权限',403);
      return {members:p.access.users(true).filter(m=>['employee','operator'].includes(m.role))
        .map(m=>({id:m.id,name:m.displayName||m.id,department:privilege(m)}))};
    }
    if(op==='history'){
      const item=this.item(u,d.id);
      const versions=p.sql('SELECT id,name,owner,size,created FROM drive_versions WHERE item=? ORDER BY rowid DESC').all(item.id);
      return {item,versions:versions.map(v=>v.size>limit?{...v,chunked:true}:v)};
    }
    if(op==='read'){
      const v=this.readVersion(u,d,d.metadata===true);
      p.access.audit(u,'drive/read',v.id);
      return v;
    }
    check(validId(request),'请提供文件操作编号');
    p.ensureIntake();
    return p.transaction(()=>{
      const fingerprint=hash([privilege(u),op,d]);
      const old=p.sql('SELECT * FROM drive_receipts WHERE actor=? AND request=?').get(u.id,request);
      if(old){
        check(old.fingerprint===fingerprint,'请求号重复',409);
        return {...JSON.parse(old.result),duplicate:true};
      }
      const result=this.change(u,op,d);
      p.sql('INSERT INTO drive_receipts VALUES(?,?,?,?,?)').run(u.id,request,fingerprint,JSON.stringify(result),p.clock());
      p.access.audit(u,'drive/'+op,result.id||result.room||'');
      return result;
    });
  }
}
