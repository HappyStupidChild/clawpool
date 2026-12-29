// Disposable real controller and local panel. Only OpenClaw's read-only probes are fixtures.
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {copyFileSync,cpSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {parseEnv} from 'node:util';
import {createPoolServer} from '../lib/http.mjs';

export async function workerFixture({withPolicy=false,...options}={}){
  const root=join(import.meta.dirname,'..'), temp=join(root,'.local/tmp');
  mkdirSync(temp,{recursive:true,mode:0o700});
  const home=mkdtempSync(join(temp,'worker-panel-'));
  const previous={HOME:process.env.HOME,PATH:process.env.PATH,TMPDIR:process.env.TMPDIR};
  const admin=randomBytes(32).toString('hex');
  const {server}=createPoolServer({admin,workers:{},file:':memory:',accountingEnv:{},recoveryEnv:{}});
  let panel;
  async function close(){
    panel?.close();
    if(server.listening)await new Promise(resolve=>server.close(resolve));
    for(const [key,value] of Object.entries(previous)){
      if(value===undefined)delete process.env[key];else process.env[key]=value;
    }
    rmSync(home,{recursive:true,force:true,maxRetries:5});
  }
  try{
    for(const path of ['ops','lib','bin','workspace'])mkdirSync(join(home,path),{mode:0o700});
    for(const name of ['ops/worker-panel','ops/worker-permission','ops/worker-preflight','ops/login-agent','lib/worker-network','lib/worker-share','lib/remote-contract','lib/remote-local','lib/dispatch-settings','ops/worker-settings','ops/onboard','ops/enroll','lib/machine','lib/managed-operations','lib/worker-delegation','lib/worker-management','lib/protocol','lib/startup']){
      copyFileSync(join(root,name+'.mjs'),join(home,name+'.mjs'));
    }
    if(withPolicy){
      for(const name of ['claw-config','mac-settings','device-settings','device-policy']){
        const relative='lib/'+name+'.mjs';
        copyFileSync(join(root,relative),join(home,relative));
      }
      writeFileSync(join(home,'sample.json'),JSON.stringify({models:{providers:{}}}),{mode:0o600});
    }
    cpSync(join(root,'ops/worker-ui'),join(home,'ops/worker-ui'),{recursive:true});
    writeFileSync(join(home,'bin/openclaw'),`#!/bin/sh
set -eu
test -z "\${WORKER_TOKEN:-}"
case "$*" in
  'config file --json') test -f "$HOME/sample.json"; printf '{"path":"%s/sample.json"}\\n' "$HOME";exit 0;;
  'models status --json') test -f "$HOME/sample.json"; echo '{"auth":{"providers":[]}}';exit 0;;
esac
test "$OPENCLAW_CONFIG_READONLY" = 1
case "$*" in
  '--version') echo 'OpenClaw 2026.12.14';;
  'update status --json') echo '{"releaseStatus":{"split":false,"cli":{"version":"2026.12.14"},"gateway":{"kind":"responding","version":"2026.12.14"}},"update":{"registry":{"latestVersion":"2026.12.14"}}}';;
  'agent --help') printf '%s\\n' ' --message-file <path>' ' --session-key <name>' ' --timeout <seconds>' ' --json';;
  'agents list --json') echo '[{"id":"main","identityName":"主助理","workspace":"${join(home,'workspace')}","isDefault":true},{"id":"qc","name":"质量检查","model":{"primary":"example/quality"},"workspace":"private-path"}]';;
  'health --timeout 5000 --json') echo '{"ok":true}';;
  *) exit 23;;
esac
`,{mode:0o700});
    Object.assign(process.env,{HOME:home,PATH:join(home,'bin')+':'+previous.PATH,TMPDIR:home});
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    const url='http://127.0.0.1:'+server.address().port;
    const id='mini-test';
    const settings={agents:['main'],tags:['office'],slots:2};
    async function api(path,body){
      const r=await fetch(url+'/api/'+path,{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+admin},
        body:JSON.stringify(body),redirect:'error'});
      if(!r.ok)throw Error('Fixture '+path+' '+r.status);
      return r.json();
    }
    const fields={ids:[id],expected:settings};
    const {revision}=await api('invitations/preview',fields);
    const {invitations:[{code}]}=await api('invitations',{...fields,revision,confirm:true,replace:false});
    panel=await (await import(join(home,'ops/worker-panel.mjs'))).startPanel({volumeSource:()=>[],...options});
    const config={format:'clawpool-worker-v1',id,url,...settings,internal:false};
    const file=join(home,'ops',id+'.env');
    return {panel,config,code,home,file,read:()=>parseEnv(readFileSync(file,'utf8')),close};
  }catch(e){await close();throw e}
}
