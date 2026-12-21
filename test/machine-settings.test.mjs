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
  const run = async (answers, verify) => {
    const capture = [];
    const result = await configureWorker({ directory,
      ask: q => { capture.push(q); return answers.shift(); },
      print: s => capture.push(s),
      verify: verify || (() => { throw Error('Should not attempt network access'); }),
    });
    assert.ok(!capture.join('').includes(token));
    return result;
  };
  return { directory, path, token, original, read, env, run };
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
