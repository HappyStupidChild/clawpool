import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { manage } from './manage.mjs';

test('agent copies only reviewed Markdown and refuses duplicates, traversal and symlinks',t=>{
  const root = mkdtempSync(join(import.meta.dirname,'.test-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  cpSync(join(import.meta.dirname,'templates'),join(root,'templates'),{recursive:true});
  const calls = [];
  const options = {root,run:args=>{calls.push(args);return '[{"id":"main"}]'}};
  const cmd = ['agent','analyst','weekly'];
  const plan = manage(cmd,options);
  assert.equal(plan.dryRun,true);
  assert.equal(existsSync(plan.workspace),false);
  assert.throws(()=>manage(['agent','../','weekly'],options));
  assert.throws(()=>manage([...cmd,'--apply','--approve','wrong'],options));
  assert.deepEqual(calls,[]);
  const apply = [...cmd,'--apply','--approve',plan.sha256];
  assert.throws(()=>manage(apply,{root,run:()=>'[{"id":"weekly"}]'}));
  assert.equal(existsSync(plan.workspace),false);
  assert.ok(manage(apply,options).created);
  assert.deepEqual(calls,[['agents','list','--json'],
    ['agents','add','weekly','--workspace',plan.workspace,'--non-interactive','--json']]);
  for(const path of ['AGENTS.md','skills/brief-review/SKILL.md']) {
    assert.deepEqual(readFileSync(join(plan.workspace,path)),readFileSync(join(root,'templates/analyst',path)));
  }
  assert.throws(()=>manage(apply,options),{code:'EEXIST'});
  symlinkSync(plan.workspace,join(root,'templates/analyst/skills/other'));
  assert.throws(()=>manage(cmd,options),/技能目录/);
});
test('update plans run nothing, fixed upgrades verify version, reject downgrades and floating tags',()=>{
  const calls=[];
  let installed='2026.8.3';
  const options={run:args=>{
    calls.push(args);
    if (args[0]==='update') installed=args[2];
    return 'OpenClaw '+installed+' (abc)';
  }};
  const cmd=['update','2026.12.14'];
  assert.equal(manage(cmd,options).dryRun,true);
  assert.throws(()=>manage(['update','latest','--apply'],options));
  assert.deepEqual(calls,[]);
  assert.equal(manage([...cmd,'--apply'],options).version,'2026.12.14');
  assert.deepEqual(calls,[['--version'],['update','--tag','2026.12.14','--no-restart','--yes','--json'],['--version']]);
  assert.ok(manage([...cmd,'--apply'],options).unchanged);
  assert.throws(()=>manage(['update','2026.10.1','--apply'],options),/降级/);
  assert.throws(()=>manage([...cmd,'--apply'],{run:()=> 'OpenClaw 2026.8.3'}),/未匹配/);
});
