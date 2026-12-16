// xchain Wallet · the runtime for "Run a node on this computer".
//
// The node signs and checks with ML-DSA-87 through Node.js's own crypto (OpenSSL 3.5, Node 24). The Node inside
// Electron is older and built on BoringSSL, which has no ML-DSA, so the node cannot run there. The wallet therefore
// downloads the official Node.js once, the first time the node is turned on, from nodejs.org only, and keeps it
// only if its SHA-256 is exactly the one written below (from nodejs.org/dist/<version>/SHASUMS256.txt).
import { createHash } from 'node:crypto';
import { createGunzip } from 'node:zlib';
import { Readable } from 'node:stream';
import { existsSync, mkdirSync, createWriteStream, createReadStream, writeFileSync, renameSync, rmSync, chmodSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const NODE_VERSION = 'v24.24.0';
const BASE = `https://nodejs.org/dist/${NODE_VERSION}/`;
// platform-arch → [file on nodejs.org, its SHA-256, the binary inside a .tar.gz (null: the file is the binary)]
export const NODE_FILES = {
  'win32-x64': ['win-x64/node.exe', '48d1892809ac34d21aed7b21b3fbf6d6a4273b34a6637215e02f2d8fcefcb38e', null],
  'win32-arm64': ['win-arm64/node.exe', 'd195496fd982b3eb399836039a4e94a110c887aa500d33ac3e4c0a4f347de096', null],
  'linux-x64': [`node-${NODE_VERSION}-linux-x64.tar.gz`, 'dde10a3a9dc4b3a942ecd0aef322dd9ed3ad869eebe7988cfba8101efd6ea937', `node-${NODE_VERSION}-linux-x64/bin/node`],
  'linux-arm64': [`node-${NODE_VERSION}-linux-arm64.tar.gz`, 'b6f6681e3560e4d61ffbcd6686e25640624276f4b6b28015647bbeee0fb9a5a8', `node-${NODE_VERSION}-linux-arm64/bin/node`],
  'darwin-x64': [`node-${NODE_VERSION}-darwin-x64.tar.gz`, '584e8ea7a28ae61bd74d550c23883026b6febf7c0def35588a0ff62128875272', `node-${NODE_VERSION}-darwin-x64/bin/node`],
  'darwin-arm64': [`node-${NODE_VERSION}-darwin-arm64.tar.gz`, 'a729e07b7a04780eaf657544ab0a6d6c25a64a06f835cbc4caf50d9fe4126e14', `node-${NODE_VERSION}-darwin-arm64/bin/node`],
};

const MAX_BYTES = 200 * 1024 * 1024;

/** One file out of a .tar stream (ustar; GNU long names are skipped over). */
async function* untarOne(chunks, want, onFile) {
  let buf = Buffer.alloc(0), skip = 0, out = null, left = 0, found = false;
  for await (const c of chunks) {
    buf = Buffer.concat([buf, c]);
    for (;;) {
      if (out) {
        const n = Math.min(left, buf.length);
        if (n) { out.push(buf.subarray(0, n)); buf = buf.subarray(n); left -= n; }
        if (left > 0) break;
        await onFile(Buffer.concat(out)); out = null; found = true;
        return;
      }
      if (skip) { const n = Math.min(skip, buf.length); buf = buf.subarray(n); skip -= n; if (skip) break; }
      if (buf.length < 512) break;
      const h = buf.subarray(0, 512); buf = buf.subarray(512);
      if (h.every((b) => b === 0)) continue;
      const name = (h.subarray(345, 500).toString('utf8').replace(/\0.*$/s, '') ? h.subarray(345, 500).toString('utf8').replace(/\0.*$/s, '') + '/' : '') + h.subarray(0, 100).toString('utf8').replace(/\0.*$/s, '');
      const size = parseInt(h.subarray(124, 136).toString('utf8').replace(/\0.*$/s, '').trim() || '0', 8);
      const padded = Math.ceil(size / 512) * 512;
      if (name === want && (h[156] === 0x30 || h[156] === 0)) { out = []; left = size; skip = padded - size; continue; }
      skip = padded;
    }
    yield;
  }
  if (!found) throw new Error(`the Node.js archive has no ${want}`);
}

/**
 *   dir   where the runtime lives (inside the wallet's folder)
 * → { path } of a ready node binary; downloads it once if needed. onProgress(bytes, total).
 */
export function makeRuntime({ dir, platform = process.platform, arch = process.arch, fetchImpl = null, onProgress = () => {}, files = NODE_FILES }) {
  const key = `${platform}-${arch}`;
  const spec = files[key];
  const home = join(dir, NODE_VERSION);
  const bin = join(home, platform === 'win32' ? 'node.exe' : 'node');
  const mark = join(home, 'ok.json');
  let busy = null;

  const ready = () => existsSync(bin) && existsSync(mark) && (() => { try { return JSON.parse(readFileSync(mark, 'utf8')).sha256 === spec?.[1]; } catch { return false; } })();

  async function download() {
    if (!spec) throw new Error(`No Node.js build for ${key}: the node cannot run on this computer`);
    const [file, sha, inner] = spec;
    mkdirSync(home, { recursive: true });
    const r = await (fetchImpl ?? fetch)(BASE + file, { signal: AbortSignal.timeout(15 * 60_000) });
    if (!r.ok || !r.body) throw new Error(`nodejs.org answered ${r.status}`);
    const total = Number(r.headers.get('content-length')) || 0;
    if (total > MAX_BYTES) throw new Error('The Node.js file is larger than expected');
    const tmp = join(home, 'download.part');
    const h = createHash('sha256');
    let got = 0;
    const w = createWriteStream(tmp);
    try {
      for await (const c of Readable.fromWeb(r.body)) {
        got += c.length;
        if (got > MAX_BYTES) throw new Error('The Node.js file is larger than expected');
        h.update(c);
        if (!w.write(c)) await new Promise((ok) => w.once('drain', ok));
        onProgress(got, total);
      }
      await new Promise((ok, no) => w.end((e) => (e ? no(e) : ok())));
      if (h.digest('hex') !== sha) throw new Error('The downloaded Node.js does not match its published SHA-256: refused');
      if (!inner) renameSync(tmp, bin);
      else {
        const it = untarOne(createReadStream(tmp).pipe(createGunzip()), inner, async (data) => { writeFileSync(bin + '.part', data); });
        for await (const _ of it) { /* reading */ }
        renameSync(bin + '.part', bin);
        rmSync(tmp, { force: true });
      }
      if (platform !== 'win32') chmodSync(bin, 0o755);
      writeFileSync(mark, JSON.stringify({ version: NODE_VERSION, file, sha256: sha }));
    } catch (e) {
      w.destroy();
      rmSync(tmp, { force: true }); rmSync(bin + '.part', { force: true });
      throw e;
    }
  }

  return {
    supported: Boolean(spec),
    ready,
    path: bin,
    // the binary, downloading and checking it first if it is not here yet
    async ensure() {
      if (ready()) return bin;
      busy ??= download().finally(() => { busy = null; });
      await busy;
      return bin;
    },
    remove() { rmSync(dir, { recursive: true, force: true }); },
  };
}
