import {mkdirSync,mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {execFileSync} from 'node:child_process';
import assert from 'node:assert/strict';
import {extract,capabilities} from '../lib/library-readers.mjs';
import {launchPhone} from './phone-browser.mjs';

const root=join(import.meta.dirname,'../.local/tmp');
mkdirSync(root,{recursive:true});
const tmp=mkdtempSync(join(root,'qa-kb-'));
let browser;
try{
  const part=(path,data)=>{
    mkdirSync(dirname(join(tmp,path)),{recursive:true});
    writeFileSync(join(tmp,path),data);
  };
  const fixture=dir=>execFileSync('zip',['-q','-r','-',dir],{cwd:tmp,env:{PATH:'/usr/bin:/bin',HOME:tmp,TMPDIR:tmp}});
  part('word/document.xml','<w:document><w:p><w:r><w:t>预算 &amp; 资料</w:t></w:r></w:p></w:document>');
  part('ppt/slides/slide2.xml','<a:p><a:t>结论</a:t></a:p>');
  part('ppt/slides/slide1.xml','<a:p><a:t>调研</a:t></a:p>');
  part('xl/sharedStrings.xml','<sst><si><t>金额</t></si></sst>');
  part('xl/worksheets/sheet1.xml','<sheetData><row><c t="s"><v>0</v></c><c><v>2500</v></c></row></sheetData>');
  assert.equal(await extract('预算.docx',fixture('word')),'预算 & 资料');
  assert.match(await extract('方案.pptx',fixture('ppt')),/调研\s+结论/);
  assert.match(await extract('明细.xlsx',fixture('xl')),/金额\t2500/);
  await assert.rejects(extract('错误.docx',Buffer.from('invalid')),/解析/);
  console.log('PASS DOCX / PPTX / XLSX');
  const {ocr,pdf}=capabilities(true);
  if(ocr||pdf){
    browser=await launchPhone(tmp);
    const p=await browser.newPage({viewport:{width:1200,height:240}});
    await p.route('**/*',r=>r.abort());
    await p.setContent('<html><body style="font:64px Arial;padding:60px">ACME EXPENSE POLICY</body></html>');
    if(ocr)assert.match(await extract('policy.png',await p.screenshot(),'eng'),/EXPENSE POLICY/);
    if(pdf)assert.match(await extract('policy.pdf',await p.pdf({width:'1200px',height:'240px'})),/EXPENSE POLICY/);
  }
  console.log('OCR',ocr?'PASS':'unavailable','PDF',pdf?'PASS':'unavailable');
}finally{
  await browser?.close();
  rmSync(tmp,{recursive:true,force:true});
}
