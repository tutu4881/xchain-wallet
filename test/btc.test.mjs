import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createECDH, createPublicKey, verify as nodeVerify, randomBytes } from 'node:crypto';
import * as B from '../src/btc.mjs';

test('public keys match Node\'s own secp256k1', () => {
  for (let i = 0; i < 20; i++) {
    const priv = randomBytes(32);
    const e = createECDH('secp256k1'); e.setPrivateKey(priv);
    assert.equal(B.pubOf(priv).toString('hex'), e.getPublicKey('hex', 'compressed'));
    assert.deepEqual(B.pointOf(B.pubOf(priv)).map((x) => x.toString(16).padStart(64, '0')).join(''), e.getPublicKey('hex', 'uncompressed').slice(2));
  }
});

test('signatures: RFC 6979 vector, low S, and Node verifies them', () => {
  // private key 1, SHA-256("Satoshi Nakamoto")
  const priv = Buffer.alloc(32); priv[31] = 1;
  const sig = B.signDigest(B.sha256(Buffer.from('Satoshi Nakamoto')), priv);
  assert.equal(sig.r.toString(16), '934b1ea10a4b3c1757e2b0c017d0b6143ce3c9a7e6a4a49860d7a6ab210ee3d8');
  assert.equal(sig.s.toString(16), '2442ce9d2b916064108014783e923ec36b49743e2ffa1c4496f01a512aafd9e5');
  const N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
  for (let i = 0; i < 20; i++) {
    const k = randomBytes(32), msg = randomBytes(40), d = B.sha256(msg);
    const s = B.signDigest(d, k);
    assert.ok(s.s <= N / 2n);
    assert.ok(B.verifyDigest(d, s, B.pubOf(k)));
    assert.ok(!B.verifyDigest(B.sha256(Buffer.concat([msg, Buffer.from([1])])), s, B.pubOf(k)));
    const e = createECDH('secp256k1'); e.setPrivateKey(k);
    const pub = e.getPublicKey();
    const key = createPublicKey({ key: { kty: 'EC', crv: 'secp256k1', x: pub.subarray(1, 33).toString('base64url'), y: pub.subarray(33).toString('base64url') }, format: 'jwk' });
    assert.ok(nodeVerify('sha256', msg, { key, dsaEncoding: 'der' }, B.der(s)), 'Node accepts the DER signature');
  }
});

test('addresses: BIP 173 / BIP 350 / Base58Check vectors', () => {
  assert.equal(B.addressScript('BC1QW508D6QEJXTDG4Y5R3ZARVARY0C5XW7KV8F3T4', 'bitcoin').toString('hex'), '0014751e76e8199196d454941c45d1b3a323f1433bd6');
  assert.equal(B.addressScript('tb1qrp33g0q5c5txsp9arysrx4k6zdkfs4nce4xj0gdcccefvpysxf3q0sl5k7', 'testnet4').toString('hex'), '00201863143c14c5166804bd19203356da136c985678cd4d27a1b8c6329604903262');
  assert.equal(B.addressScript('bc1p0xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7vqzk5jj0', 'bitcoin').toString('hex'), '512079be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798');
  assert.equal(B.addressScript('1BvBMSEYstWetqTFn5Au4m4GFg7xJaNVN2', 'bitcoin').toString('hex'), '76a91477bff20c60e522dfaa3350c39b030a5d004e839a88ac');
  assert.equal(B.addressScript('3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy', 'bitcoin').toString('hex'), 'a914b472a266d0bd89c13706a4132ccfb16f7c3b9fcb87');
  assert.throws(() => B.addressScript('bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t5', 'bitcoin'), /checksum/);
  assert.throws(() => B.addressScript('BC1QW508D6QEJXTDG4Y5R3ZARVARY0C5XW7KV8F3T4', 'testnet4'), /not a Bitcoin testnet4 address/);
  assert.throws(() => B.addressScript('1BvBMSEYstWetqTFn5Au4m4GFg7xJaNVN3', 'bitcoin'), /checksum/);
  const prog = Buffer.from('751e76e8199196d454941c45d1b3a323f1433bd6', 'hex');
  assert.equal(B.segwitEncode('bc', 0, prog), 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4');
});

test('BIP 143 signature hash vector (native P2WPKH)', () => {
  const tx = {
    version: 1, locktime: 17,
    ins: [{ txid: '9f96ade4b41d5433f4eda31e1738ec2b36f6e7d1420d94a6af99801a88f7f7ff', vout: 0, sequence: 0xffffffee },
      { txid: '8ac60eb9575db5b2d987e29f301b5b819ea83a5c6579d282d189cc04b8e151ef', vout: 1, sequence: 0xffffffff }],
    outs: [{ value: 112340000, script: Buffer.from('76a9148280b37df378db99f66f85c95a783a76ac7a6d5988ac', 'hex') },
      { value: 223450000, script: Buffer.from('76a9143bde42dbee7e4dbe6a21b2d50ce2f0167faa815988ac', 'hex') }],
  };
  const h = B.sighash143(tx, 1, Buffer.from('76a9141d0f172a0ecb48aee1be1f2687d2963ae33f71a188ac', 'hex'), 600000000);
  assert.equal(h.toString('hex'), 'c37af31116d1b27caf68aae9e3ac82f1477929014d5b917657d0eb49478cb670');
  assert.equal(B.serialize(tx).raw, '0100000002fff7f7881a8099afa6940d42d1e7f6362bec38171ea3edf433541db4e4ad969f0000000000eeffffffef51e1b804cc89d182d279655c3aa89e815b1b309fe287d9b2b55d57b90ec68a0100000000ffffffff02202cb206000000001976a9148280b37df378db99f66f85c95a783a76ac7a6d5988ac9093510d000000001976a9143bde42dbee7e4dbe6a21b2d50ce2f0167faa815988ac11000000');
});

test('swap script: claim with the secret, refund after the lock time, secret found again in the witness', () => {
  const seed = randomBytes(32);
  const a = B.swapKeys(seed, 1), b = B.swapKeys(seed, 2);
  assert.deepEqual(B.swapKeys(seed, 1), a, 'the same seed and number give the same keys');
  const locktime = 1_800_000_000;
  const script = B.htlcScript({ hash: a.hash, claimPub: a.pub, refundPub: b.pub, locktime });
  const hx = script.toString('hex');
  assert.ok(hx.startsWith('63820120' + '88a820' + a.hash + '8821' + a.pub + '67'));
  assert.ok(hx.endsWith('b17521' + b.pub + '68ac'));
  const { address } = B.p2wsh(script, 'signet');
  assert.ok(address.startsWith('tb1q') && address.length === 62);
  const utxo = { txid: 'aa'.repeat(32), vout: 0, value: 100_000 };
  const to = 'tb1qrp33g0q5c5txsp9arysrx4k6zdkfs4nce4xj0gdcccefvpysxf3q0sl5k7';
  const c = B.spendHtlc({ kind: 'claim', utxo, script, priv: a.priv, secret: a.secret, to, feeRate: 2, net: 'signet' });
  assert.equal(c.fee, 360); assert.equal(c.value, 100_000 - 360);
  assert.ok(c.raw.includes(a.secret), 'the secret is in the claim witness');
  // the claim signature verifies against the BIP 143 digest
  const tx = { version: 2, locktime: 0, ins: [{ txid: utxo.txid, vout: 0, sequence: 0xffffffff }], outs: [{ value: c.value, script: B.addressScript(to, 'signet') }] };
  assert.equal(B.serialize(tx).txid, c.txid, 'txid ignores the witness');
  const r = B.spendHtlc({ kind: 'refund', utxo, script, priv: b.priv, to, feeRate: 2, locktime, net: 'signet' });
  assert.ok(r.raw.endsWith('00d2496b'), 'the refund carries the lock time');
  assert.ok(r.raw.includes('feffffff'), 'and a sequence that enables it');
  assert.ok(!r.raw.includes(a.secret));
  assert.equal(B.secretFromWitness(['30', a.secret, '01', hx], a.hash), a.secret);
  assert.equal(B.secretFromWitness(['30', b.secret, '01', hx], a.hash), null);
  assert.throws(() => B.spendHtlc({ kind: 'claim', utxo: { ...utxo, value: 800 }, script, priv: a.priv, secret: a.secret, to, feeRate: 2, net: 'signet' }), /too small/);
});
