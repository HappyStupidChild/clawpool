import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { createMachine } from '../lib/machine.mjs';
import { startWorker } from '../lib/worker.mjs';

function fixture(t, managed = true) {
  mkdirSync('.local/tmp', { recursive: true });
  const directory = resolve(mkdtempSync('.local/tmp/machine-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = directory + '/openclaw.json';
  writeFileSync(path, '{"token":"private-value"}', { mode: 0o600 });
  const calls = [];
  const state = {
    active: true, port: 'free', invalid: false, version: '2026.12.14', model: 'demo/mini',
    agents: [{ id: 'main', isDefault: true }, { id: 'private', model: 'demo/another' }],
    skills: [{ name: 'notes', disabled: true, apiToken: 'private-value' }],
  };
  // No external process or system Gateway is involved.
  async function runFile(command, args, { env, shell }) {
    assert.equal(command, 'openclaw');
    assert.equal(shell, false);
    assert.ok(!env.WORKER_TOKEN && !env.ADMIN_TOKEN);
    calls.push(args);
    const [cmd, verb, key, value] = args;
    const json = x => ({ stdout: JSON.stringify(x) });
    if (cmd === '--version') return { stdout: 'OpenClaw ' + state.version + ' (example)' };
    if (cmd === 'health') return json({ ok: state.active, private: 'private-value' });
    if (cmd === 'gateway') {
      if (verb === 'status') return json({ port: { status: state.port } });
      state.active = verb !== 'stop';
    } else if (cmd === 'models') {
      if (verb === 'status') return json({ defaultModel: state.model, auth: 'private-value' });
      state.model = key;
    } else if (cmd === 'agents') {
      if (verb === 'list') return json(state.agents);
      if (verb === 'add') state.agents.push({ id: key, model: args.at(-1) });
    } else if (cmd === 'skills') return json({ skills: state.skills });
    else if (cmd === 'config') {
      if (verb === 'file') return json({ path });
      if (verb === 'get') return json({ model: 'demo/mini' });
      if (verb === 'unset') state.agents = state.agents.filter(a => !key.endsWith('.' + a.id));
      if (verb === 'set' && key.startsWith('skills.')) state.skills[0].disabled = value === 'false';
      if (verb === 'validate' && (state.invalid || !env.OPENCLAW_CONFIG_PATH)) throw Error('private-value');
    } else if (cmd === 'update') state.version = key;
    else throw Error('Unexpected command');
    return json({ ok: true });
  }
  const machine = createMachine({
    id: 'mini', agents: ['main','editor'], directory, runFile,
    env: {
      HOME: directory, WORKER_TOKEN: 'private-value', ADMIN_TOKEN: 'private-value',
      WORKER_MANAGED: managed ? '1' : '0', WORKER_MODELS: 'demo/large', WORKER_SKILLS: 'notes',
      WORKER_UPGRADES: '2026.12.12,2026.12.16', WORKER_REMOVABLE: 'editor',
    },
    identify: async () => ({ fingerprint: 'f'.repeat(64), hostname: 'fixture', chip: 'cpu', cores: 8, os: 'test', ramGB: 16 }),
  });
  const send = (kind, args = {}) => machine.command({ id: randomUUID(), kind, args });
  return { machine, send, state, calls, path, directory };
}

test('inventory reports detected agents but only admits local grants and healthy sessions', async t => {
  const { machine, send, state, calls } = fixture(t, false);
  const current = await machine.refresh();
  assert.equal(current.ready, true);
  assert.equal(current.managed, false);
  assert.equal(current.version, '2026.12.14');
  assert.equal(current.model, 'demo/mini');
  assert.deepEqual(current.agents.map(a => a.id), ['main','private']);
  assert.deepEqual(machine.roster, ['main']);
  assert.deepEqual(current.skills, [{ name: 'notes', enabled: false, eligible: null }]);
  state.skills = [
    { name: 'notes', disabled: false, eligible: false },
    { name: 'docs', disabled: false, eligible: true },
  ];
  assert.deepEqual((await machine.refresh()).skills, [
    { name: 'notes', enabled: true, eligible: false },
    { name: 'docs', enabled: true, eligible: true },
  ]);
  assert.ok(!JSON.stringify(current).includes('private-value'));
  assert.equal((await send('gateway.stop')).ok, false);
  assert.equal((await send('backup')).ok, false);
  assert.equal((await send('probe')).ok, true);
  assert.ok(calls.every(([cmd]) => !['gateway','config','update'].includes(cmd)));
  state.active = false;
  assert.equal((await machine.refresh()).ready, false);
  state.active = true;
  state.agents = [{ id: 'private' }];
  assert.equal((await machine.refresh()).ready, false);
  assert.deepEqual(machine.roster, []);
});

test('local management allowlists reject arbitrary commands, data deletion and downgrades', async t => {
  const { send, calls } = fixture(t);
  for (const [kind, args] of [
    ['shell', { cmd: 'whoami' }], ['gateway.start', { options: '--force' }],
    ['model.set', { model: 'unknown/model' }], ['model.set', { model: 'demo/large', agent: 'private' }],
    ['agent.remove', { agent: 'main' }], ['agent.remove', { agent: 'private' }],
    ['agent.add', { agent: '../editor' }], ['skill.enable', { skill: 'notes.env' }],
    ['upgrade', { version: 'latest' }], ['upgrade', { version: '2026.12.12' }],
    ['restore', { backup: '../../config' }],
  ]) assert.equal((await send(kind, args)).ok, false, kind);
  assert.ok(calls.every(([, verb]) => !['set','add','unset','restart','start'].includes(verb)));
  assert.ok(calls.every(([cmd]) => !['update','config'].includes(cmd)));
});

test('approved actions use fixed CLI arguments and refresh the discovered agent intersection', async t => {
  const { machine, send, calls } = fixture(t);
  for (const [kind, args] of [
    ['gateway.restart'], ['model.set', { model: 'demo/large' }],
    ['agent.add', { agent: 'editor', model: 'demo/large' }],
    ['model.set', { model: 'demo/large', agent: 'editor' }],
    ['skill.enable', { skill: 'notes' }], ['upgrade', { version: '2026.12.16' }],
  ]) assert.equal((await send(kind, args)).ok, true, kind);
  assert.deepEqual(machine.roster, ['main','editor']);
  assert.equal(machine.snapshot.skills[0].enabled, true);
  assert.equal(machine.snapshot.version, '2026.12.16');
  assert.deepEqual(calls.find(a => a[0] === 'update'), ['update','--tag','2026.12.16','--no-restart','--yes','--json']);
  assert.ok(calls.some(a => a[2] === 'agents.entries.editor.model' && a[4] === '--strict-json'));
  assert.equal((await send('agent.remove', { agent: 'editor' })).ok, true);
  assert.ok(calls.some(a => a.join(' ') === 'config unset agents.entries.editor'));
  assert.ok(!calls.some(a => a.includes('delete')));
  assert.deepEqual(machine.roster, ['main']);
});

test('config restoration requires free port, stopped gateway, local verified backup and CLI validation', async t => {
  const { machine, send, state, path, directory } = fixture(t);
  const original = readFileSync(path, 'utf8');
  assert.equal((await send('backup')).ok, true);
  const backup = machine.snapshot.backups[0];
  const local = directory + '/.local/config-backups/mini/' + backup;
  assert.equal(statSync(local).mode & 0o777, 0o600);
  writeFileSync(path, '{}');
  assert.equal((await send('restore', { backup })).ok, false);
  assert.equal((await send('gateway.stop')).ok, true);
  state.port = 'busy';
  assert.equal((await send('restore', { backup })).ok, false);
  state.port = 'free';
  state.invalid = true;
  const failed = await send('restore', { backup });
  assert.equal(failed.ok, false);
  assert.ok(!failed.message.includes('private-value'));
  assert.equal(readFileSync(path, 'utf8'), '{}');
  state.invalid = false;
  assert.equal((await send('restore', { backup })).ok, true);
  assert.equal(readFileSync(path, 'utf8'), original);
  writeFileSync(local, '{"body":"corrupt"}');
  assert.equal((await send('restore', { backup })).ok, false);
  assert.equal(readFileSync(path, 'utf8'), original);
});

test('heartbeat repeats a receipt until acknowledged, with one simulated action per instance', async t => {
  const receipts = [];
  const instances = new Set();
  const op = { id: randomUUID(), kind: 'backup', args: {} };
  let snapshots = 0;
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks));
    instances.add(body.instance);
    const data = { ok: true };
    if (req.url.endsWith('claim')) data.job = null;
    else {
      assert.equal(body.machine.managed, true);
      assert.equal(body.machine.skills[0].eligible, true);
      assert.match(body.machine.error, /模拟/);
      snapshots = body.machine.backups.length;
      if (body.receipt) {
        receipts.push(body.receipt);
        if (receipts.length >= 2) data.ack = body.receipt.id;
      } else if (!receipts.length) data.command = op;
    }
    res.end(JSON.stringify(data));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const worker = startWorker({ id: 'demo', token: 'x'.repeat(32), url: 'http://127.0.0.1:' + server.address().port,
    mock: true, agents: ['main'], slots: 1, heartbeatMs: 20, intervalMs: 10 });
  t.after(async () => {
    await worker.stop();
    await new Promise(resolve => server.close(resolve));
  });
  for (let i = 0; i < 150 && receipts.length < 2; i++) await sleep(20);
  assert.equal(snapshots, 1);
  assert.equal(receipts.length, 2);
  assert.equal(receipts[0].ok, true);
  assert.equal(receipts[0].id, op.id);
  assert.deepEqual(receipts[0], receipts[1]);
  assert.equal(instances.size, 1);
  assert.match([...instances][0], /^[0-9a-f-]{36}$/);
});
