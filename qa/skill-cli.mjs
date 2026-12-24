// Optional compatibility check with a locally installed CLI. The CLI receives
// a new profile, no inherited credentials and a reserved loopback port that
// has no Gateway. Never invoke a model or load the operator's configuration.
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createServer} from 'node:net';
import {once} from 'node:events';
import {join,dirname,isAbsolute} from 'node:path';
import {writeFileSync,mkdirSync} from 'node:fs';
import assert from 'node:assert/strict';
import {skillFixture,first} from './skill-fixture.mjs';

const bin=process.argv[2];
assert(isAbsolute(bin),'请指定本机 OpenClaw CLI 的绝对路径');
const local=createServer(socket=>socket.destroy());
const f=skillFixture(),home=f.home,ctx=f.contexts[first];
try{
  local.listen(0,'127.0.0.1');await once(local,'listening');
  const state=join(home,'.openclaw'),config=join(state,'openclaw.json');
  mkdirSync(state,{mode:0o700});
  const port=local.address().port;
  writeFileSync(config,JSON.stringify({agents:{list:f.groups[first]},gateway:{mode:'local',port,bind:'loopback'}}),{mode:0o600});
  const env={HOME:home,TMPDIR:home,OPENCLAW_HOME:home,OPENCLAW_STATE_DIR:state,OPENCLAW_CONFIG_PATH:config,
    OPENCLAW_GATEWAY_PORT:String(port),XDG_CACHE_HOME:home,XDG_CONFIG_HOME:home,NODE_DISABLE_COMPILE_CACHE:'1',
    PATH:[dirname(process.execPath),dirname(bin),'/usr/bin','/bin'].join(':'),NO_COLOR:'1',CI:'1'};
  const cli=async args=>{
    const {stdout}=await promisify(execFile)(bin,args,{cwd:home,timeout:45000,maxBuffer:4*1024*1024,env});
    return stdout;
  };
  console.log((await cli(['--version'])).split('\n')[0]);
  ctx.json=async(...args)=>{
    assert.equal(args.slice(0,3).join(' '),'skills list --agent');
    const list=JSON.parse(await cli([...args,'--json']));
    assert.equal(list.workspaceDir,f.groups[first].find(a=>a.id===args[3]).workspace);
    return list;
  };
  f.publish();
  const check=async phase=>{
    const [n]=await f.pass('scan',[first],['main','qc']);
    const [a,b]=n.report.rows;
    assert.equal(a.phase,phase);assert.equal(b.phase,'missing');
    console.log('main',a.phase,'qc',b.phase);
  };
  await check('missing');await f.pass('install');await check('ready');await f.pass('remove');await check('missing');
}finally{
  local.close();f.close();
}
