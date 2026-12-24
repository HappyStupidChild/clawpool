// Local sparse vectors for Chinese and mixed-language material. JavaScript offsets
// in evidence are UTF-16 offsets into the immutable, parsed edition.
const trimWord=/[\p{L}\p{N}]/u;
const asian=/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const normalized=s=>s.normalize('NFKC').toLowerCase();
const stop=new Set('的是在了和有及与为吗呢啊请问么'.split(''));
export function terms(s){
  const counts=new Map();
  function add(w){
    if(w)counts.set(w,(counts.get(w)||0)+1);
  }
  let word='',prev='';
  for(const ch of normalized(s)+' '){
    if(asian.test(ch)){
      if(word){add(word);word='';}
      if(!stop.has(ch))add(ch);
      if(prev)add(prev+ch);
      prev=ch;
    }else{
      prev='';
      if(trimWord.test(ch)){
        word+=ch;
        if(word.length>=48){add(word);word='';}
      }else if(word){add(word);word='';}
    }
  }
  return counts;
}

export function* segments(s){
  const snap=i=>i>0&&i<s.length&&/[\uDC00-\uDFFF]/.test(s[i])?i-1:i;
  for(let start=0;start<s.length;){
    let end=snap(Math.min(s.length,start+640));
    if(end<s.length){
      const focus=s.slice(start+360,end);
      const n=Math.max(...['\n','。','！','？','. '].map(w=>focus.lastIndexOf(w)));
      if(n>=0)end=start+360+n+1;
    }
    if(s.slice(start,end).trim())yield {start,end};
    if(end===s.length)break;
    start=snap(end-80);
  }
}

// The scope and latest-version join are applied before selection, so a hidden
// document can never displace an authorized match or influence term weights.
export function initializeIndex(p){
  p.db.exec(`CREATE TABLE IF NOT EXISTS library_passages(
    id INTEGER PRIMARY KEY,edition TEXT REFERENCES library_editions(id) ON DELETE CASCADE,
    start INTEGER,end INTEGER);
    CREATE INDEX IF NOT EXISTS library_edition ON library_passages(edition);
    CREATE TABLE IF NOT EXISTS library_terms(
      word TEXT,passage INTEGER REFERENCES library_passages(id) ON DELETE CASCADE,
      weight REAL,PRIMARY KEY(word,passage)) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS library_word_cleanup ON library_terms(passage);`);
}

const strength=(word,n)=>(1+Math.log(n))*(word.length===1&&asian.test(word)?0.38:1);
export function indexEdition(p,edition,text){
  const add=p.sql('INSERT INTO library_passages(edition,start,end) VALUES(?,?,?)');
  const posting=p.sql(`INSERT INTO library_terms(word,passage,weight)
    SELECT key,?,value FROM json_each(?)`);
  for(const {start,end} of segments(text)){
    const values=[...terms(text.slice(start,end))].map(([w,n])=>[w,strength(w,n)]);
    if(!values.length)continue;
    const norm=Math.sqrt(values.reduce((s,[,x])=>s+x*x,0));
    const {lastInsertRowid}=add.run(edition,start,end);
    posting.run(lastInsertRowid,JSON.stringify(Object.fromEntries(values.map(([word,v])=>[word,v/norm]))));
  }
}

export function retrieve(p,bases,query,count=5){
  if(!bases.length)return [];
  const dimensions=[...terms(query)].sort((a,b)=>strength(b[0],b[1])-strength(a[0],a[1])).slice(0,72);
  if(!dimensions.length)return [];
  const q=dimensions.map(([word,n])=>[word,strength(word,n)]);
  const norm=Math.sqrt(q.reduce((s,[,x])=>s+x*x,0));
  const rows=p.sql(`WITH input AS (
      SELECT json_extract(value,'$[0]') word,json_extract(value,'$[1]') weight FROM json_each(?)
    ), candidates AS (
      SELECT t.passage,sum(t.weight*q.weight) score
      FROM input q JOIN library_terms t ON q.word=t.word
      JOIN library_passages r ON r.id=t.passage
      JOIN library_docs d ON d.head=r.edition
      WHERE d.base IN (SELECT value FROM json_each(?)) AND d.hidden=0
      GROUP BY t.passage ORDER BY score DESC,t.passage LIMIT 80
    )
    SELECT d.id doc,d.title,d.base,e.id edition,e.number,e.source,r.start,r.end,
      c.score FROM candidates c JOIN library_passages r ON r.id=c.passage
      JOIN library_editions e ON e.id=r.edition JOIN library_docs d ON d.head=e.id`).all(JSON.stringify(q),JSON.stringify(bases));
  const hits=[];
  const phrase=normalized(query.trim());
  const read=p.sql('SELECT body FROM library_editions WHERE id=?');
  const bodies=new Map();
  for(const {score,...r} of rows){
    if(!bodies.has(r.edition))bodies.set(r.edition,read.get(r.edition).body);
    const body=bodies.get(r.edition);
    const text=body.slice(r.start,r.end);
    hits.push({...r,text,score:Math.round(10000*(score/norm+(normalized(text).includes(phrase)?0.15:0)))/10000});
  }
  const perDoc=new Map(),seen=new Set();
  return hits.sort((a,b)=>b.score-a.score||a.start-b.start||a.doc.localeCompare(b.doc)).filter(hit=>{
    const n=perDoc.get(hit.doc)||0;
    if(n>=2||seen.has(hit.text))return false;
    perDoc.set(hit.doc,n+1);seen.add(hit.text);return true;
  }).slice(0,count);
}
