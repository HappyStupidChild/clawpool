import {randomBytes} from 'node:crypto';
import {writeFileSync,existsSync} from 'node:fs';
import {join} from 'node:path';
const dir=import.meta.dirname;
const key=()=>randomBytes(32).toString('base64url');
const database=join(dir,'database.env'),member=join(dir,'member.env');
if(existsSync(database)||existsSync(member))throw Error('配置已存在，不覆盖已有集群或生成另一套密钥');
const password=key();
const create=(file,lines)=>writeFileSync(file,lines.join('\n')+'\n',{flag:'wx',mode:0o600});
create(database,['POSTGRES_DB=clawpool','POSTGRES_PASSWORD='+key(),'CLAWPOOL_MEMBER_PASSWORD='+password]);
create(member,['CLAWPOOL_HA_CLUSTER=pool-'+randomBytes(8).toString('hex'),'PGHOST=postgres','PGUSER=clawpool_member',
  'PGDATABASE=clawpool','PGPASSWORD='+password,'ADMIN_TOKEN='+key(),'WORKER_TOKENS={}',
  'SNAPSHOT_KEY='+randomBytes(32).toString('hex'),'SNAPSHOT_DIR=/app/backups']);
console.log('已生成本机演练配置。首次登录凭据在 enterprise/member.env 的 ADMIN_TOKEN。请单独保管两个文件。');
