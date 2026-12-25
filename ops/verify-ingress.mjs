// Build-time check. Inspect the reviewed Git tree or extracted package, never
// import code from a package or derive a new allowlist from the live mount.
import {createHash} from 'node:crypto';
export function verifyIngressTemplate(read){
  const bytes=read('ops/Caddyfile.worker-lan');
  const control=read('ops/caddy-control.mjs').toString('utf8');
  const pin=/^export const workerLanTemplateHash='([a-f0-9]{64})';$/m.exec(control)?.[1];
  if(!pin||createHash('sha256').update(bytes).digest('hex')!==pin)
    throw Error('Caddy 专用入口模板与续签控制程序不匹配。请审核路由及权限并重新验证续签控制后再打包。');
}
