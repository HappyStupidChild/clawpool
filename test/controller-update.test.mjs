import {test} from 'node:test';
import assert from 'node:assert/strict';
import {updateController} from '../ops/controller-update.mjs';

const previous='a'.repeat(40),next='b'.repeat(40);
const saved='clawpool-'+'1'.repeat(16)+'-1700000000000-'+'2'.repeat(24)+'.cps';
function fixture({busy=false,backup=true,back=false,changed=false,invalid=false,fail=0}={}){
  const calls=[];
  let old={rev:back?next:previous,id:'original',cid:'cid',busy,backup};
  const target={backup:true,busy:false,rev:back?previous:next,id:'new',version:'1.0.0'};
  let active=old,tagged=old,reads=0;
  const host={
    locked:()=>false,
    lock(){calls.push('lock');return ()=>calls.push('unlock');},
    current(){calls.push('read');return changed&&++reads===2?{...active,busy:true}:active;},
    head:()=>next,
    ancestor(a,b){assert.equal(a,previous);assert.equal(b,next);},
    build(rev){assert.equal(rev,next);calls.push('build');},
    candidate(tag){
      assert.equal(tag,back?'clawpool-pool:before-bbbbbbb':'clawpool-pool:source-bbbbbbb');
      calls.push('probe');return target;
    },
    backup(cid){assert.equal(cid,'cid');calls.push('backup');return invalid?'':saved;},
    tag(id,tag){if(tag==='clawpool-pool:latest')tagged=id===target.id?target:old;calls.push('tag '+tag);},
    launch(){calls.push('launch '+tagged.id);if(fail-->0)throw Error('not healthy');active=tagged;}
  };
  return {calls,host,run:(action='apply',hash=old.rev)=>updateController([action,hash],host)};
}
test('status is read-only and requires no lock',()=>{
  const {host,calls}=fixture();
  assert.deepEqual(updateController([],host),{current:previous,target:next,busy:false,backupConfigured:true,locked:false});
  assert.deepEqual(calls,['read']);
});
test('old check result, malformed ref, pending work and missing backup all block deployment',()=>{
  assert.throws(()=>fixture().run('apply','main'),/用法/);
  assert.throws(()=>fixture().run('apply',next),/变化/);
  for(const config of [{busy:true},{backup:false},{changed:true},{invalid:true}]){
    const {run,calls}=fixture(config);
    assert.throws(()=>run());
    assert.equal(calls.at(-1),'unlock');
    assert.ok(!calls.some(c=>c.startsWith('tag')));
  }
});
test('recheck after verified snapshot precedes switching and final health verification',()=>{
  const {run,calls}=fixture();
  assert.equal(run().verifiedSnapshot,saved);
  assert.deepEqual(calls.slice(0,6),['lock','read','build','probe','backup','read']);
  assert.ok(calls.includes('tag clawpool-pool:before-bbbbbbb'));
  assert.deepEqual(calls.slice(-3),['launch new','read','unlock']);
});
test('prebuilt deployment skips build but verifies image commit',()=>{
  const {run,calls,host}=fixture();
  assert.equal(run('apply-local').current,next);
  assert.ok(!calls.includes('build')&&calls.includes('probe'));
  host.candidate=()=>({rev:'c'.repeat(40)});
  assert.throws(()=>run('apply-local',next),/已是/);
  const second=fixture();second.host.candidate=host.candidate;
  assert.throws(()=>second.run(),/修订/);
});
test('failed switch restores original image or reports double failure with snapshot name',()=>{
  for(const fail of [1,2]){
    const {run,calls}=fixture({fail});
    assert.throws(()=>run(),fail===1?/已恢复原镜像/:new RegExp(saved));
    assert.deepEqual(calls.filter(c=>c.startsWith('launch')),['launch new','launch original']);
    assert.equal(calls.at(-1),'unlock');
  }
});
test('rollback snapshots current data before selecting a known ancestor',()=>{
  const {run,calls}=fixture({back:true});
  assert.equal(run('rollback').current,previous);
  assert.ok(calls.includes('backup')&&!calls.includes('build'));
});
