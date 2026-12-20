// All boundaries use the controller's clock, in Unix milliseconds. The
// expiry instant is excluded, matching the startup check in planListeners.
const day=86400000;
export function certificateStatus({validFrom,validTo},now){
  if(now<validFrom)return 'notYetValid';
  const left=validTo-now;
  if(left<=0)return 'expired';
  if(left<=7*day)return 'critical';
  return left<=30*day?'warning':'ok';
}

const kinds=['WORKER','APP','MOBILE'];
// Copy only public metadata from the listener plan. Never retain the plan,
// which also contains closures over the private keys and certificate chain.
export function publicCertificates(items){
  if(!Array.isArray(items)||items.length>kinds.length)throw Error('入口证书列表无效');
  const seen=new Set();
  return Array.from(items,item=>{
    const {kind,validFrom,validTo,scope,nameMatches,sharedWith=[]}=item||{};
    if(!kinds.includes(kind)||seen.has(kind)||!['direct','separate','unpublished'].includes(scope)||
      (scope==='direct'?typeof nameMatches!=='boolean':nameMatches!==null)||
      ![validFrom,validTo].every(t=>Number.isSafeInteger(t)&&Math.abs(t)<=8640000000000000)||
      validFrom>=validTo||!Array.isArray(sharedWith)||
      [...sharedWith].some(k=>k===kind||!kinds.includes(k)||!items.some(c=>c?.kind===k)))
      throw Error('入口证书元数据无效');
    seen.add(kind);
    return {kind,validFrom,validTo,scope,nameMatches,sharedWith:[...new Set(sharedWith)]};
  });
}
