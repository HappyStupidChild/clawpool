// Inspect only a disposable, isolated configuration. No daemon or model is started.
import {execFileSync} from 'node:child_process';
import {copyFileSync,mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import assert from 'node:assert/strict';
const root=join(import.meta.dirname,'..'),tmp=join(root,'.local/tmp');
mkdirSync(tmp,{recursive:true,mode:0o700});
const dir=mkdtempSync(join(tmp,'observer-')),path=join(dir,'openclaw.json');
try{
  copyFileSync(join(root,'observability/observer.example.json'),path);
  const env={HOME:dir,PATH:process.env.PATH,TMPDIR:dir,OPENCLAW_CONFIG_PATH:path,
    OPENCLAW_STATE_DIR:join(dir,'state'),OPENCLAW_NO_COLOR:'1'};
  const cli=(...args)=>execFileSync('openclaw',args,{encoding:'utf8',env,timeout:30000,cwd:dir});
  const json=(...args)=>JSON.parse(cli(...args,'--json'));
  assert.equal(json('config','validate').valid,true);
  const agents=json('agents','list');
  assert.deepEqual(agents.map(a=>a.id),['ops-observer']);
  assert.ok(agents[0].workspace.startsWith(dir+'/'));
  const {sandbox,elevated,agentId}=json('sandbox','explain','--agent','ops-observer');
  assert.equal(agentId,'ops-observer');
  assert.equal(sandbox.mode,'all');
  assert.equal(sandbox.scope,'agent');
  assert.equal(sandbox.workspaceAccess,'none');
  assert.equal(sandbox.sessionIsSandboxed,true);
  assert.equal(elevated.enabled,false);
  assert.deepEqual(sandbox.tools.allow,['session_status']);
  for(const k of ['exec','write','view_image','gateway','browser','read','process','nodes','sessions_send'])
    assert.ok(sandbox.tools.deny.includes(k),k);
  assert.ok(sandbox.workspaceMounts.every(m=>m.hostRoot.startsWith(join(dir,'state','sandboxes')+'/')));
  console.log('PASS',cli('--version').trim(),'isolated observer policy only');
}finally{rmSync(dir,{recursive:true,force:true});}
