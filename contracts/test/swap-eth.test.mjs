// Whole XPC ⇄ ETH swaps between two wallets: the real contract on a local EVM, a pretend xchain.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash, randomBytes } from 'node:crypto';
import { localEvm } from './local-evm.mjs';
import { fakeXchain } from '../../test/fake-xchain.mjs';
import { makeSwaps, LONG, SHORT } from '../../src/swaps.mjs';
import * as E from '../../src/eth.mjs';

const art = JSON.parse(readFileSync(new URL('../build/XchainHashLock.json', import.meta.url)));
const ETH = E.WEI;

async function world() {
  const evm = await localEvm();
  const clock = { t: evm.time * 1000 };
  const r = E.rpc('http://local', { fetchFn: evm.fetchFn });
  const deployer = randomBytes(32);
  await evm.fund(E.addressOf(deployer), ETH);
  const d = await E.sendTx(r, deployer, { chainId: 11155111, data: art.bytecode });
  const contract = (await r.receipt(d.hash)).contractAddress;
  const x = fakeXchain(clock);
  const settings = () => ({ ethRpc: { sepolia: 'http://local' }, ethContract: { sepolia: contract }, swapTestNets: true });
  const wallet = (name) => {
    const words = Array.from({ length: 24 }, (_, i) => `${name}${i}`);
    const address = 'x' + createHash('sha256').update(name).digest('hex').slice(0, 48);
    const swaps = makeSwaps({ dir: mkdtempSync(join(tmpdir(), 'xw-eth-')), vault: { current: () => ({ address, words: () => words }) }, net: x.net, settings, now: () => clock.t, fetchFn: evm.fetchFn });
    return { address, swaps };
  };
  const alice = wallet('alice'), bob = wallet('bob');
  // keep the EVM clock with the wallet clock, and mine a few blocks for confirmations
  const tick = (ms = 60_000) => { clock.t += ms; evm.time = Math.floor(clock.t / 1000); evm.mine(3); };
  return { evm, clock, r, contract, x, alice, bob, tick };
}
const run = async (w, id, kind) => (await w.swaps.plan(id, kind)).run(() => {});

test('sell XPC for ETH: maker locks XPC, taker locks ETH, maker takes ETH, taker takes XPC', async () => {
  const { evm, x, alice, bob, tick, contract } = await world();
  const offer = alice.swaps.create({ dir: 'sell', xpc: 100_000, coin: 'eth', amount: '0.25', net: 'sepolia' });
  const b = bob.swaps.accept(offer.link);
  const a = alice.swaps.addReply(offer.id, b.reply);
  assert.equal(a.terms.lockId, b.terms.lockId, 'both compute the same lock id');
  const bobEth = (await bob.swaps.ethAccount('sepolia')).address, aliceEth = (await alice.swaps.ethAccount('sepolia')).address;
  await evm.fund(bobEth, ETH); await evm.fund(aliceEth, ETH / 100n);
  await run(alice, a.id, 'swapLock');
  tick();
  const s1 = await bob.swaps.status(b.id);
  assert.equal(s1.stage, 'paySecond', s1.text);
  assert.equal(s1.action.kind, 'swapLockCoin');
  const p = await bob.swaps.plan(b.id, 'swapLockCoin');
  assert.equal(p.summary.lockText, '0.25 ETH');
  await p.run();
  assert.equal(await evm.balance(contract), ETH / 4n);
  tick();
  const s2 = await alice.swaps.status(a.id);
  assert.equal(s2.stage, 'takeSecond', s2.text);
  const before = await evm.balance(aliceEth);
  await run(alice, a.id, 'swapClaimCoin');
  assert.ok(await evm.balance(aliceEth) - before > ETH / 4n - ETH / 1000n, 'alice got the 0.25 ETH (less the fee)');
  tick();
  const s3 = await bob.swaps.status(b.id);
  assert.equal(s3.stage, 'takeFirst', s3.text);
  await run(bob, b.id, 'swapUnlock');
  assert.equal(x.locks[0].status, 'released');
  assert.equal((await bob.swaps.status(b.id)).stage, 'done');
  assert.equal((await alice.swaps.status(a.id)).stage, 'done');
});

test('buy XPC with ETH: maker locks ETH, taker locks XPC, maker takes XPC, taker takes ETH with the secret from xchain', async () => {
  const { evm, alice, bob, tick } = await world();
  const offer = alice.swaps.create({ dir: 'buy', xpc: 50_000, coin: 'eth', amount: '0.01', net: 'sepolia' });
  const b = bob.swaps.accept(offer.link);
  const a = alice.swaps.addReply(offer.id, b.reply);
  const aliceEth = (await alice.swaps.ethAccount('sepolia')).address, bobEth = (await bob.swaps.ethAccount('sepolia')).address;
  await evm.fund(aliceEth, ETH / 10n); await evm.fund(bobEth, ETH / 100n);
  const s1 = await alice.swaps.status(a.id);
  assert.equal(s1.stage, 'payFirst'); assert.equal(s1.action.kind, 'swapLockCoin');
  await run(alice, a.id, 'swapLockCoin');
  tick();
  const s2 = await bob.swaps.status(b.id);
  assert.equal(s2.stage, 'lockSecond', s2.text);
  await run(bob, b.id, 'swapLock');
  tick();
  const s3 = await alice.swaps.status(a.id);
  assert.equal(s3.stage, 'takeSecond', s3.text);
  await run(alice, a.id, 'swapUnlock');
  tick();
  const s4 = await bob.swaps.status(b.id);
  assert.equal(s4.stage, 'takeFirst', s4.text);
  const before = await evm.balance(bobEth);
  await run(bob, b.id, 'swapClaimCoin');
  assert.ok(await evm.balance(bobEth) > before);
  assert.equal((await bob.swaps.status(b.id)).stage, 'done');
  assert.equal((await alice.swaps.status(a.id)).stage, 'done');
});

test('nobody takes the ETH: refund only after the time; not enough ETH is refused clearly; sending ETH out works', async () => {
  const { evm, alice, bob, tick, clock } = await world();
  const offer = alice.swaps.create({ dir: 'sell', xpc: 100_000, coin: 'eth', amount: '0.5', net: 'sepolia' });
  const b = bob.swaps.accept(offer.link);
  const a = alice.swaps.addReply(offer.id, b.reply);
  const bobEth = (await bob.swaps.ethAccount('sepolia')).address;
  await run(alice, a.id, 'swapLock');
  tick();
  await assert.rejects(bob.swaps.plan(b.id, 'swapLockCoin'), /Not enough ETH on your swap address/);
  await evm.fund(bobEth, ETH);
  await run(bob, b.id, 'swapLockCoin');
  tick();
  assert.equal((await bob.swaps.status(b.id)).stage, 'waitTake');
  await assert.rejects(bob.swaps.plan(b.id, 'swapRefundCoin'), /not due/);
  clock.t = a.replied + SHORT + 60_000; tick(0);
  const s = await bob.swaps.status(b.id);
  assert.equal(s.stage, 'refund', s.text);
  const before = await evm.balance(bobEth);
  await run(bob, b.id, 'swapRefundCoin');
  assert.ok(await evm.balance(bobEth) - before > ETH / 2n - ETH / 1000n);
  assert.equal((await bob.swaps.status(b.id)).stage, 'refunded');
  clock.t = a.replied + LONG + 60_000; tick(0);
  assert.equal((await alice.swaps.status(a.id)).stage, 'refunded');
  // send ETH out of the swap address
  const to = E.addressOf(randomBytes(32));
  const p = await bob.swaps.ethSendPlan({ net: 'sepolia', to, amount: '0.1' });
  await p.run();
  assert.equal(await evm.balance(to), ETH / 10n);
  const all = await bob.swaps.ethSendPlan({ net: 'sepolia', to, amount: 'all' });
  await all.run();
  assert.ok(await evm.balance(bobEth) < ETH / 1000n, 'only fee dust left');
});

test('a wrong network or a missing contract is refused before anything is signed', async () => {
  const { alice } = await world();
  const evm2 = await localEvm({ chainId: 1 });
  const w = makeSwaps({ dir: mkdtempSync(join(tmpdir(), 'xw-eth-')), vault: { current: () => ({ address: 'x' + '1'.repeat(48), words: () => ['a'] }) }, net: {}, settings: () => ({ ethRpc: { sepolia: 'http://local' }, ethContract: { sepolia: '0x' + '11'.repeat(20) } }), fetchFn: evm2.fetchFn });
  assert.match((await w.ethAccount('sepolia')).error, /another network/);
  const w2 = makeSwaps({ dir: mkdtempSync(join(tmpdir(), 'xw-eth-')), vault: { current: () => ({ address: 'x' + '1'.repeat(48), words: () => ['a'] }) }, net: {}, settings: () => ({}), fetchFn: evm2.fetchFn });
  assert.match((await w2.ethAccount('ethereum')).error, /contract on Ethereum is not set/);
  assert.throws(() => alice.swaps.create({ dir: 'sell', xpc: 100_000, coin: 'eth', amount: '1', net: 'ethereum' }), /contract on Ethereum is not set/);
  assert.throws(() => w2.create({ dir: 'sell', xpc: 100_000, coin: 'eth', amount: '1', net: 'sepolia' }), /Test networks are off/);
});
