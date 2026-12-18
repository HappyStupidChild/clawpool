// Standalone LAN bootstrap. Generates files only; never installs trust or opens a socket.
import { execFileSync } from 'node:child_process';
import { randomBytes, X509Certificate, createPrivateKey } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, rmSync, rmdirSync } from 'node:fs';
import { isIPv4 } from 'node:net';
import { join } from 'node:path';

const ip = process.argv[2] ?? '';
const [a,b] = ip.split('.').map(Number);
if (process.argv.length!==3 || !isIPv4(ip) ||
    !(a===10 || (a===172 && b>=16 && b<=31) || (a===192 && b===168))) {
  console.error('用法 node ops/lan.mjs <调度器的 RFC 1918 私有 IPv4 地址>');
  process.exit(1);
}
process.umask(0o077);
const dir = join(import.meta.dirname,'lan');
const path = name => join(dir,name);
const write = (name,data) => writeFileSync(path(name),data,{mode:0o600,flag:'wx'});
const serial = () => '0x'+randomBytes(16).toString('hex');
const openssl = (...args) => execFileSync('openssl',args,{
  cwd:dir, stdio:['ignore','ignore','pipe'],
  env:{ PATH:process.env.PATH, HOME:dir, TMPDIR:dir, RANDFILE:path('.rnd'), OPENSSL_CONF:path('tls.cnf') }
});
try {
  mkdirSync(dir,{mode:0o700});
} catch (error) {
  console.error(error.code==='EEXIST' ? 'ops/lan 已存在，未覆盖任何文件' : '无法创建 ops/lan');
  process.exit(1);
}
let complete = false;
try {
  write('tls.cnf',`[req]
distinguished_name = dn
[dn]
[ca]
basicConstraints = critical,CA:TRUE,pathlen:0
keyUsage = critical,keyCertSign,cRLSign
subjectKeyIdentifier = hash
[listener]
basicConstraints = critical,CA:FALSE
keyUsage = critical,digitalSignature,keyEncipherment
extendedKeyUsage = serverAuth
subjectAltName = IP:${ip}
subjectKeyIdentifier = hash
authorityKeyIdentifier = keyid
`);
  const req = ['req','-new','-batch','-newkey','rsa:2048','-nodes','-sha256','-config','tls.cnf'];
  openssl(...req,'-x509','-days','91','-extensions','ca','-set_serial',serial(),
    '-subj','/CN=ClawPool LAN '+randomBytes(8).toString('hex'),'-keyout','root.key','-out','root.crt');
  openssl(...req,'-subj','/CN='+ip,'-keyout','server.key','-out','server.csr');
  openssl('x509','-req','-sha256','-days','90','-in','server.csr','-set_serial',serial(),
    '-CA','root.crt','-CAkey','root.key','-extfile','tls.cnf','-extensions','listener','-out','server.crt');
  const root = new X509Certificate(readFileSync(path('root.crt')));
  const cert = new X509Certificate(readFileSync(path('server.crt')));
  if (!root.ca || cert.ca || !cert.checkIP(ip) || !cert.verify(root.publicKey) ||
      !cert.checkPrivateKey(createPrivateKey(readFileSync(path('server.key'))))) {
    throw Error('证书校验失败');
  }
  write('listener.env',`WORKER_BIND=${ip}
WORKER_PORT=9443
WORKER_CERT=ops/lan/server.crt
WORKER_KEY=ops/lan/server.key
WORKER_URL=https://${ip}:9443
`);
  complete = true;
  console.log('已生成 ops/lan 下的监听配置和证书，有效期至',cert.validTo);
  console.log('只分发 root.crt，SHA-256 指纹',root.fingerprint256);
} catch (error) {
  console.error('证书生成失败，请检查 openssl 工具与目录权限。',error.stderr?.toString().trim() || error.message);
  process.exitCode = 1;
} finally {
  // Discard the single-use signing key even when provisioning fails.
  for (const name of ['root.key','server.csr','tls.cnf','.rnd']) rmSync(path(name),{force:true});
  if (!complete) {
    for (const name of ['listener.env','server.key','server.crt','root.crt']) rmSync(path(name),{force:true});
    rmdirSync(dir);
  }
}
