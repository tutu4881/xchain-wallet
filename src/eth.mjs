// xchain Wallet · the Ethereum side of a cross-chain swap, with no dependencies.
//
// Keccak-256, RLP, EIP-1559 transactions signed with the secp256k1 code in btc.mjs, a small JSON-RPC client and the
// calls of the XchainHashLock contract (contracts/XchainHashLock.sol). Checked against @ethereumjs in
// contracts/test, which only the tests use.
import { createHmac } from 'node:crypto';
import { signDigest, pointOfPriv, sha256 } from './btc.mjs';

// ── Keccak-256 (the pre-standard padding Ethereum uses) ──
const M64 = (1n << 64n) - 1n;
const RC = ['1', '8082', '800000000000808a', '8000000080008000', '808b', '80000001', '8000000080008081', '8000000000008009', '8a', '88', '80008009', '8000000a',
  '8000808b', '800000000000008b', '8000000000008089', '8000000000008003', '8000000000008002', '8000000000000080', '800a', '800000008000000a', '8000000080008081',
  '8000000000008080', '80000001', '8000000080008008'].map((h) => BigInt('0x' + h));
const ROT = [[0, 36, 3, 41, 18], [1, 44, 10, 45, 2], [62, 6, 43, 15, 61], [28, 55, 25, 21, 56], [27, 20, 39, 8, 14]]; // [x][y]
const rotl = (v, n) => (n ? ((v << BigInt(n)) | (v >> BigInt(64 - n))) & M64 : v);
function keccakF(s) {
  const C = new Array(5), B = new Array(25);
  for (let round = 0; round < 24; round++) {
    for (let x = 0; x < 5; x++) C[x] = s[x] ^ s[x + 5] ^ s[x + 10] ^ s[x + 15] ^ s[x + 20];
    for (let x = 0; x < 5; x++) { const D = C[(x + 4) % 5] ^ rotl(C[(x + 1) % 5], 1); for (let y = 0; y < 25; y += 5) s[x + y] ^= D; }
    for (let x = 0; x < 5; x++) for (let y = 0; y < 5; y++) B[y + 5 * ((2 * x + 3 * y) % 5)] = rotl(s[x + 5 * y], ROT[x][y]);
    for (let y = 0; y < 25; y += 5) for (let x = 0; x < 5; x++) s[x + y] = B[x + y] ^ (~B[((x + 1) % 5) + y] & M64 & B[((x + 2) % 5) + y]);
    s[0] ^= RC[round];
  }
}
export function keccak256(data) {
  const msg = Buffer.from(data), rate = 136;
  const padded = Buffer.alloc(Math.floor(msg.length / rate) * rate + rate);
  msg.copy(padded); padded[msg.length] ^= 0x01; padded[padded.length - 1] ^= 0x80;
  const s = new Array(25).fill(0n);
  for (let off = 0; off < padded.length; off += rate) {
    for (let i = 0; i < rate / 8; i++) s[i] ^= padded.readBigUInt64LE(off + i * 8);
    keccakF(s);
  }
  const out = Buffer.alloc(32);
  for (let i = 0; i < 4; i++) out.writeBigUInt64LE(s[i], i * 8);
  return out;
}

// ── numbers, hex ──
export const big = (v) => (typeof v === 'bigint' ? v : BigInt(v ?? 0));
const intBytes = (n) => { n = big(n); if (n < 0n) throw new Error('Negative number'); if (!n) return Buffer.alloc(0); let h = n.toString(16); if (h.length % 2) h = '0' + h; return Buffer.from(h, 'hex'); };
const hexOf = (b) => '0x' + Buffer.from(b).toString('hex');
const qty = (n) => '0x' + big(n).toString(16);
const unhex = (s) => { const t = String(s ?? '').replace(/^0x/i, ''); if (!/^[0-9a-f]*$/i.test(t) || t.length % 2) throw new Error('Bad hex'); return Buffer.from(t, 'hex'); };

// ── RLP ──
export function rlp(x) {
  const len = (n, base) => { if (n <= 55) return Buffer.from([base + n]); const b = intBytes(n); return Buffer.concat([Buffer.from([base + 55 + b.length]), b]); };
  if (Array.isArray(x)) { const body = Buffer.concat(x.map(rlp)); return Buffer.concat([len(body.length, 0xc0), body]); }
  const b = Buffer.isBuffer(x) || x instanceof Uint8Array ? Buffer.from(x) : intBytes(x);
  if (b.length === 1 && b[0] < 0x80) return b;
  return Buffer.concat([len(b.length, 0x80), b]);
}

// ── keys and addresses ──
const toBuf32 = (n) => Buffer.from(n.toString(16).padStart(64, '0'), 'hex');
export function addressOf(priv) {
  const [x, y] = pointOfPriv(priv);
  return checksum(hexOf(keccak256(Buffer.concat([toBuf32(x), toBuf32(y)])).subarray(12)));
}
/** EIP-55 mixed-case address. */
export function checksum(addr) {
  const a = String(addr ?? '').toLowerCase().replace(/^0x/, '');
  if (!/^[0-9a-f]{40}$/.test(a)) throw new Error('Not an Ethereum address');
  const h = keccak256(Buffer.from(a)).toString('hex');
  return '0x' + [...a].map((c, i) => (parseInt(h[i], 16) >= 8 ? c.toUpperCase() : c)).join('');
}
export function isEthAddress(a) {
  const s = String(a ?? '');
  if (!/^0x[0-9a-fA-F]{40}$/.test(s)) return false;
  return s === s.toLowerCase() || s.slice(2) === s.slice(2).toUpperCase() || checksum(s) === s;
}
/** The account's one Ethereum swap key, derived from its seed: the same 24 words give the same address. */
export function ethKey(seed) {
  let priv = createHmac('sha256', seed).update('xchain/swap/v1|eth|0').digest(), i = 0;
  for (;;) { try { return { priv, address: addressOf(priv) }; } catch { priv = createHmac('sha256', seed).update(`xchain/swap/v1|eth|${++i}`).digest(); } }
}

// ── EIP-1559 transactions ──
/** Sign a type-2 transaction. t: { chainId, nonce, maxPriorityFeePerGas, maxFeePerGas, gas, to, value, data } → { raw, hash } */
export function signTx(t, priv) {
  const fields = [big(t.chainId), big(t.nonce), big(t.maxPriorityFeePerGas), big(t.maxFeePerGas), big(t.gas), unhex(t.to), big(t.value ?? 0), unhex(t.data ?? '0x'), []];
  const digest = keccak256(Buffer.concat([Buffer.from([2]), rlp(fields)]));
  const sig = signDigest(digest, priv);
  if (sig.recovery > 1) throw new Error('Unusual signature, try again');
  const raw = Buffer.concat([Buffer.from([2]), rlp([...fields, BigInt(sig.recovery), sig.r, sig.s])]);
  return { raw: hexOf(raw), hash: hexOf(keccak256(raw)) };
}

// ── ABI for the hash-lock contract ──
const word = (v) => { const b = intBytes(v); if (b.length > 32) throw new Error('Too big'); return Buffer.concat([Buffer.alloc(32 - b.length), b]); };
const addrWord = (a) => Buffer.concat([Buffer.alloc(12), unhex(checksum(a))]);
const b32 = (h) => { const b = unhex(h); if (b.length !== 32) throw new Error('Need 32 bytes'); return b; };
const sel = (sig) => keccak256(Buffer.from(sig)).subarray(0, 4);
export const HTLC = {
  lock: (recipient, hash, until) => hexOf(Buffer.concat([sel('lock(address,bytes32,uint64)'), addrWord(recipient), b32(hash), word(until)])),
  claim: (id, secret) => hexOf(Buffer.concat([sel('claim(bytes32,bytes32)'), b32(id), b32(secret)])),
  refund: (id) => hexOf(Buffer.concat([sel('refund(bytes32)'), b32(id)])),
  getLock: (id) => hexOf(Buffer.concat([sel('getLock(bytes32)'), b32(id)])),
  /** The id the contract gives a lock, computed here so both sides know it in advance. */
  id: ({ sender, recipient, amount, hash, until }) => hexOf(keccak256(Buffer.concat([addrWord(sender), addrWord(recipient), word(amount), b32(hash), word(until)]))),
  decodeLock(ret) {
    const b = unhex(ret);
    if (b.length < 7 * 32) throw new Error('Bad contract answer');
    const w = (i) => b.subarray(i * 32, i * 32 + 32);
    const addr = (i) => checksum(hexOf(w(i).subarray(12)));
    return { sender: addr(0), recipient: addr(1), amount: BigInt(hexOf(w(2))), hash: w(3).toString('hex'), until: Number(BigInt(hexOf(w(4)))), state: Number(BigInt(hexOf(w(5)))), secret: w(6).toString('hex') };
  },
};
export const secretMatches = (secret, hash) => /^[0-9a-f]{64}$/.test(secret ?? '') && sha256(Buffer.from(secret, 'hex')).toString('hex') === hash;

// ── JSON-RPC ──
export function rpc(url, { fetchFn = fetch, timeout = 15_000 } = {}) {
  let n = 0;
  const call = async (method, params = []) => {
    const r = await fetchFn(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++n, method, params }), signal: AbortSignal.timeout(timeout) });
    if (!r.ok) throw new Error(`Ethereum node: ${r.status}`);
    const j = await r.json();
    if (j.error) throw new Error(`Ethereum node: ${String(j.error.message ?? 'error').slice(0, 200)}`);
    return j.result;
  };
  return {
    call,
    chainId: async () => Number(await call('eth_chainId')),
    block: async () => { const b = await call('eth_getBlockByNumber', ['latest', false]); return { number: Number(b.number), time: Number(b.timestamp), baseFee: big(b.baseFeePerGas ?? 0) }; },
    balance: async (a) => big(await call('eth_getBalance', [a, 'latest'])),
    nonce: async (a) => Number(await call('eth_getTransactionCount', [a, 'pending'])),
    ethCall: (to, data, tag = 'latest') => call('eth_call', [{ to, data }, typeof tag === 'number' ? qty(tag) : tag]),
    estimate: async (tx) => big(await call('eth_estimateGas', [{ from: tx.from, to: tx.to, value: qty(tx.value ?? 0), data: tx.data ?? '0x' }])),
    tip: async () => { try { return big(await call('eth_maxPriorityFeePerGas')); } catch { return 1_500_000_000n; } },
    send: (raw) => call('eth_sendRawTransaction', [raw]),
    receipt: (hash) => call('eth_getTransactionReceipt', [hash]),
  };
}

/** Build, sign and send a transaction from `priv`. Returns { hash, fee (max, wei) }. */
export async function sendTx(r, priv, { chainId, to, value = 0n, data = '0x', gasPad = 1.25 }) {
  const from = addressOf(priv);
  const [nonce, blk, tip, est] = await Promise.all([r.nonce(from), r.block(), r.tip(), r.estimate({ from, to, value, data })]);
  const gas = (est * BigInt(Math.round(gasPad * 100))) / 100n;
  const maxFeePerGas = blk.baseFee * 2n + tip;
  const tx = signTx({ chainId, nonce, maxPriorityFeePerGas: tip, maxFeePerGas, gas, to, value, data }, priv);
  const hash = await r.send(tx.raw);
  return { hash: hash ?? tx.hash, maxFee: gas * maxFeePerGas };
}

/** Rough fee for a call, wei: for showing before signing. */
export async function feeFor(r, from, { to, value = 0n, data = '0x' }) {
  const [blk, tip, est] = await Promise.all([r.block(), r.tip(), r.estimate({ from, to, value, data })]);
  const gas = (est * 125n) / 100n;
  return { gas, maxFee: gas * (blk.baseFee * 2n + tip), likely: est * (blk.baseFee + tip) };
}

export const WEI = 10n ** 18n;
export function fmtEth(wei) {
  const w = big(wei), i = w / WEI, f = (w % WEI).toString().padStart(18, '0').replace(/0+$/, '');
  return `${i}${f ? '.' + f : ''} ETH`;
}
export function parseEth(s) {
  const t = String(s ?? '').trim();
  if (!/^\d+(\.\d{1,18})?$/.test(t)) throw new Error('ETH amount: a number with up to 18 decimals');
  const [i, f = ''] = t.split('.');
  return BigInt(i) * WEI + BigInt(f.padEnd(18, '0'));
}

export const ETH_NETS = {
  sepolia: { chainId: 11155111, label: 'Ethereum Sepolia', rpc: 'https://ethereum-sepolia-rpc.publicnode.com', contract: '0x093A6d65CED42a40fc68C12f934c1394213eb496', explorer: 'https://sepolia.etherscan.io', confirmations: 2, test: true },
  ethereum: { chainId: 1, label: 'Ethereum', rpc: 'https://ethereum-rpc.publicnode.com', contract: '', explorer: 'https://etherscan.io', confirmations: 6, test: false },
};
