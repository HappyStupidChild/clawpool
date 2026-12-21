// Exact, non-operational shapes for the two public files. Never read a deployed .env.
import {execFileSync} from 'node:child_process';

const origin='https://workers.example.invalid';
const examples=new Map([
  ['ops/server.env.example',[
    'WORKER_URL='+origin,"ADMIN_TOKEN=''","WORKER_TOKENS='{}'","SNAPSHOT_DIR=data/snapshots","SNAPSHOT_KEY=''"
  ]],
  ['ops/worker.env.example',[
    'POOL_URL='+origin,'WORKER_ID=mini-01',"WORKER_TOKEN=''",'AGENTS=main','TAGS=','SLOTS=2'
  ]]
]);
export const envExamples=Object.freeze([...examples.keys()]);

export function verifyExample(file,text){
  const expected=examples.get(file);
  const lines=text.split(/\r?\n/).map(line=>line.trim()).filter(line=>line&&!line.startsWith('#'));
  // A commented-out configuration must not ship a full token or snapshot key either.
  if(!expected||lines.length!==expected.length||lines.some((line,i)=>line!==expected[i])||
    /[a-zA-Z0-9_-]{32,}/.test(text)){
    throw Error('配置模板含非预期字段或值，请恢复空凭据示例 '+file);
  }
}

export function verifyTrackedExample(cwd,revision,file){
  if(!examples.has(file))throw Error('仅支持指定的配置模板');
  const git=(...args)=>execFileSync('git',args,{cwd,encoding:'utf8'});
  const entry=git('ls-tree',revision,'--',file);
  if(!entry.startsWith('100644 blob '))throw Error('配置模板必须为已提交的普通文件 '+file);
  verifyExample(file,git('cat-file','blob',revision+':'+file));
}
