// xchain Wallet · the vault: accounts on this computer.
//
// Each account is one file, <dir>/<address>.json = { v, name, address, created, box }, where box is the same encrypted
// key box the web and console wallets use (PBKDF2-SHA256 600k + AES-256-GCM, address as associated data), so a key
// moves between them. Files are written whole (new file, fsync, rename) and readable by their owner only.
//
// The open account lives only in this process. The window never receives the secret or the words, except the words
// once at creation (and again only after the password is typed).
import { mkdirSync, readdirSync, readFileSync, rmSync, openSync, writeSync, fsyncSync, closeSync, renameSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { Account, isAddress } from '../core/sdk/xchain.mjs';

const MIN_PW = 10;
const NAME_MAX = 40;

export class VaultError extends Error { constructor(code, msg) { super(msg); this.code = code; } }
const fail = (code, msg) => { throw new VaultError(code, msg); };

function writeSecret(path, text) {
  const tmp = `${path}.${process.pid}.new`;
  rmSync(tmp, { force: true });
  const fd = openSync(tmp, 'wx', 0o600);
  try { writeSync(fd, text); fsyncSync(fd); } finally { closeSync(fd); }
  try { renameSync(tmp, path); } catch (e) { rmSync(tmp, { force: true }); throw e; }
}

const cleanName = (s, fallback) => String(s ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, NAME_MAX) || fallback;
const checkPw = (pw) => { if (typeof pw !== 'string' || pw.length < MIN_PW) fail('WEAK_PASSWORD', `The password needs at least ${MIN_PW} characters`); };

export function makeVault(dir, { now = Date.now } = {}) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = (address) => {
    if (!isAddress(address)) fail('BAD_ADDRESS', 'Not an xchain address');
    return join(dir, `${address}.json`);
  };
  const read = (address) => {
    try { return JSON.parse(readFileSync(file(address), 'utf8')); } catch { fail('NO_ACCOUNT', 'This account is not on this computer'); }
  };

  let open = null;          // { address, account }
  const pending = new Map(); // creation in progress: id → { account, asked }
  const tries = new Map();   // address → { n, until } wrong-password back-off

  function list() {
    const out = [];
    for (const f of readdirSync(dir)) {
      if (!/^x[0-9a-f]{48}\.json$/.test(f)) continue;
      try { const r = JSON.parse(readFileSync(join(dir, f), 'utf8')); out.push({ address: r.address, name: r.name, created: r.created }); } catch { /* damaged file: skipped, never deleted */ }
    }
    return out.sort((a, b) => a.created - b.created);
  }

  async function save(account, password, name) {
    checkPw(password);
    const path = file(account.address);
    if (existsSync(path)) fail('EXISTS', 'This account is already on this computer');
    const box = await account.lock(password);
    writeSecret(path, JSON.stringify({ v: 1, name: cleanName(name, `Account ${list().length + 1}`), address: account.address, created: now(), box }, null, 1));
    open = { address: account.address, account };
    return { address: account.address };
  }

  // ── create: words shown once, three of them asked back, then saved ──
  async function begin() {
    const account = await Account.create();
    const id = Buffer.from(globalThis.crypto.getRandomValues(new Uint8Array(12))).toString('hex');
    const pick = new Set();
    while (pick.size < 3) pick.add(globalThis.crypto.getRandomValues(new Uint8Array(1))[0] % 24);
    pending.clear();
    pending.set(id, { account, asked: [...pick].sort((a, b) => a - b) });
    return { id, address: account.address, words: account.words(), asked: pending.get(id).asked };
  }
  async function finish(id, answers, password, name) {
    const p = pending.get(id);
    if (!p) fail('NO_PENDING', 'Start again: the new account was not kept');
    const ok = p.asked.every((i) => String(answers?.[i] ?? '').trim().toLowerCase() === p.account.words()[i]);
    if (!ok) fail('WRONG_WORDS', 'These words do not match. Check your copy of the 24 words.');
    const r = await save(p.account, password, name);
    pending.delete(id);
    return r;
  }
  const cancel = () => pending.clear();

  // ── restore ──
  async function fromWords(text, password, name) {
    const { account, fixed } = await Account.fromWords(text);
    return { ...(await save(account, password, name)), fixed };
  }
  async function fromParts(a, b, password, name, c = null) { return save(await Account.fromParts(c ? [a, b, c] : [a, b]), password, name); }
  async function fromKeyFile(text, filePassword, password, name) { return save(await Account.fromKeyFile(text, filePassword), password, name); }

  // ── open / close ──
  async function unlock(address, password) {
    const t = tries.get(address);
    if (t && t.until > now()) fail('WAIT', `Too many wrong passwords. Try again in ${Math.ceil((t.until - now()) / 1000)} s.`);
    const r = read(address);
    try {
      const account = await Account.unlock(r.box, String(password ?? ''));
      if (account.address !== address) fail('MISMATCH', 'The key in this file is for another address');
      tries.delete(address);
      open = { address, account };
      return { address, name: r.name };
    } catch (e) {
      if (e instanceof VaultError) throw e;
      const n = (t?.n ?? 0) + 1;
      tries.set(address, { n, until: n >= 3 ? now() + Math.min(300, 2 ** (n - 2)) * 1000 : 0 });
      fail('BAD_PASSWORD', 'Wrong password');
    }
  }
  const lock = () => { open = null; pending.clear(); };
  const current = () => open?.account ?? null;
  const currentAddress = () => open?.address ?? null;

  // ── things that need the password again ──
  async function check(address, password) {
    const r = read(address);
    try { return await Account.unlock(r.box, String(password ?? '')); } catch { fail('BAD_PASSWORD', 'Wrong password'); }
  }
  async function verifyPassword(address, password) { await check(address, password); return true; }
  async function showWords(address, password) { return (await check(address, password)).words(); }
  async function keyFile(address, password, filePassword) {
    checkPw(filePassword);
    return (await check(address, password)).keyFile(filePassword);
  }
  async function remove(address, password) {
    await check(address, password);
    rmSync(file(address));
    if (open?.address === address) open = null;
  }
  async function showParts(address, password) { return (await check(address, password)).parts(); }
  async function changePassword(address, oldPw, newPw) {
    checkPw(newPw);
    const account = await check(address, oldPw);
    const r = read(address);
    r.box = await account.lock(newPw);
    r.changed = now();
    writeSecret(file(address), JSON.stringify(r, null, 1));
    return { address };
  }
  function rename(address, name) {
    const r = read(address);
    r.name = cleanName(name, r.name);
    writeSecret(file(address), JSON.stringify(r, null, 1));
    return { address, name: r.name };
  }

  return { list, begin, finish, cancel, fromWords, fromParts, fromKeyFile, unlock, lock, current, currentAddress, verifyPassword, showWords, showParts, changePassword, keyFile, remove, rename };
}
