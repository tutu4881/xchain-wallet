import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, statSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { makeVault } from '../src/vault.mjs';

const PW = 'correct horse 1';
const fresh = () => makeVault(mkdtempSync(join(tmpdir(), 'xw-vault-')));

test('create: three words must be given back before anything is saved', async () => {
  const v = fresh();
  const b = await v.begin();
  assert.equal(b.words.length, 24);
  assert.equal(b.asked.length, 3);
  assert.equal(v.list().length, 0);
  await assert.rejects(v.finish(b.id, Object.fromEntries(b.asked.map((i) => [i, 'wrong'])), PW), /do not match/);
  await assert.rejects(v.finish(b.id, Object.fromEntries(b.asked.map((i) => [i, b.words[i]])), 'short'), /at least 10/);
  const r = await v.finish(b.id, Object.fromEntries(b.asked.map((i) => [i, b.words[i].toUpperCase()])), PW, 'Main');
  assert.equal(r.address, b.address);
  assert.deepEqual(v.list().map((a) => a.name), ['Main']);
  assert.equal(v.currentAddress(), b.address);
  await assert.rejects(v.finish(b.id, {}, PW), /Start again/);
});

test('the file holds no words and no secret in clear', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'xw-vault-'));
  const v = makeVault(dir);
  const b = await v.begin();
  await v.finish(b.id, Object.fromEntries(b.asked.map((i) => [i, b.words[i]])), PW);
  const text = readFileSync(join(dir, `${b.address}.json`), 'utf8');
  for (const w of new Set(b.words)) if (w.length > 4) assert.ok(!text.includes(`"${w}"`) && !text.includes(` ${w} `));
  assert.equal(JSON.parse(text).box.kdf.iter, 600000);
  if (process.platform !== 'win32') assert.equal(statSync(join(dir, `${b.address}.json`)).mode & 0o777, 0o600);
  assert.deepEqual(readdirSync(dir).filter((f) => f.endsWith('.new')), []);
});

test('restore from words gives the same address; unlock, lock, wrong password back-off', async () => {
  const a = fresh();
  const b = await a.begin();
  const v = fresh();
  const r = await v.fromWords(b.words.join(' '), PW, 'Restored');
  assert.equal(r.address, b.address);
  v.lock();
  assert.equal(v.current(), null);
  await assert.rejects(v.unlock(b.address, 'nope nope nope'), /Wrong password/);
  await assert.rejects(v.unlock(b.address, 'nope nope nope'), /Wrong password/);
  await assert.rejects(v.unlock(b.address, 'nope nope nope'), /Wrong password/);
  await assert.rejects(v.unlock(b.address, PW), /Too many wrong passwords/);
  await assert.rejects(v.fromWords(b.words.join(' '), PW), /already/);
});

test('key file and parts restore the same account; remove needs the password', async () => {
  const v = fresh();
  const b = await v.begin();
  await v.finish(b.id, Object.fromEntries(b.asked.map((i) => [i, b.words[i]])), PW);
  const kf = await v.keyFile(b.address, PW, 'file password 1');
  assert.match(kf.filename, /\.xkey$/);
  const w = fresh();
  assert.equal((await w.fromKeyFile(kf.text, 'file password 1', PW)).address, b.address);
  assert.deepEqual(await v.showWords(b.address, PW), b.words);
  await assert.rejects(v.remove(b.address, 'wrong password!'), /Wrong password/);
  await v.remove(b.address, PW);
  assert.equal(v.list().length, 0);
  assert.equal(v.current(), null);
});

test('change password: the old one stops working, the words stay the same; parts restore the account', async () => {
  const v = fresh();
  const b = await v.begin();
  await v.finish(b.id, Object.fromEntries(b.asked.map((i) => [i, b.words[i]])), PW);
  const NEW = 'another long pass 2';
  await assert.rejects(v.changePassword(b.address, 'wrong password', NEW), /Wrong password/);
  await assert.rejects(v.changePassword(b.address, PW, 'short'), /at least 10/);
  await v.changePassword(b.address, PW, NEW);
  v.lock();
  await assert.rejects(v.unlock(b.address, PW), /Wrong password/);
  await v.unlock(b.address, NEW);
  assert.deepEqual(await v.showWords(b.address, NEW), b.words);
  const parts = await v.showParts(b.address, NEW);
  assert.equal(parts.length, 3);
  const w = fresh();
  const r = await w.fromParts(parts[0].words.join(' '), parts[2].words.join(' '), PW);
  assert.equal(r.address, b.address);
});
