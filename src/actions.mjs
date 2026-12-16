// xchain Wallet · everything that signs.
//
// Two steps, always: prepare() checks the request, looks up what the person cannot see (the address behind a nick,
// on every node; the fee; the validator) and returns exactly what will be signed. Only confirm(id) with that id signs
// and sends it, and only once. A prepared request expires after two minutes, and preparing again replaces it.
// When the setting asks for it (the default), confirm also needs the account password.
import { parseXPC, formatXPC, normalizeNick, NICK_RE } from '../core/sdk/xchain.mjs';
import { parseRequest, requestProblem, describeNeeds, checkNeeds, deliverProof } from '../core/sdk/login.mjs';

const TTL = 120_000;
const MEMO_MAX = 120;
const HOLD_MAX = 24 * 3600;

export class ActionError extends Error { constructor(code, msg) { super(msg); this.code = code; } }
const fail = (code, msg) => { throw new ActionError(code, msg); };
const units = (s) => {
  let u;
  try { u = typeof s === 'number' ? Math.round(s) : parseXPC(String(s ?? '').trim()); } catch { fail('BAD_AMOUNT', 'Amount: a number like 12.5'); }
  if (!Number.isSafeInteger(u) || u <= 0) fail('BAD_AMOUNT', 'Amount must be more than 0');
  return u;
};
const xpc = (u) => formatXPC(u);

export function makeActions({ vault, net, settings, checkPassword, swaps = null, now = Date.now, newId = () => Buffer.from(globalThis.crypto.getRandomValues(new Uint8Array(12))).toString('hex') }) {
  let pending = null; // { id, kind, at, from, summary, run }

  const need = () => {
    const a = vault.current();
    if (!a) fail('LOCKED', 'Open an account first');
    return a;
  };
  const keep = (kind, summary, run) => {
    pending = { id: newId(), kind, at: now(), from: vault.currentAddress(), summary, run };
    return { id: pending.id, kind, ...summary, password: settings().askPassword !== false };
  };

  // ── prepare ──
  async function prepare(kind, a = {}) {
    const acct = need();
    const chain = net.chain();
    switch (kind) {
      case 'send': {
        const amount = units(a.amount);
        const memo = a.memo ? String(a.memo).slice(0, MEMO_MAX) : null;
        const hold = Math.max(0, Math.min(HOLD_MAX, Number(a.hold) | 0));
        const r = await net.trust.resolve(String(a.to ?? '').trim());
        if (r.address === acct.address) fail('SELF', 'This is your own address');
        const o = await net.overview(acct.address);
        if (amount > o.free) fail('NOT_ENOUGH', `You have ${xpc(o.free)} to send`);
        const toNick = String(a.to).trim().startsWith('@') || !String(a.to).trim().startsWith('x') ? '@' + normalizeNick(a.to) : null;
        return keep('send', { title: 'Send', to: r.address, toNick, check: r.note, amount, amountText: xpc(amount), fee: 0, memo, hold }, (p) => chain.send(acct, r.address, { units: amount }, { memo, hold: hold * 1000, onProgress: p }));
      }
      case 'nick': {
        const s = await chain.nickStatus(a.nick);
        if (s.status === 'invalid') fail('BAD_NICK', 'A nick: a–z, 0–9 and _, up to 32 characters');
        if (s.status !== 'free') fail('TAKEN', `@${s.name} is taken`);
        return keep('nick', { title: 'Claim a nick', nick: s.name, price: s.price, priceText: xpc(s.price), work: s.extraWorkBits }, (p) => chain.claimNick(acct, s.name, { onProgress: p }));
      }
      case 'stake': {
        const amount = units(a.amount);
        const v = await chain.validators();
        const val = (v.set ?? []).find((x) => x.name === a.validator) ?? (v.stakes ?? []).find((x) => x.name === a.validator);
        if (!val) fail('NO_VALIDATOR', 'No such validator');
        if (amount < (v.rules?.minDelegation ?? 0)) fail('TOO_SMALL', `At least ${xpc(v.rules.minDelegation)}`);
        return keep('stake', { title: 'Delegate', validator: val.name, commission: val.commission ?? null, amount, amountText: xpc(amount), unbond: v.rules?.unbond ?? null, slashPct: v.rules?.slashPct ?? null }, (p) => chain.stake(acct, val.name, amount, { onProgress: p }));
      }
      case 'unstake': {
        const amount = units(a.amount);
        const v = await chain.validators();
        return keep('unstake', { title: 'Stop delegating', validator: a.validator ?? null, amount, amountText: xpc(amount), unbond: v.rules?.unbond ?? null }, (p) => chain.unstake(acct, amount, { validator: a.validator ?? null, onProgress: p }));
      }
      case 'offer': {
        const give = String(a.give ?? ''), want = String(a.want ?? '');
        if (!give || !want || give === want) fail('BAD_OFFER', 'Choose what you give and what you want');
        const giveAmount = give === 'XPC' ? units(a.giveAmount) : Number(a.giveAmount), wantAmount = want === 'XPC' ? units(a.wantAmount) : Number(a.wantAmount);
        if (!(giveAmount > 0) || !(wantAmount > 0) || !Number.isSafeInteger(giveAmount) || !Number.isSafeInteger(wantAmount)) fail('BAD_AMOUNT', 'Amounts must be more than 0');
        const days = [1, 7, 30, 90].includes(Number(a.days)) ? Number(a.days) : 7;
        return keep('offer', { title: 'Make an offer', give, giveAmount, want, wantAmount, days }, (p) => chain.offer(acct, { give, giveAmount, want, wantAmount, days }, { onProgress: p }));
      }
      case 'take': {
        const o = await chain.offerInfo(String(a.id));
        if (o.status && o.status !== 'open') fail('CLOSED', 'This offer is no longer open');
        return keep('take', { title: 'Take an offer', offer: o }, (p) => chain.takeOffer(acct, o.id, { onProgress: p }));
      }
      case 'cancel': {
        const o = await chain.offerInfo(String(a.id));
        return keep('cancel', { title: 'Cancel your offer', offer: o }, (p) => chain.cancelOffer(acct, o.id, { onProgress: p }));
      }
      case 'split': {
        const until = Number(a.until);
        if (!Number.isSafeInteger(until) || until < now() + 120_000 || until > now() + 90 * 86_400_000) fail('BAD_TIME', 'The deadline must be between a few minutes and 90 days from now');
        const memo = a.memo ? String(a.memo).slice(0, MEMO_MAX) : null;
        const to = await net.trust.resolve(String(a.to ?? '').trim() || acct.address).then((r) => r.address).catch(() => fail('BAD_TO', 'Who gets the money: a @nick or an x… address'));
        let parts = null, goal;
        if (Array.isArray(a.parts) && a.parts.length) {
          if (a.parts.length > 50) fail('TOO_MANY', 'Up to 50 payers');
          parts = [];
          for (const x of a.parts) {
            const r = await net.trust.resolve(String(x.who ?? '').trim()).catch(() => fail('BAD_PAYER', `Not a payer: ${String(x.who ?? '').slice(0, 40)}`));
            if (parts.some((y) => y.who === r.address)) fail('TWICE', 'A payer is listed twice');
            parts.push({ who: r.address, label: String(x.who).trim(), amount: units(x.amount) });
          }
          goal = parts.reduce((n, x) => n + x.amount, 0);
        } else goal = units(a.goal);
        return keep('split', { title: 'Open a shared payment', to, goal, goalText: xpc(goal), parts: parts?.map((x) => ({ who: x.label, address: x.who, amountText: xpc(x.amount) })) ?? null, until, memo },
          (p) => chain.openSplit(acct, { to, goal, parts: parts?.map((x) => ({ who: x.who, amount: x.amount })) ?? null, until, memo }, { onProgress: p }));
      }
      case 'chip': {
        const x = await chain.split(String(a.id));
        if (x.status !== 'open') fail('CLOSED', `This shared payment is ${x.status}`);
        let amount;
        if (x.mode === 'list') {
          const part = (x.parts ?? []).find((y) => y.address === acct.address) ?? fail('NOT_PAYER', 'You are not among the payers of this payment');
          if (part.paid) fail('PAID', 'You have already paid your part');
          amount = part.amount;
        } else amount = Math.min(units(a.amount), x.goal - x.total);
        const o = await net.overview(acct.address);
        if (amount > o.free) fail('NOT_ENOUGH', `You have ${xpc(o.free)} to send`);
        return keep('chip', { title: 'Pay into a shared payment', split: x.id, to: x.to, memo: x.memo, amount, amountText: xpc(amount), left: x.goal - x.total - amount }, (p) => chain.chipIn(acct, x.id, amount, { onProgress: p }));
      }
      case 'unsplit': {
        const x = await chain.split(String(a.id));
        if (x.creator.address !== acct.address) fail('NOT_YOURS', 'Only the one who opened it can cancel it');
        return keep('unsplit', { title: 'Cancel a shared payment', split: x.id, refund: x.total, refundText: xpc(x.total), payers: (x.paid ?? x.parts ?? []).length }, (p) => chain.cancelSplit(acct, x.id, { onProgress: p }));
      }
      case 'undo': {
        const id = String(a.id ?? '');
        if (!/^[0-9a-f]{96}$/.test(id)) fail('BAD_ID', 'Not a payment id');
        return keep('undo', { title: 'Undo a payment', target: id }, (p) => chain.undo(acct, id, { onProgress: p }));
      }
      case 'swapLock': case 'swapUnlock': case 'swapLockCoin': case 'swapClaimCoin': case 'swapRefundCoin': {
        if (!swaps) fail('UNKNOWN', 'Swaps are not available');
        const id = String(a.id ?? '');
        const pl = await swaps.plan(id, kind);
        if (kind === 'swapLock') {
          const o = await net.overview(acct.address);
          if (pl.summary.amount > o.free) fail('NOT_ENOUGH', `You have ${xpc(o.free)} free`);
        }
        const coin = pl.summary.coin === 'eth' ? 'ETH' : 'BTC';
        const title = { swapLock: 'Lock XPC for a swap', swapUnlock: 'Take XPC from a swap', swapLockCoin: `Lock ${coin} for a swap`, swapClaimCoin: `Take ${coin} from a swap`, swapRefundCoin: `Take ${coin} back` }[kind];
        const sum = { title, swap: id, ...pl.summary };
        if (sum.amount != null) sum.amountText = xpc(sum.amount);
        return keep(kind, sum, pl.run);
      }
      case 'ethSend': {
        if (!swaps) fail('UNKNOWN', 'Swaps are not available');
        const pl = await swaps.ethSendPlan({ net: String(a.net ?? ''), to: String(a.to ?? '').trim(), amount: String(a.amount ?? '').trim() });
        return keep(kind, { title: 'Send ETH', coin: 'eth', ...pl.summary }, pl.run);
      }
      // Sign in with xchain: the site learns this account's address (and nick); nothing is sent or spent.
      case 'login': {
        const req = parseRequest(String(a.code ?? ''));
        if (!req) fail('BAD_LOGIN', 'This is not a sign-in code: copy the whole code or link the site shows');
        const problem = requestProblem(req);
        if (problem) fail('BAD_LOGIN', problem[0].toUpperCase() + problem.slice(1));
        const needs = describeNeeds(req.need);
        let have = null;
        if (needs.length) have = await checkNeeds(acct.address, req.need, { node: () => net.chain().account(acct.address).then((x) => x.raw) }).catch(() => null);
        const cb = req.callback ? new URL(req.callback) : null;
        return keep('login', {
          title: 'Sign in to a site', domain: req.domain, statement: req.statement ?? null, address: acct.address, nick: have?.nick ?? null,
          needs, missing: have ? have.missing.map((k) => ({ nick: 'a @nick', minXpc: 'enough XPC', minStake: 'enough XPC staked' })[k] ?? k) : null, replyTo: cb ? cb.host + cb.pathname : null, expiresAt: req.expiresAt,
        }, async () => {
          if (Date.now() > req.expiresAt) fail('EXPIRED', 'The request has expired: ask the site for a new one');
          const proof = await acct.signLogin(req);
          if (!req.callback) return { domain: req.domain, delivered: false, proof: JSON.stringify(proof) };
          await deliverProof(req, proof);
          return { domain: req.domain, delivered: true };
        });
      }
      default: fail('UNKNOWN', 'Unknown action');
    }
  }

  // ── confirm: sign and send what was shown, once ──
  async function confirm(id, password, onProgress = () => {}) {
    const p = pending;
    if (!p || p.id !== id) fail('EXPIRED', 'Nothing to confirm: prepare it again');
    if (now() - p.at > TTL) { pending = null; fail('EXPIRED', 'This took too long: check the details again'); }
    if (vault.currentAddress() !== p.from) { pending = null; fail('CHANGED', 'The account changed: prepare it again'); }
    if (settings().askPassword !== false) await checkPassword(p.from, password);
    pending = null; // one use, even if sending fails
    const r = await p.run(onProgress);
    return { kind: p.kind, id: r?.id ?? r?.x?.id ?? null, result: r ?? null };
  }

  const drop = () => { pending = null; };
  const nickOk = (n) => NICK_RE.test(normalizeNick(n));
  return { prepare, confirm, drop, nickOk };
}
