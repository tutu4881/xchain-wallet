// The Ethereum code against published values (the deeper checks with a real EVM are in contracts/test).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as E from '../src/eth.mjs';

test('keccak-256, addresses, EIP-55, RLP', () => {
  assert.equal(E.keccak256(Buffer.alloc(0)).toString('hex'), 'c5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470');
  assert.equal(E.keccak256(Buffer.from('abc')).toString('hex'), '4e03657aea45a94fc7d47ba826c8d667c0d1e6e33a64a036ec44f58fa12d6c45');
  const one = Buffer.alloc(32); one[31] = 1;
  assert.equal(E.addressOf(one), '0x7E5F4552091A69125d5DfCb7b8C2659029395Bdf');
  for (const a of ['0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed', '0xfB6916095ca1df60bB79Ce92cE3Ea74c37c5d359', '0xdbF03B407c01E7cD3CBea99509d93f8DDDC8C6FB', '0xD1220A0cf47c7B9Be7A2E6BA89F429762e7b9aDb']) {
    assert.equal(E.checksum(a.toLowerCase()), a);
    assert.ok(E.isEthAddress(a));
  }
  assert.ok(!E.isEthAddress('0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAeD'), 'a wrong checksum is refused');
  assert.equal(E.rlp([Buffer.from('cat'), Buffer.from('dog')]).toString('hex'), 'c88363617483646f67');
  assert.equal(E.rlp(0).toString('hex'), '80');
  assert.equal(E.rlp(1024).toString('hex'), '820400');
  assert.equal(E.rlp(Buffer.from('Lorem ipsum dolor sit amet, consectetur adipisicing elit')).toString('hex').slice(0, 4), 'b838');
});

test('amounts', () => {
  assert.equal(E.parseEth('1.5'), 1_500_000_000_000_000_000n);
  assert.equal(E.fmtEth(1_500_000_000_000_000_000n), '1.5 ETH');
  assert.equal(E.fmtEth(1n), '0.000000000000000001 ETH');
  assert.throws(() => E.parseEth('1.0000000000000000001'));
});

test('contract call data', () => {
  // selectors of the deployed functions
  assert.equal(E.HTLC.refund('0x' + '11'.repeat(32)).slice(0, 10), '0x' + E.keccak256(Buffer.from('refund(bytes32)')).subarray(0, 4).toString('hex'));
  assert.equal(E.HTLC.claim('0x' + '11'.repeat(32), '22'.repeat(32)).length, 2 + 2 * (4 + 64));
  const id = E.HTLC.id({ sender: '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed', recipient: '0xfB6916095ca1df60bB79Ce92cE3Ea74c37c5d359', amount: 10n ** 17n, hash: 'ab'.repeat(32), until: 1_800_000_000 });
  assert.match(id, /^0x[0-9a-f]{64}$/);
});
