// Assert startup from the restricted context used by the current Dockerfile, without a daemon.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {join,dirname,matchesGlob} from 'node:path';
import {copyFileSync,readdirSync,mkdirSync,mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';

test('the Docker allowlist includes all application, browser and mobile resources for controller startup',t=>{
  const root=join(import.meta.dirname,'..'),temp=join(root,'.local/tmp');
  mkdirSync(temp,{recursive:true,mode:0o700});
  const dir=mkdtempSync(join(temp,'build-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const rules=readFileSync(join(root,'.dockerignore'),'utf8').split(/\r?\n/).filter(r=>r&&!r.startsWith('#'));
  assert.equal(rules[0],'**');
  // The allowlist only has explicit inclusion patterns for files and directories.
  const allowed=rules.filter(r=>r.startsWith('!')&&!r.endsWith('/')).map(r=>r.slice(1));
  const include=file=>allowed.some(rule=>matchesGlob(file,rule));
  const docker=readFileSync(join(root,'Dockerfile'),'utf8');
  const sources=docker.split('\n').filter(r=>r.startsWith('COPY ')).flatMap(line=>line.split(/\s+/).slice(1,-1));
  const files=sources.flatMap(src=>src.endsWith('/')?readdirSync(join(root,src)).map(f=>src+f):[src]);
  for(const file of files.filter(include)){
    const to=join(dir,file);
    mkdirSync(dirname(to),{recursive:true});
    copyFileSync(join(root,file),to);
  }
  for(const f of ['ops/server.env','ops/ntfy.json','ops/lan/server.key','data/clawpool.db','.local/gh-config/hosts.yml']) assert.ok(!include(f));
  execFileSync(process.execPath,['--input-type=module','-e',`
    import {assetPaths,createPoolServer} from './lib/http.mjs';
    import './lib/listeners.mjs';
    import assert from 'node:assert/strict';
    const {pool,server}=createPoolServer({admin:'m'.repeat(32),workers:{}});
    for(const key of ['/enrollment-inbox.js','/enrollment-inbox.css','/outage-history.js','/node-list.js','/node-list.css','/node-filter.js','/sent.js','/sent.css','/follows.js','/follows.css','/notices.js','/notices.css','/approval-notices.js','/approval-notices.css','/target-picker.js','/target-picker.css','/target-guides.js','/target-guides.css','/roster.js','/roster.css','/drafts.js','/drafts.css','/certificates.js','/certificates.css','/qrcode.js','/mobile.js','/touch.png','/manifest.webmanifest','/portal.js','/audit.js','/audit.css','/duty.js','/duty.css','/dispatch.js','/dispatch.css','/blueprints.js','/blueprints.css','/attempts.js','/attempts.css','/impact.js','/impact.css','/late.js','/late.css','/account.js','/account.css','/members.js','/members.css','/employee.js','/employee.css','/enroll-history.js','/enroll-history.css','/onboard.js','/onboard.css','/pricing.js','/pricing.css','/ledger.js','/ledger.css','/budgets.js','/budgets.css','/preflight.js','/preflight.css','/maintenance.js','/maintenance.css','/app-grants.js','/app-grants.css','/queue.js','/queue.css','/operations.js','/operations.css','/flows.js','/flows.css','/directory.js','/directory.css','/quick.js','/quick-items.js','/quick.css','/coverage.js','/coverage.css','/connections.js','/connections.css','/executions.js','/executions.css','/progress.js','/progress.css','/receipts.js','/receipts.css','/approvals.js','/approvals.css','/schedules.js','/schedules.css','/trial-coverage.js','/trial-coverage.css','/readiness.js','/readiness.css'])assert.ok(assetPaths.has(key));
    server.close();
  `],{cwd:dir,env:{HOME:dir,TMPDIR:dir},timeout:10000});
});
