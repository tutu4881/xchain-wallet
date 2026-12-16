// Check that the code at an address is exactly XchainHashLock from build/ (the compiler's metadata tail is compared
// separately: it changes with the file name, not with what the code does).
// Usage: node verify.mjs <contract address> [sepolia|ethereum|<rpc url>]
import { readFileSync } from 'node:fs';
import * as E from '../src/eth.mjs';

const [addr, where = 'sepolia'] = process.argv.slice(2);
if (!E.isEthAddress(addr ?? '')) { console.error('usage: node verify.mjs <contract address> [sepolia|ethereum|<rpc url>]'); process.exit(2); }
const net = E.ETH_NETS[where];
const r = E.rpc(net ? net.rpc : where);
const art = JSON.parse(readFileSync(new URL('./build/XchainHashLock.json', import.meta.url)));
const chainId = await r.chainId();
const code = (await r.call('eth_getCode', [addr, 'latest'])).toLowerCase();
const strip = (hex) => { const b = Buffer.from(hex.replace(/^0x/, ''), 'hex'); const n = b.readUInt16BE(b.length - 2); return { body: b.subarray(0, b.length - 2 - n).toString('hex'), meta: b.subarray(b.length - 2 - n).toString('hex') }; };
if (code === '0x') { console.log(`no contract at ${addr} on chain ${chainId}`); process.exit(1); }
const a = strip(code), b = strip(art.deployedBytecode.toLowerCase());
console.log('chain', chainId, net ? `(${net.label})` : '');
console.log('code matches XchainHashLock:', a.body === b.body ? 'YES' : 'NO');
console.log('metadata tail matches too:', a.meta === b.meta ? 'yes' : 'no (fine if it was compiled under another file name)');
process.exit(a.body === b.body ? 0 : 1);
