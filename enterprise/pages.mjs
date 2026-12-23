// PostgreSQL is authoritative. Only the lock holder opens a private working file.
// Capture synchronously on the SQLite writer thread so no write can land between
// taking the dirty page list and reading the checkpoint. Never replay WAL payloads.
import {openSync,readSync,closeSync,statSync,writeSync,fsyncSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';

export const digest=b=>createHash('sha256').update(b).digest('hex');
export const rootOf=hashes=>digest(hashes.join(''));
const maxBytes=2**31;
const requireState=ok=>{if(!ok)throw Error('共享状态不完整，已停止接管');};
const exact=(fd,buffer,offset)=>{
  let n=0;
  while(n<buffer.length){
    const got=readSync(fd,buffer,n,buffer.length-n,offset+n);
    requireState(got>0);
    n+=got;
  }
};

export function inspect(db){
  requireState(db.prepare('PRAGMA integrity_check').get().integrity_check==='ok');
  requireState(!db.prepare('PRAGMA foreign_key_check').get());
  return db.prepare('PRAGMA page_size').get().page_size;
}

export class Pages{
  constructor(file,db,hashes=[]){
    this.file=file;this.db=db;this.hashes=hashes;
    this.size=inspect(db);
    requireState(db.prepare('PRAGMA journal_mode').get().journal_mode==='wal');
    db.exec('PRAGMA wal_autocheckpoint=0');
    this.initial=true;
  }
  capture(){
    const {db,file,size}=this;
    requireState(!db.isTransaction);
    // SQLite file format §4. A successful FULL checkpoint copies every
    // committed frame. Ignore the uncommitted tail and read only page numbers.
    const mark=db.prepare('PRAGMA wal_checkpoint(FULL)').get();
    requireState(!mark.busy&&mark.log===mark.checkpointed&&mark.log>=0);
    const bytes=statSync(file).size,count=bytes/size;
    requireState(bytes<=maxBytes&&Number.isSafeInteger(count)&&count>=1);
    const changed=new Set();
    if(this.initial){
      for(let i=1;i<=count;i++)changed.add(i);
    }else if(mark.log){
      const wal=openSync(file+'-wal','r');
      try{
        const header=Buffer.alloc(32),frame=Buffer.alloc(24);
        exact(wal,header,0);
        requireState(header.readUInt32BE(8)===size&&[0x377f0682,0x377f0683].includes(header.readUInt32BE(0)));
        for(let i=0;i<mark.log;i++){
          exact(wal,frame,32+i*(size+24));
          const page=frame.readUInt32BE();
          requireState(page>0&&frame.subarray(8,16).equals(header.subarray(16,24)));
          if(page<=count)changed.add(page);
        }
        requireState(frame.readUInt32BE(4)===count);
      }finally{closeSync(wal);}
    }
    if(mark.log)requireState(db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get().busy===0);
    const rows=[],old=this.hashes.length;
    if(changed.size){
      const fd=openSync(file,'r');
      try{
        for(const id of changed){
          const data=Buffer.allocUnsafe(size);
          exact(fd,data,(id-1)*size);
          const hash=digest(data);
          if(this.hashes[id-1]!==hash){this.hashes[id-1]=hash;rows.push({id,hash,data});}
        }
      }finally{closeSync(fd);}
    }
    requireState(this.hashes.length>=count);
    for(let i=old;i<count;i++)requireState(!!this.hashes[i]);
    this.hashes.length=count;
    if(this.initial||rows.length||old!==count)this.root=rootOf(this.hashes);
    this.initial=false;
    return {count,size,root:this.root,rows};
  }
}

export async function materialize(client,meta,path){
  const {pages:count,bytes:size,cluster,root}=meta;
  if(!count){requireState(!root&&!size);return [];}
  requireState(Number.isInteger(count)&&count>0&&size>=512&&size<=65536&&!(size&(size-1))&&size*count<=maxBytes);
  const hashes=[],fd=openSync(path,'wx',0o600);
  try{
    for(let first=1;first<=count;first+=256){
      const end=Math.min(first+255,count);
      const {rows}=await client.query('SELECT id,body,hash FROM cp_ha_page WHERE cluster=$1 AND id BETWEEN $2 AND $3 ORDER BY id',[cluster,first,end]);
      requireState(rows.length===end-first+1);
      for(const {id,body,hash} of rows){
        requireState(id===hashes.length+1&&body.length===size&&digest(body)===hash);
        hashes.push(hash);
        requireState(writeSync(fd,body)===size);
      }
    }
    requireState(rootOf(hashes)===root);
    fsyncSync(fd);
  }finally{closeSync(fd);}
  const db=new DatabaseSync(path,{readOnly:true});
  try{requireState(inspect(db)===size);}finally{db.close();}
  return hashes;
}
