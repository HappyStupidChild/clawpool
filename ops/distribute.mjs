// Build only from the reviewed revision. Never include files from a deployed working tree.
import './pack-worker.mjs';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync} from 'node:fs';

const cwd=new URL('../',import.meta.url);
const exec=(cmd,args)=>execFileSync(cmd,args,{cwd,encoding:'utf8'});
const controller='ClawPool-Controller.zip';
const worker='ClawPool-Worker.zip';
const client='ClawPool-Apps.zip';
const files=exec('git',['ls-tree','-r','--name-only','HEAD']).trim().split('\n');
const unsafe=files.find(f=>/(^|\/)(?:\.local|\.env|data|node_modules|dist|ntfy\.json(?:\..*)?)(?:\/|$)|\.(?:key|crt|db|sqlite|pem|log|env|cps)(?:[.-].*)?$/i.test(f));
if(unsafe) throw Error('请先移除私有文件 '+unsafe);
exec('git',['archive','--format=zip','--prefix=ClawPool-Controller/','--output=dist/'+controller,'HEAD']);
// Application integrators receive no service, worker, environment or operation scripts.
exec('git',['archive','--format=zip','--prefix=ClawPool-Apps/','--output=dist/'+client,'HEAD','--','LICENSE','NOTICE',
  'lib/mcp.mjs','lib/protocol.mjs','integrations/agent-client.mjs','integrations/agent-cli.mjs','integrations/mcp.mjs',
  'integrations/openapi.json','integrations/examples','docs/apps.md','docs/mcp.md','docs/platforms.md',
  'docs/access.md','docs/api.md','docs/images/app-orders.png','docs/images/app-orders-mobile.png',
  'docs/images/app-checks.png','docs/images/app-checks-mobile.png','docs/images/app-binding-mobile.png']);
const checksums=[controller,worker,client].map(name=>{
  const bytes=readFileSync(new URL('dist/'+name,cwd));
  return createHash('sha256').update(bytes).digest('hex')+'  '+name;
}).join('\n')+'\n';
writeFileSync(new URL('dist/SHA256SUMS',cwd),checksums);
console.log(exec('git',['rev-parse','HEAD']).trim(),checksums);
