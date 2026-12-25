// Local QA only. A progress sample, even the final one, cannot certify a run.
import {readFileSync,writeFileSync,renameSync,realpathSync,existsSync} from 'node:fs';
import {join,basename,dirname,resolve} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';

const hour=3600000,MiB=1024**2;
const mib=value=>Number.isFinite(value)?(value/MiB).toFixed(1)+' MiB':'未采集';
const when=t=>new Date(t).toISOString().slice(0,19).replace('T',' ')+' UTC';
export function soakReport(samples,result,now=Date.now()){
  const last=samples.at(-1);
  if(!last||last.mode!=='--72h'||!Number.isFinite(Date.parse(last.at)))throw Error('缺少有效的 72 小时负载样本');
  const failed=!!last.failure;
  const completed=!failed&&result?.mode==='--72h'&&result.outcome==='completed-72h'&&
    result.releaseVersion===last.releaseVersion&&result.elapsedMs>=72*hour&&result.jobs>=last.jobs&&
    result.beats>=last.beats&&result.cycles>=last.cycles&&result.lastHour>0&&result.firstHourAfterWarmup>0&&
    result.lastHour-result.firstHourAfterWarmup<64*MiB;
  const stale=now-Date.parse(last.at)>180000;
  const status=failed?'测试中止':completed?'通过':result?'结果不完整':stale?'采样中断，尚未验收':'采样中，尚未验收';
  const x=completed?result:last;
  const rows=[samples[0]];
  for(const s of samples)if(s.elapsedMs>=rows.at(-1).elapsedMs+hour)rows.push(s);
  if(x!==rows.at(-1))rows.push(x);
  const text=[
    '# ClawPool 持续负载记录','',
    '**'+status+'** · '+x.releaseVersion+' · 最近记录 '+when(x.at),'',
    '100 个模拟 Worker · 独立 SQLite · 本机回环 HTTP。仅记录测试进程。','',
    '| 运行时间 | 心跳 | 已确认任务 | 最慢一轮 | 常驻内存 | 数据库及日志 |',
    '| --- | --- | --- | --- | --- | --- |',
    ...rows.map(s=>'| '+[Math.floor(s.elapsedMs/60000)+' 分钟',s.beats,s.jobs,s.maxCycleMs+' ms',mib(s.rss),mib(s.dbBytes)].join(' | ')+' |'),'',
    '采样内存峰值 '+mib(x.peakRss)+'，数据库及日志较开始变化 '+mib(x.dbGrowthBytes)+'。','',
    completed?'预热后首小时平均常驻内存 '+mib(x.firstHourAfterWarmup)+'，末小时 '+mib(x.lastHour)+'。':
      '仅在 72 小时脚本完成覆盖率、内存、任务执行次数与数据库完整性检查并写出结果后标记通过。若上述时间超过三分钟未更新，请核对测试进程和最后一条采样。',''
  ].join('\n');
  return {text,completed,stop:failed||!!result||stale};
}

if(import.meta.main){
  const [path,flag,extra]=process.argv.slice(2);
  if(!path||extra||(flag&&flag!=='--watch'))throw Error('用法 node qa/soak-report.mjs 采样目录 [--watch]');
  const dir=realpathSync(resolve(path));
  if(dirname(dir)!==realpathSync(join(import.meta.dirname,'../.local/tmp'))||!/^soak-[\w-]+$/.test(basename(dir)))throw Error('请选择本项目负载脚本生成的隔离采样目录');
  for(;;){
    const data=readFileSync(join(dir,'samples.jsonl'),'utf8').split('\n');
    data.pop(); // Ignore a partial line being appended.
    const file=join(dir,'result.json');
    const report=soakReport(data.map(s=>JSON.parse(s)),existsSync(file)?JSON.parse(readFileSync(file,'utf8')):null);
    if(!flag){console.log(report.text);break;}
    const tmp=join(dir,'progress-'+process.pid+'.tmp');
    writeFileSync(tmp,report.text,{mode:0o600,flag:'wx'});
    renameSync(tmp,join(dir,'progress.md'));
    if(report.stop){if(!report.completed)process.exitCode=1;break;}
    await sleep(60_000);
  }
}
