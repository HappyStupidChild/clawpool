// Build only from the reviewed revision. Never include files from a deployed working tree.
import {verifyIngressTemplate} from './verify-ingress.mjs';
import {packWorker} from './pack-worker.mjs';
import {envExamples,verifyTrackedExample} from './env-examples.mjs';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync} from 'node:fs';

const cwd=new URL('../',import.meta.url);
const exec=(cmd,args)=>execFileSync(cmd,args,{cwd,encoding:'utf8'});
const controller='ClawPool-Controller.zip';
const worker='ClawPool-Worker.zip';
const client='ClawPool-Apps.zip';
const revision=exec('git',['rev-parse','HEAD']).trim();
const entries=exec('git',['ls-tree','-rz',revision]).split('\0').filter(Boolean);
for(const entry of entries){
  const file=entry.slice(entry.indexOf('\t')+1);
  if(envExamples.includes(file))continue;
  if(file.startsWith('upstream/src/')&&!entry.startsWith('160000 commit '))throw Error('上游源码目录只能包含子模块引用');
  if(/(^|\/)(?:\.worker-location|\.local|\.status|\.env|data|node_modules|dist|ntfy\.json(?:\..*)?)(?:\/|$)|\.(?:key|crt|db|sqlite3?|pem|log|env|cps)(?:[.-].*)?$/i.test(file))
    throw Error('请先移除私有文件 '+file);
}
for(const file of envExamples)verifyTrackedExample(cwd,revision,file);
verifyIngressTemplate(path=>execFileSync('git',['cat-file','blob',revision+':'+path],{cwd}));
packWorker(revision);
exec('git',['archive','--format=zip','--prefix=ClawPool-Controller/','--output=dist/'+controller,revision]);
// Application integrators receive no service, worker, environment or operation scripts.
exec('git',['archive','--format=zip','--prefix=ClawPool-Apps/','--output=dist/'+client,revision,'--','LICENSE','NOTICE',
  'lib/mcp.mjs','lib/protocol.mjs','integrations/agent-client.mjs','integrations/agent-cli.mjs','integrations/mcp.mjs',
  'integrations/openapi.json','integrations/examples','docs/apps.md','docs/mcp.md','docs/platforms.md',
  'docs/api-center.md','docs/images/api-center.png','docs/images/api-center-mobile.png',
  'docs/images/api-center-form.png','docs/images/api-center-form-mobile.png',
  'docs/access.md','docs/api.md','docs/images/app-orders.png','docs/images/app-orders-mobile.png',
  'docs/images/app-settings.png','docs/images/app-settings-mobile.png',
  'docs/images/app-checks.png','docs/images/app-checks-mobile.png','docs/images/app-binding-mobile.png']);
const checksums=[controller,worker,client].map(name=>{
  const bytes=readFileSync(new URL('dist/'+name,cwd));
  return createHash('sha256').update(bytes).digest('hex')+'  '+name;
}).join('\n')+'\n';
writeFileSync(new URL('dist/SHA256SUMS',cwd),checksums);
console.log(revision,checksums);
