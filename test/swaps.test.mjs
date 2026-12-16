// A whole swap between two wallets, with a pretend xchain and a pretend Bitcoin network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash, randomBytes } from 'node:crypto';
import { makeSwaps, LONG, SHORT } from '../src/swaps.mjs';
import { fakeBitcoin } from './fake-bitcoin.mjs';
import { fakeXchain } from './fake-xchain.mjs';

const sha = (h) => createHash('sha256').update(Buffer.from(h, 'hex')).digest('hex');

function wallet(name, clock, x, btc, extra = { swapTestNets: true }) {
  const words = Array.from({ length: 24 }, (_, i) => `${name}${i}`);
  const address = 'x' + createHash('sha256').update(name).digest('hex').slice(0, 48);
  const vault = { current: () => ({ address, words: () => words }) };
  const settings = () => ({ btcApi: { signet: 'https://fake/api' }, ...extra });
  return { address, swaps: makeSwaps({ dir: mkdtempSync(join(tmpdir(), 'xw-swap-')), vault, net: x.net, settings, now: () => clock.t, fetchFn: btc.fetchFn }) };
}
const PAYOUT = 'tb1qrp33g0q5c5txsp9arysrx4k6zdkfs4nce4xj0gdcccefvpysxf3q0sl5k7';
const run = async (w, id, kind) => (await w.swaps.plan(id, kind)).run(() => {});

test('sell XPC for BTC: maker locks XPC, taker pays BTC, maker takes BTC, taker takes XPC with the secret', async () => {
  const clock = { t: 1_800_000_000_000 }; const btc = fakeBitcoin(); const x = fakeXchain(clock);
  const alice = wallet('alice', clock, x, btc), bob = wallet('bob', clock, x, btc);
  const offer = alice.swaps.create({ dir: 'sell', xpc: 100_000, coin: 'btc', amount: '0.001', net: 'signet' });
  assert.ok(offer.link.startsWith('xchain:swap?'));
  const p = bob.swaps.preview(offer.link);
  assert.equal(p.xpc, 100_000); assert.equal(p.amt, '100000');
  const b = bob.swaps.accept(offer.link, { payout: PAYOUT });
  clock.t += 60_000;
  const a = alice.swaps.addReply(offer.id, b.reply, { payout: PAYOUT });
  assert.equal(a.terms.btcAddress, b.terms.btcAddress, 'both compute the same Bitcoin address');
  assert.equal(a.terms.check, b.terms.check, 'and the same check code');

  assert.equal((await bob.swaps.status(b.id)).stage, 'waitFirst');
  assert.equal((await alice.swaps.status(a.id)).stage, 'lockFirst');
  await run(alice, a.id, 'swapLock');
  assert.equal(x.locks[0].until, a.replied + LONG);

  const s1 = await bob.swaps.status(b.id);
  assert.equal(s1.stage, 'paySecond');
  assert.equal(Number(s1.pay.amount), 100_000);
  btc.pay(s1.pay.address, 100_000);
  assert.equal((await alice.swaps.status(a.id)).stage, 'takeSecond', 'one confirmation is enough on signet');
});

test('sell, step by step', async () => {
  const clock = { t: 1_800_000_000_000 }; const btc = fakeBitcoin(); const x = fakeXchain(clock);
  const alice = wallet('alice', clock, x, btc), bob = wallet('bob', clock, x, btc);
  const offer = alice.swaps.create({ dir: 'sell', xpc: 100_000, coin: 'btc', amount: '0.001', net: 'signet' });
  const b = bob.swaps.accept(offer.link, { payout: PAYOUT });
  const a = alice.swaps.addReply(offer.id, b.reply, { payout: PAYOUT });
  await run(alice, a.id, 'swapLock');
  const s1 = await bob.swaps.status(b.id);
  assert.equal(s1.stage, 'paySecond');
  btc.pay(s1.pay.address, 100_000);
  const s2 = await alice.swaps.status(a.id);
  assert.equal(s2.stage, 'takeSecond', s2.text);
  await run(alice, a.id, 'swapClaimCoin');
  assert.equal(btc.broadcast.length, 1);
  const s3 = await bob.swaps.status(b.id);
  assert.equal(s3.stage, 'takeFirst', s3.text);
  assert.ok(s3.secretKnown);
  await run(bob, b.id, 'swapUnlock');
  assert.equal(x.locks[0].status, 'released');
  assert.equal((await bob.swaps.status(b.id)).stage, 'done');
  assert.equal((await alice.swaps.status(a.id)).stage, 'done');
});

test('buy XPC with BTC: maker pays BTC, taker locks XPC, maker takes XPC, taker takes BTC', async () => {
  const clock = { t: 1_800_000_000_000 }; const btc = fakeBitcoin(); const x = fakeXchain(clock);
  const alice = wallet('alice', clock, x, btc), bob = wallet('bob', clock, x, btc);
  const offer = alice.swaps.create({ dir: 'buy', xpc: 50_000, coin: 'btc', amount: '0.0002', net: 'signet' });
  const b = bob.swaps.accept(offer.link, { payout: PAYOUT });
  const a = alice.swaps.addReply(offer.id, b.reply, { payout: PAYOUT });
  const s1 = await alice.swaps.status(a.id);
  assert.equal(s1.stage, 'payFirst');
  btc.pay(s1.pay.address, 20_000);
  const s2 = await bob.swaps.status(b.id);
  assert.equal(s2.stage, 'lockSecond', s2.text);
  await run(bob, b.id, 'swapLock');
  assert.equal(x.locks[0].until, b.replied + SHORT);
  const s3 = await alice.swaps.status(a.id);
  assert.equal(s3.stage, 'takeSecond', s3.text);
  await run(alice, a.id, 'swapUnlock');
  const s4 = await bob.swaps.status(b.id);
  assert.equal(s4.stage, 'takeFirst', s4.text);
  await run(bob, b.id, 'swapClaimCoin');
  assert.equal((await bob.swaps.status(b.id)).stage, 'done');
  assert.equal((await alice.swaps.status(a.id)).stage, 'done');
});

test('nobody takes: the BTC payer gets a refund after the deadline, never before', async () => {
  const clock = { t: 1_800_000_000_000 }; const btc = fakeBitcoin(); const x = fakeXchain(clock);
  const alice = wallet('alice', clock, x, btc), bob = wallet('bob', clock, x, btc);
  const offer = alice.swaps.create({ dir: 'sell', xpc: 100_000, coin: 'btc', amount: '0.001', net: 'signet' });
  const b = bob.swaps.accept(offer.link, { payout: PAYOUT });
  const a = alice.swaps.addReply(offer.id, b.reply, { payout: PAYOUT });
  await run(alice, a.id, 'swapLock');
  btc.pay((await bob.swaps.status(b.id)).pay.address, 100_000);
  assert.equal((await bob.swaps.status(b.id)).stage, 'waitTake');
  await assert.rejects(alice.swaps.plan(a.id, 'swapRefundCoin'), /not due/);
  clock.t = a.replied + SHORT - 2 * 3600_000; // too close to the deadline: Alice may no longer claim
  assert.notEqual((await alice.swaps.status(a.id)).stage, 'takeSecond');
  clock.t = a.replied + SHORT + 60_000;
  const s = await bob.swaps.status(b.id);
  assert.equal(s.stage, 'refund', s.text);
  await run(bob, b.id, 'swapRefundCoin');
  assert.equal((await bob.swaps.status(b.id)).stage, 'refunded');
  clock.t = a.replied + LONG + 60_000;
  assert.equal((await alice.swaps.status(a.id)).stage, 'refunded', 'the XPC went back by themselves');
});

test('links: tampering, own offer, late reply; test networks only when switched on', async () => {
  const clock = { t: 1_800_000_000_000 }; const btc = fakeBitcoin(); const x = fakeXchain(clock);
  const alice = wallet('alice', clock, x, btc), bob = wallet('bob', clock, x, btc);
  const offer = alice.swaps.create({ dir: 'sell', xpc: 100_000, coin: 'btc', amount: '0.001', net: 'signet' });
  assert.throws(() => alice.swaps.preview(offer.link), /your own offer/);
  assert.throws(() => bob.swaps.preview(offer.link.replace('mp=0', 'mp=1')), /damaged/);
  assert.equal(alice.swaps.create({ dir: 'sell', xpc: 100_000, coin: 'btc', amount: '0.001', net: 'bitcoin' }).net, 'bitcoin', 'Bitcoin itself is always on');
  const carol = wallet('carol', clock, x, btc, {});
  assert.throws(() => carol.swaps.create({ dir: 'sell', xpc: 100_000, coin: 'btc', amount: '0.001', net: 'signet' }), /Test networks are off/);
  assert.throws(() => carol.swaps.accept(offer.link, { payout: PAYOUT }), /Test networks are off/);
  const b = bob.swaps.accept(offer.link, { payout: PAYOUT });
  clock.t += 7 * 3600_000;
  assert.throws(() => alice.swaps.addReply(offer.id, b.reply, { payout: PAYOUT }), /too old/);
  assert.throws(() => bob.swaps.accept(offer.link, { payout: PAYOUT }), /expired|already answered/);
});
