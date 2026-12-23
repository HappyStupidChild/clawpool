import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {compareFiles,verifyAssets} from '../qa/deployment-sync.mjs';

test('runtime comparison rejects stale, missing and additional files even with the correct image label',()=>{
  const good=new Map([['web/page.js','a']]);
  compareFiles(good,new Map(good));
  assert.throws(()=>compareFiles(good,new Map()),/缺少/);
  assert.throws(()=>compareFiles(good,new Map([['web/page.js','b']])),/内容不同/);
  assert.throws(()=>compareFiles(good,new Map(good).set('web/old','b')),/额外/);
});

test('release verification requires the whole published set with matching bytes',()=>{
  const names=['ClawPool-Worker.zip','ClawPool-Worker.update.json','ClawPool-Worker-Bootstrap.zip',
    'ClawPool-Apps.zip','ClawPool-Controller.zip','SHA256SUMS','clawpool-1.0.0.tgz','clawpool-1.0.0.tgz.sha256'];
  const assets=names.map(name=>({name,state:'uploaded',size:name.length,
    digest:'sha256:'+createHash('sha256').update(name).digest('hex')}));
  const check=overrides=>verifyAssets({assets,draft:false,tag_name:'v1.0.0',...overrides},'1.0.0',name=>Buffer.from(name));
  assert.equal(check({}),8);
  assert.throws(()=>check({draft:true}));
  assert.throws(()=>check({tag_name:'v2.0.0'}));
  assert.throws(()=>check({assets:assets.slice(1)}));
  assert.throws(()=>check({assets:[assets[1],...assets.slice(1)]}));
  assets[0].digest=assets[1].digest;
  assert.throws(()=>check({}),/Worker/);
});
