import assert from 'node:assert/strict';
import {test} from 'node:test';
import {Pool} from '../lib/pool.mjs';
import {Access,master} from '../lib/access.mjs';
import {reference,passage,knowledgeBudget} from '../lib/knowledge.mjs';

// Fixed, varied Unicode surroundings exercise both edges of each preview.
// Validate against original positions without reproducing the window logic.
test('window and line boundaries preserve source text across mixed newline and astral character sequences',t=>{
  const p=new Pool({file:':memory:'});
  t.after(()=>p.close());
  const access=new Access(p);
  let seed=493232;
  const next=n=>((seed=(1664525*seed+1013904223)>>>0)%n);
  const chunks=['ab','🌡️','\r\n','🚚','\n','\r','。','物料','ü','😀','e\u0301','\u200d'];
  const randomText=length=>Array.from({length},()=>chunks[next(chunks.length)]).join('');
  const insert='F🧾-X',q='f🧾-x';
  for(let round=0;round<24;round++){
    const before=randomText(round===0?0:next(2300));
    const middle=round%4?'巡检'.repeat(next(3500)):randomText(next(1400));
    const after=round===1?'':randomText(next(2900));
    const plain=before+insert+middle+insert+after;
    const {id}=access.upload(master,{kind:'knowledge',name:q+'.md',data:Buffer.from(plain).toString('base64')});
    for(const span of ['line',400,1200,3600])for(const index of [1,2]){
      const result=passage(access,master,id,{q,span,index});
      const {start,end,match,text}=result;
      const expectedPos=index===1?before.length:before.length+insert.length+middle.length;
      assert.ok(start<=expectedPos&&end>=expectedPos+insert.length);
      assert.ok(start>=0&&end<=plain.length&&end-start<=(span==='line'?4000:span));
      const chosen=plain.slice(start,end);
      assert.equal(chosen.isWellFormed(),true);
      assert.ok(!plain.slice(0,start).endsWith('\r')||!chosen.startsWith('\n'));
      assert.ok(!chosen.endsWith('\r')||!plain.slice(end).startsWith('\n'));
      if(span==='line')assert.doesNotMatch(chosen,/[\r\n]/);
      assert.equal(text.slice(match.offset,match.offset+match.length),insert);
      assert.equal(text.length-match.offset,end-expectedPos);
      assert.equal(match.total,2);
      assert.ok(text.endsWith(chosen));
      assert.equal(result.units,text.length);
      assert.deepEqual(passage(access,master,id,{start,end}),{...result,match:null});
      const ref={id,start,end};
      assert.equal(reference(access,master,ref).text,text);
      assert.equal(knowledgeBudget(access,master,{knowledge:[ref]}).units,text.length);
    }
  }
});
