// xchain Wallet · the Bitcoin side of a cross-chain swap, with no dependencies.
//
// What it does: secp256k1 keys and signatures (deterministic, RFC 6979, low S), addresses (Base58Check, Bech32,
// Bech32m), a hash-time-locked script (HTLC) and spending it: claim with the secret, or refund after the lock time.
// What it does not do: hold BTC. A swap's BTC is sent to the HTLC address from any Bitcoin wallet; this file only
// builds and signs the one transaction that takes it out of the HTLC.
//
// Electron's crypto has no secp256k1, so the curve is done here with BigInt. It is checked against Node's own
// secp256k1 and the published test vectors in test/btc.test.mjs. BigInt math is not constant-time: the keys used
// here are one-off keys for a single swap, never the account key.
import { createHash, createHmac } from 'node:crypto';

// ── hashes ──
export const sha256 = (b) => createHash('sha256').update(b).digest();
export const hash256 = (b) => sha256(sha256(b));
export const hash160 = (b) => createHash('ripemd160').update(sha256(b)).digest();
const hex = (b) => Buffer.from(b).toString('hex');
const fromHex = (s) => {
  if (typeof s !== 'string' || s.length % 2 || !/^[0-9a-f]*$/i.test(s)) throw new Error('Bad hex');
  return Buffer.from(s, 'hex');
};

// ── secp256k1 ──
const P = 0xfffffffffffffffffffffffffffffffffffffffffffffffffffffffefffffc2fn;
const N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
const G = [0x79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798n, 0x483ada7726a3c4655da4fbfc0e1108a8fd17b448a68554199c47d08ffb10d4b8n];
const mod = (a, m = P) => { const r = a % m; return r >= 0n ? r : r + m; };
function inv(a, m = P) {
  let [lo, hi, x0, x1] = [mod(a, m), m, 1n, 0n];
  while (lo > 1n) { const q = hi / lo; [lo, hi] = [hi - q * lo, lo]; [x0, x1] = [x1 - q * x0, x0]; }
  return mod(x0, m);
}
const toBig = (b) => BigInt('0x' + (hex(b) || '0'));
const toBuf32 = (n) => Buffer.from(n.toString(16).padStart(64, '0'), 'hex');
// Jacobian coordinates: [X, Y, Z], infinity has Z = 0
function jDouble([X, Y, Z]) {
  if (!Y || !Z) return [0n, 1n, 0n];
  const S = mod(4n * X * Y * Y), M = mod(3n * X * X);
  const X3 = mod(M * M - 2n * S);
  return [X3, mod(M * (S - X3) - 8n * Y ** 4n), mod(2n * Y * Z)];
}
function jAdd(p, q) {
  if (!p[2]) return q; if (!q[2]) return p;
  const [X1, Y1, Z1] = p, [X2, Y2, Z2] = q;
  const U1 = mod(X1 * Z2 * Z2), U2 = mod(X2 * Z1 * Z1), S1 = mod(Y1 * Z2 ** 3n), S2 = mod(Y2 * Z1 ** 3n);
  if (U1 === U2) return S1 === S2 ? jDouble(p) : [0n, 1n, 0n];
  const H = mod(U2 - U1), R = mod(S2 - S1), H2 = mod(H * H), H3 = mod(H * H2), U1H2 = mod(U1 * H2);
  const X3 = mod(R * R - H3 - 2n * U1H2);
  return [X3, mod(R * (U1H2 - X3) - S1 * H3), mod(H * Z1 * Z2)];
}
function mul(k, [x, y] = G) {
  let r = [0n, 1n, 0n], a = [x, y, 1n];
  for (; k > 0n; k >>= 1n) { if (k & 1n) r = jAdd(r, a); a = jDouble(a); }
  if (!r[2]) throw new Error('Point at infinity');
  const zi = inv(r[2]);
  return [mod(r[0] * zi * zi), mod(r[1] * zi ** 3n)];
}
const validPriv = (d) => d > 0n && d < N;

/** The public point [x, y] of a 32-byte private key. */
export function pointOfPriv(priv) {
  const d = toBig(priv);
  if (priv.length !== 32 || !validPriv(d)) throw new Error('Bad private key');
  return mul(d);
}
/** Compressed public key (33 bytes) of a 32-byte private key. */
export function pubOf(priv) {
  const d = toBig(priv);
  if (priv.length !== 32 || !validPriv(d)) throw new Error('Bad private key');
  const [x, y] = mul(d);
  return Buffer.concat([Buffer.from([y & 1n ? 3 : 2]), toBuf32(x)]);
}
/** Parse a 33-byte compressed key into a point (throws if it is not on the curve). */
export function pointOf(pub) {
  if (pub.length !== 33 || (pub[0] !== 2 && pub[0] !== 3)) throw new Error('Bad public key');
  const x = toBig(pub.subarray(1));
  if (x >= P) throw new Error('Bad public key');
  let y = 1n; // y = sqrt(x^3 + 7) = (x^3+7)^((P+1)/4)
  for (let b = mod(x ** 3n + 7n), e = (P + 1n) / 4n; e > 0n; e >>= 1n, b = mod(b * b)) if (e & 1n) y = mod(y * b);
  if (mod(y * y) !== mod(x ** 3n + 7n)) throw new Error('Bad public key');
  if ((y & 1n) !== BigInt(pub[0] & 1)) y = P - y;
  return [x, y];
}

// RFC 6979 deterministic nonce (HMAC-SHA256)
function nonces(priv, h1, onK) {
  const x = toBuf32(toBig(priv)), hm = toBuf32(mod(toBig(h1), N));
  let V = Buffer.alloc(32, 1), K = Buffer.alloc(32, 0);
  const hmac = (k, ...d) => createHmac('sha256', k).update(Buffer.concat(d)).digest();
  K = hmac(K, V, Buffer.from([0]), x, hm); V = hmac(K, V);
  K = hmac(K, V, Buffer.from([1]), x, hm); V = hmac(K, V);
  for (;;) {
    V = hmac(K, V);
    const k = toBig(V);
    if (validPriv(k)) { const r = onK(k); if (r) return r; }
    K = hmac(K, V, Buffer.from([0])); V = hmac(K, V);
  }
}
/** ECDSA over a 32-byte digest: { r, s } with low S. */
export function signDigest(digest, priv) {
  if (digest.length !== 32) throw new Error('Digest must be 32 bytes');
  const d = toBig(priv), e = mod(toBig(digest), N);
  if (!validPriv(d)) throw new Error('Bad private key');
  return nonces(priv, digest, (k) => {
    const R = mul(k), r = mod(R[0], N);
    if (!r) return null;
    let s = mod(inv(k, N) * (e + r * d), N);
    if (!s) return null;
    let recovery = Number(R[1] & 1n) | (R[0] >= N ? 2 : 0); // which R: needed by Ethereum, ignored by Bitcoin
    if (s > N / 2n) { s = N - s; recovery ^= 1; }
    return { r, s, recovery };
  });
}
/** Check an ECDSA signature { r, s } over a digest with a compressed public key. */
export function verifyDigest(digest, { r, s }, pub) {
  if (!(r > 0n && r < N && s > 0n && s < N)) return false;
  const Q = pointOf(pub), w = inv(s, N), e = mod(toBig(digest), N);
  const u1 = mod(e * w, N), u2 = mod(r * w, N);
  const toJ = ([x, y]) => [x, y, 1n];
  let a = [0n, 1n, 0n], b = [0n, 1n, 0n];
  try { a = toJ(mul(u1)); } catch { /* u1·G at infinity */ }
  try { b = toJ(mul(u2, Q)); } catch { /* u2·Q at infinity */ }
  const sum = jAdd(a, b);
  if (!sum[2]) return false;
  const zi = inv(sum[2]);
  return mod(mod(sum[0] * zi * zi), N) === r;
}
const derInt = (n) => { let b = toBuf32(n); let i = 0; while (i < 31 && b[i] === 0) i++; b = b.subarray(i); if (b[0] & 0x80) b = Buffer.concat([Buffer.from([0]), b]); return Buffer.concat([Buffer.from([2, b.length]), b]); };
export const der = ({ r, s }) => { const body = Buffer.concat([derInt(r), derInt(s)]); return Buffer.concat([Buffer.from([0x30, body.length]), body]); };

// ── Base58Check and Bech32 / Bech32m ──
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
export function base58check(s) {
  let n = 0n;
  for (const c of s) { const i = B58.indexOf(c); if (i < 0) throw new Error('Bad address'); n = n * 58n + BigInt(i); }
  let h = n.toString(16); if (h.length % 2) h = '0' + h;
  let b = n ? Buffer.from(h, 'hex') : Buffer.alloc(0);
  let zeros = 0; while (s[zeros] === '1') zeros++;
  b = Buffer.concat([Buffer.alloc(zeros), b]);
  if (b.length < 5) throw new Error('Bad address');
  const body = b.subarray(0, -4);
  if (!hash256(body).subarray(0, 4).equals(b.subarray(-4))) throw new Error('Bad address checksum');
  return body;
}
const CH = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
const GEN = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
function polymod(values) { let chk = 1; for (const v of values) { const b = chk >>> 25; chk = ((chk & 0x1ffffff) << 5) ^ v; for (let i = 0; i < 5; i++) if ((b >>> i) & 1) chk ^= GEN[i]; } return chk >>> 0; }
const hrpExpand = (hrp) => [...[...hrp].map((c) => c.charCodeAt(0) >> 5), 0, ...[...hrp].map((c) => c.charCodeAt(0) & 31)];
const BECH32M = 0x2bc830a3;
function convert(data, from, to, pad) {
  let acc = 0, bits = 0; const out = [], max = (1 << to) - 1;
  for (const v of data) { acc = (acc << from) | v; bits += from; while (bits >= to) { bits -= to; out.push((acc >> bits) & max); } }
  if (pad) { if (bits) out.push((acc << (to - bits)) & max); } else if (bits >= from || ((acc << (to - bits)) & max)) throw new Error('Bad address padding');
  return out;
}
export function segwitDecode(addr) {
  if (addr !== addr.toLowerCase() && addr !== addr.toUpperCase()) throw new Error('Bad address');
  const s = addr.toLowerCase(), pos = s.lastIndexOf('1');
  if (pos < 1 || pos + 7 > s.length || s.length > 90) throw new Error('Bad address');
  const hrp = s.slice(0, pos), data = [...s.slice(pos + 1)].map((c) => { const i = CH.indexOf(c); if (i < 0) throw new Error('Bad address'); return i; });
  const c = polymod([...hrpExpand(hrp), ...data]);
  const ver = data[0];
  if (!((ver === 0 && c === 1) || (ver > 0 && c === BECH32M))) throw new Error('Bad address checksum');
  const prog = Buffer.from(convert(data.slice(1, -6), 5, 8, false));
  if (ver > 16 || prog.length < 2 || prog.length > 40 || (ver === 0 && prog.length !== 20 && prog.length !== 32)) throw new Error('Bad address');
  return { hrp, version: ver, program: prog };
}
export function segwitEncode(hrp, version, program) {
  const data = [version, ...convert(program, 8, 5, true)];
  const c = polymod([...hrpExpand(hrp), ...data, 0, 0, 0, 0, 0, 0]) ^ (version ? BECH32M : 1);
  return hrp + '1' + [...data, ...[0, 1, 2, 3, 4, 5].map((i) => (c >>> (5 * (5 - i))) & 31)].map((v) => CH[v]).join('');
}

// ── networks ──
export const NETS = {
  bitcoin: { hrp: 'bc', p2pkh: 0x00, p2sh: 0x05, label: 'Bitcoin', api: 'https://mempool.space/api', explorer: 'https://mempool.space', confirmations: 2 },
  testnet4: { hrp: 'tb', p2pkh: 0x6f, p2sh: 0xc4, label: 'Bitcoin testnet4', api: 'https://mempool.space/testnet4/api', explorer: 'https://mempool.space/testnet4', confirmations: 1 },
  signet: { hrp: 'tb', p2pkh: 0x6f, p2sh: 0xc4, label: 'Bitcoin signet', api: 'https://mempool.space/signet/api', explorer: 'https://mempool.space/signet', confirmations: 1 },
};
const netOf = (name) => NETS[name] ?? (() => { throw new Error('Unknown Bitcoin network'); })();

/** The output script for a Bitcoin address on this network (P2PKH, P2SH, P2WPKH, P2WSH, P2TR). */
export function addressScript(addr, net) {
  const n = netOf(net);
  const a = String(addr ?? '').trim();
  if (/^[a-z]{2,4}1/i.test(a)) {
    const { hrp, version, program } = segwitDecode(a);
    if (hrp !== n.hrp) throw new Error(`This is not a ${n.label} address`);
    return Buffer.concat([Buffer.from([version ? 0x50 + version : 0, program.length]), program]);
  }
  const b = base58check(a);
  if (b.length !== 21) throw new Error('Bad address');
  if (b[0] === n.p2pkh) return Buffer.concat([Buffer.from([0x76, 0xa9, 0x14]), b.subarray(1), Buffer.from([0x88, 0xac])]);
  if (b[0] === n.p2sh) return Buffer.concat([Buffer.from([0xa9, 0x14]), b.subarray(1), Buffer.from([0x87])]);
  throw new Error(`This is not a ${n.label} address`);
}

// ── script ──
const pushData = (b) => {
  if (b.length < 0x4c) return Buffer.concat([Buffer.from([b.length]), b]);
  if (b.length <= 0xff) return Buffer.concat([Buffer.from([0x4c, b.length]), b]);
  throw new Error('Push too large');
};
function scriptNum(n) {
  if (!n) return Buffer.alloc(0);
  const out = []; let v = Math.abs(n);
  while (v) { out.push(v & 0xff); v = Math.floor(v / 256); }
  if (out[out.length - 1] & 0x80) out.push(n < 0 ? 0x80 : 0); else if (n < 0) out[out.length - 1] |= 0x80;
  return Buffer.from(out);
}
const OP = { IF: 0x63, ELSE: 0x67, ENDIF: 0x68, DROP: 0x75, EQUALVERIFY: 0x88, SIZE: 0x82, SHA256: 0xa8, CLTV: 0xb1, CHECKSIG: 0xac };

/** The swap script: the claimer takes the BTC with a 32-byte secret whose SHA-256 is `hash`; after `locktime`
 *  (unix seconds) the refunder takes them back. */
export function htlcScript({ hash, claimPub, refundPub, locktime }) {
  const h = fromHex(hash), c = fromHex(claimPub), r = fromHex(refundPub);
  if (h.length !== 32) throw new Error('The hash must be 32 bytes');
  pointOf(c); pointOf(r);
  if (!Number.isSafeInteger(locktime) || locktime < 500_000_000 || locktime > 0xffffffff) throw new Error('Lock time must be a unix time');
  return Buffer.concat([
    Buffer.from([OP.IF, OP.SIZE]), pushData(scriptNum(32)), Buffer.from([OP.EQUALVERIFY, OP.SHA256]), pushData(h), Buffer.from([OP.EQUALVERIFY]), pushData(c),
    Buffer.from([OP.ELSE]), pushData(scriptNum(locktime)), Buffer.from([OP.CLTV, OP.DROP]), pushData(r),
    Buffer.from([OP.ENDIF, OP.CHECKSIG]),
  ]);
}
/** The P2WSH address and output script of a witness script. */
export function p2wsh(script, net) {
  const prog = sha256(script);
  return { address: segwitEncode(netOf(net).hrp, 0, prog), outputScript: Buffer.concat([Buffer.from([0, 0x20]), prog]) };
}

// ── transactions ──
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; };
const u64 = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
const varint = (n) => (n < 0xfd ? Buffer.from([n]) : n <= 0xffff ? Buffer.concat([Buffer.from([0xfd]), Buffer.from([n & 0xff, n >> 8])]) : Buffer.concat([Buffer.from([0xfe]), u32(n)]));
const varbuf = (b) => Buffer.concat([varint(b.length), b]);
const txidLE = (txid) => Buffer.from(fromHex(txid)).reverse();

/** BIP 143 signature hash (SIGHASH_ALL) for one segwit input. tx: { version, locktime, ins: [{ txid, vout, sequence }], outs: [{ value, script }] } */
export function sighash143(tx, i, scriptCode, value) {
  const prevouts = hash256(Buffer.concat(tx.ins.map((x) => Buffer.concat([txidLE(x.txid), u32(x.vout)]))));
  const seqs = hash256(Buffer.concat(tx.ins.map((x) => u32(x.sequence))));
  const outs = hash256(Buffer.concat(tx.outs.map((o) => Buffer.concat([u64(o.value), varbuf(o.script)]))));
  const x = tx.ins[i];
  return hash256(Buffer.concat([u32(tx.version), prevouts, seqs, txidLE(x.txid), u32(x.vout), varbuf(scriptCode), u64(value), u32(x.sequence), outs, u32(tx.locktime), u32(1)]));
}
/** Serialize a transaction (with witnesses if any input has one). Returns { raw, txid }. */
export function serialize(tx) {
  const body = (wit) => Buffer.concat([
    u32(tx.version), wit ? Buffer.from([0, 1]) : Buffer.alloc(0),
    varint(tx.ins.length), ...tx.ins.map((x) => Buffer.concat([txidLE(x.txid), u32(x.vout), varbuf(x.scriptSig ?? Buffer.alloc(0)), u32(x.sequence)])),
    varint(tx.outs.length), ...tx.outs.map((o) => Buffer.concat([u64(o.value), varbuf(o.script)])),
    wit ? Buffer.concat(tx.ins.map((x) => Buffer.concat([varint((x.witness ?? []).length), ...(x.witness ?? []).map(varbuf)]))) : Buffer.alloc(0),
    u32(tx.locktime),
  ]);
  const hasWit = tx.ins.some((x) => x.witness?.length);
  return { raw: hex(body(hasWit)), txid: hex(Buffer.from(hash256(body(false))).reverse()) };
}

// claim: <sig> <secret> 1 <script> · refund: <sig> <empty> <script>
const CLAIM_VBYTES = 180, REFUND_VBYTES = 150; // one P2WSH input of this script, one output; rounded up

/** Take the BTC out of the HTLC. kind 'claim' (with the secret) or 'refund' (after the lock time).
 *  utxo: { txid, vout, value } of the HTLC output; to: a Bitcoin address; feeRate: sat/vB. */
export function spendHtlc({ kind, utxo, script, priv, secret = null, to, feeRate, locktime, net }) {
  const fee = Math.ceil(feeRate * (kind === 'claim' ? CLAIM_VBYTES : REFUND_VBYTES));
  const value = utxo.value - fee;
  if (value < 546) throw new Error('The amount is too small to cover the Bitcoin network fee');
  const tx = {
    version: 2,
    locktime: kind === 'refund' ? locktime : 0,
    ins: [{ txid: utxo.txid, vout: utxo.vout, sequence: kind === 'refund' ? 0xfffffffe : 0xffffffff }],
    outs: [{ value, script: addressScript(to, net) }],
  };
  const digest = sighash143(tx, 0, script, utxo.value);
  const sig = Buffer.concat([der(signDigest(digest, priv)), Buffer.from([1])]);
  if (kind === 'claim') {
    const s = fromHex(secret);
    if (s.length !== 32) throw new Error('The secret must be 32 bytes');
    tx.ins[0].witness = [sig, s, Buffer.from([1]), script];
  } else tx.ins[0].witness = [sig, Buffer.alloc(0), script];
  return { ...serialize(tx), fee, value };
}

/** The secret from a transaction that claimed an HTLC (its witness: sig, secret, 1, script). */
export function secretFromWitness(witness, hash) {
  for (const w of witness ?? []) {
    if (typeof w === 'string' && w.length === 64 && hex(sha256(Buffer.from(w, 'hex'))) === hash) return w;
  }
  return null;
}

/** A one-off swap key and secret, derived from the account's own seed so they can be found again after a restart. */
export function swapKeys(seed, n) {
  const k = (what) => createHmac('sha256', seed).update(`xchain/swap/v1|${what}|${n}`).digest();
  let priv = k('btc'), i = 0;
  while (!validPriv(toBig(priv))) priv = k(`btc${++i}`);
  const secret = k('secret');
  return { priv, pub: hex(pubOf(priv)), secret: hex(secret), hash: hex(sha256(secret)) };
}
export { hex, fromHex };
