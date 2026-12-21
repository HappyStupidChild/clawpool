// Run explicitly after installing the pinned npm packages. Never touch a user's Gateway.
import {createMachine} from '../lib/machine.mjs';
import {mkdirSync,mkdtempSync,readFileSync,writeFileSync,rmSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {join,resolve,dirname,delimiter} from 'node:path';
import {createServer} from 'node:net';
import {once} from 'node:events';
import assert from 'node:assert/strict';

const root=resolve(import.meta.dirname,'..');
const temp=join(root,'.local','tmp');
mkdirSync(temp,{recursive:true,mode:0o700});
const home=mkdtempSync(join(temp,'official-'));
const state=join(home,'.openclaw');
const file=join(state,'openclaw.json');
const cli=id=>join(root,'upstream','npm',id,'node_modules','.bin',id);
const expected=id=>JSON.parse(readFileSync(join(root,'upstream','npm',id,'package.json'))).dependencies[id];
const env={HOME:home,TMPDIR:home,PATH:[dirname(process.execPath),'/usr/bin','/bin'].join(delimiter),
  OPENCLAW_STATE_DIR:state,OPENCLAW_CONFIG_PATH:file,WORKER_MANAGED:'1',WORKER_REMOVABLE:'reviewer'};
const call=(id,...args)=>execFileSync(cli(id),args,{env,cwd:home,timeout:60000,encoding:'utf8'}).trim();
// Reserve an unused port and close each probe immediately, so a live Gateway can never be contacted.
const unused=createServer(s=>s.destroy());
try{
  unused.listen(0,'127.0.0.1');
  await once(unused,'listening');
  mkdirSync(state,{mode:0o700});
  writeFileSync(file,JSON.stringify({gateway:{mode:'local',bind:'loopback',port:unused.address().port}}),{mode:0o600});
  assert.equal(call('paperclipai','--version'),expected('paperclipai'));
  assert.match(call('paperclipai','onboard','--help'),/--data-dir/);
  console.log('Paperclip CLI',expected('paperclipai'),'已核对版本和初始化命令');
  const machine=createMachine({id:'local-check',agents:['main','reviewer'],env,directory:home,
    executable:cli('openclaw'),identify:async()=>({})});
  const apply=async kind=>{
    const result=await machine.command({id:'local',kind,args:{agent:'reviewer'}});
    assert.equal(result.ok,true,kind+' '+result.message);
    assert.equal(machine.snapshot.version,expected('openclaw'));
    assert.equal(machine.snapshot.ready,false);
    const agents=JSON.parse(call('openclaw','agents','list','--json'));
    assert.deepEqual(agents.map(a=>a.id).sort(),kind==='agent.add'?['main','reviewer']:['main']);
    assert.deepEqual(machine.roster.sort(),agents.map(a=>a.id).sort());
    console.log('OpenClaw',machine.snapshot.version,kind,'已核对',machine.roster.join(', '));
  };
  await apply('agent.add');
  await apply('agent.remove');
  console.log('临时配置验证通过。未启动模型或业务 Gateway。');
}finally{
  unused.close();
  rmSync(home,{recursive:true,force:true});
}
