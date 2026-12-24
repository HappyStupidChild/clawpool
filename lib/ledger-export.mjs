import {check} from './pool.mjs';

const columns={
  reported:'已回传',succeeded:'成功',failed:'失败',uncertain:'结果不明',unreported:'未回传',
  legacy:'无领取快照',priced:'已计价',unpriced:'未计价',tokens:'完整 Token',knownTokens:'已知 Token',
  costUsd:'完整预估 USD',knownCostUsd:'已估部分 USD'
};
const groups={department:'部门',agent:'智能体',node:'设备',model:'模型',source:'来源',app:'应用',capability:'应用能力'};
const filters=[...Object.keys(groups),'quality'];
export function cell(value){
  if(value==null)return '';
  if(typeof value==='number')return String(value);
  // Keep user labels as data even in spreadsheet applications which treat
  // an initial operator after whitespace as the start of a formula.
  let text=String(value);
  if(/^[\p{Cc}\p{Cf}\s]*[=+\-@＝＋－＠]|^[\t\r\n]/u.test(text))text="'"+text;
  return '"'+text.replaceAll('"','""')+'"';
}

function csv(report,scope){
  const {zone,month,group,items,summary,generatedAt}=report;
  const fields=Object.keys(columns);
  const heading=['月份','时区','导出时间 UTC','分组','行类型','分组值','筛选条件',...Object.values(columns)];
  const metadata=[month,zone,new Date(generatedAt).toISOString(),groups[group]];
  const selection=JSON.stringify(scope);
  const line=(type,key,r)=>[...metadata,type,key,selection,...fields.map(f=>r[f])];
  const rows=[heading,line('合计','',summary),...items.map(row=>line('明细',row.key,row))];
  return '\uFEFF'+rows.map(row=>row.map(cell).join(',')).join('\r\n')+'\r\n';
}

export function exportLedger(ledger,access,user,params,body){
  check(user.role==='admin' && access.identity(user.id)?.role==='admin','仅管理员可导出月报',403);
  check(body && Object.keys(body).length===1 && ['json','csv'].includes(body.format),'请选择 CSV 或 JSON 格式');
  check(!params.has('page'),'导出包含所有匹配分组，请去掉页码');
  const report=ledger.report(params,{all:true});
  const {page, ...data}=report;
  const selection=Object.fromEntries(filters.filter(k=>params.has(k)).map(k=>[k,params.get(k)]));
  const json=body.format==='json';
  const content=json?JSON.stringify({...data,filters:selection},null,2)+'\n':csv(report,selection);
  const filename='ClawPool-'+data.month+'-'+data.group+'.'+body.format;
  access.audit(user,'导出用量月报',filename+' / '+data.total);
  return {filename,mime:json?'application/json':'text/csv',content};
}
