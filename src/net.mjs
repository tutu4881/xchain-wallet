// xchain Wallet · the network: which nodes, what they say, and how far to believe it.
//
// The wallet never takes one node's word for what matters:
//   - every node must be on mainnet (pinned id) or, for a custom list, the network first pinned in settings;
//   - balances, @nick → address and "is it final" are asked from every good node and compared (core/app/cc-trust);
//   - seals holding the account's payments are checked on this computer: validator signatures from a pinned
//     checkpoint (core/app/cc-light).
// The embedded node, when it runs, is the first node asked.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { XChain, isAddress } from '../core/sdk/xchain.mjs';
import { freeOf, count } from '../core/sdk/xcrypto.mjs';
import { makeTrust, MAINNET } from '../core/app/cc-trust.mjs';
import { makeLight } from '../core/app/cc-light.mjs';

export const DEFAULT_NODES = ['https://node.xchaincorex.com'];
const MAX_USER_NODES = 12;

export function normNode(u) {
  let url;
  try { url = new URL(String(u).trim()); } catch { throw new Error('Not a web address'); }
  if (!['https:', 'http:'].includes(url.protocol)) throw new Error('A node address starts with https://');
  if (url.protocol === 'http:' && !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) throw new Error('Use https:// for a node on another computer');
  if (url.username || url.password || url.search || url.hash) throw new Error('A node address has no login, query or #part');
  return url.origin + url.pathname.replace(/\/+$/, '');
}

export function makeNet({ home, settings, saveSettings, localNode = () => null, fetchImpl = null }) {
  mkdirSync(home, { recursive: true });
  const userNodes = () => (settings().nodes?.length ? settings().nodes : DEFAULT_NODES);
  const all = () => { const l = localNode(); return [...new Set([...(l ? [l] : []), ...userNodes()])]; };
  const trust = makeTrust({
    nodes: all,
    cfg: () => settings(),
    saveCfg: (c) => saveSettings(c),
    home,
    isDefault: () => userNodes().every((n) => DEFAULT_NODES.includes(n)),
  });
  const chain = () => new XChain({ nodes: trust.usable(), timeoutMs: 15_000 });

  const certs = new Map();
  async function lightGet(path) {
    if (certs.has(path)) return certs.get(path);
    let last;
    for (const n of trust.usable()) {
      try {
        let r;
        for (let k = 0; ; k++) {
          r = await (fetchImpl ?? fetch)(n + path, { signal: AbortSignal.timeout(20_000) });
          if (r.status !== 429 || k >= 5) break;
          await new Promise((ok) => setTimeout(ok, (Number(r.headers.get('retry-after')) || 0) * 1000 || 300 * 2 ** k));
        }
        if (r.status === 404) return { __status: 404 };
        if (!r.ok) { last = new Error(`HTTP ${r.status}`); continue; }
        const j = await r.json();
        if (path.startsWith('/cert/')) { if (certs.size > 500) certs.clear(); certs.set(path, j); }
        return j;
      } catch (e) { last = e; }
    }
    throw new Error(`no node answered (${last?.message ?? 'no nodes'})`);
  }
  const light = makeLight({ home, net: () => trust.expected() ?? '', get: lightGet });

  // ── what the window shows ──
  async function status() {
    const s = await trust.survey();
    const local = localNode();
    return {
      network: s.expected === MAINNET ? 'mainnet' : s.expected ? 'custom' : 'unknown',
      height: s.top || null,
      nodes: s.rows.map((r) => ({ url: r.n, local: r.n === local, ok: r.netOk, height: r.height ?? null, behind: r.behind ?? 0, ms: r.ms ?? null, error: r.ok ? (r.netOk ? null : 'another network') : r.err })),
      good: s.good.length,
      synced: s.synced.length,
    };
  }

  async function overview(address) {
    if (!isAddress(address)) throw new Error('Not an address');
    const [c, tokens, vals] = await Promise.all([
      trust.account(address),
      chain().tokensOf(address).catch(() => []),
      chain().validators().catch(() => null),
    ]);
    const raw = await chain().account(address).then((a) => a.raw).catch(() => null);
    const unspent = raw?.unspent ?? [];
    const sum = (l) => l.reduce((s, u) => s + count(u.ranges), 0);
    const free = sum(freeOf({ unspent }));
    const maturing = sum(unspent.filter((u) => u.maturing));
    const pending = sum(unspent.filter((u) => !u.final));
    const locked = sum(unspent.filter((u) => u.final && u.lock && !u.maturing));
    const nickName = raw?.nick ? '@' + raw.nick : null;
    const mine = (n) => n === nickName || n === address || (typeof n === 'string' && n.endsWith('…') && address.startsWith(n.slice(0, -1)));
    const staked = (vals?.stakes ?? []).flatMap((v) => (v.by ?? []).filter((b) => mine(b.name)).map((b) => ({ validator: v.name, units: b.count })));
    return {
      address, nick: raw?.nick ?? null,
      free, pending, maturing, locked,
      staked, stakedTotal: staked.reduce((s, x) => s + x.units, 0),
      tokens: (tokens ?? []).map((t) => ({ id: t.id, symbol: t.symbol, name: t.name, amount: t.amount ?? t.balance ?? 0, decimals: t.decimals ?? 0 })),
      agree: { agree: c.agree, asked: c.asked, split: c.split, note: c.note },
    };
  }

  async function history(address, limit = 50) {
    const items = await chain().history(address, { limit: Math.min(200, Math.max(1, limit | 0)) });
    return items.map((i) => ({ id: i.id, time: i.time, kind: i.kind, dir: i.dir, from: i.from, to: i.to, fromNick: i.fromNick, toNick: i.toNick, amount: i.amount, memo: i.memo, state: i.state, token: i.token ?? null }));
  }

  // Is this payment really final? Nodes asked, and the seal's validator signatures checked here.
  async function verify(id, kind = null) {
    const f = await trust.final(id);
    let seal = null;
    if (kind === 'reward') return { final: f.fin > 0 && !f.split, nodes: f.note, seal: { checked: false, note: 'a reward is minted by the seal itself' } };
    try {
      if (light.available?.() ?? true) {
        const r = await light.action(id);
        seal = r.final ? (r.old ? { checked: false, note: r.note } : { checked: true, h: r.h, signers: r.signers, of: r.of, pct: r.pct }) : null;
      }
    } catch (e) { seal = { checked: false, error: e.message }; }
    return { final: f.fin > 0 && !f.split, nodes: f.note, seal };
  }

  // ── network and explorer (read only, from the first node that answers) ──
  async function stats() { return lightGet('/stats'); }
  async function seals(last = 30) {
    const r = await lightGet(`/seals?last=${Math.min(200, Math.max(1, last | 0))}`);
    return (Array.isArray(r) ? r : []).slice().reverse().map((x) => ({ h: x.h, time: x.time, proposer: x.proposer, voters: x.voters ?? [], late: x.late ?? [], mint: x.mint ?? 0, epochEnd: !!x.epochEnd, xs: (x.xs ?? []).map(String).slice(0, 50) }));
  }
  async function recent() { const r = await lightGet('/recent'); return (r.items ?? []).slice(0, 50); }
  // what someone typed in the explorer: a payment id, an x… address or a @nick
  async function lookup(q) {
    const v = String(q).trim();
    if (/^[0-9a-f]{96}$/i.test(v)) {
      const x = await lightGet(`/x/${v.toLowerCase()}`);
      return { type: 'action', id: v.toLowerCase(), state: x.state, h: x.h ?? null, sealTime: x.sealTime ?? null };
    }
    if (/^\d{1,9}$/.test(v)) {
      const list = await seals(200);
      const x = list.find((s) => s.h === Number(v));
      if (!x) throw new Error('Only the last 200 seals can be looked up here');
      return { type: 'seal', seal: x };
    }
    const address = await chain().resolve(v);
    const [acc, items] = await Promise.all([chain().account(address), chain().history(address, { limit: 20 }).catch(() => [])]);
    const unspent = acc.raw?.unspent ?? [];
    return { type: 'account', address, nick: acc.raw?.nick ?? null, total: unspent.reduce((s, u) => s + count(u.ranges), 0), items: items.map((i) => ({ id: i.id, time: i.time, kind: i.kind, dir: i.dir, from: i.from, to: i.to, fromNick: i.fromNick, toNick: i.toNick, amount: i.amount, memo: i.memo, state: i.state })) };
  }

  async function splits(who) { return chain().splits({ who, limit: 100 }); }
  async function split(id) { return chain().split(id); }

  // ── nodes in settings ──
  function setNodes(list) {
    const clean = [...new Set(list.map(normNode))].slice(0, MAX_USER_NODES);
    if (!clean.length) throw new Error('Keep at least one node');
    const s = settings();
    const custom = !clean.every((n) => DEFAULT_NODES.includes(n));
    saveSettings({ ...s, nodes: clean, net: custom ? s.net : undefined });
    trust.bad.clear();
    return clean;
  }

  return { trust, light, chain, status, overview, history, verify, setNodes, all, stats, seals, recent, lookup, splits, split, expected: () => trust.expected() };
}
