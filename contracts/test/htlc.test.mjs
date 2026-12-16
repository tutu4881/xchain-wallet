// The hash-lock contract on a local EVM, driven only through the wallet's own Ethereum code (src/eth.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomBytes, createHash } from 'node:crypto';
import { keccak_256 as refKeccak } from '@noble/hashes/sha3.js';
import { createTxFromRLP } from '@ethereumjs/tx';
import { hexToBytes } from '@ethereumjs/util';
import { createCustomCommon, Mainnet, Hardfork } from '@ethereumjs/common';
const SEPOLIA = createCustomCommon({ chainId: 11155111 }, Mainnet, { hardfork: Hardfork.Cancun });
import { localEvm } from './local-evm.mjs';
import * as E from '../../src/eth.mjs';

const art = JSON.parse(readFileSync(new URL('../build/XchainHashLock.json', import.meta.url)));
const sha = (h) => createHash('sha256').update(Buffer.from(h, 'hex')).digest('hex');
const key = () => { const priv = randomBytes(32); return { priv, address: E.addressOf(priv) }; };
const ETH = E.WEI;

async function setup() {
  const chain = await localEvm();
  const r = E.rpc('http://local', { fetchFn: chain.fetchFn });
  const owner = key(), alice = key(), bob = key(), carol = key();
  for (const k of [owner, alice, bob, carol]) await chain.fund(k.address, 10n * ETH);
  const d = await E.sendTx(r, owner.priv, { chainId: 11155111, to: undefined, data: art.bytecode });
  const contract = (await r.receipt(d.hash)).contractAddress;
  assert.ok(contract, 'deployed');
  const send = async (k, data, value = 0n) => { const s = await E.sendTx(r, k.priv, { chainId: 11155111, to: contract, data, value }); return r.receipt(s.hash); };
  const get = async (id) => E.HTLC.decodeLock(await r.ethCall(contract, E.HTLC.getLock(id)));
  return { chain, r, contract, owner, alice, bob, carol, send, get };
}

test('keccak matches the reference on many lengths', () => {
  for (const n of [0, 1, 55, 56, 135, 136, 137, 271, 272, 1000]) {
    const b = randomBytes(n);
    assert.equal(E.keccak256(b).toString('hex'), Buffer.from(refKeccak(b)).toString('hex'), `length ${n}`);
  }
});

test('our signed transactions are read back by @ethereumjs with the right sender and fields', () => {
  for (let i = 0; i < 10; i++) {
    const k = key();
    const t = { chainId: 11155111, nonce: i, maxPriorityFeePerGas: 1_500_000_000n, maxFeePerGas: 30_000_000_000n + BigInt(i), gas: 100_000n, to: key().address, value: 123456789n * BigInt(i + 1), data: '0x' + randomBytes(i * 7).toString('hex') };
    const s = E.signTx(t, k.priv);
    const tx = createTxFromRLP(hexToBytes(s.raw), { common: SEPOLIA });
    assert.ok(tx.verifySignature());
    assert.equal(tx.getSenderAddress().toString(), k.address.toLowerCase());
    assert.equal(tx.value, t.value); assert.equal(tx.nonce, BigInt(i)); assert.equal(tx.to.toString(), t.to.toLowerCase());
    assert.equal('0x' + Buffer.from(tx.hash()).toString('hex'), s.hash);
  }
});

test('lock, then claim with the secret: the ETH goes to the recipient and the secret is readable', async () => {
  const { chain, contract, alice, bob, carol, send, get, r } = await setup();
  const secret = randomBytes(32).toString('hex'), hash = sha(secret), until = chain.time + 3600, amount = ETH / 10n;
  const rc = await send(alice, E.HTLC.lock(bob.address, hash, until), amount);
  assert.equal(rc.status, '0x1');
  const id = E.HTLC.id({ sender: alice.address, recipient: bob.address, amount, hash, until });
  let l = await get(id);
  assert.equal(l.state, 1); assert.equal(l.amount, amount); assert.equal(l.recipient, bob.address); assert.equal(l.until, until);
  assert.equal(await chain.balance(contract), amount);
  // a wrong secret and an early refund both fail
  await assert.rejects(send(carol, E.HTLC.claim(id, randomBytes(32).toString('hex'))), /reverted/, 'a wrong secret is refused');
  await assert.rejects(send(carol, E.HTLC.refund(id)), /reverted/, 'no refund before the time');
  const before = await chain.balance(bob.address);
  // carol sends the claim (pays the fee), but the ETH goes to bob
  assert.equal((await send(carol, E.HTLC.claim(id, secret))).status, '0x1');
  assert.equal(await chain.balance(bob.address) - before, amount);
  l = await get(id);
  assert.equal(l.state, 2); assert.equal(l.secret, secret);
  assert.equal(await chain.balance(contract), 0n);
  await assert.rejects(E.sendTx(r, carol.priv, { chainId: 11155111, to: contract, data: E.HTLC.claim(id, secret) }), /reverted/, 'paid only once');
});

test('refund only after the time, only to the sender; no claim after the time', async () => {
  const { chain, r, contract, alice, bob, carol, send, get } = await setup();
  const secret = randomBytes(32).toString('hex'), hash = sha(secret), until = chain.time + 3600, amount = 2n * ETH;
  await send(alice, E.HTLC.lock(bob.address, hash, until), amount);
  const id = E.HTLC.id({ sender: alice.address, recipient: bob.address, amount, hash, until });
  await assert.rejects(E.sendTx(r, carol.priv, { chainId: 11155111, to: contract, data: E.HTLC.refund(id) }), /reverted/, 'too early');
  chain.time = until;
  await assert.rejects(E.sendTx(r, bob.priv, { chainId: 11155111, to: contract, data: E.HTLC.claim(id, secret) }), /reverted/, 'too late to claim');
  const before = await chain.balance(alice.address);
  assert.equal((await send(carol, E.HTLC.refund(id))).status, '0x1');
  assert.equal(await chain.balance(alice.address) - before, amount);
  assert.equal((await get(id)).state, 3);
});

test('bad locks are refused: no value, zero recipient, time in the past or over 30 days, same lock twice', async () => {
  const { chain, r, contract, alice, bob } = await setup();
  const h = sha(randomBytes(32).toString('hex'));
  const bad = (data, value) => assert.rejects(E.sendTx(r, alice.priv, { chainId: 11155111, to: contract, data, value }), /reverted/);
  await bad(E.HTLC.lock(bob.address, h, chain.time + 60), 0n);
  await bad(E.HTLC.lock('0x' + '00'.repeat(20), h, chain.time + 60), 1n);
  await bad(E.HTLC.lock(bob.address, h, chain.time), 1n);
  await bad(E.HTLC.lock(bob.address, h, chain.time + 31 * 86400), 1n);
  await bad(E.HTLC.lock(bob.address, '00'.repeat(32), chain.time + 60), 1n);
  const ok = E.HTLC.lock(bob.address, h, chain.time + 60);
  await E.sendTx(r, alice.priv, { chainId: 11155111, to: contract, data: ok, value: 5n });
  await bad(ok, 5n);
});

test('the build is reproducible from the source', async () => {
  const { execFileSync } = await import('node:child_process');
  const before = readFileSync(new URL('../build/XchainHashLock.json', import.meta.url), 'utf8');
  execFileSync(process.execPath, ['build.mjs'], { cwd: new URL('..', import.meta.url) });
  assert.equal(readFileSync(new URL('../build/XchainHashLock.json', import.meta.url), 'utf8'), before);
});
