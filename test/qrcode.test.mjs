import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const source=readFileSync(new URL('../web/qrcode.js',import.meta.url),'utf8');
// The browser script must work without a DOM, network, storage or dynamic code.
const context={URL};
runInNewContext(source,context,{contextCodeGeneration:{strings:false,wasm:false}});
const {mobileQrModules}=context;

// Independent fixtures from Project Nayuki v1.8.0 QrCode.encodeText(origin,
// QrCode.Ecc.MEDIUM). The digest covers JSON.stringify(qr.modules) row by row.
// Each reference symbol was also decoded offline with jsQR 1.4.0.
const fixtures=[
  ['https://[::2]',21,'cde578de4ecd209bd7780ae36e512c706628072427076940b90e02263f81bc6d'],
  ['https://10.0.0.1',25,'d0dc649760a74b3ad733c7162df2fcf44afdb8642fce35713c45c1eb946d1540'],
  ['https://192.168.1.50:9445',25,'9b84dc9f3a3e704709cb477bdc9f0ef30c3a76523626d39eeb12cbce2da5f692'],
  ['https://192.168.100.200:63457',29,'0ebb643a45a331ae70d1f1d53048fd5bf8338d6d5fc468025b1f54eb33c54541'],
  ['https://[fd00:abcd:1234:5678::1]:9445',29,'5180998d900d80d8d31d21c1956b51f066ebf3fee6ce8560b55e2dec3a8705e0'],
  ['https://[2001:db8:1234:5678:ab:cd:ef:ab]:9445',33,'1db30e6fce0ce885ee5505d79e05697b2d9560de30a44b0c00434e46c8251e05'],
  ['https://[fdab:1234:4567:9876:abcd:1234:abcd:ffff]:65535',33,'21cdef7cbd1cf5a14369be98a75dc1725b6980461eb3eed65d3e28579bf7a7a0']
];

test('offline mobile QR encoder matches reference matrices across all supported symbol sizes',()=>{
  assert.deepEqual(Object.keys(context),['URL','mobileQrModules']);
  for(const [origin,size,digest] of fixtures){
    const rows=mobileQrModules(origin);
    assert.equal(rows.length,size);
    assert.ok(rows.every(row=>Array.isArray(row)&&row.length===size&&row.every(cell=>typeof cell==='boolean')));
    assert.equal(rows[0][0],true,'quiet zone is added by the renderer');
    assert.equal(createHash('sha256').update(JSON.stringify(rows)).digest('hex'),digest,origin);
    rows[0][0]=false;
    assert.equal(mobileQrModules(origin)[0][0],true,'fresh matrix for every render');
  }
});

test('mobile QR rejects credentials, paths, tokens and normalization tricks without echoing the input',()=>{
  const origin='https://192.168.1.12:9445';
  for(const bad of [null,undefined,1,new URL(origin),[origin],'','//192.168.1.12','http://192.168.1.12',
    'https://test:private@192.168.1.12','https://@192.168.1.12','https://192.168.1.12@10.0.0.1',
    'https://10.0.0.1:0','https://10.0.0.1:443','https://10.0.0.1:09445','https://10.0.0.1:65536',
    'https://10.1','https://3232235788','https://192.168.1.999','https://[FD00::1]','https://[fd00:0::1]',
    ' '+origin,origin+'\n',origin+'/',origin+'/.',origin+'/private',origin+'/private/..',origin+'\\',
    origin+'?',origin+'?token=private',origin+'#',origin+'#private',origin+'a'.repeat(2000)]){
    assert.throws(()=>mobileQrModules(bad),err=>err.name==='TypeError' && !err.message.includes('private'));
  }
});

test('native mobile QR accepts IP literals only and excludes loopback, unspecified and multicast hosts',()=>{
  for(const host of ['localhost','localhost.','a.localhost','host.local','mobile.example.com',
    '0.0.0.0','127.0.0.1','127.10.2.3','127.1','0x7f000001','224.0.0.1','255.255.255.255',
    '[::]','[::1]','[::ffff:0:0]','[::ffff:7f00:1]','[::ffff:7fff:ffff]','[::7f00:1]','[ff02::1]']){
    assert.throws(()=>mobileQrModules('https://'+host+':9445'),{name:'TypeError'},host);
  }
});
