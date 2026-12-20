import {setImmediate as yieldToWorkers} from 'node:timers/promises';
import {check} from './pool.mjs';
import {documentLimit,metadata} from './access.mjs';
import {citationBody} from './knowledge.mjs';

const limit=20,chunk=128;
const order=' ORDER BY createdAt DESC,rowid DESC';
const asciiLower=s=>s.replace(/[A-Z]/g,c=>c.toLowerCase());

function conditions(user,kind,mine){
  const terms=[],args=[];
  if(kind){terms.push('kind=?');args.push(kind);}
  if(user.role==='employee'){terms.push('department=?');args.push(user.department);}
  if(mine){terms.push('owner=?');args.push(user.id);}
  return {terms,args};
}

function list(p,user,q,kind,mine,offset){
  const {terms,args}=conditions(user,kind,mine);
  if(q){
    const keys=['name','department','owner','id'];
    terms.push('('+keys.map(key=>'instr(lower('+key+'),lower(?))>0').join(' OR ')+')');
    args.push(...keys.map(()=>q));
  }
  const from=' FROM documents'+(terms.length?' WHERE '+terms.join(' AND '):'');
  const {total}=p.sql('SELECT count(*) total'+from).get(...args);
  const items=offset>=total?[]:p.sql('SELECT '+metadata+from+order+' LIMIT ? OFFSET ?').all(...args,limit,offset);
  return {total,items};
}

// Full text searches are literal substring matches, including punctuation and
// CJK. Work in short batches and never hold an open iterator or transaction
// across event loop turns. A large department must not stall Worker heartbeats.
async function searchText(access,user,q,mine,offset,verify){
  const {terms,args}=conditions(user,'knowledge',mine);
  const p=access.p;
  const from='SELECT id,createdAt,rowid seq,size FROM documents WHERE '+terms.join(' AND ');
  const first=p.sql(from+order+' LIMIT ?');
  const more=p.sql(from+' AND (createdAt,rowid)<(?,?)'+order+' LIMIT ?');
  const locate=p.sql('SELECT instr(lower(plain),?) hit,instr(lower(name),?) title FROM documents WHERE rowid=? AND id=?');
  const needle=asciiLower(q),page=[];
  let total=0,volume=0,read=0,cursor;
  for(;;){
    const rows=cursor?more.all(...args,cursor.createdAt,cursor.seq,chunk):first.all(...args,chunk);
    for(const row of rows){
      const r=locate.get(needle,needle,row.seq,row.id);
      if(r&&(r.hit||r.title)){
        if(total>=offset&&page.length<limit)page.push({id:row.id,hit:r.hit});
        total++;
      }
      volume+=row.size;
      if(++read>=chunk||volume>=1024*1024){
        await yieldToWorkers();
        verify();
        volume=read=0;
      }
    }
    if(rows.length<chunk)break;
    cursor=rows.at(-1);
  }
  // Re-read the selected IDs only after the final yield. A deleted file
  // cannot contribute a snippet, even if it matched early in a long search.
  const about=p.sql(`SELECT substr(plain,max(1,?-64),228) snippet,substr(plain,1,4001) start
    FROM documents WHERE id=?`);
  const items=page.map(({id,hit})=>{
    let file;
    try{file=access.read(user,id);}
    catch(error){
      if(error.status===404)check(false,'检索期间资料已更新，请重新查询',409);
      throw error;
    }
    if(!hit)return {...file,match:'name',snippet:file.name};
    // SQLite offsets count Unicode code points. The actual citation limit
    // counts JavaScript UTF-16 units. Only a complete match is in the quote.
    const {snippet,start}=about.get(hit,id);
    const {portion}=citationBody(start);
    return {...file,snippet,match:asciiLower(portion).includes(needle)?'excerpt':'outside'};
  });
  return {total,items};
}

export async function searchFiles(access,user,{q='',kind='',mode='metadata',mine=false,offset=0,...extra},verify){
  check(['admin','operator','employee'].includes(user?.role),'当前角色无权查看资料',403);
  check(!Object.keys(extra).length&&typeof mine==='boolean'&&Number.isSafeInteger(offset)&&offset>=0&&
    ['metadata','content'].includes(mode)&&['','file','knowledge'].includes(kind),'请核对资料筛选条件或分页位置');
  check(typeof q==='string'&&q.isWellFormed()&&q.length<=100&&!/[\x00-\x1f\x7f]/.test(q)&&
    !/cp_[a-z0-9_-]{43}/i.test(q),'关键词最多 100 个字符，请勿输入令牌或控制字符');
  q=q.trim();
  const content=mode==='content';
  check(!content||(kind!=='file'&&q),'正文检索需要关键词，且仅适用于知识资料');
  const result=content?await searchText(access,user,q,mine,offset,verify):list(access.p,user,q,kind,mine,offset);
  const usage=access.p.sql('SELECT count(*) count,coalesce(sum(size),0) used FROM documents WHERE owner=?').get(user.id);
  return {...result,limit,offset,usage:{...usage,limit:documentLimit}};
}
