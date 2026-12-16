// A pretend Bitcoin network behind an Esplora-style API, for tests: payments, blocks and broadcast transactions.
import { randomBytes } from 'node:crypto';

export function fakeBitcoin() {
  const txs = []; let tip = 100;
  const readVar = (b, o) => { const f = b[o]; if (f < 0xfd) return [f, o + 1]; if (f === 0xfd) return [b.readUInt16LE(o + 1), o + 3]; return [b.readUInt32LE(o + 1), o + 5]; };
  function parse(raw) { // enough of a segwit transaction to read inputs and witnesses
    const b = Buffer.from(raw, 'hex'); let o = 4; const wit = b[o] === 0 && b[o + 1] === 1; if (wit) o += 2;
    let n; [n, o] = readVar(b, o); const vin = [];
    for (let i = 0; i < n; i++) { const txid = Buffer.from(b.subarray(o, o + 32)).reverse().toString('hex'); const vout = b.readUInt32LE(o + 32); o += 36; let l; [l, o] = readVar(b, o); o += l + 4; vin.push({ txid, vout }); }
    [n, o] = readVar(b, o); const vout = [];
    for (let i = 0; i < n; i++) { const value = Number(b.readBigUInt64LE(o)); o += 8; let l; [l, o] = readVar(b, o); o += l; vout.push({ value }); }
    if (wit) for (const v of vin) { let k; [k, o] = readVar(b, o); v.witness = []; for (let j = 0; j < k; j++) { let l; [l, o] = readVar(b, o); v.witness.push(b.subarray(o, o + l).toString('hex')); o += l; } }
    return { vin, vout };
  }
  const outAddr = new Map(); // "txid:vout" → { address, value }
  const api = {
    pay(address, value) { const txid = randomBytes(32).toString('hex'); txs.push({ txid, vin: [], vout: [{ scriptpubkey_address: address, value }], status: { confirmed: true, block_height: tip } }); outAddr.set(`${txid}:0`, { address, value }); return txid; },
    mine(n = 1) { tip += n; for (const t of txs) if (!t.status.confirmed) t.status = { confirmed: true, block_height: tip }; },
    broadcast: [],
    fetchFn: async (url, opt = {}) => {
      const u = new URL(url); const p = u.pathname.replace(/^\/api/, '');
      const ok = (body, text = false) => ({ ok: true, status: 200, json: async () => body, text: async () => (text ? String(body) : JSON.stringify(body)) });
      if (opt.method === 'POST' && p === '/tx') {
        const raw = opt.body; const t = parse(raw); const txid = randomBytes(32).toString('hex');
        api.broadcast.push(raw);
        txs.push({ txid, vin: t.vin.map((v) => ({ ...v, prevout: { scriptpubkey_address: outAddr.get(`${v.txid}:${v.vout}`)?.address } })), vout: t.vout.map((v) => ({ ...v, scriptpubkey_address: 'elsewhere' })), status: { confirmed: false } });
        return ok(txid, true);
      }
      if (p === '/blocks/tip/height') return ok(tip, true);
      if (p === '/v1/fees/recommended') return ok({ halfHourFee: 3 });
      const m = p.match(/^\/address\/([^/]+)\/txs$/);
      if (m) return ok(txs.filter((t) => t.vout.some((v) => v.scriptpubkey_address === m[1]) || t.vin.some((v) => v.prevout?.scriptpubkey_address === m[1])).reverse());
      return { ok: false, status: 404, json: async () => null, text: async () => '' };
    },
  };
  return api;
}

