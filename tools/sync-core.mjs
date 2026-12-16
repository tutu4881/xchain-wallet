// Copy the chain code the wallet uses from the xchain repository (default ../xchain) into core/.
//   node tools/sync-core.mjs [path to xchain]
// The wallet never edits these files: a fix goes into xchain first, then this copies it here.
import { cpSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = resolve(process.argv[2] ?? join(ROOT, '..', 'xchain'));
const FILES = ['sdk/xchain.mjs', 'sdk/xcrypto.mjs', 'sdk/msg.mjs', 'sdk/mlkem.mjs', 'sdk/login.mjs', 'app/cc-light.mjs', 'app/cc-trust.mjs', 'app/cc-checkpoint.mjs'];
for (const f of FILES) { mkdirSync(dirname(join(ROOT, 'core', f)), { recursive: true }); cpSync(join(SRC, f), join(ROOT, 'core', f)); }
// The node itself, for "Run a node on this computer": node.mjs and src/ as in the public node package (tools/pack.mjs
// in xchain): without the old bridge, and the build commit read from XCHAIN_COMMIT.
const NODE_FILES = ['node.mjs', 'net.html', ...readdirSync(join(SRC, 'src')).filter((f) => (f.endsWith('.mjs') || f.endsWith('.json')) && f !== 'bridge.mjs').map((f) => 'src/' + f)];
rmSync(join(ROOT, 'core', 'node'), { recursive: true, force: true });
for (const f of NODE_FILES) { mkdirSync(dirname(join(ROOT, 'core', 'node', f)), { recursive: true }); cpSync(join(SRC, f), join(ROOT, 'core', 'node', f)); }
const nodeJs = join(ROOT, 'core', 'node', 'node.mjs');
writeFileSync(nodeJs, readFileSync(nodeJs, 'utf8').replace('https://xpexpex.com', 'https://example.com').replaceAll('process.env.RAILWAY_GIT_COMMIT_SHA', 'process.env.XCHAIN_COMMIT'));
writeFileSync(join(ROOT, 'core', 'node', 'package.json'), JSON.stringify({ type: 'module', private: true }) + '\n');
let commit = 'unknown';
try { commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: SRC, encoding: 'utf8' }).trim().slice(0, 12); } catch { /* not a git checkout */ }
writeFileSync(join(ROOT, 'core', 'SOURCE.json'), JSON.stringify({ from: 'xchain', commit, files: FILES, node: NODE_FILES }, null, 1) + '\n');
// Nothing private may come along (the same words tools/pack.mjs in xchain refuses).
const PRIVATE = /railway|rlwy|bridge\.mjs|BEGIN .*PRIVATE/i;
const leak = readdirSync(join(ROOT, 'core'), { recursive: true, withFileTypes: true }).filter((e) => e.isFile())
  .flatMap((e) => readFileSync(join(e.parentPath, e.name), 'latin1').split('\n').flatMap((l, n) => (PRIVATE.test(l) ? [`${join(e.parentPath, e.name)}:${n + 1}: ${l.trim().slice(0, 160)}`] : [])));
if (leak.length) { console.error(leak.join('\n')); throw new Error('sync-core: private words in core/'); }
console.log(`core/ ← xchain ${commit} (${FILES.length} files, node: ${NODE_FILES.length} files)`);
