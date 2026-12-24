import {createHash} from 'node:crypto';
import {atom,version,documentText,plain,protectedText} from './remote-contract.mjs';

export const skillId=s=>typeof s==='string'&&/^cp-[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(s)&&s.length<=56;
export const exact=(v,keys)=>!!v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
export const label=(s,n)=>plain(s,n)&&!!s.trim()&&s===s.trim()&&!protectedText(s);
export const edition=n=>Number.isSafeInteger(n)&&n>0&&n<=1000000;
export const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
export function skillText({slug,description,body}){
  return '---\nname: '+slug+'\ndescription: '+JSON.stringify(description)+'\n---\n\n'+body+'\n';
}
export function validSkill(s){
  return skillId(s?.slug)&&label(s.description,320)&&documentText(s.body)&&s.body.trim()===s.body&&!!s.body&&
    !/^---\s*(?:\n|$)/.test(s.body)&&!/\r|\p{Cf}|<!-- clawpool:/u.test(s.body)&&Buffer.byteLength(skillText(s))<=32768;
}
export const payloadValid=s=>exact(s,['slug','version','description','body','checksum'])&&validSkill(s)&&edition(s.version)&&sha(skillText(s))===s.checksum;
export const agentList=a=>Array.isArray(a)&&a.length>=1&&a.length<=8&&a.every(atom)&&new Set(a).size===a.length;
export const validMarketQuery=q=>exact(q,['slug','agents'])&&skillId(q.slug)&&agentList(q.agents);
export function marketAction(d){
  if(d?.topic!=='market'||!validMarketQuery(d.query)||!version(d.fingerprint)||!version(d.revision))return false;
  if(d.op==='scan')return d.refs===undefined&&d.value===undefined;
  return Array.isArray(d.refs)&&d.refs.length===d.query.agents.length&&d.refs.every(version)&&
    (d.op==='remove'?d.value===undefined:d.op==='install'&&payloadValid(d.value)&&d.value.slug===d.query.slug);
}
export function marketInventory(v,q){
  return exact(v,['rows'])&&validMarketQuery(q)&&Array.isArray(v.rows)&&v.rows.length===q.agents.length&&
    v.rows.every((r,i)=>exact(r,['agent','ref','phase','installed','checksum'])&&r.agent===q.agents[i]&&version(r.ref)&&
      (['missing','conflict','unavailable'].includes(r.phase)?r.installed===0&&r.checksum==='':
        ['ready','blocked','unlisted'].includes(r.phase)&&edition(r.installed)&&version(r.checksum)));
}
