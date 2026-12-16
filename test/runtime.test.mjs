// The Node.js runtime for the own node: kept only if its SHA-256 is the pinned one; one file out of a .tar.gz.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { mkdtempSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeRuntime, NODE_FILES, NODE_VERSION } from '../src/runtime.mjs';

const sha = (b) => createHash('sha256').update(b).digest('hex');
function tarEntry(name, data) {
  const h = Buffer.alloc(512);
  h.write(name, 0, 'utf8');
  h.write('0000755\0', 100); h.write('0000000\0', 108); h.write('0000000\0', 116);
  h.write(data.length.toString(8).padStart(11, '0') + '\0', 124);
  h.write('00000000000\0', 136); h.write('        ', 148); h[156] = 0x30; h.write('ustar\0', 257); h.write('00', 263);
  let sum = 0; for (const b of h) sum += b; h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
  return Buffer.concat([h, data, Buffer.alloc(Math.ceil(data.length / 512) * 512 - data.length)]);
}
const serve = (body) => async () => new Response(body, { headers: { 'content-length': String(body.length) } });

test('pinned for every desktop platform the wallet is built for', () => {
  for (const k of ['win32-x64', 'linux-x64', 'darwin-x64', 'darwin-arm64']) assert.match(NODE_FILES[k][1], /^[0-9a-f]{64}$/);
  assert.match(NODE_VERSION, /^v24\./);
});

test('a .tar.gz: only the binary is kept, and only with the right hash', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wrt-'));
  try {
    const bin = Buffer.from('#!/bin/sh\necho node\n'.repeat(300));
    const tgz = gzipSync(Buffer.concat([tarEntry('node-x/README.md', Buffer.from('hi')), tarEntry('node-x/bin/node', bin), tarEntry('node-x/lib/x.js', Buffer.alloc(3000, 1)), Buffer.alloc(1024)]));
    let seen = 0;
    const rt = makeRuntime({ dir, platform: 'linux', arch: 'x64', files: { 'linux-x64': ['n.tar.gz', sha(tgz), 'node-x/bin/node'] }, fetchImpl: serve(tgz), onProgress: (g) => { seen = g; } });
    assert.equal(rt.ready(), false);
    const p = await rt.ensure();
    assert.deepEqual(readFileSync(p), bin);
    assert.equal(seen, tgz.length);
    assert.equal(rt.ready(), true);
    const bad = makeRuntime({ dir: join(dir, 'b'), platform: 'linux', arch: 'x64', files: { 'linux-x64': ['n.tar.gz', '0'.repeat(64), 'node-x/bin/node'] }, fetchImpl: serve(tgz) });
    await assert.rejects(bad.ensure(), /does not match/);
    assert.equal(bad.ready(), false);
    assert.equal(existsSync(join(dir, 'b', NODE_VERSION, 'download.part')), false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a plain binary (Windows) and an unknown platform', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wrt-'));
  try {
    const exe = Buffer.alloc(5000, 7);
    const rt = makeRuntime({ dir, platform: 'win32', arch: 'x64', files: { 'win32-x64': ['win-x64/node.exe', sha(exe), null] }, fetchImpl: serve(exe) });
    assert.deepEqual(readFileSync(await rt.ensure()), exe);
    const none = makeRuntime({ dir, platform: 'aix', arch: 'ppc64' });
    assert.equal(none.supported, false);
    await assert.rejects(none.ensure(), /No Node.js build/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
