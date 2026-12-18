// Only one Apple LOM PowerON request to one preconfigured target per call.
// The NanoMDM enrollment belongs to the *controller*, not the offline Mac.
import { randomUUID } from 'node:crypto';
import { isIPv6, isIP } from 'node:net';

const validString = (v, pattern) => typeof v === 'string' && pattern.test(v);
const allowed = new Set(['provider','fingerprint','controller','dns','ipv6','secondaryIpv6']);
function check(ok, message) {
  if (!ok) throw Error(message);
}

function addresses(raw, required) {
  const items = typeof raw === 'string' ? [raw] : raw;
  check(Array.isArray(items) && (!required || items.length) && items.length <= 32, '请检查 LOM IPv6 地址列表');
  return Array.from(items, ip => {
    check(validString(ip, /^[0-9A-Fa-f:]{2,39}$/) && isIPv6(ip), '需要不含区域标识的 LOM IPv6 地址');
    const normalized = new URL('https://[' + ip + ']').hostname.slice(1,-1);
    check(!normalized.startsWith('::') && !normalized.startsWith('ff'), '请使用 LOM 接口返回的单播 IPv6 地址');
    return normalized;
  });
}

function target(config) {
  check(config?.provider === 'nanomdm' && Object.keys(config).every(k => allowed.has(k)),
    'LOM 配置只支持指定的 NanoMDM 参数');
  const { controller, dns, fingerprint } = config;
  check(validString(fingerprint, /^[a-f0-9]{64}$/i), '请核对目标设备指纹');
  check(validString(controller, /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/) &&
    !['constructor','prototype'].includes(controller.toLowerCase()), '请提供单台控制机的设备注册 ID');
  check(typeof dns === 'string' && dns.length <= 253 && !isIP(dns) &&
    dns.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label)),
  '请核对目标 LOM 证书 DNS 名称');
  const primary = addresses(config.ipv6, true);
  const secondary = addresses(config.secondaryIpv6 === undefined ? [] : config.secondaryIpv6, false);
  check(new Set([...primary,...secondary]).size === primary.length + secondary.length, 'LOM 接口 IPv6 地址重复');
  return { controller, dns, primary, secondary };
}

function command({ dns, primary, secondary }, commandUUID, deviceRequestUUID) {
  // All substitutions are restricted to DNS labels, IPv6 literals and UUIDs.
  const list = entries => entries.length
    ? '<array>' + entries.map(s => '<string>' + s + '</string>').join('') + '</array>' : '<array/>';
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CommandUUID</key><string>${commandUUID}</string>
  <key>Command</key>
  <dict>
    <key>RequestType</key><string>LOMDeviceRequest</string>
    <key>RequestList</key>
    <array>
      <dict>
        <key>DeviceRequestType</key><string>PowerON</string>
        <key>DeviceRequestUUID</key><string>${deviceRequestUUID}</string>
        <key>DeviceDNSName</key><string>${dns}</string>
        <key>PrimaryIPv6AddressList</key>${list(primary)}
        <key>SecondaryIPv6AddressList</key>${list(secondary)}
      </dict>
    </array>
  </dict>
</dict>
</plist>`;
}

async function readConfirmation(response) {
  if (response.status !== 200 || response.redirected || !response.body) {
    await response.body?.cancel();
    throw Error('response');
  }
  let size = 0;
  const chunks = [];
  for await (const bytes of response.body) {
    size += bytes.length;
    if (size > 65536) throw Error('oversize');
    chunks.push(bytes);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

export function createLom(env, request = fetch) {
  const { NANOMDM_URL: base, NANOMDM_KEY: key } = env;
  function validate(config) {
    const endpoint = typeof base === 'string' && URL.parse(base);
    check(endpoint && /^https:\/\/[^\s\\/?#@%]+\/?$/.test(base) &&
      endpoint.protocol === 'https:' && endpoint.pathname === '/' && !endpoint.username &&
      !endpoint.password && !endpoint.hash && !endpoint.search && endpoint.port !== '0',
    'NANOMDM_URL 只接受 HTTPS 根地址');
    check(validString(key, /^[!-~]{1,4096}$/), '请检查 NANOMDM_KEY 配置');
    check(env.NODE_TLS_REJECT_UNAUTHORIZED !== '0' && process.env.NODE_TLS_REJECT_UNAUTHORIZED !== '0',
      'NanoMDM 要求开启 TLS 证书验证');
    target(config);
    return true;
  }
  async function start(config) {
    validate(config);
    const device = target(config);
    const commandUUID = randomUUID();
    const deviceRequestUUID = randomUUID();
    try {
      const endpoint = new URL('/v1/enqueue/' + device.controller, base);
      const response = await request(endpoint.href, {
        method: 'PUT', redirect: 'error', signal: AbortSignal.timeout(10000),
        headers: {
          authorization: 'Basic ' + Buffer.from('nanomdm:' + key).toString('base64'),
          'content-type': 'application/xml', accept: 'application/json',
        },
        body: command(device, commandUUID, deviceRequestUUID),
      });
      const data = await readConfirmation(response);
      const row = data?.status?.[device.controller];
      const clean = r => r && !r.error && !r.command_error && !r.push_error;
      if (!clean(data) || data.command_uuid !== commandUUID || data.request_type !== 'LOMDeviceRequest' ||
          data.no_push || !clean(row) || Object.keys(data.status).length !== 1 ||
          !validString(row.push_result, /^[A-Za-z0-9_-]{1,128}$/)) throw Error('unconfirmed');
      return { commandUUID, deviceRequestUUID };
    } catch {
      // A timeout or a failed push may still leave a command in NanoMDM.
      // Never resubmit automatically or expose an upstream response/URL.
      throw Error('未确认 NanoMDM 入队和推送结果，请先核查命令记录与设备状态，避免重复发送');
    }
  }
  return { validate, start };
}
