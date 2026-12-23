// Restart each epoch with a fresh process, state directory and PostgreSQL session.
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {configuration} from './postgres.mjs';
process.umask(0o077);
const base=process.env.CLAWPOOL_HA_DIR;
configuration();
mkdirSync(base,{recursive:true,mode:0o700});
let child,stopping=false;
for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>{
  stopping=true;
  child?.kill('SIGTERM');
});
let backoff=2500;
while(!stopping){
  const dir=mkdtempSync(join(base,'run-')),started=Date.now();
  try{
    child=spawn(process.execPath,[join(import.meta.dirname,'../server.mjs')],{
      env:{...process.env,CLAWPOOL_HA_DIR:dir},stdio:['ignore','inherit','inherit']});
    const [code,signal]=await once(child,'exit');
    child=null;
    if(!stopping&&code!==75&&!signal){process.exitCode=code||1;break;}
  }finally{rmSync(dir,{recursive:true,force:true,maxRetries:4});}
  if(stopping)break;
  if(Date.now()-started>30000)backoff=2500;
  await delay(backoff+Math.random()*500);
  backoff=Math.min(15000,2*backoff);
}
