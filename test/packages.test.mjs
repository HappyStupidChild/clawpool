import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {platformPackages,validatePackage} from '../ops/packages.mjs';

const lock=dir=>JSON.parse(readFileSync(join(import.meta.dirname,'..',dir,'package-lock.json'),'utf8')).packages;

test('cross-platform lockfiles retain native Mac and Linux variants after npm updates',()=>{
  const openclaw=lock('upstream/npm/openclaw'),paperclip=lock('upstream/npm/paperclipai'),connectors=lock('connectors');
  const native=(packages,name,os,cpu)=>{
    const row=packages['node_modules/'+name];
    assert.ok(row?.os.includes(os)&&row?.cpu.includes(cpu),name);
    assert.match(row.integrity,/^sha512-/);
  };
  for(const os of ['darwin','linux'])for(const cpu of ['arm64','x64']){
    const [pg]=platformPackages('paperclipai',os,cpu);
    native(paperclip,pg,os,cpu);
    assert.ok(paperclip['node_modules/embedded-postgres'].optionalDependencies[pg]);
    for(const abi of os==='linux'?['gnu','musl']:['']){
      const variant=os+'-'+cpu+(abi?'-'+abi:'');
      const names=platformPackages('openclaw',os,cpu,abi);
      assert.deepEqual(names,['@openclaw/fs-safe-'+variant,'@openclaw/proc-safe-'+variant]);
      for(const name of names)native(openclaw,name,os,cpu);
      native(connectors,'@swc/core-'+variant,os,cpu);
    }
  }
});

test('working CLI alone cannot hide a missing platform module, version drift or unlocked package',()=>{
  const packages=lock('upstream/npm/paperclipai');
  const [name]=platformPackages('paperclipai','darwin','arm64');
  const {version}=packages['node_modules/'+name];
  assert.equal(validatePackage(packages,name,{name,version}),version);
  for(const installed of [undefined,{name:'unrelated',version},{name,version:'0.0.0'}])
    assert.throws(()=>validatePackage(packages,name,installed),/缺失或与锁文件不匹配/);
  assert.throws(()=>validatePackage({},name,{name,version}),/锁文件/);
  assert.throws(()=>validatePackage(packages,name,{name,version},'0.0.0'),/锁文件/);
});
