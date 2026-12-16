// xchain Wallet · cross-chain swaps XPC ⇄ BTC and XPC ⇄ ETH with hash locks (atomic: both sides happen, or both get
// their money back).
//
// Two people, two messages:
//   1. The maker creates an offer link (what they give, what they want, the hash of a secret only they know).
//   2. The taker opens it and sends back a short reply code (their xchain address, their swap key, the time).
// From the reply time both wallets compute the same deadlines and the same lock on the other chain (a Bitcoin HTLC
// address, or the id of a lock in the Ethereum contract), so nothing else has to be exchanged. Then:
//   · the maker locks first, for 48 h;
//   · the taker checks it and locks their side, for 30 h;
//   · the maker takes the taker's side with the secret — which makes the secret public;
//   · the taker uses that secret to take the maker's side (18 h left for it).
// If anyone stops halfway, each lock goes back to its owner after its deadline (XPC by the chain itself, BTC and ETH
// with a refund transaction this wallet signs).
//
// Nothing secret is stored: the secret and the swap keys are derived from the account's seed and the swap number, so
// they come back after a restart or on another computer with the same 24 words.
//
// Bitcoin: the BTC is sent to the HTLC address from any Bitcoin wallet; this wallet signs only the claim or refund.
// Ethereum: each account has one swap address (derived); its ETH pays for the lock and the fees, and what a swap brings
// in arrives there. The lock is in XchainHashLock (contracts/), whose address is set per network.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import * as B from './btc.mjs';
import * as E from './eth.mjs';

export const LONG = 48 * 3600_000, SHORT = 30 * 3600_000;
const REPLY_WINDOW = 6 * 3600_000;        // the maker must lock within 6 h of the reply
const TAKER_MARGIN = 6 * 3600_000;        // the taker locks only if the maker still has 6 h to take it
const CLAIM_MARGIN_X = 15 * 60_000;       // unlock XPC at least 15 min before the lock ends

class SwapError extends Error { constructor(code, msg) { super(msg); this.code = code; } }
const fail = (code, msg) => { throw new SwapError(code, msg); };
const sha = (s) => createHash('sha256').update(s).digest('hex');
const isX = (a) => /^x[0-9a-f]{48}$/.test(a ?? '');

// ── the coins on the other side ──
const SAT = 100_000_000n;
export const fmtBtc = (sats) => { const n = BigInt(sats), f = (n % SAT).toString().padStart(8, '0').replace(/0+$/, ''); return `${n / SAT}${f ? '.' + f : ''} BTC`; };
export function parseBtc(s) {
  const t = String(s ?? '').trim();
  if (!/^\d+(\.\d{1,8})?$/.test(t)) fail('BAD_AMOUNT', 'BTC amount: a number with up to 8 decimals');
  const [i, f = ''] = t.split('.');
  const n = BigInt(i) * SAT + BigInt(f.padEnd(8, '0'));
  if (n < 10_000n || n > 21_000_000n * SAT) fail('BAD_AMOUNT', 'At least 0.0001 BTC');
  return n.toString();
}
const MIN_WEI = 10n ** 14n; // 0.0001 ETH
export const COINS = {
  btc: {
    sym: 'BTC', name: 'Bitcoin', nets: B.NETS, external: true, claimMargin: 3 * 3600_000,
    parse: parseBtc, fmt: fmtBtc,
    validKey: (k) => { if (!/^0[23][0-9a-f]{64}$/.test(k ?? '')) return false; try { B.pointOf(Buffer.from(k, 'hex')); return true; } catch { return false; } },
  },
  eth: {
    sym: 'ETH', name: 'Ethereum', nets: E.ETH_NETS, external: false, claimMargin: 3600_000,
    parse: (s) => { let w; try { w = E.parseEth(s); } catch (e) { fail('BAD_AMOUNT', e.message); } if (w < MIN_WEI || w > 10n ** 26n) fail('BAD_AMOUNT', 'At least 0.0001 ETH'); return w.toString(); },
    fmt: (w) => E.fmtEth(w),
    validKey: (k) => E.isEthAddress(k),
  },
};
const coinOf = (c) => COINS[c] ?? fail('BAD_COIN', 'Unknown coin');
const netOf = (c, n) => coinOf(c).nets[n] ?? fail('BAD_NET', `Unknown ${coinOf(c).name} network`);
export const fmtCoin = (c, a) => coinOf(c).fmt(a);

// ── links ──
export function offerLink(o) {
  const q = new URLSearchParams({ v: '2', d: o.dir, x: String(o.xpc), c: o.coin, a: String(o.amt), n: o.net, h: o.hash, ma: o.makerX, mp: o.makerKey, e: String(o.expires) });
  return `xchain:swap?${q}`;
}
export function parseOffer(link) {
  const s = String(link ?? '').trim();
  if (!s.startsWith('xchain:swap?')) fail('BAD_LINK', 'Not an xchain swap offer');
  const q = new URLSearchParams(s.slice('xchain:swap?'.length));
  const o = { dir: q.get('d'), xpc: Number(q.get('x')), coin: q.get('c'), amt: q.get('a'), net: q.get('n'), hash: q.get('h'), makerX: q.get('ma'), makerKey: q.get('mp'), expires: Number(q.get('e')) };
  const c = COINS[o.coin];
  if (q.get('v') !== '2' || !c || !['sell', 'buy'].includes(o.dir) || !Number.isSafeInteger(o.xpc) || o.xpc < 1000 || !/^\d{1,30}$/.test(o.amt ?? '')
    || !c.nets[o.net] || !/^[0-9a-f]{64}$/.test(o.hash ?? '') || !isX(o.makerX) || !c.validKey(o.makerKey) || !Number.isSafeInteger(o.expires)) fail('BAD_LINK', 'The swap offer is damaged');
  if (o.coin === 'btc' ? BigInt(o.amt) < 10_000n : BigInt(o.amt) < MIN_WEI) fail('BAD_LINK', 'The swap offer is damaged');
  o.id = sha(offerLink(o)).slice(0, 16);
  return o;
}
export const replyCode = (r) => `xchain:swap-reply?${new URLSearchParams({ i: r.id, ta: r.takerX, tp: r.takerKey, t: String(r.replied) })}`;
export function parseReply(code, coin) {
  const s = String(code ?? '').trim();
  if (!s.startsWith('xchain:swap-reply?')) fail('BAD_REPLY', 'Not a swap reply code');
  const q = new URLSearchParams(s.slice('xchain:swap-reply?'.length));
  const r = { id: q.get('i'), takerX: q.get('ta'), takerKey: q.get('tp'), replied: Number(q.get('t')) };
  if (!/^[0-9a-f]{16}$/.test(r.id ?? '') || !isX(r.takerX) || !coinOf(coin).validKey(r.takerKey) || !Number.isSafeInteger(r.replied)) fail('BAD_REPLY', 'The reply code is damaged');
  return r;
}

/** Everything both sides compute the same way from the offer and the reply. */
export function terms(s) {
  const long = s.replied + LONG, short = s.replied + SHORT;
  // the maker locks first, for the long time; the taker second, for the short time.
  // leg = the lock on the other chain: sender pays into it, recipient takes it with the secret.
  const leg = s.dir === 'sell' ? { sender: s.takerKey, recipient: s.makerKey, until: short } : { sender: s.makerKey, recipient: s.takerKey, until: long };
  leg.locktime = Math.floor(leg.until / 1000);
  if (s.coin === 'btc') {
    leg.script = B.htlcScript({ hash: s.hash, claimPub: leg.recipient, refundPub: leg.sender, locktime: leg.locktime });
    leg.address = B.p2wsh(leg.script, s.net).address;
  } else {
    leg.id = E.HTLC.id({ sender: leg.sender, recipient: leg.recipient, amount: BigInt(s.amt), hash: s.hash, until: leg.locktime });
  }
  const x = s.dir === 'sell' ? { payer: s.makerX, to: s.takerX, until: long } : { payer: s.takerX, to: s.makerX, until: short };
  const check = sha(`${s.id}|${s.takerX}|${s.takerKey}|${s.replied}`).slice(0, 6).toUpperCase();
  return { long, short, leg, x, check };
}

// ── a small Esplora client (mempool.space or the user's own) ──
export function esplora(base, { fetchFn = fetch, timeout = 15_000 } = {}) {
  const get = async (p, text = false) => {
    const r = await fetchFn(base + p, { signal: AbortSignal.timeout(timeout) });
    if (r.status === 404) return null;
    if (!r.ok) throw new Error(`Bitcoin API: ${r.status}`);
    return text ? r.text() : r.json();
  };
  return {
    tip: async () => Number(await get('/blocks/tip/height', true)),
    txs: (addr) => get(`/address/${addr}/txs`),
    fees: async () => { try { return await get('/v1/fees/recommended'); } catch { return null; } },
    broadcast: async (raw) => {
      const r = await fetchFn(base + '/tx', { method: 'POST', body: raw, signal: AbortSignal.timeout(timeout) });
      const t = await r.text();
      if (!r.ok) throw new Error(`Bitcoin network refused it: ${t.slice(0, 200)}`);
      return t.trim();
    },
  };
}

export function makeSwaps({ dir, vault, net, settings, now = Date.now, fetchFn = fetch }) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = (a) => join(dir, `${a}.json`);
  // swaps saved by the first, Bitcoin-only version: { btc, makerPub, takerPub } → { coin, amt, makerKey, takerKey }
  const upgrade = (x) => (x.coin ? x : { ...x, coin: 'btc', amt: String(x.btc), makerKey: x.makerPub, takerKey: x.takerPub ?? null });
  const load = (a) => { try { const d = JSON.parse(readFileSync(file(a), 'utf8')); d.swaps = (d.swaps ?? []).map(upgrade); return d; } catch { return { next: 1, swaps: [] }; } };
  const save = (a, d) => writeFileSync(file(a), JSON.stringify(d, null, 1), { mode: 0o600 });
  const me = () => { const a = vault.current(); if (!a) fail('LOCKED', 'Open an account first'); return a; };
  const seed = (acct) => createHash('sha256').update('xchain/swap/seed|' + acct.words().join(' ')).digest();
  const keys = (acct, n) => B.swapKeys(seed(acct), n);
  const ethKey = (acct) => E.ethKey(seed(acct));
  const myKey = (acct, coin, n) => (coin === 'btc' ? keys(acct, n).pub : ethKey(acct).address);
  const api = (n) => esplora(settings().btcApi?.[n] || B.NETS[n].api, { fetchFn });
  // main networks are always on; test networks only when switched on in Settings → Swaps → Advanced
  const isTest = (coin, n) => (coin === 'btc' ? n !== 'bitcoin' : !!E.ETH_NETS[n]?.test);
  const allowed = (coin, n) => !isTest(coin, n) || settings().swapTestNets === true;
  const mainnetOff = () => fail('TEST_NETS_OFF', 'This offer is on a test network. Test networks are off: Settings → Swaps → Advanced.');
  async function ethCtx(n) {
    const def = E.ETH_NETS[n] ?? fail('BAD_NET', 'Unknown Ethereum network');
    const contract = settings().ethContract?.[n] || def.contract;
    if (!contract) fail('NO_CONTRACT', `The swap contract on ${def.label} is not set yet. Settings → Swaps.`);
    const r = E.rpc(settings().ethRpc?.[n] || def.rpc, { fetchFn });
    const id = await r.chainId();
    if (id !== def.chainId) fail('WRONG_CHAIN', `The Ethereum node answers for another network (chain ${id}, expected ${def.chainId})`);
    return { r, contract, chainId: def.chainId, need: def.confirmations, def };
  }
  const checkPayout = (coin, payout, n) => { if (coin === 'btc') B.addressScript(payout, n); };
  const needContract = (coin, n) => { if (coin === 'eth' && !(settings().ethContract?.[n] || E.ETH_NETS[n].contract)) fail('NO_CONTRACT', `The swap contract on ${E.ETH_NETS[n].label} is not set yet. Settings → Swaps.`); };

  function find(acct, id) {
    const d = load(acct.address);
    const s = d.swaps.find((x) => x.id === id) ?? fail('NO_SWAP', 'No such swap on this computer');
    return { d, s };
  }

  // ── 1. the maker makes an offer ──
  function create({ dir: d, xpc, coin = 'btc', amount, net: n, hours = 24 }) {
    const acct = me();
    const c = coinOf(coin);
    if (!['sell', 'buy'].includes(d)) fail('BAD_DIR', 'Choose what you give');
    netOf(coin, n);
    if (!allowed(coin, n)) mainnetOff();
    needContract(coin, n);
    if (!Number.isSafeInteger(xpc) || xpc < 1000) fail('BAD_AMOUNT', 'At least 1 XPC');
    const amt = c.parse(amount);
    const data = load(acct.address);
    const k = keys(acct, data.next);
    const o = { dir: d, xpc, coin, amt, net: n, hash: k.hash, makerX: acct.address, makerKey: myKey(acct, coin, data.next), expires: now() + Math.max(1, Math.min(168, hours)) * 3600_000 };
    const link = offerLink(o);
    const s = { ...o, id: sha(link).slice(0, 16), role: 'maker', n: data.next, link, created: now(), payout: null, takerX: null, takerKey: null, replied: null };
    data.next++; data.swaps.unshift(s); save(acct.address, data);
    return view(s);
  }
  // ── 2. the taker opens it and answers ──
  function preview(link) {
    const o = parseOffer(link);
    const acct = me();
    if (o.makerX === acct.address) fail('OWN', 'This is your own offer');
    return { ...o, expired: now() > o.expires, allowed: allowed(o.coin, o.net), test: isTest(o.coin, o.net), netLabel: netOf(o.coin, o.net).label, amtText: fmtCoin(o.coin, o.amt), sym: COINS[o.coin].sym, needPayout: o.coin === 'btc' };
  }
  function accept(link, { payout = null } = {}) {
    const o = parseOffer(link);
    const acct = me();
    if (o.makerX === acct.address) fail('OWN', 'This is your own offer');
    if (now() > o.expires) fail('EXPIRED', 'This offer has expired');
    if (!allowed(o.coin, o.net)) mainnetOff();
    needContract(o.coin, o.net);
    checkPayout(o.coin, payout, o.net);
    const data = load(acct.address);
    if (data.swaps.some((x) => x.id === o.id)) fail('DONE', 'You already answered this offer');
    const takerKey = myKey(acct, o.coin, data.next);
    if (takerKey === o.makerKey) fail('OWN', 'This is your own offer');
    const s = { ...o, role: 'taker', n: data.next, link: String(link).trim(), created: now(), payout, takerX: acct.address, takerKey, replied: now() };
    s.reply = replyCode({ id: s.id, takerX: s.takerX, takerKey: s.takerKey, replied: s.replied });
    data.next++; data.swaps.unshift(s); save(acct.address, data);
    return view(s);
  }
  // ── 3. the maker takes the reply in ──
  function addReply(id, code, { payout = null } = {}) {
    const acct = me();
    const { d, s } = find(acct, id);
    if (s.role !== 'maker') fail('ROLE', 'Only the one who made the offer adds the reply');
    if (s.replied) fail('DONE', 'This swap already has a reply');
    const r = parseReply(code, s.coin);
    if (r.id !== s.id) fail('OTHER', 'This reply is for another offer');
    if (r.takerX === acct.address || r.takerKey === s.makerKey) fail('OWN', 'The reply is from this same account');
    if (r.replied > now() + 5 * 60_000 || r.replied < now() - REPLY_WINDOW + 3600_000) fail('LATE', 'This reply is too old: ask for a new one');
    if (r.replied > s.expires) fail('EXPIRED', 'The offer had expired before this reply');
    checkPayout(s.coin, payout, s.net);
    Object.assign(s, { takerX: r.takerX, takerKey: r.takerKey, replied: r.replied, payout });
    save(acct.address, d);
    return view(s);
  }
  function setPayout(id, payout) {
    const acct = me(); const { d, s } = find(acct, id);
    checkPayout(s.coin, payout, s.net); s.payout = payout; save(acct.address, d); return view(s);
  }
  function hide(id) { const acct = me(); const d = load(acct.address); d.swaps = d.swaps.filter((x) => x.id !== id); save(acct.address, d); return true; }

  function view(s) {
    const t = s.replied ? terms(s) : null;
    const c = COINS[s.coin], n = c.nets[s.net];
    return { ...s, sym: c.sym, coinName: c.name, amtText: c.fmt(s.amt), needPayout: s.coin === 'btc',
      terms: t ? { long: t.long, short: t.short, address: t.leg.address ?? null, lockId: t.leg.id ?? null, locktime: t.leg.locktime, check: t.check, xPayer: t.x.payer, xTo: t.x.to } : null,
      netLabel: n.label, explorer: n.explorer };
  }
  function list() { const acct = me(); return load(acct.address).swaps.map(view); }

  // ── the other chain: is the lock there, confirmed, taken or refunded, and is the secret known? ──
  async function observeBtc(s, t) {
    const e = api(s.net);
    const [tip, txs] = await Promise.all([e.tip(), e.txs(t.leg.address)]);
    const conf = (st) => (st?.confirmed ? tip - st.block_height + 1 : 0);
    // every output paid to the swap address, and every input that spent one (with its witness)
    const outs = [], spends = new Map();
    for (const tx of txs ?? []) {
      (tx.vout ?? []).forEach((v, i) => { if (v.scriptpubkey_address === t.leg.address) outs.push({ txid: tx.txid, vout: i, value: v.value, conf: conf(tx.status) }); });
      for (const v of tx.vin ?? []) if (v.prevout?.scriptpubkey_address === t.leg.address) spends.set(`${v.txid}:${v.vout}`, { txid: tx.txid, witness: v.witness ?? [], confirmed: !!tx.status?.confirmed });
    }
    const enough = outs.filter((u) => BigInt(u.value) >= BigInt(s.amt)).sort((x, y) => y.conf - x.conf);
    const funding = enough.find((u) => !spends.has(`${u.txid}:${u.vout}`)) ?? null;
    let spent = null, secret = null;
    for (const u of enough) {
      const sp = spends.get(`${u.txid}:${u.vout}`);
      if (!sp) continue;
      const found = B.secretFromWitness(sp.witness, s.hash);
      spent = { txid: sp.txid, kind: found ? 'claim' : 'refund', confirmed: sp.confirmed, value: u.value };
      if (found) { secret = found; break; }
    }
    const need = B.NETS[s.net].confirmations;
    return { placed: !!funding || !!spent, ok: !!funding && funding.conf >= need, conf: funding?.conf ?? 0, need, value: funding?.value ?? null, txid: funding?.txid ?? null, funding, spent, secret };
  }
  async function observeEth(s, t) {
    const c = await ethCtx(s.net);
    const blk = await c.r.block();
    const read = async (tag) => E.HTLC.decodeLock(await c.r.ethCall(c.contract, E.HTLC.getLock(t.leg.id), tag));
    const l = await read('latest');
    let ok = false;
    if (l.state >= 1) ok = c.need <= 1 || (await read(Math.max(0, blk.number - c.need + 1)).catch(() => ({ state: 0 }))).state >= 1;
    const spent = l.state === 2 ? { kind: 'claim' } : l.state === 3 ? { kind: 'refund' } : null;
    const secret = l.state === 2 && E.secretMatches(l.secret, s.hash) ? l.secret : null;
    return { placed: l.state >= 1, ok: l.state === 1 && ok, conf: ok ? c.need : 0, need: c.need, value: l.state >= 1 ? l.amount.toString() : null, txid: null, spent, secret, ctx: c };
  }
  async function observe(s) {
    const t = terms(s);
    const chain = net.chain();
    const ex = (await chain.escrowsOf(t.x.payer).catch(() => [])) ?? [];
    const lock = ex.find((e) => e.type === 'htlc' && e.hash === s.hash && e.payer === t.x.payer && e.to === t.x.to) ?? null;
    const xOk = lock ? lock.amount >= s.xpc && lock.until >= t.x.until - 10 * 60_000 && lock.until <= t.x.until + 2 * 3600_000 : false;
    const coin = s.coin === 'btc' ? await observeBtc(s, t) : await observeEth(s, t);
    let secret = s.role === 'maker' ? keys(me(), s.n).secret : coin.secret;
    if (!secret && lock?.secret && E.secretMatches(lock.secret, s.hash)) secret = lock.secret;
    return { t, lock, xOk, coin, secret };
  }

  // ── the next step for this side, in plain words ──
  async function status(id) {
    const acct = me();
    const { s } = find(acct, id);
    if (!s.replied) {
      if (s.role === 'maker') return { stage: 'reply', view: view(s), text: now() > s.expires ? 'The offer expired without a reply.' : 'Send the offer link to the other person and add their reply code here.', done: now() > s.expires };
    }
    const o = await observe(s);
    const C = COINS[s.coin], sym = C.sym, amtText = C.fmt(s.amt), xpcText = `${s.xpc / 1000} XPC`;
    const T = now();
    const lockState = o.lock?.status ?? null; // open | released | expired | refunded …
    const xTaken = lockState === 'released';
    const xGone = !!o.lock && lockState !== 'open' && !xTaken;
    const cc = o.coin, cPlaced = cc.placed, cOk = cc.ok;
    const cTaken = cc.spent?.kind === 'claim', cRefunded = cc.spent?.kind === 'refund';
    const mine = s.role, sell = s.dir === 'sell';
    const r = { view: view(s), secretKnown: !!o.secret,
      chains: { xLock: o.lock ? { id: o.lock.id, status: lockState, amount: o.lock.amount, until: o.lock.until } : null,
        coin: cPlaced && !cc.spent ? { value: cc.value, valueText: C.fmt(cc.value), conf: cc.conf, need: cc.need, txid: cc.txid } : null, coinSpent: cc.spent } };
    if (s.coin === 'eth') r.ethAccount = ethKey(acct).address;
    // how this side puts its coins on the other chain: Bitcoin from any wallet, Ethereum signed here
    const placeCoin = (stage, text) => (C.external
      ? { ...r, stage, pay: { address: o.t.leg.address, amount: s.amt, amtText, uri: `bitcoin:${o.t.leg.address}?amount=${fmtBtc(s.amt).replace(' BTC', '')}` }, text }
      : { ...r, stage, action: { kind: 'swapLockCoin' }, text });
    const needsPayout = C.external && !s.payout;
    const takeCoin = (stage, text) => (needsPayout ? { ...r, stage: 'needPayout', text: `Add your Bitcoin address to receive the BTC.` } : { ...r, stage, action: { kind: 'swapClaimCoin' }, text });
    const refundCoin = (text) => (needsPayout ? { ...r, stage: 'needPayout', text: 'Add your Bitcoin address to take your BTC back.' } : { ...r, stage: 'refund', action: { kind: 'swapRefundCoin' }, text });
    // finished?
    const myGetDone = (mine === 'maker') === sell ? cTaken : xTaken; // maker of a sell gets the coin; taker of a sell gets XPC
    const theyGotMine = (mine === 'maker') === sell ? xTaken : cTaken;
    if (myGetDone && theyGotMine) return { ...r, stage: 'done', done: true, text: 'Swap complete: both sides have been paid.' };
    if (myGetDone) return { ...r, stage: 'done', done: true, text: 'You have been paid. The other side can take theirs with the now public secret.' };

    if (mine === 'maker') {
      const firstPlaced = sell ? !!o.lock : cPlaced;
      const secondOk = sell ? cOk : (o.xOk && lockState === 'open');
      if (!firstPlaced) {
        if (T > s.replied + REPLY_WINDOW) return { ...r, stage: 'late', done: true, text: 'Too late to start: the reply is over 6 hours old. Nothing was locked.' };
        if (sell) return { ...r, stage: 'lockFirst', action: { kind: 'swapLock' }, text: `Lock ${xpcText} for the other person. They then send the ${sym}.` };
        return placeCoin('payFirst', C.external ? `Send exactly ${amtText} to the swap address from any Bitcoin wallet.` : `Lock ${amtText} for the other person. They then lock the XPC.`);
      }
      if (secondOk) {
        const deadline = o.t.short - (sell ? C.claimMargin : CLAIM_MARGIN_X);
        if (T < deadline) return sell
          ? takeCoin('takeSecond', `The other person sent ${C.fmt(cc.value)}. Take it now: this publishes the secret.`)
          : { ...r, stage: 'takeSecond', action: { kind: 'swapUnlock', lockId: o.lock.id }, text: `The other person locked ${o.lock.amount / 1000} XPC for you. Take it now: this publishes the secret.` };
      }
      if (sell && cPlaced && !cc.spent && !cOk) return { ...r, stage: 'waitConf', text: `${sym} received, waiting for confirmations: ${cc.conf} of ${cc.need}.` };
      // nothing from the other side: wait, then get the first lock back
      if (sell) return { ...r, stage: xGone || T >= o.t.long ? 'refunded' : 'waitSecond', done: xGone, text: xGone ? 'The XPC came back to you: the swap did not happen.' : `Waiting for the other person to send ${amtText}. If they do not, your XPC come back by themselves when your lock ends.` };
      if (cRefunded) return { ...r, stage: 'refunded', done: true, text: `Your ${sym} came back: the swap did not happen.` };
      if (T >= o.t.long) return refundCoin(`The swap did not happen. Take your ${sym} back.`);
      return { ...r, stage: 'waitSecond', text: cPlaced && !cOk ? `Your ${sym} is in, waiting for confirmations: ${cc.conf} of ${cc.need}.` : 'Waiting for the other person to lock the XPC.' };
    }

    // taker
    const firstOk = sell ? (o.xOk && lockState === 'open') : cOk;
    const secondPlaced = sell ? cPlaced : !!o.lock;
    if (o.secret && (sell ? lockState === 'open' : cPlaced && !cc.spent)) {
      return sell
        ? { ...r, stage: 'takeFirst', action: { kind: 'swapUnlock', lockId: o.lock.id }, text: `The other person took the ${sym}; the secret is public. Take your XPC now.` }
        : takeCoin('takeFirst', `The other person took the XPC; the secret is public. Take your ${sym} now.`);
    }
    if (!secondPlaced) {
      if (!firstOk) {
        if (sell && o.lock && !o.xOk) return { ...r, stage: 'bad', done: true, text: 'The XPC lock does not match the offer. Do not send anything.' };
        if (!sell && cPlaced && !cOk) return { ...r, stage: 'waitConf', text: `The other person's ${sym} is in, waiting for confirmations: ${cc.conf} of ${cc.need}.` };
        if (T > s.replied + REPLY_WINDOW) return { ...r, stage: 'late', done: true, text: 'The other person did not lock in time. Nothing was sent.' };
        return { ...r, stage: 'waitFirst', text: sell ? 'Waiting for the other person to lock the XPC.' : `Waiting for the other person to send ${amtText}.` };
      }
      if (T > o.t.short - TAKER_MARGIN) return { ...r, stage: 'late', done: true, text: 'Too late to lock safely now. Do not send anything; their lock goes back to them.' };
      return sell
        ? placeCoin('paySecond', C.external ? `The XPC are locked for you. Now send exactly ${amtText} to the swap address from any Bitcoin wallet.` : `The XPC are locked for you. Now lock ${amtText} for the other person.`)
        : { ...r, stage: 'lockSecond', action: { kind: 'swapLock' }, text: `The ${sym} are locked for you. Now lock ${xpcText} for the other person.` };
    }
    // our side is placed; wait for the maker to take it, or get it back
    if (sell) {
      if (cRefunded) return { ...r, stage: 'refunded', done: true, text: `Your ${sym} came back: the swap did not happen.` };
      if (cPlaced && !cc.spent && !cOk) return { ...r, stage: 'waitConf', text: `Your ${sym} is in, waiting for confirmations: ${cc.conf} of ${cc.need}.` };
      if (T >= o.t.short) return refundCoin(`The other person did not take the ${sym} in time. Take it back.`);
      return { ...r, stage: 'waitTake', text: `Waiting for the other person to take the ${sym}. Then you take the XPC.` };
    }
    if (xGone) return { ...r, stage: 'refunded', done: true, text: 'Your XPC came back: the swap did not happen.' };
    return { ...r, stage: 'waitTake', text: 'Waiting for the other person to take the XPC. If they do not, your XPC come back by themselves when your lock ends.' };
  }

  // ── what the signing step needs (used by actions.mjs: prepare shows it, confirm runs it) ──
  async function ethTx(acct, c, { to, value = 0n, data }) {
    const k = ethKey(acct);
    const bal = await c.r.balance(k.address);
    const short = (need) => fail('NOT_ENOUGH', `Not enough ETH on your swap address: it has ${E.fmtEth(bal)}, this needs ${need}`);
    if (bal <= value) short(value ? `more than ${E.fmtEth(value)} with the fee` : 'some ETH for the fee');
    const fee = await E.feeFor(c.r, k.address, { to, value, data });
    if (bal < value + fee.maxFee) short(`up to ${E.fmtEth(value + fee.maxFee)} with the fee`);
    return { fee, run: async () => { const t = await E.sendTx(c.r, k.priv, { chainId: c.chainId, to, value, data }); return { id: t.hash }; } };
  }
  async function plan(id, kind) {
    const acct = me();
    const { s } = find(acct, id);
    const st = await status(id);
    if (st.action?.kind !== kind) fail('NOT_NOW', 'This step is not due now: refresh the swap');
    const t = terms(s);
    const C = COINS[s.coin], netLabel = C.nets[s.net].label;
    if (kind === 'swapLock') {
      return { summary: { to: t.x.to, amount: s.xpc, until: t.x.until, hash: s.hash },
        run: (p) => net.chain().lock(acct, { to: t.x.to, amount: s.xpc, hash: s.hash, until: t.x.until, memo: `swap ${s.id}` }, { onProgress: p }) };
    }
    if (kind === 'swapUnlock') {
      const o = await observe(s);
      if (!o.secret) fail('NO_SECRET', 'The secret is not known yet');
      return { summary: { lockId: st.action.lockId, amount: o.lock.amount }, run: (p) => net.chain().unlock(acct, st.action.lockId, o.secret, { onProgress: p }) };
    }
    const claim = kind === 'swapClaimCoin';
    if (s.coin === 'eth') {
      const c = await ethCtx(s.net);
      if (kind === 'swapLockCoin') {
        const x = await ethTx(acct, c, { to: c.contract, value: BigInt(s.amt), data: E.HTLC.lock(t.leg.recipient, s.hash, t.leg.locktime) });
        return { summary: { coin: 'eth', lockValue: s.amt, lockText: C.fmt(s.amt), to: t.leg.recipient, until: t.leg.until, feeText: C.fmt(x.fee.maxFee), net: netLabel, contract: c.contract }, run: x.run };
      }
      if (kind === 'swapClaimCoin' || kind === 'swapRefundCoin') {
        const o = await observe(s);
        if (claim && !o.secret) fail('NO_SECRET', 'The secret is not known yet');
        const x = await ethTx(acct, c, { to: c.contract, data: claim ? E.HTLC.claim(t.leg.id, o.secret) : E.HTLC.refund(t.leg.id) });
        return { summary: { coin: 'eth', valueText: C.fmt(s.amt), to: claim ? t.leg.recipient : t.leg.sender, feeText: C.fmt(x.fee.maxFee), net: netLabel }, run: x.run };
      }
    } else if (kind === 'swapClaimCoin' || kind === 'swapRefundCoin') {
      const o = await observe(s);
      if (!o.coin.funding) fail('NO_FUNDS', 'Nothing to take from the swap address');
      const fees = await api(s.net).fees();
      // taking with the secret publishes it: it must confirm before the lock time, so pay the fastest fee
      const feeRate = Math.max(1, Math.min(500, Number(claim ? fees?.fastestFee : fees?.halfHourFee) || (claim ? 10 : 5)));
      const k = keys(acct, s.n);
      if (claim && !o.secret) fail('NO_SECRET', 'The secret is not known yet');
      const tx = B.spendHtlc({ kind: claim ? 'claim' : 'refund', utxo: o.coin.funding, script: t.leg.script, priv: k.priv, secret: claim ? o.secret : null, to: s.payout, feeRate, locktime: t.leg.locktime, net: s.net });
      return { summary: { coin: 'btc', to: s.payout, valueText: fmtBtc(tx.value), feeText: `${fmtBtc(tx.fee)} · ${feeRate} sat/vB`, txid: tx.txid, net: netLabel },
        run: async () => { const txid = await api(s.net).broadcast(tx.raw); return { id: txid }; } };
    }
    fail('UNKNOWN', 'Unknown swap step');
  }

  // ── the account's Ethereum swap address: its balance, and sending ETH out of it ──
  async function ethAccount(n) {
    const acct = me();
    const k = ethKey(acct);
    let balance = null, error = null;
    try { const c = await ethCtx(n); balance = (await c.r.balance(k.address)).toString(); } catch (e) { error = e.message; }
    return { address: k.address, net: n, netLabel: E.ETH_NETS[n]?.label, balance, balanceText: balance == null ? null : E.fmtEth(balance), error, explorer: E.ETH_NETS[n]?.explorer };
  }
  async function ethSendPlan({ net: n, to, amount }) {
    const acct = me();
    if (!E.isEthAddress(to)) fail('BAD_ADDRESS', 'Not an Ethereum address');
    const c = await ethCtx(n);
    const k = ethKey(acct);
    if (to.toLowerCase() === k.address.toLowerCase()) fail('SELF', 'This is your own address');
    const bal = await c.r.balance(k.address);
    const fee = await E.feeFor(c.r, k.address, { to, value: 1n });
    const value = amount === 'all' ? bal - fee.maxFee : BigInt(COINS.eth.parse(amount));
    if (value <= 0n || bal < value + fee.maxFee) fail('NOT_ENOUGH', `Not enough ETH on your swap address: it has ${E.fmtEth(bal)}`);
    return { summary: { to: E.checksum(to), valueText: E.fmtEth(value), feeText: E.fmtEth(fee.maxFee), net: c.def.label },
      run: async () => { const t = await E.sendTx(c.r, k.priv, { chainId: c.chainId, to, value }); return { id: t.hash }; } };
  }

  return { create, preview, accept, addReply, setPayout, hide, list, status, plan, ethAccount, ethSendPlan };
}
