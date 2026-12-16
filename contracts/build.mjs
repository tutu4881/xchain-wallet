// Compile XchainHashLock.sol with the official solc (pinned 0.8.30) into build/XchainHashLock.json:
// { abi, bytecode, deployedBytecode, compiler, settings, sourceSha256 } — what the owner deploys and what anyone can
// rebuild to check the deployed code.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import solc from 'solc';

const src = readFileSync(new URL('./XchainHashLock.sol', import.meta.url), 'utf8');
const settings = { optimizer: { enabled: true, runs: 200 }, evmVersion: 'cancun', outputSelection: { '*': { '*': ['abi', 'evm.bytecode.object', 'evm.deployedBytecode.object'] } } };
const out = JSON.parse(solc.compile(JSON.stringify({ language: 'Solidity', sources: { 'XchainHashLock.sol': { content: src } }, settings })));
const errors = (out.errors ?? []).filter((e) => e.severity === 'error');
for (const e of out.errors ?? []) console.error(e.formattedMessage);
if (errors.length) process.exit(1);
const c = out.contracts['XchainHashLock.sol'].XchainHashLock;
mkdirSync(new URL('./build/', import.meta.url), { recursive: true });
const art = { contract: 'XchainHashLock', compiler: solc.version(), settings: { optimizer: settings.optimizer, evmVersion: settings.evmVersion }, sourceSha256: createHash('sha256').update(src).digest('hex'), abi: c.abi, bytecode: '0x' + c.evm.bytecode.object, deployedBytecode: '0x' + c.evm.deployedBytecode.object };
writeFileSync(new URL('./build/XchainHashLock.json', import.meta.url), JSON.stringify(art, null, 1));
console.log('built', art.compiler, 'bytecode', (art.bytecode.length - 2) / 2, 'bytes');
