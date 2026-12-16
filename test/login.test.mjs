// Sign in with xchain from the wallet: what is shown, what is signed, where it goes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { Account } from '../core/sdk/xchain.mjs';
import { createRequest, requestCode, verifyProof } from '../core/sdk/login.mjs';
import { makeActions } from '../src/actions.mjs';

async function setup(raw = { nick: 'alice', unspent: [] }) {
  const acct = await Account.create();
  const vault = { current: () => acct, currentAddress: () => acct.address };
  const net = { chain: () => ({ account: async () => ({ raw: { ...raw, count: 5000 } }) }) };
  const actions = makeActions({ vault, net, settings: () => ({ askPassword: false }), checkPassword: async () => {} });
  return { acct, actions };
}

function site() {
  const got = [];
  const srv = http.createServer((req, res) => {
    let b = ''; req.on('data', (c) => { b += c; }).on('end', () => { got.push(JSON.parse(b).proof); res.setHeader('content-type', 'application/json'); res.end('{"ok":true}'); });
  });
  return new Promise((ok) => srv.listen(0, '127.0.0.1', () => ok({ srv, got, host: `127.0.0.1:${srv.address().port}` })));
}

test('shows the site and needs, signs once, and the proof reaches the callback and verifies', async () => {
  const { acct, actions } = await setup();
  const s = await site();
  try {
    const req = createRequest({ domain: s.host, callback: `http://${s.host}/xchain/callback`, statement: 'Sign in to Shop', need: { nick: true, minXpc: 100 } });
    const p = await actions.prepare('login', { code: `xchain:login#${requestCode(req)}` });
    assert.equal(p.domain, s.host);
    assert.equal(p.statement, 'Sign in to Shop');
    assert.deepEqual(p.needs, ['a @nick', 'at least 100 XPC']);
    assert.deepEqual(p.missing, ['enough XPC']); // 5 XPC on the account
    assert.equal(p.replyTo, `${s.host}/xchain/callback`);
    const r = await actions.confirm(p.id, null);
    assert.equal(r.result.delivered, true);
    assert.equal(s.got.length, 1);
    const v = await verifyProof(s.got[0], { domain: s.host, request: req });
    assert.deepEqual(v, { ok: true, address: acct.address });
    await assert.rejects(actions.confirm(p.id, null), /prepare it again/);
  } finally { s.srv.close(); }
});

test('no reply address: the proof is handed back to paste', async () => {
  const { actions } = await setup();
  const req = createRequest({ domain: 'shop.example' });
  const p = await actions.prepare('login', { code: requestCode(req) });
  assert.equal(p.replyTo, null);
  const r = await actions.confirm(p.id, null);
  assert.equal(r.result.delivered, false);
  assert.equal((await verifyProof(JSON.parse(r.result.proof), { domain: 'shop.example', request: req })).ok, true);
});

test('refused: not a code, expired, reply address on another site', async () => {
  const { actions } = await setup();
  await assert.rejects(actions.prepare('login', { code: 'hello' }), /not a sign-in code/);
  const old = createRequest({ domain: 'shop.example', now: Date.now() - 20 * 60_000 });
  await assert.rejects(actions.prepare('login', { code: requestCode(old) }), /expired/);
  const req = createRequest({ domain: 'shop.example' });
  const evil = { ...req, callback: 'https://evil.example/cb' };
  await assert.rejects(actions.prepare('login', { code: requestCode(evil) }), /not on shop\.example/);
});
