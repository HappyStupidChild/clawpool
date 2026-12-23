// Separate process so a stalled filesystem cannot block request handling.
import {rehearse} from './rehearsal.mjs';
process.umask(0o077);
if(process.send)process.once('message',async({file,env})=>{
  const result=await rehearse(file,env);
  process.send(result,()=>process.disconnect());
});
