// A pretend xchain with hash locks only, for swap tests.
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';

const sha = (h) => createHash('sha256').update(Buffer.from(h, 'hex')).digest('hex');
export function fakeXchain(clock) {
  const locks = [];
  const chain = {
    escrowsOf: async (who) => locks.filter((l) => l.payer === who || l.to === who).map((l) => ({ ...l, status: l.status === 'open' && clock.t >= l.until ? 'expired' : l.status })),
    lock: async (acct, a) => { const id = randomBytes(48).toString('hex'); locks.push({ id, type: 'htlc', payer: acct.address, ...a, status: 'open', secret: null }); return { id }; },
    unlock: async (_acct, id, secret) => { const l = locks.find((x) => x.id === id); assert.equal(sha(secret), l.hash, 'the secret matches'); assert.ok(clock.t < l.until, 'before the deadline'); l.status = 'released'; l.secret = secret; return { id }; },
  };
  return { net: { chain: () => chain }, locks };
}

