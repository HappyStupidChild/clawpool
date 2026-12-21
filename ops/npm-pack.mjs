// Build only from a committed tree. Never let npm walk a deployed checkout.
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdirSync,mkdtempSync,readFileSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';

const root=resolve(import.meta.dirname,'..');
const required=new Set([
  'package.json','LICENSE','NOTICE','THIRD_PARTY_NOTICES.md','server.mjs','worker.mjs','.dockerignore','Dockerfile',
  'lib/http.mjs','lib/worker.mjs','web/index.html',
  'ops/init.mjs','ops/enroll.mjs','ops/recovery.mjs','ops/upstream.mjs','ops/docker-stack.mjs',
  'integrations/openapi.json','docs/npm-package.md','docs/opensource.md',
  'ops/packages.mjs','qa/official-packages.mjs',
  'connectors/package.json','connectors/package-lock.json','connectors/bull.mjs',
  'connectors/verify-services.mjs','connectors/temporal.mjs','connectors/workflow.cjs','connectors/pool.mjs',
  'connectors/checks/connectors.spec.mjs','connectors/README.md','connectors/compose.yaml',
  'upstream/sources.lock.json',
  ...['openclaw','paperclipai'].flatMap(name=>
    ['package.json','package-lock.json'].map(file=>'upstream/npm/'+name+'/'+file))
]);
const optional=new Set([
  '启动局域网控制台.command','接入或启动执行机.command','配置手机提醒.command','配置执行机.command','配置远程入口.command',
  'ops/README.md','ops/Caddyfile','ops/Caddyfile.apps','ops/Caddyfile.mixed','ops/Caddyfile.wan',
  'ops/apps.yaml','ops/compose.yaml','ops/mixed.yaml','ops/prometheus.yml','ops/rustdesk.yaml',
  'ops/tls.yaml','ops/wan.yaml','ops/acceptance.mjs','ops/access.mjs','ops/lan-status.mjs',
  'ops/lan.mjs','ops/launchd.mjs','ops/ntfy.mjs','ops/onboard.mjs','ops/power-policy.mjs',
  'ops/worker-settings.mjs','integrations/Caddyfile.callbacks',
  'integrations/agent-cli.mjs','integrations/agent-client.mjs','integrations/channels.mjs',
  'integrations/chat.mjs','integrations/mcp.mjs','integrations/paperclip.mjs',
  'observability/README.md','observability/compose.yaml','observability/gateway.yaml',
  'observability/grafana/dashboards/clawpool.yaml','observability/grafana/datasources/prometheus.yaml',
  'observability/grafana/fleet.json','observability/litellm.yaml','observability/openclaw.example.json',
  'observability/prometheus.yml','observability/clawpool.rules.yml','observability/setup.mjs',
  'docs/api.md','docs/business.md','docs/worker-quickstart.md','docs/worker-management.md',
  'docs/docker-stack.md','docs/remote.md','docs/lan.md','docs/power.md','docs/delivery.md','docs/network.md','docs/mixed.md'
]);

export function runtimeFile(path){
  return required.has(path)||optional.has(path)||/^lib\/[a-z][a-z0-9-]*\.mjs$/.test(path)||
    /^web\/[a-z][a-z0-9-]*\.(css|js|html|png|svg|webmanifest)$/.test(path);
}

const sha256=data=>createHash('sha256').update(data).digest('hex');
export function isolatedEnv(home){
  return {PATH:process.env.PATH,HOME:home,TMPDIR:home,XDG_CACHE_HOME:join(home,'cache'),
    npm_config_cache:join(home,'npm-cache'),npm_config_update_notifier:'false',COPYFILE_DISABLE:'1'};
}

export function packPrivate(cwd=root){
  const git=(...args)=>execFileSync('git',args,{cwd,encoding:'utf8'});
  const commit=git('rev-parse','--verify','HEAD^{commit}').trim();
  const files=[];
  const cli='ops/npm-setup.mjs';
  for(const line of git('ls-tree','-rz',commit).split('\0')){
    const [meta,file]=line.split('\t');
    if(!runtimeFile(file)&&file!==cli)continue;
    if(!/^100(644|755) blob /.test(meta)||line!==meta+'\t'+file)throw Error('请核对打包文件类型 '+file);
    files.push(file);
  }
  for(const file of [...required,cli])if(!files.includes(file))throw Error('当前 Git 提交缺少 '+file);
  const tmp=join(cwd,'.local/tmp/npm55');
  mkdirSync(tmp,{recursive:true,mode:0o700});
  const home=mkdtempSync(join(tmp,'pack-'));
  try{
    const stage=join(home,'package'),runtime=join(stage,'runtime'),archive=join(home,'source.tar');
    const env=isolatedEnv(home);
    mkdirSync(runtime,{recursive:true});
    git('archive','--format=tar','--output='+archive,commit,'--',...files);
    execFileSync('tar',['-xf',archive],{cwd:runtime,env});
    const {name,version,description,engines,type,scripts,license}=JSON.parse(readFileSync(join(runtime,'package.json')));
    if(name!=='clawpool'||!/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/.test(version))throw Error('无效的名称或版本');
    const meta={name,version,private:true,type,description,engines,license};
    const notices=['LICENSE','NOTICE','THIRD_PARTY_NOTICES.md'];
    for(const file of notices)writeFileSync(join(stage,file),readFileSync(join(runtime,file)));
    const json=(path,value)=>writeFileSync(path,JSON.stringify(value,null,2)+'\n');
    const scriptNames=['start','worker','prepack','upstream','deps','verify:official','docker:stack'];
    json(join(runtime,'package.json'),{...meta,files:[],
      scripts:Object.fromEntries(scriptNames.map(key=>[key,scripts[key]]))});
    json(join(stage,'package.json'),{...meta,files:['runtime','clawpool.mjs','release.json',...notices],
      bin:{clawpool:'clawpool.mjs'}});
    renameSync(join(runtime,cli),join(stage,'clawpool.mjs'));
    writeFileSync(join(stage,'README.md'),readFileSync(join(runtime,'docs/npm-package.md')));
    const manifest=[];
    for(const path of files){
      if(path===cli)continue;
      // npm filters package-lock.json from archives. Restore its original name at setup.
      const stored=path.endsWith('/package-lock.json')?path+'.payload':path;
      if(path!==stored)renameSync(join(runtime,path),join(runtime,stored));
      manifest.push({path,stored,sha256:sha256(readFileSync(join(runtime,stored)))});
    }
    json(join(stage,'release.json'),{commit,version,files:manifest});
    const [result]=JSON.parse(execFileSync('npm',['pack','--offline','--ignore-scripts','--json',
      '--pack-destination',home],{cwd:stage,env,encoding:'utf8',timeout:60_000}));
    const expected=[...notices,'README.md','package.json','clawpool.mjs','release.json',...manifest.map(f=>'runtime/'+f.stored)];
    const filename=name+'-'+version+'.tgz';
    if(result.filename!==filename||result.files.map(f=>f.path).sort().join('\n')!==expected.sort().join('\n'))
      throw Error('npm 实际打包文件与清单不一致');
    const digest=sha256(readFileSync(join(home,filename)));
    const dest=join(cwd,'dist',filename);
    mkdirSync(join(cwd,'dist'),{recursive:true});
    writeFileSync(join(home,'checksum'),digest+'  '+filename+'\n');
    renameSync(join(home,filename),dest);
    renameSync(join(home,'checksum'),dest+'.sha256');
    console.log(commit+'\n'+digest+'  dist/'+filename);
    return dest;
  }finally{
    rmSync(home,{recursive:true,force:true});
  }
}

if(import.meta.main)packPrivate();
