import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createLom } from '../lib/lom.mjs';

const env = { NANOMDM_URL: 'https://mdm.example.test:9443', NANOMDM_KEY: 'fixture-key-not-for-production' };
const config = {
  provider: 'nanomdm', controller: '00006030-0012000000000000', fingerprint: 'a'.repeat(64),
  dns: 'mac-01.lom.example.test', ipv6: ['fe80::d00:1','fe80::d00:2'],
};
const field = (plist, key) => plist.split('<key>' + key + '</key><string>')[1]?.split('</string>')[0];
const confirm = opts => ({
  request_type: 'LOMDeviceRequest', command_uuid: field(opts.body, 'CommandUUID'),
  status: { [config.controller]: { push_result: randomUUID() } },
});

test('LOM only submits a single PowerON plist to the authorized controller, no device or account calls', async () => {
  let calls = 0, request;
  const lom = createLom(env, async (url, opts) => {
    calls++;
    request = { url, ...opts };
    return Response.json(confirm(opts));
  });
  assert.equal(lom.validate(config), true);
  assert.equal(calls, 0);
  const result = await lom.start(config);
  assert.equal(calls, 1);
  assert.equal(request.url, env.NANOMDM_URL + '/v1/enqueue/' + config.controller);
  assert.equal(request.method, 'PUT');
  assert.equal(request.redirect, 'error');
  assert.ok(request.signal instanceof AbortSignal);
  assert.equal(request.headers.authorization, 'Basic ' + Buffer.from('nanomdm:' + env.NANOMDM_KEY).toString('base64'));
  assert.equal(field(request.body, 'RequestType'), 'LOMDeviceRequest');
  assert.equal(field(request.body, 'DeviceRequestType'), 'PowerON');
  assert.equal(field(request.body, 'DeviceDNSName'), config.dns);
  assert.equal(field(request.body, 'CommandUUID'), result.commandUUID);
  assert.equal(field(request.body, 'DeviceRequestUUID'), result.deviceRequestUUID);
  assert.notEqual(result.deviceRequestUUID, result.commandUUID);
  assert.equal(request.body.match(/DeviceRequestType/g).length, 1);
  assert.ok(request.body.includes('<key>SecondaryIPv6AddressList</key><array/>'));
  assert.ok(config.ipv6.every(ip => request.body.includes('<string>' + ip + '</string>')));
  assert.ok(!request.body.includes(env.NANOMDM_KEY) && !request.body.includes(config.fingerprint));
  assert.ok(!request.body.includes('PowerOFF') && !request.body.includes('Reset'));
  const second = await lom.start({ ...config, ipv6: 'fe80::1', secondaryIpv6: ['fe80::2'] });
  assert.notEqual(second.commandUUID, result.commandUUID);
  assert.ok(request.body.includes('<key>SecondaryIPv6AddressList</key><array><string>fe80::2</string></array>'));
});

test('LOM rejects arbitrary URLs, enrollment lists, invalid IPv6 and XML injection before any request', async () => {
  let requests = 0;
  const fake = async () => { requests++; };
  for (const url of ['http://mdm.example.test','https://a:b@mdm.example.test','https://mdm.example.test/admin',
    'https://mdm.example.test/../','https://mdm.example.test/?query','https://mdm.example.test/#secret','file:///a','']) {
    await assert.rejects(createLom({ ...env, NANOMDM_URL: url },fake).start(config), /NANOMDM_URL/);
  }
  await assert.rejects(createLom({ ...env, NANOMDM_KEY: '' }, fake).start(config), /NANOMDM_KEY/);
  const lom = createLom(env, fake);
  for (const invalid of [
    { provider: 'other' }, { controller: 'mac-01,mac-02' }, { controller: '../admin' }, { controller: 'a?nopush=1' },
    { dns: 'mac</string>' }, { dns: '192.0.2.1' }, { dns: '-bad.example.test' }, { fingerprint: 'invalid' },
    { ipv6: [] }, { ipv6: '::' }, { ipv6: '::1' }, { ipv6: 'ff02::1' }, { ipv6: 'fe80::1234%en0' },
    { ipv6: '192.0.2.4' }, { ipv6: ['fe80::1','fe80::01'] }, { secondaryIpv6: ['fe80::d00:1'] },
    { action: 'Reset' },
  ]) await assert.rejects(lom.start({ ...config, ...invalid }));
  assert.equal(requests, 0);
});

test('LOM rejects partial, mismatched and ambiguous responses without retrying or reflecting secrets', async () => {
  for (const response of [
    () => { throw Error(env.NANOMDM_KEY); }, () => new Response(env.NANOMDM_KEY, { status: 500 }),
    c => Response.json(c, { status: 207 }), c => Response.json(c, { status: 302 }),
    () => new Response('x'.repeat(66000)), () => Response.json({}),
    c => Response.json({ ...c, command_uuid: randomUUID() }), c => Response.json({ ...c, request_type: 'Reset' }),
    c => Response.json({ ...c, command_error: env.NANOMDM_KEY }), c => Response.json({ ...c, no_push: true }),
    c => Response.json({ ...c, status: { other: { push_result: 'ok' } } }),
    c => Response.json({ ...c, status: { [config.controller]: { push_result: 'ok', push_error: 'failure' } } }),
    c => Response.json({ ...c, status: { [config.controller]: { command_error: 'failure' } } }),
  ]) {
    let count = 0;
    const lom = createLom(env, async (_, opts) => { count++; return response(confirm(opts)); });
    await assert.rejects(lom.start(config), err =>
      err.message.includes('未确认') && !err.message.includes(env.NANOMDM_KEY) && !err.message.includes(env.NANOMDM_URL));
    assert.equal(count, 1);
  }
});
