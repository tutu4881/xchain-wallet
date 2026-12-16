// xchain Wallet · the main process: the only part that holds keys and talks to nodes.
//
// The window is a screen and nothing more: sandboxed, no Node.js, no remote content, no navigation, no new windows,
// no permissions (camera, clipboard read, notifications…). It reaches this process only through the fixed list of
// calls in CALLS below, from our own page.
import { app, BrowserWindow, ipcMain, session, shell, powerMonitor, Menu, dialog, clipboard, Notification } from 'electron';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { makeVault } from './src/vault.mjs';
import { makeNet, normNode, DEFAULT_NODES } from './src/net.mjs';
import { makeActions } from './src/actions.mjs';
import { makeSwaps } from './src/swaps.mjs';
import { NETS as BTC_NETS } from './src/btc.mjs';
import { ETH_NETS, isEthAddress } from './src/eth.mjs';
import { formatXPC, makeInvoice, parseInvoice, isAddress } from './core/sdk/xchain.mjs';
import { makeNode, readNodeLog } from './src/node.mjs';
import { makeRuntime } from './src/runtime.mjs';
import { MAINNET } from './core/app/cc-trust.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const PAGE = join(HERE, 'renderer', 'index.html');
const PAGE_URL = pathToFileURL(PAGE).href;
const VERSION = JSON.parse(readFileSync(join(HERE, 'package.json'), 'utf8')).version;

// development only: a debugging port for the automated UI checks (tools/drive.mjs); never in a packaged build
if (!app.isPackaged && process.env.XCHAIN_WALLET_DEBUG_PORT) {
  app.commandLine.appendSwitch('remote-debugging-port', String(Number(process.env.XCHAIN_WALLET_DEBUG_PORT)));
  app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion'); // keep painting when covered, for screenshots
  app.commandLine.appendSwitch('disable-renderer-backgrounding');
}
if (process.env.XCHAIN_WALLET_HOME) app.setPath('userData', process.env.XCHAIN_WALLET_HOME);
if (!app.requestSingleInstanceLock()) app.quit();
app.enableSandbox();

// ── state on disk ──
const DATA = process.env.XCHAIN_WALLET_HOME || join(app.getPath('userData'), 'wallet');
mkdirSync(DATA, { recursive: true, mode: 0o700 });
const SETTINGS = join(DATA, 'settings.json');
let settingsCache = null;
const settings = () => {
  if (!settingsCache) { try { settingsCache = JSON.parse(readFileSync(SETTINGS, 'utf8')); } catch { settingsCache = {}; } }
  return settingsCache;
};
const saveSettings = (s) => { settingsCache = s; writeFileSync(SETTINGS, JSON.stringify(s, null, 1)); };
if (process.env.XCHAIN_WALLET_NODES) saveSettings({ ...settings(), nodes: process.env.XCHAIN_WALLET_NODES.split(',').map(normNode) });

const vault = makeVault(join(DATA, 'accounts'));
let embedded = null;
const net = makeNet({ home: join(DATA, 'net'), settings, saveSettings, localNode: () => embedded?.url() ?? null });
// "Run a node on this computer" (off unless turned on): the node's code is in core/node, unpacked next to the app archive
const NODE_DIR = join(DATA, 'node');
let rtProgress = null;
const runtime = makeRuntime({ dir: join(DATA, 'runtime'), onProgress: (got, total) => { rtProgress = { got, total }; } });
embedded = makeNode({
  dir: NODE_DIR,
  // the official Node.js 24, downloaded once from nodejs.org and checked against a pinned SHA-256 (src/runtime.mjs)
  runtime: async () => { try { return await runtime.ensure(); } finally { rtProgress = null; } },
  runtimeState: () => (rtProgress ? { downloading: true, ...rtProgress } : runtime.ready() ? { ready: true } : { ready: false, supported: runtime.supported }),
  script: join(HERE, 'core', 'node', 'node.mjs').replace(/app\.asar([\\/])/, 'app.asar.unpacked$1'),
  // development only: try it on a local test network (XCHAIN_WALLET_NODE_NET = its id, XCHAIN_WALLET_NODE_SEED = host:port)
  mainnet: !app.isPackaged && process.env.XCHAIN_WALLET_NODE_NET ? process.env.XCHAIN_WALLET_NODE_NET : MAINNET,
  ...(!app.isPackaged && process.env.XCHAIN_WALLET_NODE_SEED ? { seed: process.env.XCHAIN_WALLET_NODE_SEED } : {}),
  sources: () => { const own = embedded?.url(); const l = net.trust.usable().filter((n) => n !== own); return l.length ? l : (settings().nodes?.length ? settings().nodes : DEFAULT_NODES); },
  top: () => net.stats().then((s) => s.height ?? null),
});

// ── sign-in links: xchain:login#xl1… opens the wallet on the sign-in screen (it signs nothing by itself) ──
const LINK = 'xchain';
if (app.isPackaged) app.setAsDefaultProtocolClient(LINK); // only the installed app takes xchain: links, never a development copy
let pendingLink = null;
const linkIn = (list) => list.find((x) => typeof x === 'string' && x.toLowerCase().startsWith(LINK + ':') && /xl1\.[A-Za-z0-9_-]+/.test(x) && x.length < 20000) ?? null;
function openLink(url) {
  if (!url) return;
  pendingLink = url.match(/xl1\.[A-Za-z0-9_-]+/)[0];
  if (win) { if (win.isMinimized()) win.restore(); win.focus(); win.webContents.send('login-link', pendingLink); pendingLink = null; }
}
pendingLink = linkIn(process.argv)?.match(/xl1\.[A-Za-z0-9_-]+/)[0] ?? null;
app.on('open-url', (e, url) => { e.preventDefault(); openLink(linkIn([url])); });
const swaps = makeSwaps({ dir: join(DATA, 'swaps'), vault, net, settings });
const actions = makeActions({ vault, net, settings, swaps, checkPassword: (a, pw) => vault.verifyPassword(a, pw) });

// ── auto-lock ──
let lastActive = Date.now();
const lockMinutes = () => Math.max(1, Math.min(240, Number(settings().lockMinutes) || 10));
function lockNow(why) {
  if (!vault.currentAddress()) return;
  vault.lock(); actions.drop();
  win?.webContents.send('locked', why);
}
setInterval(() => { if (Date.now() - lastActive > lockMinutes() * 60_000) lockNow('idle'); }, 15_000).unref();

// ── address book (names you gave to addresses; on this computer only) ──
const CONTACTS = join(DATA, 'contacts.json');
const contacts = () => { try { const l = JSON.parse(readFileSync(CONTACTS, 'utf8')); return Array.isArray(l) ? l : []; } catch { return []; } };
const saveContacts = (l) => writeFileSync(CONTACTS, JSON.stringify(l, null, 1), { mode: 0o600 });
const cleanText = (v, max) => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, max);

// copied text is wiped from the clipboard after a while, if it is still there
let clipTimer = null;
function copyText(text) {
  clipboard.writeText(text);
  clearTimeout(clipTimer);
  const secs = Number(settings().clipboardClear ?? 60);
  if (secs > 0) clipTimer = setTimeout(() => { if (clipboard.readText() === text) clipboard.clear(); }, secs * 1000);
}

const SETTING_KEYS = {
  lockMinutes: (v) => Math.max(1, Math.min(240, Number(v) | 0)),
  askPassword: Boolean, lockOnMinimize: Boolean, lockOnSleep: Boolean,
  clipboardClear: (v) => [0, 15, 30, 60, 120].includes(Number(v)) ? Number(v) : 60,
  bigPayment: (v) => Math.max(0, Math.min(1e15, Math.round(Number(v)) || 0)),
  notifyIncoming: Boolean, notifyFinal: Boolean, notifyShared: Boolean,
  swapTestNets: Boolean,
  embeddedNode: Boolean,
  ethRpc: (v) => {
    const o = {};
    for (const n of Object.keys(ETH_NETS)) {
      const u = String(v?.[n] ?? '').trim();
      if (!u) continue;
      if (!/^https:\/\/[^\s]+$/.test(u) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/[^\s]*)?$/.test(u)) throw new Error('An Ethereum node address must start with https://');
      o[n] = u;
    }
    return o;
  },
  ethContract: (v) => {
    const o = {};
    for (const n of Object.keys(ETH_NETS)) {
      const u = String(v?.[n] ?? '').trim();
      if (!u) continue;
      if (!isEthAddress(u)) throw new Error('The contract address must be an Ethereum address (0x…)');
      o[n] = u;
    }
    return o;
  },
  btcApi: (v) => {
    const o = {};
    for (const n of Object.keys(BTC_NETS)) {
      const u = String(v?.[n] ?? '').trim().replace(/\/+$/, '');
      if (!u) continue;
      if (!/^https:\/\/[^\s/]+(\/[^\s]*)?$/.test(u) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/[^\s]*)?$/.test(u)) throw new Error('A Bitcoin API address must start with https://');
      o[n] = u;
    }
    return o;
  },
};
const settingsView = () => {
  const s = settings();
  return {
    lockMinutes: lockMinutes(), askPassword: s.askPassword !== false, nodes: s.nodes?.length ? s.nodes : DEFAULT_NODES,
    lockOnMinimize: !!s.lockOnMinimize, lockOnSleep: s.lockOnSleep !== false,
    clipboardClear: s.clipboardClear ?? 60, bigPayment: s.bigPayment ?? 0,
    notifyIncoming: s.notifyIncoming !== false, notifyFinal: !!s.notifyFinal, notifyShared: s.notifyShared !== false,
    openAtLogin: app.getLoginItemSettings().openAtLogin,
    swapTestNets: s.swapTestNets === true, embeddedNode: s.embeddedNode === true, btcApi: s.btcApi ?? {}, btcDefaults: Object.fromEntries(Object.entries(BTC_NETS).map(([k, v]) => [k, v.api])),
    ethRpc: s.ethRpc ?? {}, ethContract: s.ethContract ?? {},
    ethDefaults: Object.fromEntries(Object.entries(ETH_NETS).map(([k, v]) => [k, { rpc: v.rpc, contract: v.contract, label: v.label }])),
  };
};

// ── the calls the window may make ──
const str = (v, max = 4000) => { if (typeof v !== 'string' || v.length > max) throw new Error('Bad input'); return v; };
const CALLS = {
  'app.info': () => ({ version: VERSION, data: DATA, platform: process.platform, defaultNodes: DEFAULT_NODES }),
  'app.active': () => { lastActive = Date.now(); return true; },
  'app.copy': (a) => { copyText(str(a.text, 40000)); return true; },
  'app.notify': (a) => { if (Notification.isSupported() && !win?.isFocused()) new Notification({ title: cleanText(a.title, 80), body: cleanText(a.body, 200), silent: false }).show(); return true; },
  'app.openData': () => shell.openPath(DATA).then(() => true),
  'app.loginItem': (a) => { app.setLoginItemSettings({ openAtLogin: Boolean(a.on) }); return app.getLoginItemSettings().openAtLogin; },
  'app.exportCsv': async (a) => {
    const text = str(a.text, 5_000_000);
    const r = await dialog.showSaveDialog(win, { title: 'Export history', defaultPath: cleanText(a.name, 80) || 'xchain-history.csv', filters: [{ name: 'CSV', extensions: ['csv'] }] });
    if (r.canceled || !r.filePath) return { saved: false };
    writeFileSync(r.filePath, text);
    return { saved: true };
  },
  'contacts.list': () => contacts(),
  'contacts.save': (a) => {
    const name = cleanText(a.name, 40), who = cleanText(a.who, 60), note = cleanText(a.note, 120);
    if (!name) throw new Error('Give the contact a name');
    if (!isAddress(who) && !/^@[a-z0-9_]{1,32}$/.test(who.toLowerCase())) throw new Error('An x… address or a @nick');
    const l = contacts().filter((c) => c.id !== a.id);
    const id = typeof a.id === 'string' && a.id ? a.id.slice(0, 32) : Date.now().toString(36);
    l.push({ id, name, who: who.startsWith('@') ? who.toLowerCase() : who, note, added: Date.now() });
    if (l.length > 1000) throw new Error('The address book is full');
    saveContacts(l.sort((x, y) => x.name.localeCompare(y.name)));
    return contacts();
  },
  'contacts.remove': (a) => { saveContacts(contacts().filter((c) => c.id !== a.id)); return contacts(); },
  'invoice.make': async (a) => {
    const acct = vault.current(); if (!acct) throw new Error('Locked');
    const units = Math.round(Number(a.units));
    const days = Number(a.days) || 0;
    const req = { to: acct.address, units, memo: cleanText(a.memo, 120), expires: days > 0 ? Date.now() + days * 86_400_000 : null, label: cleanText(a.label, 64) };
    // the signed link is long (a post-quantum signature): the QR code carries the same request without it
    const [signed, plain] = await Promise.all([makeInvoice(req, acct), makeInvoice(req)]);
    return { uri: signed.uri, short: plain.uri, invoice: signed.invoice };
  },
  'invoice.parse': (a) => parseInvoice(str(a.uri, 40000)),

  'accounts.list': () => ({ accounts: vault.list(), open: vault.currentAddress() }),
  'accounts.begin': () => vault.begin(),
  'accounts.finish': (a) => vault.finish(str(a.id, 64), a.answers ?? {}, str(a.password, 1024), a.name == null ? null : str(a.name, 80)),
  'accounts.cancel': () => vault.cancel(),
  'accounts.fromWords': (a) => vault.fromWords(str(a.words), str(a.password, 1024), a.name == null ? null : str(a.name, 80)),
  'accounts.fromParts': (a) => vault.fromParts(str(a.a), str(a.b), str(a.password, 1024), a.name == null ? null : str(a.name, 80), a.c ? str(a.c) : null),
  'accounts.fromKeyFile': async (a) => vault.fromKeyFile(str(a.text, 20000), str(a.filePassword, 1024), str(a.password, 1024), a.name == null ? null : str(a.name, 80)),
  'accounts.unlock': (a) => { lastActive = Date.now(); return vault.unlock(str(a.address, 49), str(a.password, 1024)); },
  'accounts.lock': () => { lockNow('button'); return true; },
  'accounts.rename': (a) => vault.rename(str(a.address, 49), str(a.name, 80)),
  'accounts.words': (a) => vault.showWords(str(a.address, 49), str(a.password, 1024)),
  'accounts.parts': (a) => vault.showParts(str(a.address, 49), str(a.password, 1024)),
  'accounts.changePassword': (a) => vault.changePassword(str(a.address, 49), str(a.old, 1024), str(a.password, 1024)),
  'accounts.remove': (a) => vault.remove(str(a.address, 49), str(a.password, 1024)),
  'accounts.keyFile': async (a) => {
    const kf = await vault.keyFile(str(a.address, 49), str(a.password, 1024), str(a.filePassword, 1024));
    const r = await dialog.showSaveDialog(win, { defaultPath: kf.filename, filters: [{ name: 'xchain key file', extensions: ['xkey'] }] });
    if (r.canceled || !r.filePath) return { saved: false };
    writeFileSync(r.filePath, kf.text, { mode: 0o600 });
    return { saved: true, path: r.filePath };
  },
  'accounts.openKeyFile': async () => {
    const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: [{ name: 'xchain key file', extensions: ['xkey', 'json'] }] });
    if (r.canceled || !r.filePaths[0]) return null;
    const text = readFileSync(r.filePaths[0], 'utf8');
    if (text.length > 20000) throw new Error('This file is too big to be a key file');
    return { text, name: r.filePaths[0].split(/[\\/]/).pop() };
  },

  'net.status': () => net.status(),
  'net.overview': () => { const a = vault.currentAddress(); if (!a) throw new Error('Locked'); return net.overview(a); },
  'net.history': (a) => { const ad = vault.currentAddress(); if (!ad) throw new Error('Locked'); return net.history(ad, Number(a?.limit) || 50); },
  'net.verify': (a) => net.verify(str(a.id, 200), a.kind == null ? null : str(a.kind, 40)),
  'net.validators': () => net.chain().validators(),
  'net.stats': () => net.stats(),
  'net.seals': (a) => net.seals(Number(a?.last) || 30),
  'net.recent': () => net.recent(),
  'net.lookup': (a) => net.lookup(str(a.q, 200)),
  'net.chainId': () => net.expected() ?? null,
  'net.splits': () => { const ad = vault.currentAddress(); if (!ad) throw new Error('Locked'); return net.splits(ad); },
  'net.split': (a) => net.split(str(a.id, 200)),
  'net.offers': (a) => net.chain().offers({ status: 'open', asset: a?.asset ? str(a.asset, 80) : null, limit: 100 }),
  'net.tokens': () => net.chain().tokens(),
  'net.nickStatus': (a) => net.chain().nickStatus(str(a.nick, 64)),
  'node.state': () => embedded.state(),
  'node.log': () => readNodeLog(NODE_DIR, 40),
  'node.wipe': async () => { await embedded.wipe(); if (settings().embeddedNode) embedded.start().catch(() => {}); return embedded.state(); },
  'login.pending': () => { const l = pendingLink; pendingLink = null; return l; },
  'net.setNodes': (a) => { if (!Array.isArray(a.nodes)) throw new Error('Bad input'); return net.setNodes(a.nodes.map((n) => str(n, 300))); },

  'swap.list': () => swaps.list(),
  'swap.create': (a) => swaps.create({ dir: str(a.dir, 8), xpc: Number(a.xpc), coin: str(a.coin, 8), amount: str(String(a.amount), 40), net: str(a.net, 20), hours: Number(a.hours) || 24 }),
  'swap.ethAccount': (a) => swaps.ethAccount(str(a.net, 20)),
  'swap.preview': (a) => swaps.preview(str(a.link, 2000)),
  'swap.accept': (a) => swaps.accept(str(a.link, 2000), { payout: a.payout == null ? null : str(a.payout, 120) }),
  'swap.reply': (a) => swaps.addReply(str(a.id, 32), str(a.code, 2000), { payout: a.payout == null ? null : str(a.payout, 120) }),
  'swap.payout': (a) => swaps.setPayout(str(a.id, 32), str(a.payout, 120)),
  'swap.status': (a) => swaps.status(str(a.id, 32)),
  'swap.hide': (a) => swaps.hide(str(a.id, 32)),
  'act.prepare': (a) => { lastActive = Date.now(); return actions.prepare(str(a.kind, 20), a.args ?? {}); },
  'act.confirm': (a, e) => { lastActive = Date.now(); return actions.confirm(str(a.id, 64), a.password == null ? null : str(a.password, 1024), (n) => e.sender.send('progress', n)); },
  'act.drop': () => { actions.drop(); return true; },

  'settings.get': () => settingsView(),
  'settings.set': (a) => {
    const s = { ...settings() };
    for (const [k, f] of Object.entries(SETTING_KEYS)) if (a[k] != null) s[k] = f(a[k]);
    saveSettings(s);
    if (a.embeddedNode != null) (s.embeddedNode ? embedded.start() : embedded.stop()).catch(() => {});
    return settingsView();
  },
  'settings.reset': () => { const s = settings(); saveSettings({ nodes: s.nodes, net: s.net, pin: s.pin }); return settingsView(); },
  'fmt.xpc': (a) => formatXPC(Number(a.units) || 0),
};

ipcMain.handle('w', async (e, name, args) => {
  if (e.senderFrame?.url !== PAGE_URL) throw new Error('Not allowed');
  const fn = Object.hasOwn(CALLS, name) ? CALLS[name] : null;
  if (!fn) throw new Error('Unknown call');
  try { return { ok: true, value: await fn(args && typeof args === 'object' ? args : {}, e) }; }
  catch (err) { return { ok: false, error: err.message, code: err.code ?? null }; }
});

// ── the window ──
let win = null;
function createWindow() {
  win = new BrowserWindow({
    width: 1120, height: 760, minWidth: 900, minHeight: 620, show: false, backgroundColor: '#0b0b0c', title: 'xchain Wallet',
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(HERE, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false,
      webSecurity: true, allowRunningInsecureContent: false, spellcheck: false, devTools: !app.isPackaged,
      navigateOnDragDrop: false, safeDialogs: true,
    },
  });
  win.loadFile(PAGE);
  win.once('ready-to-show', () => win.show());
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.on('will-attach-webview', (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(({ url }) => {
    // links to the network's own pages open in the system browser; nothing opens inside the wallet
    if (/^https:\/\/(xchaincorex\.com|github\.com\/tutu4881\/xchain-)/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.on('minimize', () => { if (settings().lockOnMinimize) lockNow('hidden'); });
  win.on('closed', () => { win = null; });
}

app.whenReady().then(() => {
  const ses = session.defaultSession;
  ses.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  ses.setPermissionCheckHandler(() => false);
  ses.webRequest.onBeforeRequest((d, cb) => cb({ cancel: !d.url.startsWith('file:') && !d.url.startsWith('devtools:') }));
  if (app.isPackaged) Menu.setApplicationMenu(null);
  powerMonitor.on('lock-screen', () => { if (settings().lockOnSleep !== false) lockNow('screen'); });
  powerMonitor.on('suspend', () => { if (settings().lockOnSleep !== false) lockNow('sleep'); });
  createWindow();
  if (settings().embeddedNode) embedded.start().catch(() => {});
});
let quitting = false;
app.on('before-quit', (e) => { if (quitting) return; quitting = true; e.preventDefault(); embedded.stop().finally(() => app.quit()); });
app.on('second-instance', (_e, argv) => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } openLink(linkIn(argv)); });
app.on('window-all-closed', () => { vault.lock(); app.quit(); });
app.on('web-contents-created', (_e, wc) => wc.on('will-navigate', (ev) => ev.preventDefault()));
