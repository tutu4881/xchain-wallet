// "Run a node on this computer": the network file only from the main network, peers from /status, the seed last.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeNode } from '../src/node.mjs';

const MAIN = 'a'.repeat(96);
const fake = (net, known = []) => async (url) => {
  const path = new URL(url).pathname;
  const body = path === '/netconfig' ? { genesis: { z: 'g' }, validators: [] } : path === '/chain' ? { net, height: 10 } : path === '/status' ? { known } : null;
  return body ? new Response(JSON.stringify(body)) : new Response('{}', { status: 404 });
};

test('the network file is taken only from a node on the main network', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wnode-'));
  try {
    const bad = makeNode({ dir, script: 'x', mainnet: MAIN, sources: () => ['https://a.example'], fetchImpl: fake('b'.repeat(96)) });
    await assert.rejects(bad.prepare(), /another network/);
    assert.equal(existsSync(join(dir, 'net.json')), false);
    const good = makeNode({ dir, script: 'x', mainnet: MAIN, sources: () => ['https://a.example', 'https://b.example'], fetchImpl: fake(MAIN) });
    await good.prepare();
    assert.deepEqual(JSON.parse(readFileSync(join(dir, 'net.json'), 'utf8')).genesis, { z: 'g' });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('peers: the public ones a node knows, then the seed; junk is left out', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wnode-'));
  try {
    const n = makeNode({ dir, script: 'x', mainnet: MAIN, seed: 'seed.example:1', sources: () => ['https://a.example'],
      fetchImpl: fake(MAIN, ['p2p.one.example:3101', '1.2.3.4:9001', 'bad host:1', 'seed.example:1', 42]) });
    assert.deepEqual(await n.peers(), ['p2p.one.example:3101', '1.2.3.4:9001', 'seed.example:1']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('off by default: no url, state says off', () => {
  const n = makeNode({ dir: join(tmpdir(), 'wnode-none'), script: 'x', mainnet: MAIN, sources: () => [] });
  assert.equal(n.url(), null);
  assert.equal(n.state().on, false);
});
