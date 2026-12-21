import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, statSync, rmSync, linkSync, symlinkSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import { configureWorker } from '../ops/worker-settings.mjs';

function fixture(t) {
  mkdirSync('.local/tmp', { recursive: true });
  const directory = resolve(mkdtempSync('.local/tmp/settings-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = directory + '/mini.env';
  const token = randomBytes(32).toString('base64url');
  const original = `# local comment
POOL_URL=https://192.168.1.50:9443
WORKER_TOKEN=${token}
WORKER_ID=mini
AGENTS=main
TAGS=web
SLOTS=2
EXTRA_DEFAULT=preserved
`;
  writeFileSync(path, original, { mode: 0o600 });
  const read = () => readFileSync(path, 'utf8');
  const env = () => parseEnv(read());
  const capture = [];
  const run = async (answers, verify) => {
    capture.length = 0;
    const result = await configureWorker({ directory,
      ask: q => { capture.push(q); return answers.shift(); },
      print: s => capture.push(s),
      verify: verify || (() => { throw Error('Should not attempt network access'); }),
    });
    assert.ok(!capture.join('').includes(token));
    return result;
  };
  return { directory, path, token, original, read, env, run, capture };
}

test('local settings safely enable, reconfigure and clear management without exposing secrets', async t => {
  const { run, env, path, token, read } = fixture(t);
  assert.equal(await run(['mini','1','example/model','notes','editor','2026.12.14','启用 mini']), true);
  assert.equal(env().WORKER_MANAGED, '1');
  assert.equal(env().WORKER_SKILLS, 'notes');
  assert.equal(env().WORKER_MODELS, 'example/model');
  assert.equal(statSync(path).mode & 0o777, 0o600);
  assert.equal(await run(['mini','4','main,editor','-','3','保存 mini']), true);
  assert.equal(env().AGENTS, 'main,editor');
  assert.equal(env().TAGS, '');
  assert.equal(env().SLOTS, '3');
  assert.equal(await run(['mini','5','status,autorestart','电源 mini']),true);
  assert.equal(env().WORKER_POWER,'status,autorestart');
  await assert.rejects(run(['mini','5','shell']));
  assert.equal(await run(['mini','2','关闭 mini']), true);
  assert.equal(env().WORKER_POWER,'');
  await assert.rejects(run(['mini','5']));
  assert.equal(env().WORKER_MANAGED, '0');
  assert.equal(env().WORKER_MODELS, '');
  assert.equal(env().WORKER_SKILLS, '');
  assert.equal(env().WORKER_REMOVABLE, '');
  assert.equal(env().WORKER_UPGRADES, '');
  assert.equal(env().EXTRA_DEFAULT, 'preserved');
  assert.ok(env().WORKER_TOKEN === token);
  assert.ok(read().includes('# local comment'));
});

test('dispatch consent is explicit, separate from management and reversible without replacing credentials', async t => {
  const {run,env,read,original,capture,token,path} = fixture(t);
  for (const ceiling of ['1','0','65','-4','2.5','4\nEXTRA=1']) {
    await assert.rejects(run(['mini','7',ceiling]), /可调上限必须/);
  }
  await assert.rejects(run(['mini','7','6','yes']), /请输入 1 或 0/);
  assert.equal(await run(['mini','7','6','1','保存 mini']),false);
  assert.equal(read(),original);
  assert.equal(await run(['mini','7','6','1','授权 mini']),true);
  assert.match(capture.join(''),/单个 --env-file=.*下一轮探测和心跳/);
  assert.match(capture.join(''),/超过 256 个时回退/);
  assert.match(capture.join(''),/6（固定上限）.*全部现有和未来智能体/);
  assert.equal(env().WORKER_SLOT_CEILING,'6');
  assert.equal(env().WORKER_FOLLOW_AGENTS,'1');
  assert.equal(env().SLOTS,'2');
  assert.equal(env().AGENTS,'main');
  assert.equal(env().WORKER_MANAGED,undefined);
  const enabled = read();
  assert.equal(await run(['mini','7','','','授权 mini']),true);
  assert.equal(read(),enabled);
  assert.equal(await run(['mini','7','-','0','授权 mini']),true);
  assert.equal(env().WORKER_SLOT_CEILING,'');
  assert.equal(env().WORKER_FOLLOW_AGENTS,'0');
  assert.equal(env().WORKER_TOKEN,token);
  assert.equal(env().EXTRA_DEFAULT,'preserved');
  assert.equal(statSync(path).mode & 0o777,0o600);
});

test('the list editor honors the local ceiling and describes fallback and restricted management', async t => {
  const {run,env,read,capture}=fixture(t);
  assert.equal(await run(['mini','1','','','','','启用 mini']),true);
  assert.equal(await run(['mini','7','2','','授权 mini']),true);
  assert.equal(env().WORKER_FOLLOW_AGENTS,'0');
  const before=read();
  await assert.rejects(run(['mini','4','main,qc','','3','保存 mini']),/选项 7/);
  assert.equal(read(),before);
  assert.equal(await run(['mini','7','64','1','授权 mini']),true);
  assert.equal(await run(['mini','4','main,qc','','64','保存 mini']),true);
  assert.match(capture.join(''),/手动名单仅用于回退/);
  assert.match(capture.join(''),/受限管理可操作的智能体范围/);
  assert.equal(env().SLOTS,'64');
  assert.equal(env().WORKER_SLOT_CEILING,'64');
  assert.equal(env().WORKER_FOLLOW_AGENTS,'1');
  assert.equal(env().AGENTS,'main,qc');
  assert.equal(env().WORKER_MANAGED,'1');
  assert.equal(await run(['mini','7','-','0','授权 mini']),true);
  assert.equal(await run(['mini','4','','','1','保存 mini']),true);
  assert.equal(env().SLOTS,'1');
  assert.equal(env().WORKER_SLOT_CEILING,'');
  assert.equal(env().AGENTS,'main,qc');
});

test('macOS Worker launchers discard ambient dispatch permissions before starting node', () => {
  for (const launcher of ['ops/mac-start.command','执行机控制台.command','接入或启动执行机.command']) {
    const script = readFileSync(launcher,'utf8');
    for (const variable of ['WORKER_SLOT_CEILING','WORKER_FOLLOW_AGENTS']) {
      const at=script.search(new RegExp('^unset .*\\b'+variable+'\\b','m'));
      assert.ok(at>=0 && at<script.indexOf('node '), launcher+' '+variable);
    }
  }
});

test('path traversal, links, injected values and cancelled edits leave the original untouched', async t => {
  const { directory, path, run, read, original } = fixture(t);
  await assert.rejects(run(['../mini','1']));
  await assert.rejects(run(['server','1']));
  await assert.rejects(run(['mini','1','model/no\nOTHER=override']));
  assert.equal(await run(['mini','2','cancel']), false);
  symlinkSync(path, directory + '/other.env');
  await assert.rejects(run(['other','2','关闭 other']));
  linkSync(path, directory + '/linked.env');
  await assert.rejects(run(['mini','2','关闭 mini']));
  assert.ok(read() === original);
});

test('endpoint change requires HTTPS, independent host confirmation and verified TLS with the selected CA', async t => {
  const { run, env, read, original, token, directory } = fixture(t);
  const target = 'https://workers.example.com';
  const answers = ['mini','3',target,'1','workers.example.com','切换 mini'];
  await assert.rejects(run(['mini','3','http://127.0.0.1:4310']));
  await assert.rejects(run(['mini','3','https://user:password@example.com']));
  await assert.rejects(run(['mini','3',target,'1','wrong.example.com']));
  await assert.rejects(run([...answers], () => { throw Error('Invalid TLS'); }));
  assert.ok(read() === original);
  writeFileSync(directory + '/root.crt', 'fixture-private-ca');
  let seen = 0;
  const verify = (...params) => {
    assert.equal(params.length, 2);
    assert.equal(params[0].origin, target);
    assert.equal(params[1], undefined);
    seen++;
  };
  assert.equal(await run([...answers.slice(0,-1), 'cancel'], verify), false);
  assert.ok(read() === original);
  assert.equal(await run(answers, verify), true);
  assert.equal(seen, 2);
  assert.equal(env().POOL_URL, target);
  assert.equal(env().WORKER_INTERNAL_CA, '0');
  assert.ok(env().WORKER_TOKEN === token);
  assert.equal(await run(['mini','3','https://192.168.1.51:9443','2','192.168.1.51:9443','切换 mini'], (url, ca) => {
    assert.equal(url.hostname, '192.168.1.51');
    assert.equal(ca.toString(), 'fixture-private-ca');
  }), true);
  assert.equal(env().WORKER_INTERNAL_CA, '1');
});

test('durable result delivery is local, deliberate and independent of management grants', async t => {
  const {run,read,env,original}=fixture(t);
  await assert.rejects(run(['mini','6','true']));
  assert.equal(await run(['mini','6','0','取消']),false);
  assert.equal(read(),original);
  for(const value of ['0','1']) {
    assert.equal(await run(['mini','6',value,'补传 mini']),true);
    assert.equal(env().WORKER_OUTBOX,value);
    assert.equal(env().WORKER_MANAGED,undefined);
    assert.equal(env().POOL_URL,'https://192.168.1.50:9443');
  }
});

test('local skill grants accept Chinese names and preserve existing grants on invalid edits',async t=>{
  const {run,env}=fixture(t);
  const grants='notes,市场调研,摘要.写作';
  assert.equal(await run(['mini','1','example/model',grants,'editor','2026.12.14','启用 mini']),true);
  assert.equal(env().WORKER_SKILLS,grants);
  await assert.rejects(run(['mini','1','','notes,../调研']));
  assert.equal(env().WORKER_SKILLS,grants);
});
