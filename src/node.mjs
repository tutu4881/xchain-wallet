// xchain Wallet · "Run a node on this computer": the xchain node itself (core/node, copied from xchain), in the background.
//
// Off unless the person turns it on. It only watches the network (no validator key): it fetches the seals, checks
// every validator signature itself, and then the wallet asks it first, so balances and "is it final" no longer rest
// on someone else's server.
// The first sync downloads the whole history. To spread that load, the node is started with the network's public
// peers (as a node lists them in /status), not only with the seed node; it asks its peers for seals in turn.
// The node's code comes with the wallet: it never installs node releases by itself and never passes them on.
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { existsSync, mkdirSync, writeFileSync, readFileSync, statSync, readdirSync, rmSync, openSync, closeSync, renameSync } from 'node:fs';
import { join } from 'node:path';

const SEED = 'seed.xchaincorex.com:44645';
const MAX_PEERS = 8;
const KEEP_VOTES = 2000;               // a smaller journal: votes of the last 2000 seals (and every epoch change)
const LOG_MAX = 5 * 1024 * 1024;
const SYNCED_WITHIN = 3;               // seals behind the network and still "in sync"

const freePort = () => new Promise((ok, fail) => {
  const s = createServer();
  s.once('error', fail);
  s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => ok(p)); });
});

function sizeOf(dir) {
  let n = 0;
  try {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      n += e.isDirectory() ? sizeOf(p) : statSync(p).size;
    }
  } catch { /* gone */ }
  return n;
}

/**
 *   dir        where the node keeps its data (inside the wallet's folder)
 *   script     core/node/node.mjs
 *   mainnet    the network id the node must be on (core/app/cc-trust MAINNET)
 *   sources    () => node URLs to take the network file and the peer list from (the wallet's usable nodes)
 *   top        async () => the network's height as the wallet's other nodes say (null if unknown)
 */
export function makeNode({ dir, script, mainnet, sources, top = async () => null, fetchImpl = null, log = () => {}, env = {}, seed = SEED, runtime = async () => process.execPath, runtimeState = () => null }) {
  const get = async (url) => {
    const r = await (fetchImpl ?? fetch)(url, { signal: AbortSignal.timeout(20_000) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.json();
  };
  let child = null, port = null, wanted = false, error = null, startedAt = 0, restarts = 0, timer = null;
  let last = { height: 0, peers: 0, net: null, at: 0 }, netTop = null, topAt = 0;

  // the network file: from a node the wallet already uses, and only if it is the main network
  async function prepare() {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = join(dir, 'net.json');
    if (existsSync(file)) return;
    let lastErr;
    for (const n of sources()) {
      try {
        const [cfg, chain] = await Promise.all([get(n + '/netconfig'), get(n + '/chain')]);
        if (!cfg?.genesis?.z || !Array.isArray(cfg.validators)) throw new Error('not an xchain network file');
        if (chain.net !== mainnet) throw new Error('this node is on another network');
        writeFileSync(file, JSON.stringify(cfg));
        return;
      } catch (e) { lastErr = e; }
    }
    throw new Error(`could not get the network file (${lastErr?.message ?? 'no nodes'})`);
  }

  async function peers() {
    const out = new Set();
    for (const n of sources()) {
      try {
        const s = await get(n + '/status');
        for (const k of s.known ?? []) if (typeof k === 'string' && /^[a-z0-9.-]+:\d{2,5}$/i.test(k)) out.add(k);
        if (out.size) break;
      } catch { /* try the next */ }
    }
    return [...out].filter((k) => k !== seed).slice(0, MAX_PEERS - 1).concat(seed);
  }

  function logFile() {
    const p = join(dir, 'node.log');
    try { if (statSync(p).size > LOG_MAX) renameSync(p, p + '.old'); } catch { /* none yet */ }
    return openSync(p, 'a');
  }

  async function launch() {
    if (child || !wanted) return;
    error = null;
    await prepare();
    const nodeBin = await runtime();
    if (!wanted) return;
    const list = await peers();
    port = await freePort();
    const p2p = await freePort();
    const fd = logFile();
    startedAt = Date.now();
    child = spawn(nodeBin, [script, '1'], {
      cwd: dir,
      stdio: ['ignore', fd, fd],
      windowsHide: true,
      env: {
        ...process.env,
        XCHAIN_DATA: dir,
        XCHAIN_HTTP_PORT: String(port),
        XCHAIN_P2P_PORT: String(p2p),
        XCHAIN_P2P_HOST: '127.0.0.1',     // takes no connections from outside: it only watches
        XCHAIN_PEERS: list.join(','),
        XCHAIN_AUTO_UPDATE: '0',
        XCHAIN_RELEASE_SHARE: '0',
        XCHAIN_KEEP_VOTES: String(KEEP_VOTES),
        XCHAIN_PUBLIC: '', XCHAIN_PUBLIC_API: '', XCHAIN_ANNOUNCE: '',
        ...env,
      },
    });
    closeSync(fd);
    log(`node started (pid ${child.pid}), ${list.length} peers`);
    const me = child;
    me.on('exit', (code) => {
      if (child !== me) return;
      child = null; port = null;
      if (!wanted) return;
      restarts++;
      error = `the node stopped (code ${code}); see ${join(dir, 'node.log')}`;
      const wait = Math.min(5 * 60_000, 5_000 * 2 ** Math.min(restarts, 6));
      log(`${error}; again in ${Math.round(wait / 1000)} s`);
      setTimeout(() => launch().catch((e) => { error = e.message; }), wait).unref?.();
    });
  }

  async function poll() {
    if (!child || !port) return;
    try {
      const s = await get(`http://127.0.0.1:${port}/chain`);
      const st = await get(`http://127.0.0.1:${port}/status`).catch(() => null);
      last = { height: s.height ?? 0, net: s.net, peers: st?.peers?.length ?? 0, at: Date.now() };
      if (s.net !== mainnet) { error = 'the node is on another network: stopped'; await stop(); return; }
      if (Date.now() - startedAt > 10 * 60_000) restarts = 0;
    } catch { /* still starting */ }
    if (Date.now() - topAt > 30_000 || !netTop) { topAt = Date.now(); netTop = await top().catch(() => null) ?? netTop; }
  }

  // a start that fails (no node answers yet, no network) is tried again every minute while the switch is on
  let retry = null;
  async function start() {
    wanted = true;
    if (!timer) { timer = setInterval(() => poll(), 5_000); timer.unref?.(); }
    try { await launch(); } catch (e) {
      error = e.message;
      clearTimeout(retry);
      retry = setTimeout(() => { if (wanted && !child) start().catch(() => {}); }, 60_000);
      retry.unref?.();
      throw e;
    }
  }

  function stop() {
    wanted = false;
    clearTimeout(retry);
    clearInterval(timer); timer = null;
    const c = child;
    child = null; port = null; last = { height: 0, peers: 0, net: null, at: 0 };
    if (!c) return Promise.resolve();
    return new Promise((ok) => {
      const t = setTimeout(() => { try { c.kill('SIGKILL'); } catch { /* gone */ } ok(); }, 5_000);
      c.once('exit', () => { clearTimeout(t); ok(); });
      try { c.kill(); } catch { clearTimeout(t); ok(); }
    });
  }

  const fresh = () => child && port && last.at > Date.now() - 20_000 && last.net === mainnet;
  const synced = () => Boolean(fresh() && netTop && last.height >= netTop - SYNCED_WITHIN);

  return {
    start, stop, poll, peers, prepare,
    // the wallet asks this node first, once it has caught up
    url: () => (synced() ? `http://127.0.0.1:${port}` : null),
    state: () => ({
      on: wanted,
      running: Boolean(child),
      height: last.height || null,
      network: netTop,
      synced: synced(),
      peers: last.peers,
      runtime: runtimeState(),
      disk: sizeOf(dir),
      error,
    }),
    // delete the node's data (it is downloaded again next time)
    async wipe() {
      await stop();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

export const readNodeLog = (dir, lines = 60) => {
  try { return readFileSync(join(dir, 'node.log'), 'utf8').split('\n').slice(-lines).join('\n'); } catch { return ''; }
};
