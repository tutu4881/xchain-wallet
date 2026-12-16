// xchain Wallet · the screen. It holds no keys and makes no network requests: everything goes through
// window.wallet.call() to the main process. Text from the network is always set as text, never as HTML.
'use strict';

const $app = document.getElementById('app');
const $modal = document.getElementById('modal');
const $toast = document.getElementById('toast');

// ── helpers ──
let LANG = 'en';
const I18N = window.I18N ?? { en: {} };
function tr(x) {
  if (LANG === 'en' || typeof x !== 'string' || !x) return x;
  const d = I18N[LANG];
  if (Object.hasOwn(d.words, x)) return d.words[x];
  const core = x.trim();
  if (core !== x && core) { const t = tr(core); return t === core ? x : x.replace(core, t); }
  for (const [re, to] of d.patterns) if (re.test(x)) return x.replace(re, to);
  // a sentence about ETH that only differs from one about BTC by the coin: use that translation
  if (/\b(ETH|Ethereum)\b/.test(x)) {
    const y = x.replace(/\bETH\b/g, 'BTC').replace(/\bEthereum\b/g, 'Bitcoin');
    const t = tr(y);
    if (t !== y) return t.replace(/\bBTC\b/g, 'ETH').replace(/Bitcoin/g, 'Ethereum');
  }
  return x;
}
function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'text') el.textContent = tr(v);
    else if (k === 'placeholder' || k === 'title' || k === 'aria-label') el.setAttribute(k, tr(String(v)));
    else if (k === 'style') el.style.cssText = v; // CSSOM: allowed by the page's style-src (a style attribute is not)
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of kids.flat(Infinity)) if (c != null && c !== false) el.append(c instanceof Node ? c : document.createTextNode(tr(String(c))));
  return el;
}
const clear = (el) => { while (el.firstChild) el.firstChild.remove(); return el; };
async function call(name, args) {
  const r = await window.wallet.call(name, args);
  if (!r.ok) { const e = new Error(tr(r.error || 'Something went wrong')); e.code = r.code; throw e; }
  return r.value;
}
let toastT = null;
function toast(msg) { $toast.textContent = tr(msg); $toast.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => { $toast.hidden = true; }, 2600); }
const UNIT = 1000;
const xpc = (u) => { const n = Number(u) || 0; const s = (n / UNIT).toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 3 }); return `${s} XPC`; };
const xpcNum = (u) => ((Number(u) || 0) / UNIT).toLocaleString('en-US', { maximumFractionDigits: 3 });
const short = (a) => (a ? `${a.slice(0, 10)}…${a.slice(-6)}` : '');
const ago = (t) => { const s = Math.max(0, (Date.now() - t) / 1000); return s < 60 ? `${Math.round(s)} s ago` : s < 3600 ? `${Math.round(s / 60)} min ago` : s < 86400 ? `${Math.round(s / 3600)} h ago` : when(t).split(',')[0]; };
const when = (t) => {
  const l = getLook(), d = new Date(t);
  const time = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: !!l.hour12 });
  const date = l.dateFmt === 'iso' ? d.toISOString().slice(0, 10) : d.toLocaleDateString(l.dateFmt === 'en-US' ? 'en-US' : 'en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  return `${date}, ${time}`;
};
function busy(btn, on, label) { btn.disabled = on; if (on) { btn.dataset.l = btn.textContent; clear(btn).append(h('span', { class: 'spin' }), label ?? 'Working…'); } else if (btn.dataset.l) btn.textContent = btn.dataset.l; }

const MARK = () => {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 100 100');
  const p = (d, fill) => { const e = document.createElementNS('http://www.w3.org/2000/svg', 'path'); e.setAttribute('d', d); e.setAttribute('fill', fill); s.append(e); };
  p('M50 0 L93.3 25 L93.3 75 L50 100 L6.7 75 L6.7 25 Z', 'currentColor');
  p('M50 0.8 C46 22, 34 47, 6.7 75 C35 66.5, 65 66.5, 93.3 75 C66 47, 54 22, 50 0.8 Z', '#111315');
  s.lastChild.style.fill = 'var(--cut, #111315)'; // the cut matches whatever the mark sits on
  p('M50 24 L57.4 34.8 C52.4 34.2, 47.6 34.2, 42.6 34.8 Z', 'currentColor');
  p('M40.6 38.2 C46.8 37.2, 53.2 37.2, 59.4 38.2 L65 46.4 C55 44.6, 45 44.6, 35 46.4 Z', 'currentColor');
  p('M32.6 49.6 C44 47.6, 56 47.6, 67.4 49.6 L74.6 57.8 C58.4 54.6, 41.6 54.6, 25.4 57.8 Z', 'currentColor');
  return s;
};

// activity keeps the account open; the main process locks it after the chosen minutes
let lastPing = 0;
for (const ev of ['mousedown', 'keydown', 'wheel']) window.addEventListener(ev, () => { if (Date.now() - lastPing > 20_000) { lastPing = Date.now(); call('app.active').catch(() => {}); } }, { passive: true });
window.wallet.onLoginLink((code) => { if (state.open && document.querySelector('.shell')) { closeModal(); go('signin', { code }); } else { pendingLogin = code; toast('Open your account to sign in'); } });
window.wallet.onLocked((why) => { closeModal(); state.open = null; state.page = null; known = null; start(why === 'idle' ? 'Locked after a while without activity.' : why === 'sleep' || why === 'screen' ? 'Locked when the computer was locked.' : null); });
let progressFn = null;
window.wallet.onProgress((n) => progressFn?.(n));

// ── state ──
const state = { accounts: [], open: null, page: null, overview: null, status: null, chainId: null };

// ── modal ──
function openModal(node) { clear($modal).append(node); $modal.hidden = false; node.querySelector('input, button.pri')?.focus(); }
function closeModal() { clear($modal); $modal.hidden = true; $modal.classList.remove('palette-open'); }
$modal.addEventListener('mousedown', (e) => { if (e.target === $modal) { call('act.drop').catch(() => {}); closeModal(); } });
window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$modal.hidden) { call('act.drop').catch(() => {}); closeModal(); } });

// ══════════════ start: no account / locked ══════════════
async function start(msg = null) {
  const r = await call('accounts.list');
  state.accounts = r.accounts;
  if (r.open) { state.open = r.open; return shell(); }
  if (!state.accounts.length) return welcome();
  return unlockScreen(msg);
}

function frame(...kids) { clear($app).append(h('div', { class: 'center' }, h('div', { class: 'panel' }, ...kids))); }

function welcome() {
  frame(
    h('div', { class: 'hero-mark' }, MARK()),
    h('h1', { text: 'xchain Wallet' }),
    h('p', { text: 'Your keys stay on this computer, encrypted with your password. Every payment is signed here and checked against several nodes.' }),
    h('div', { class: 'choices' },
      h('button', { class: 'choice', onclick: () => createFlow() }, h('b', { text: 'Create a new account' }), h('span', { text: 'You will get 24 words. They are the only way back to your coins.' })),
      h('button', { class: 'choice', onclick: () => restoreFlow() }, h('b', { text: 'I already have an account' }), h('span', { text: 'Restore from 24 words, two backup parts or a key file.' })),
    ),
  );
}

function unlockScreen(msg) {
  const sel = h('select', { id: 'acc' }, state.accounts.map((a) => h('option', { value: a.address, text: `${a.name} · ${short(a.address)}` })));
  const pw = h('input', { type: 'password', id: 'pw', autocomplete: 'current-password' });
  const err = h('div', { class: 'err' });
  const btn = h('button', { class: 'btn pri', type: 'submit', text: 'Unlock' });
  const f = h('form', { onsubmit: async (e) => {
    e.preventDefault(); err.textContent = ''; busy(btn, true, 'Opening…');
    try { await call('accounts.unlock', { address: sel.value, password: pw.value }); pw.value = ''; state.open = sel.value; shell(); }
    catch (x) { err.textContent = x.message; busy(btn, false); pw.select(); }
  } },
  state.accounts.length > 1 ? h('label', {}, 'Account', sel) : h('div', {}, h('div', { class: 'k', text: 'Account' }), h('b', { text: state.accounts[0].name }), h('div', { class: 'addr note', text: state.accounts[0].address })),
  h('label', {}, 'Password', pw), err, h('div', { class: 'row' }, btn, h('span', { class: 'grow' }), h('button', { class: 'btn link', type: 'button', text: 'Add another account', onclick: () => welcomeAdd() })));
  if (state.accounts.length === 1) sel.value = state.accounts[0].address;
  frame(h('div', { class: 'hero-mark' }, MARK()), h('h1', { text: 'Unlock' }), msg ? h('p', { text: msg }) : null, f);
  pw.focus();
}
function welcomeAdd() {
  frame(h('h1', { text: 'Add an account' }),
    h('div', { class: 'choices' },
      h('button', { class: 'choice', onclick: () => createFlow() }, h('b', { text: 'Create a new account' }), h('span', { text: '24 new words' })),
      h('button', { class: 'choice', onclick: () => restoreFlow() }, h('b', { text: 'Restore an account' }), h('span', { text: 'Words, parts or key file' }))),
    h('button', { class: 'btn link', text: 'Back', onclick: () => start() }));
}

// ── create ──
async function createFlow() {
  let b;
  try { b = await call('accounts.begin'); } catch (e) { return toast(e.message); }
  const steps = (n) => h('div', { class: 'steps' }, [1, 2, 3].map((i) => h('i', { class: i <= n ? 'on' : '' })));
  const back = () => { call('accounts.cancel').catch(() => {}); start(); };
  // 1: the words
  const seen = h('input', { type: 'checkbox' });
  const next1 = h('button', { class: 'btn pri', text: 'Next', disabled: true, onclick: () => step2() });
  seen.addEventListener('change', () => { next1.disabled = !seen.checked; });
  frame(steps(1), h('h1', { text: 'Your 24 words' }),
    h('div', { class: 'warnbox', text: 'Write them on paper, in this order, and keep it somewhere safe. Anyone who has them owns your coins. Nobody can restore them for you: not the network, not us. Never type them into a website or send them to anyone.' }),
    h('div', { class: 'words sel' }, b.words.map((w) => h('div', { text: w }))),
    h('div', { class: 'note addr', text: `Address: ${b.address}` }),
    h('label', { class: 'chk' }, seen, h('span', { text: 'I have written down all 24 words.' })),
    h('div', { class: 'row' }, next1, h('span', { class: 'grow' }), h('button', { class: 'btn link', text: 'Cancel', onclick: back })));
  // 2: three words back
  function step2() {
    const ins = Object.fromEntries(b.asked.map((i) => [i, h('input', { autocomplete: 'off', spellcheck: 'false' })]));
    const err = h('div', { class: 'err' });
    const f = h('form', { onsubmit: (e) => { e.preventDefault(); step3(Object.fromEntries(Object.entries(ins).map(([i, el]) => [i, el.value]))); } },
      b.asked.map((i) => h('label', {}, `Word number ${i + 1}`, ins[i])), err,
      h('div', { class: 'row' }, h('button', { class: 'btn pri', type: 'submit', text: 'Check' }), h('span', { class: 'grow' }), h('button', { class: 'btn link', type: 'button', text: 'Show the words again', onclick: () => createFlowAgain() })));
    frame(steps(2), h('h1', { text: 'Check your copy' }), h('p', { text: 'Type these words from your paper copy.' }), f);
    ins[b.asked[0]].focus();
  }
  function createFlowAgain() { call('accounts.cancel').catch(() => {}); createFlow(); }
  // 3: name + password
  function step3(answers) {
    const name = h('input', { value: state.accounts.length ? `Account ${state.accounts.length + 1}` : 'Main', maxlength: 40 });
    const pw = h('input', { type: 'password', autocomplete: 'new-password' }), pw2 = h('input', { type: 'password', autocomplete: 'new-password' });
    const err = h('div', { class: 'err' });
    const btn = h('button', { class: 'btn pri', type: 'submit', text: 'Create account' });
    const f = h('form', { onsubmit: async (e) => {
      e.preventDefault(); err.textContent = '';
      if (pw.value !== pw2.value) { err.textContent = 'The two passwords are not the same'; return; }
      busy(btn, true, 'Encrypting…');
      try { await call('accounts.finish', { id: b.id, answers, password: pw.value, name: name.value }); state.open = b.address; b = null; shell(); }
      catch (x) { busy(btn, false); err.textContent = x.message; if (x.code === 'WRONG_WORDS') setTimeout(step2, 1200); }
    } }, h('label', {}, 'Name (only on this computer)', name), h('label', {}, 'Password for this computer (10+ characters)', pw), h('label', {}, 'Password again', pw2),
    h('p', { class: 'note', text: 'The password encrypts the key on this computer. It is not the 24 words and it cannot restore the account elsewhere.' }), err, h('div', { class: 'row' }, btn));
    frame(steps(3), h('h1', { text: 'Protect it on this computer' }), f);
    pw.focus();
  }
}

// ── restore ──
function restoreFlow(tab = 'words') {
  const name = h('input', { value: state.accounts.length ? `Account ${state.accounts.length + 1}` : 'Main', maxlength: 40 });
  const pw = h('input', { type: 'password', autocomplete: 'new-password' }), pw2 = h('input', { type: 'password', autocomplete: 'new-password' });
  const err = h('div', { class: 'err' });
  const btn = h('button', { class: 'btn pri', type: 'submit', text: 'Restore' });
  let src;
  const words = h('textarea', { spellcheck: 'false', autocomplete: 'off', placeholder: 'word1 word2 word3 …' });
  const pa = h('textarea', { spellcheck: 'false', placeholder: 'Part A: 24 words' }), pb = h('textarea', { spellcheck: 'false', placeholder: 'Part B: 24 words' });
  // the third part is asked for only if the first two can be read more than one way (rare, old parts)
  const pc = h('textarea', { spellcheck: 'false', placeholder: 'Part C: 24 words' }), pcBox = h('label', { hidden: true }, 'The third part', pc);
  const filePw = h('input', { type: 'password', autocomplete: 'off' });
  let fileText = null;
  const fileName = h('span', { class: 'note', text: 'No file chosen' });
  if (tab === 'words') src = h('label', {}, 'The 24 words, in order', words);
  else if (tab === 'parts') src = h('div', { class: 'form' }, h('label', {}, 'One part', pa), h('label', {}, 'Another part', pb), pcBox);
  else src = h('div', { class: 'form' }, h('div', { class: 'row' }, h('button', { class: 'btn', type: 'button', text: 'Choose key file…', onclick: async () => { const r = await call('accounts.openKeyFile'); if (r) { fileText = r.text; fileName.textContent = r.name; } } }), fileName), h('label', {}, 'Key file password', filePw));
  const f = h('form', { onsubmit: async (e) => {
    e.preventDefault(); err.textContent = '';
    if (pw.value !== pw2.value) { err.textContent = 'The two passwords are not the same'; return; }
    busy(btn, true, 'Restoring…');
    try {
      let r;
      if (tab === 'words') r = await call('accounts.fromWords', { words: words.value, password: pw.value, name: name.value });
      else if (tab === 'parts') r = await call('accounts.fromParts', { a: pa.value, b: pb.value, c: pcBox.hidden ? null : pc.value, password: pw.value, name: name.value });
      else { if (!fileText) throw new Error('Choose the key file first'); r = await call('accounts.fromKeyFile', { text: fileText, filePassword: filePw.value, password: pw.value, name: name.value }); }
      words.value = pa.value = pb.value = pc.value = ''; state.open = r.address;
      if (r.fixed?.length) toast(`One word was corrected: #${r.fixed[0].at} ${r.fixed[0].was} → ${r.fixed[0].now}`);
      shell();
    } catch (x) { busy(btn, false); err.textContent = x.message; if (x.code === 'AMBIGUOUS_PARTS') { pcBox.hidden = false; pc.focus(); } }
  } }, src, h('label', {}, 'Name (only on this computer)', name), h('label', {}, 'New password for this computer (10+ characters)', pw), h('label', {}, 'Password again', pw2), err,
  h('div', { class: 'row' }, btn, h('span', { class: 'grow' }), h('button', { class: 'btn link', type: 'button', text: 'Back', onclick: () => start() })));
  const tabs = h('div', { class: 'tabs' }, [['words', '24 words'], ['parts', 'Two parts'], ['file', 'Key file']].map(([k, l]) => h('button', { class: k === tab ? 'on' : '', type: 'button', text: l, onclick: () => restoreFlow(k) })));
  frame(h('h1', { text: 'Restore an account' }), h('p', { text: 'Type it here, in this app only. Nothing you type leaves this computer.' }), tabs, f);
}

// ══════════════ the wallet ══════════════
// A console-like frame: sidebar, a top bar with the path, the network and a command palette (Ctrl+K),
// and pages built from the same few parts (card, table, key/value list, badge, dialog, menu).

// ── small parts ──
const SVGNS = 'http://www.w3.org/2000/svg';
function svg(tag, attrs) { const e = document.createElementNS(SVGNS, tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v)); return e; }
function ic(name, cls = 'ico') {
  // icon shapes come from our own renderer/icons.js (Lucide), never from the network
  const s = svg('svg', { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', class: cls, 'aria-hidden': 'true' });
  s.innerHTML = window.ICONS[name] ?? '';
  return s;
}
const card = (title, icon, body, { right = null, foot = null, pad = true, cls = '' } = {}) => h('section', { class: `card ${cls}` },
  title ? h('div', { class: 'ch' }, icon ? ic(icon) : null, h('h2', { text: title }), h('span', { class: 'grow' }), right) : null,
  h('div', { class: pad ? 'cb' : 'scroll' }, body), foot ? h('div', { class: 'cf' }, foot) : null);
const kv = (rows) => h('div', { class: 'kv' }, rows.filter(Boolean).flatMap(([k, v, cls]) => [h('div', { class: 'kk', text: k }), h('div', { class: `vv ${cls ?? ''}` }, v)]));
const badge = (text, kind = '', icon = null) => h('span', { class: `badge ${kind}` }, icon ? ic(icon) : null, text);
const stateBadge = (s) => (s === 'final' ? badge('Final', 'ok', 'circle-check') : s === 'held' || s === 'pending' || s === 'waiting' ? badge(s === 'held' ? 'Held' : 'Pending', 'warn', 'clock') : badge(s ?? 'Unknown', s === 'rejected' || s === 'undone' ? 'bad' : ''));
const empty = (icon, text) => h('div', { class: 'empty' }, ic(icon), h('span', { text }));
const btn = (label, icon, onclick, cls = '') => h('button', { class: `btn ${cls}`, type: 'button', onclick }, icon ? ic(icon) : null, label);
const copyBtn = (text, what = 'Copied') => h('button', { class: 'btn icon ghost', type: 'button', title: 'Copy', 'aria-label': 'Copy', onclick: () => copy(text, what) }, ic('copy'));
function copy(text, what = 'Copied') { return call('app.copy', { text }).then(() => toast(what)); }
const shortId = (id) => (id ? `${id.slice(0, 8)}…${id.slice(-6)}` : '');
const pageHead = (title, sub, right = null) => h('div', { class: 'head' }, h('div', { class: 'grow' }, h('h1', { text: title }), sub ? h('p', { text: sub }) : null), right);
function skeleton(n = 3) { return h('div', { class: 'cb stack' }, Array.from({ length: n }, (_, i) => h('div', { class: 'skel', style: `width:${[70, 45, 60, 35][i % 4]}%` }))); }

// ── menus (account, network, right click) ──
function openMenu(x, y, items) {
  closeMenu();
  const m = h('div', { class: 'menu', id: 'menu', role: 'menu' }, items.filter(Boolean).map((it) => {
    if (it === '-') return h('hr');
    if (it.head) return h('div', { class: 'mh', text: it.head });
    return h('button', { class: it.danger ? 'danger' : '', role: 'menuitem', onclick: () => { closeMenu(); it.run(); } }, it.icon ? ic(it.icon) : null, it.label);
  }));
  document.body.append(m);
  const r = m.getBoundingClientRect();
  m.style.left = `${Math.min(x, innerWidth - r.width - 8)}px`;
  m.style.top = `${Math.min(y, innerHeight - r.height - 8)}px`;
  const bs = [...m.querySelectorAll('button')]; let at = -1;
  m.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); at = (at + (e.key === 'ArrowDown' ? 1 : -1) + bs.length) % bs.length; bs[at].focus(); }
    if (e.key === 'Escape') closeMenu();
  });
  bs[0]?.focus({ preventScroll: true });
  setTimeout(() => document.addEventListener('mousedown', function off(e) { if (!m.contains(e.target)) { closeMenu(); document.removeEventListener('mousedown', off); } }), 0);
}
function closeMenu() { document.getElementById('menu')?.remove(); }
const menuAt = (el, items) => { const r = el.getBoundingClientRect(); openMenu(r.left, r.bottom + 4, items); };
function txMenu(e, i) {
  e.preventDefault();
  const other = i.dir === 'in' ? i.from : i.to;
  openMenu(e.clientX, e.clientY, [
    { label: 'Check this payment', icon: 'shield-check', run: () => checkPayment(i) },
    { label: 'Copy id', icon: 'hash', run: () => copy(i.id, 'Id copied') },
    other && other !== state.open ? { label: 'Copy address', icon: 'copy', run: () => copy(other, 'Address copied') } : null,
    other && other !== state.open && i.kind !== 'reward' ? { label: 'Send to this address', icon: 'arrow-up-right', run: () => go('send', { to: i.dir === 'in' ? (i.fromNick ? '@' + i.fromNick : i.from) : (i.toNick ? '@' + i.toNick : i.to) }) } : null,
    other && other !== state.open && i.kind !== 'reward' ? { label: 'Save as contact', icon: 'user-plus', run: () => editContact(null, i.dir === 'in' ? (i.fromNick ? '@' + i.fromNick : i.from) : (i.toNick ? '@' + i.toNick : i.to)) } : null,
    i.dir === 'out' && (i.state === 'held' || i.state === 'pending') ? { label: 'Undo this payment', icon: 'undo-2', run: () => undoPayment(i) } : null,
    '-', { label: 'Open in Explorer', icon: 'box', run: () => go('explorer', { q: i.id }) },
  ]);
}
async function undoPayment(i) {
  const err = h('div', { class: 'err' }); const b = btn('Undo', 'undo-2', null, 'pri');
  openModal(dialog('Undo this payment?', [h('div', { class: 'note', text: 'Works only while the payment has an undo window and is not sealed yet.' }), facts([['Amount', xpc(i.amount)], ['Id', h('span', { class: 'mono', text: i.id })]]), err], [btn('Keep it', null, closeModal), b]));
  b.addEventListener('click', async () => {
    const p = await prepare('undo', { id: i.id }, b, err); if (!p) return;
    confirmDialog(p, [['Undo payment', h('span', { class: 'mono', text: shortId(p.target) })], ['Amount', xpc(i.amount), 'strong']], () => { toast('Undo sent'); if (state.page === 'transactions') go('transactions'); });
  });
}

// ── the frame ──
const NAV = [
  [null, [['overview', 'Overview', 'layout-dashboard'], ['wallet', 'Wallet', 'wallet'], ['transactions', 'Transactions', 'arrow-right-left']]],
  ['Payments', [['send', 'Send', 'arrow-up-right'], ['receive', 'Receive', 'arrow-down-left'], ['shared', 'Shared payments', 'users'], ['contacts', 'Contacts', 'book-user']]],
  ['Earn and trade', [['staking', 'Staking', 'layers'], ['trade', 'Trade', 'repeat'], ['swap', 'Cross-chain swaps', 'arrow-right-left']]],
  ['Chain', [['network', 'Network', 'activity'], ['explorer', 'Explorer', 'box'], ['signin', 'Sign in to a site', 'log-in']]],
];
const TITLES = { overview: 'Overview', wallet: 'Wallet', transactions: 'Transactions', send: 'Send', receive: 'Receive', staking: 'Staking', trade: 'Trade', swap: 'Cross-chain swaps', network: 'Network', explorer: 'Explorer', settings: 'Settings', nick: 'Nick', shared: 'Shared payments', contacts: 'Contacts', signin: 'Sign in to a site' };
const PARENT = { nick: 'wallet' };
let barTimer = null, lastHeight = 0, cache = { items: [], overview: null };

async function shell() {
  try { state.accounts = (await call('accounts.list')).accounts; } catch { /* keep the list we have */ }
  applyLook();
  const acc = curAcc();
  const nav = h('div', {}, NAV.map(([g, items]) => [g ? h('div', { class: 'group', text: g }) : null,
    h('nav', { class: 'nav' }, items.map(([k, l, i]) => h('button', { 'data-p': k, onclick: () => go(k) }, ic(i), l)))]));
  clear($app).append(h('div', { class: 'shell' },
    h('aside', { class: 'side' },
      h('div', { class: 'brand' }, MARK(), 'xchain', h('small', { text: 'wallet' })),
      nav,
      h('div', { class: 'foot' },
        h('nav', { class: 'nav' }, h('button', { 'data-p': 'settings', onclick: () => go('settings') }, ic('settings'), 'Settings')),
        h('button', { class: 'acct', id: 'acct', onclick: (e) => accountMenu(e.currentTarget) }, h('span', { class: 'av', text: (acc.name || '?').slice(0, 1).toUpperCase() }), h('div', {}, h('b', { text: acc.name }), h('span', { class: 'mono', text: short(acc.address) })), ic('chevron-down')))),
    h('div', { class: 'main' },
      h('header', { class: 'top' },
        h('div', { class: 'crumb', id: 'crumb' }),
        h('span', { class: 'grow' }),
        h('button', { class: 'kbtn', onclick: () => palette() }, ic('search'), h('span', { text: 'Search or jump to…' }), h('kbd', { text: 'Ctrl K' })),
        h('button', { class: 'pill', id: 'netpill', onclick: (e) => networkMenu(e.currentTarget) }, h('i', { class: 'dot' }), h('span', { text: 'Connecting…' }), ic('chevron-down')),
        h('button', { class: 'pill', title: 'Lock', 'aria-label': 'Lock', onclick: () => call('accounts.lock') }, ic('lock'))),
      h('main', { class: 'page', id: 'page' }))));
  lastHeight = 0;
  refreshBar();
  clearInterval(barTimer); barTimer = setInterval(refreshBar, 10_000);
  const link = pendingLogin ?? await call('login.pending').catch(() => null);
  pendingLogin = null;
  if (link) return go('signin', { code: link });
  go(state.page ?? (PAGES[getLook().startPage] ? getLook().startPage : 'overview'));
}
const curAcc = () => state.accounts.find((a) => a.address === state.open) ?? { name: 'Account', address: state.open };
function accountMenu(el) {
  const acc = curAcc();
  const r = el.getBoundingClientRect();
  openMenu(r.left, r.top - 8 - 36 * (7 + (state.accounts.length > 1 ? 1 : 0)), [
    { head: acc.address },
    { label: 'Copy address', icon: 'copy', run: () => copy(acc.address, 'Address copied') },
    { label: 'Account details', icon: 'wallet', run: () => go('wallet') },
    { label: 'Nick', icon: 'at-sign', run: () => go('nick') },
    { label: 'Backup and recovery', icon: 'key-round', run: () => go('settings', { tab: 'backup' }) },
    state.accounts.length > 1 ? { label: 'Switch account', icon: 'repeat', run: () => call('accounts.lock') } : null,
    '-', { label: 'Lock', icon: 'lock', danger: true, run: () => call('accounts.lock') },
  ]);
}
function networkMenu(el) {
  const s = state.status;
  menuAt(el, [
    { head: s ? `${netName(s)} · ${s.good} node${s.good === 1 ? '' : 's'} answering` : 'Not connected' },
    ...(s?.nodes ?? []).map((n) => ({ label: `${n.url.replace(/^https?:\/\//, '')}${n.local ? ' (own node)' : ''}`, icon: n.ok ? 'circle-check' : 'triangle-alert', run: () => go('network') })),
    '-', { label: 'Network status', icon: 'activity', run: () => go('network') }, { label: 'Manage nodes', icon: 'server', run: () => go('settings', { tab: 'nodes' }) },
  ]);
}
const netName = (s) => (s.network === 'mainnet' ? 'Mainnet' : s.network === 'custom' ? 'Custom network' : 'Unknown network');
async function refreshBar() {
  const bar = document.getElementById('netpill'); if (!bar) return;
  try {
    const s = await call('net.status'); state.status = s;
    const k = s.synced ? (s.good > 1 ? 'ok' : 'warn') : 'bad';
    bar.title = s.good > 1 ? `${s.synced} of ${s.good} nodes in step` : 'One node: add another in Settings to cross-check';
    clear(bar).append(h('i', { class: `dot ${k}` }), h('span', { text: netName(s) }), s.height ? h('span', { class: 'mono mut', text: `#${s.height.toLocaleString('en-US')}` }) : null, ic('chevron-down'));
    if (s.height && s.height !== lastHeight) { const first = !lastHeight; lastHeight = s.height; if (!first) onSeal(); }
  } catch (e) { clear(bar).append(h('i', { class: 'dot bad' }), h('span', { text: 'Offline' }), ic('chevron-down')); bar.title = e.message; }
}
function onSeal() { watch().catch(() => {}); if (!$modal.hidden || document.getElementById('menu')) return; if (state.page === 'overview') render('overview', true); }
// new incoming payments, own payments becoming final, shared payments waiting for you
let known = null, knownSplits = null, sealN = 0;
async function watch() {
  if (!state.open) return;
  const st = await call('settings.get');
  const items = await call('net.history', { limit: 30 });
  const prev = known; known = new Map(items.map((i) => [i.id, i.state]));
  if (prev) for (const i of items) {
    const who = i.dir === 'in' ? (i.fromNick ? '@' + i.fromNick : short(i.from)) : (i.toNick ? '@' + i.toNick : short(i.to));
    if (!prev.has(i.id) && i.dir === 'in' && i.kind !== 'reward' && st.notifyIncoming) { const m = `+${xpcNum(i.amount)} XPC from ${who}`; toast(`Received ${m}`); call('app.notify', { title: 'Payment received', body: m }); }
    if (prev.get(i.id) && prev.get(i.id) !== 'final' && i.state === 'final' && i.dir === 'out' && st.notifyFinal) call('app.notify', { title: 'Payment final', body: `${xpcNum(i.amount)} XPC to ${who}` });
  }
  if (st.notifyShared && sealN++ % 6 === 0) {
    const l = await call('net.splits').catch(() => null); if (!l) return;
    const prevS = knownSplits; knownSplits = new Map(l.map((x) => [x.id, x.status]));
    if (prevS) for (const x of l) {
      if (!prevS.has(x.id) && x.status === 'open' && x.parts?.some((p) => p.address === state.open && !p.paid)) call('app.notify', { title: 'Shared payment', body: `${nameOf(x.creator)} asks for your part: ${x.memo || 'shared payment'}` });
      else if (prevS.get(x.id) === 'open' && x.status !== 'open') call('app.notify', { title: 'Shared payment', body: `${x.memo || 'A shared payment'}: ${x.status === 'done' ? 'done, the money was paid out' : 'refunded'}` });
    }
  }
}

let pageArgs = {};
let pendingLogin = null; // a sign-in link that came while the wallet was locked
function go(p, args = {}) {
  closeMenu();
  state.page = p; pageArgs = args;
  const tab = PARENT[p] ?? p;
  for (const b of document.querySelectorAll('.nav button')) b.classList.toggle('on', b.dataset.p === tab);
  const crumb = document.getElementById('crumb');
  if (crumb) clear(crumb).append(...[h('span', { text: curAcc().name }), ic('chevron-right'), ...(PARENT[p] ? [h('span', { text: TITLES[PARENT[p]] }), ic('chevron-right')] : []), h('b', { text: TITLES[p] })]);
  render(p);
}
async function render(p, quiet = false) {
  const page = document.getElementById('page'); if (!page) return;
  const wrap = h('div', { class: 'wrap' });
  if (!quiet) { clear(page).append(wrap); page.scrollTop = 0; }
  try { await PAGES[p](wrap, pageArgs, quiet); } catch (e) { if (!quiet) wrap.append(card(null, null, h('div', { class: 'bad-t', text: e.message }))); return; }
  if (quiet && state.page === p) { const top = page.scrollTop; clear(page).append(wrap); page.scrollTop = top; }
}

// ── keyboard ──
window.addEventListener('keydown', (e) => {
  if (!document.querySelector('.shell')) return;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); palette(); return; }
  if (!$modal.hidden || /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName ?? '')) return;
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const keys = { g: null, s: 'send', r: 'receive', t: 'transactions', o: 'overview', n: 'network', e: 'explorer', ',': 'settings', p: 'shared', c: 'contacts' };
  if (e.key in keys && keys[e.key]) { e.preventDefault(); go(keys[e.key]); }
});

// ── command palette ──
function palette() {
  if ($modal.classList.contains('palette-open')) return;
  const input = h('input', { placeholder: 'Type a page, an action, a @nick, an address or a payment id', spellcheck: 'false', autocomplete: 'off', 'aria-label': 'Search' });
  const res = h('div', { class: 'res', role: 'listbox' });
  const box = h('div', { class: 'palette' }, h('div', { class: 'pin' }, ic('search'), input, h('kbd', { text: 'Esc' })), res,
    h('div', { class: 'pf' }, h('span', {}, h('kbd', { text: '↑' }), h('kbd', { text: '↓' }), 'move'), h('span', {}, h('kbd', { text: '↵' }), 'open'), h('span', {}, h('kbd', { text: 'Esc' }), 'close')));
  $modal.classList.add('palette-open');
  openModal(box);
  input.focus();
  let list = [], at = 0;
  const pages = Object.entries(TITLES).map(([k, l]) => ({ g: 'Go to', label: l, icon: { overview: 'layout-dashboard', wallet: 'wallet', transactions: 'arrow-right-left', send: 'arrow-up-right', receive: 'arrow-down-left', staking: 'layers', trade: 'repeat', swap: 'arrow-right-left', network: 'activity', explorer: 'box', settings: 'settings', nick: 'at-sign', shared: 'users', contacts: 'book-user' }[k], run: () => go(k), sub: { send: 'S', receive: 'R', transactions: 'T', overview: 'O', network: 'N', explorer: 'E', settings: ',', shared: 'P', contacts: 'C' }[k] }));
  const actions = [
    { g: 'Actions', label: 'Copy my address', icon: 'copy', run: () => copy(state.open, 'Address copied') },
    { g: 'Actions', label: 'Delegate XPC', icon: 'layers', run: () => go('staking') },
    { g: 'Actions', label: 'New shared payment', icon: 'users', run: () => newSplit() },
    { g: 'Actions', label: 'Request a payment', icon: 'link', run: () => go('receive') },
    { g: 'Actions', label: 'Pay a payment request', icon: 'clipboard-paste', run: () => go('send', { paste: true }) },
    { g: 'Actions', label: 'Add a contact', icon: 'user-plus', run: () => editContact() },
    { g: 'Actions', label: 'Export history', icon: 'file-down', run: () => exportCsv() },
    { g: 'Actions', label: 'Change password', icon: 'lock', run: () => go('settings', { tab: 'password' }) },
    { g: 'Actions', label: 'Hide balances', icon: 'eye-off', run: () => { setLook({ hideBal: !getLook().hideBal }); } },
    { g: 'Actions', label: 'Make a trade offer', icon: 'repeat', run: () => go('trade') },
    { g: 'Actions', label: 'Swap XPC for BTC or ETH', icon: 'arrow-right-left', run: () => go('swap') },
    { g: 'Actions', label: 'Back up the 24 words', icon: 'key-round', run: () => go('settings', { tab: 'backup' }) },
    { g: 'Actions', label: 'Manage nodes', icon: 'server', run: () => go('settings', { tab: 'nodes' }) },
    { g: 'Actions', label: 'Lock now', icon: 'lock', run: () => call('accounts.lock') },
  ];
  function build() {
    const q = input.value.trim(), ql = q.toLowerCase();
    const match = (s) => !ql || s.toLowerCase().includes(ql) || tr(s).toLowerCase().includes(ql);
    list = [...pages.filter((x) => match(x.label)), ...actions.filter((x) => match(x.label))];
    if (q) {
      const tx = cache.items.filter((i) => [i.id, i.from, i.to, i.fromNick && '@' + i.fromNick, i.toNick && '@' + i.toNick, i.memo].some((v) => v && String(v).toLowerCase().includes(ql))).slice(0, 6);
      list.push(...tx.map((i) => ({ g: 'Transactions', label: `${kindLabel(i)} ${i.dir === 'out' ? '−' : '+'}${xpcNum(i.amount)} XPC`, icon: kindIcon(i), sub: `${shortId(i.id)} · ${ago(i.time)}`, run: () => checkPayment(i) })));
      if (/^@[a-z0-9_]{1,32}$/i.test(q) || /^x[0-9a-f]{48}$/i.test(q)) {
        list.push({ g: 'Address', label: `Send to ${q.length > 20 ? short(q) : q}`, icon: 'arrow-up-right', run: () => go('send', { to: q }) });
        list.push({ g: 'Address', label: `Look up ${q.length > 20 ? short(q) : q}`, icon: 'search', run: () => go('explorer', { q }) });
      }
      if (/^[0-9a-f]{96}$/i.test(q) || /^\d{1,9}$/.test(q)) list.push({ g: 'Explorer', label: /^\d+$/.test(q) ? `Seal #${q}` : `Payment ${shortId(q)}`, icon: 'box', run: () => go('explorer', { q }) });
    }
    at = Math.min(at, Math.max(0, list.length - 1));
    clear(res);
    if (!list.length) { res.append(h('div', { class: 'empty', text: 'Nothing matches. Try a page name, @nick or payment id.' })); return; }
    let g = null;
    list.forEach((x, n) => {
      if (x.g !== g) { g = x.g; res.append(h('div', { class: 'gh', text: g })); }
      res.append(h('div', { class: `it ${n === at ? 'on' : ''}`, role: 'option', onmousemove: () => { if (at !== n) { at = n; mark(); } }, onclick: () => pick(n) }, ic(x.icon), h('span', { text: x.label }), x.sub ? h('span', { class: 'sub', text: x.sub }) : null));
    });
  }
  function mark() { [...res.querySelectorAll('.it')].forEach((el, n) => el.classList.toggle('on', n === at)); res.querySelectorAll('.it')[at]?.scrollIntoView({ block: 'nearest' }); }
  function pick(n) { const x = list[n]; if (!x) return; closePalette(); x.run(); }
  input.addEventListener('input', () => { at = 0; build(); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); at = Math.min(list.length - 1, at + 1); mark(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); at = Math.max(0, at - 1); mark(); }
    else if (e.key === 'Enter') { e.preventDefault(); pick(at); }
  });
  build();
}
function closePalette() { $modal.classList.remove('palette-open'); closeModal(); }

// ── dialogs ──
function dialog(title, body, foot, { wide = false } = {}) {
  return h('div', { class: `dlg ${wide ? 'wide' : ''}`, role: 'dialog', 'aria-label': title },
    h('div', { class: 'dh' }, h('h2', { text: title }), h('button', { class: 'btn icon ghost', 'aria-label': 'Close', onclick: () => { call('act.drop').catch(() => {}); closeModal(); } }, ic('x'))),
    h('div', { class: 'db' }, body), foot ? h('div', { class: 'df' }, foot) : null);
}
const facts = (rows) => h('dl', { class: 'facts' }, rows.flatMap(([k, v, cls]) => (v == null || v === '' ? [] : [h('dt', { text: k }), h('dd', { class: cls ?? '' }, v instanceof Node ? v : String(v))])));

// ── transactions: names and icons ──
function kindLabel(i) { return { reward: 'Reward', stake: 'Delegated', unstake: 'Undelegate', 'nick-claim': 'Nick', 'nick-buy': 'Nick bought', 'nick-sale': 'Nick sold' }[i.kind] ?? (i.dir === 'self' ? 'Delegation returned' : i.dir === 'in' ? 'Received' : 'Sent'); }
function kindIcon(i) { return i.kind === 'reward' ? 'coins' : i.kind === 'stake' || i.dir === 'self' ? 'layers' : String(i.kind).startsWith('nick') ? 'at-sign' : i.dir === 'in' ? 'arrow-down-left' : 'arrow-up-right'; }
function otherSide(i) {
  if (i.dir === 'self') return null;
  if (i.dir === 'in') return i.fromNick ? '@' + i.fromNick : i.from ? short(i.from) : i.kind === 'reward' ? 'network' : null;
  return i.toNick ? '@' + i.toNick : i.to ? short(i.to) : null;
}
function txTable(items, { compact = false } = {}) {
  if (!items.length) return empty('arrow-right-left', 'No transactions yet. Payments you send and receive show up here.');
  return h('table', {},
    h('thead', {}, h('tr', {}, h('th', { text: 'Type' }), h('th', { class: 'r', text: 'Amount' }), h('th', { text: 'Address' }), compact ? null : h('th', { text: 'Id' }), h('th', { text: 'Date' }), h('th', { text: 'Status' }))),
    h('tbody', {}, items.map((i) => {
      const sign = i.dir === 'self' ? '' : i.dir === 'out' ? '−' : '+';
      return h('tr', { class: 'click', onclick: () => checkPayment(i), oncontextmenu: (e) => txMenu(e, i) },
        h('td', {}, ic(kindIcon(i)), kindLabel(i), i.memo ? h('span', { class: 'mut', text: `  ${i.memo.length > 28 ? i.memo.slice(0, 28) + '…' : i.memo}` }) : null),
        h('td', { class: `r money ${sign === '+' ? 'ok-t' : ''}`, text: `${sign}${xpcNum(i.amount)} XPC` }),
        h('td', { class: 'mono dim', text: otherSide(i) ?? '—' }),
        compact ? null : h('td', { class: 'mono mut', text: shortId(i.id) }),
        h('td', { class: 'dim', text: ago(i.time), title: when(i.time) }),
        h('td', {}, stateBadge(i.state)));
    })));
}
async function checkPayment(i) {
  const res = h('div', { class: 'note' }, h('span', { class: 'spin' }), 'Asking every node and checking the seal…');
  openModal(dialog(kindLabel(i), [
    h('div', { class: 'row' }, h('div', { style: 'font-size:22px;font-weight:500', class: 'num', text: `${i.dir === 'out' ? '−' : i.dir === 'self' ? '' : '+'}${xpcNum(i.amount)} XPC` }), h('span', { class: 'grow' }), stateBadge(i.state)),
    facts([['From', i.from ? h('span', { class: 'mono', text: i.from }) : 'network (reward)'], ['To', i.to ? h('span', { class: 'mono', text: i.to }) : null], ['Time', when(i.time)], ['Memo', i.memo], ['Id', h('span', { class: 'mono', text: i.id })]]),
    res],
  [btn('Copy id', 'hash', () => copy(i.id, 'Id copied'), 'ghost'), h('span', { class: 'grow' }), i.dir === 'out' && i.state === 'held' ? btn('Undo', 'undo-2', () => undoPayment(i), 'ghost') : null, btn('Close', null, closeModal)]));
  try {
    const v = await call('net.verify', { id: i.id, kind: i.kind });
    clear(res).append(h('div', { class: 'stack', style: 'gap:6px' },
      h('div', { class: v.final ? 'ok-t' : 'warn-t' }, v.final ? 'Final' : 'Not final yet', h('span', { class: 'dim', text: ` · ${v.nodes}` })),
      v.seal ? h('div', { class: v.seal.checked ? 'ok-t' : 'dim', text: v.seal.checked ? `Seal #${Number(v.seal.h).toLocaleString('en-US')} signed by ${v.seal.signers} of ${v.seal.of} validators (${v.seal.pct}% of stake), signatures checked on this computer` : (v.seal.note || v.seal.error || 'Seal signatures not checked') })
        : h('div', { class: 'dim', text: v.final ? 'Seal signatures not checked here: there is no pinned starting point for this network.' : 'Not in a seal yet. Open it again in a few seconds.' })));
  } catch (e) { clear(res).append(h('div', { class: 'bad-t', text: e.message })); }
}

// ── signing: always shown before the main process signs ──
function confirmDialog(p, rows, done) {
  const pw = p.password ? h('input', { type: 'password', autocomplete: 'current-password', placeholder: 'Password' }) : null;
  const err = h('div', { class: 'err' });
  const ok = h('button', { class: 'btn pri', type: 'button' }, ic('shield-check'), 'Confirm and sign');
  const cancel = btn('Cancel', null, () => { call('act.drop').catch(() => {}); closeModal(); });
  ok.addEventListener('click', async () => {
    err.textContent = ''; busy(ok, true, 'Signing…'); cancel.disabled = true;
    progressFn = (n) => { ok.lastChild.textContent = n > 0 ? `Working… ${n.toLocaleString('en-US')}` : 'Signing…'; };
    try { const r = await call('act.confirm', { id: p.id, password: pw?.value ?? null }); closeModal(); done?.(r); }
    catch (x) { busy(ok, false); clear(ok).append(ic('shield-check'), 'Confirm and sign'); cancel.disabled = false; err.textContent = x.message; if (x.code === 'EXPIRED' || x.code === 'CHANGED') ok.disabled = true; }
    finally { progressFn = null; }
  });
  openModal(dialog(p.title, [
    h('div', { class: 'note', text: p.kind === 'login' ? 'Sign in only if you opened this site yourself just now. The site learns your address; nothing is sent and nothing is spent.' : 'Check every line. Once signed and final, it cannot be reversed.' }),
    facts(rows), pw ? h('label', {}, 'Password', pw) : null, err],
  [h('span', { class: 'note grow' }, ic('lock'), ' Signed on this computer'), cancel, ok]));
  (pw ?? ok).focus();
  pw?.addEventListener('keydown', (e) => { if (e.key === 'Enter') ok.click(); });
}
async function prepare(kind, args, b, err) {
  err.textContent = ''; const label = b.textContent; busy(b, true, 'Checking…');
  try { return await call('act.prepare', { kind, args }); } catch (x) { err.textContent = x.message; return null; } finally { busy(b, false); b.textContent = label; }
}

// ── data ──
async function loadMine(limit = 200) {
  const [o, items] = await Promise.all([call('net.overview'), call('net.history', { limit })]);
  cache = { overview: o, items }; state.overview = o;
  return { o, items };
}
// delegated XPC is also held under a lock on the chain: count it once, as delegated
const lockedOther = (o) => Math.max(0, o.locked - o.stakedTotal);
const totalOf = (o) => o.free + o.stakedTotal + o.maturing + o.pending + lockedOther(o);
const XPC_GLYPH = () => h('span', { class: 'glyph' }, MARK());
function assetsTable(o, { actions = true } = {}) {
  const rows = [
    { glyph: XPC_GLYPH(), name: 'xchain', sym: 'XPC', net: netLabel(), avail: xpc(o.free), other: o.stakedTotal ? `${xpcNum(o.stakedTotal)} delegated` : '—', xpc: true },
    ...o.tokens.map((t) => ({ glyph: h('span', { class: 'glyph', text: String(t.symbol).slice(0, 3) }), name: t.name, sym: t.symbol, net: netLabel(), avail: String(t.amount), other: '—' })),
  ];
  return h('table', {},
    h('thead', {}, h('tr', {}, h('th', { text: 'Asset' }), h('th', { text: 'Network' }), h('th', { class: 'r', text: 'Available' }), h('th', { class: 'r', text: 'Other' }), actions ? h('th', {}) : null)),
    h('tbody', {}, rows.map((r) => h('tr', {},
      h('td', {}, h('div', { class: 'asset' }, r.glyph, h('div', {}, h('b', { text: r.name }), h('small', { class: 'mono', text: r.sym })))),
      h('td', { class: 'dim', text: r.net }), h('td', { class: 'r money', text: r.avail }), h('td', { class: 'r dim money', text: r.other }),
      actions ? h('td', { class: 'r' }, r.xpc ? [btn('Send', 'arrow-up-right', () => go('send'), 'sm ghost'), btn('Receive', 'arrow-down-left', () => go('receive'), 'sm ghost')] : btn('Trade', 'repeat', () => go('trade'), 'sm ghost')) : null))));
}
const netLabel = () => (state.status ? (state.status.network === 'mainnet' ? 'xchain mainnet' : state.status.network === 'custom' ? 'xchain (custom)' : 'xchain') : 'xchain');

async function networkPanel() {
  const [s, st, vals, id] = await Promise.all([call('net.status'), call('net.stats').catch(() => null), call('net.validators').catch(() => null), call('net.chainId').catch(() => null)]);
  state.status = s; state.chainId = id;
  const k = s.synced ? (s.good > 1 ? 'ok' : 'warn') : 'bad';
  return kv([
    ['Connection', h('span', { class: 'row', style: 'justify-content:flex-end' }, h('i', { class: `dot ${k}` }), `${s.good} node${s.good === 1 ? '' : 's'}`)],
    ['Seal height', s.height ? `#${s.height.toLocaleString('en-US')}` : '—', 'mono'],
    ['Validators', vals?.set ? String(vals.set.length) : st?.validators != null ? String(st.validators) : '—'],
    ['Sync', s.good > 1 ? `${s.synced} of ${s.good} in step` : s.synced ? 'In step (one node)' : 'Not in step'],
    ['Epoch', st?.epoch != null ? String(st.epoch) : '—'],
    ['Chain id', id ? h('span', { class: 'mono', title: id, text: shortId(id) }) : '—'],
  ]);
}

// ══════════════ pages ══════════════
const PAGES = {};

PAGES.overview = async (w) => {
  w.append(pageHead('Overview', null, h('div', { class: 'row' }, btn('Receive', 'arrow-down-left', () => go('receive')), btn('Send', 'arrow-up-right', () => go('send'), 'pri'))));
  const top = h('div', { class: 'grid g2' }, card(null, null, skeleton(3), { pad: false }), card('Network', 'activity', skeleton(4)));
  w.append(top);
  const [{ o, items }, net] = await Promise.all([loadMine(), networkPanel().catch((e) => h('div', { class: 'bad-t', text: e.message }))]);
  const total = totalOf(o) || 1;
  const parts = [['Available', o.free, 'var(--acc)'], ['Delegated', o.stakedTotal, 'var(--ok)'], ['Returning', o.maturing, 'var(--warn)'], ['Not final', o.pending, 'var(--mut)'], ['Locked', lockedOther(o), '#58606a']].filter((x) => x[1] > 0);
  const bal = h('section', { class: 'card balcard' }, h('div', { class: 'bal' },
    h('div', {}, h('div', { class: 'k', text: 'Total balance' }), h('div', { class: 'big money' }, xpcNum(totalOf(o)), h('small', { text: 'XPC' }))),
    h('div', { class: 'split' }, parts.map(([, v, c]) => h('i', { style: `flex:${v};background:${c}` }))),
    h('div', { class: 'legend' }, (parts.length ? parts : [['Available', 0, 'var(--acc)']]).map(([l, v, c]) => h('span', {}, h('i', { style: `background:${c}` }), l, h('b', { class: 'money', text: xpcNum(v) })))),
    o.agree.split ? h('div', { class: 'bad-t note', text: `Nodes disagree about this balance: ${o.agree.note}` }) : h('div', { class: 'note' }, ic('shield-check', 'ico'), ` ${o.agree.note}`)),
    h('div', { class: 'grid g4 minis' }, [
      ['Rewards, 24 h', `+${xpcNum(items.filter((i) => i.kind === 'reward' && i.time > Date.now() - 86_400_000).reduce((a, i) => a + i.amount, 0))}`, 'ok-t'],
      ['Sent, 24 h', xpcNum(items.filter((i) => i.dir === 'out' && i.time > Date.now() - 86_400_000).reduce((a, i) => a + i.amount, 0))],
      ['Transactions', String(items.filter((i) => i.kind !== 'reward').length)],
      ['Nick', o.nick ? '@' + o.nick : '—']].map(([k, v, c]) => h('div', {}, h('div', { class: 'k', text: k }), h('div', { class: `num ${k === 'Nick' || k === 'Transactions' ? '' : 'money'} ${c ?? ''}`, style: 'font-weight:500', text: v })))));
  clear(top).append(bal, card('Network', 'activity', net, { right: btn('Details', null, () => go('network'), 'sm ghost') }));
  w.append(h('div', { class: 'quick' }, [
    ['Send', 'arrow-up-right', 'To a @nick or address', () => go('send')],
    ['Receive', 'arrow-down-left', 'Address and QR code', () => go('receive')],
    ['Request', 'link', 'A signed payment link', () => go('receive', { request: true })],
    ['Split a bill', 'users', 'Collect from several people', () => newSplit()],
    ['Delegate', 'layers', 'Earn with a validator', () => go('staking')],
    ['Contacts', 'book-user', 'People you pay often', () => go('contacts')],
  ].map(([t, i, d, f]) => h('button', { type: 'button', onclick: f }, ic(i), h('div', {}, h('b', { text: t }), h('br'), h('span', { text: d }))))));
  w.append(h('div', { class: 'grid g2' }, card('Last 14 days', 'activity', flowChart(items), { right: h('div', { class: 'legend' }, h('span', {}, h('i', { style: 'background:var(--ok)' }), 'In'), h('span', {}, h('i', { style: 'background:var(--acc)' }), 'Out')) }),
    card('Assets', 'coins', assetsMini(o), { right: btn('Wallet', 'chevron-right', () => go('wallet'), 'sm ghost') })));
  w.append(card('Recent transactions', 'arrow-right-left', txTable(items.slice(0, 8)), { pad: false, right: btn('View all', 'chevron-right', () => go('transactions'), 'sm ghost') }));
};

function assetsMini(o) {
  const rows = [[XPC_GLYPH(), 'xchain', 'XPC', xpcNum(o.free), o.stakedTotal ? `+${xpcNum(o.stakedTotal)} delegated` : null], ...o.tokens.map((t) => [h('span', { class: 'glyph', text: String(t.symbol).slice(0, 3) }), t.name, t.symbol, String(t.amount), null])];
  return h('div', { class: 'stack', style: 'gap:14px' }, rows.map(([g, n, sym, amt, sub]) => h('div', { class: 'row', style: 'flex-wrap:nowrap' },
    h('div', { class: 'asset grow' }, g, h('div', {}, h('b', { text: n }), h('small', { class: 'mono', text: sym }))),
    h('div', { style: 'text-align:right' }, h('div', { class: 'num money', style: 'font-weight:500', text: `${amt} ${sym}` }), sub ? h('div', { class: 'note money', text: sub }) : null))),
    h('div', { class: 'row', style: 'margin-top:4px' }, btn('Send', 'arrow-up-right', () => go('send'), 'sm'), btn('Receive', 'arrow-down-left', () => go('receive'), 'sm ghost'), btn('Trade', 'repeat', () => go('trade'), 'sm ghost')));
}
function flowChart(items) {
  const day = 86_400_000, now = new Date(); now.setHours(0, 0, 0, 0);
  const days = Array.from({ length: 14 }, (_, n) => ({ t: now.getTime() - (13 - n) * day, inn: 0, out: 0 }));
  for (const i of items) {
    const d = days.find((x) => i.time >= x.t && i.time < x.t + day); if (!d) continue;
    if (i.dir === 'in') d.inn += i.amount; else if (i.dir === 'out') d.out += i.amount;
  }
  const max = Math.max(1, ...days.map((d) => d.inn + d.out));
  if (!days.some((d) => d.inn || d.out)) return empty('activity', 'No money moved in the last 14 days.');
  return h('div', {},
    h('div', { class: 'bars' }, days.map((d) => h('div', { class: 'd', title: `${when(d.t).split(',')[0]}\n+${xpcNum(d.inn)} / −${xpcNum(d.out)} XPC` },
      h('i', { class: 'out', style: `height:${(d.out / max) * 100}%` }), h('i', { class: 'in', style: `height:${(d.inn / max) * 100}%` })))),
    h('div', { class: 'axis' }, days.map((d, n) => h('span', { text: n % 2 ? '' : String(new Date(d.t).getDate()) }))));
}

PAGES.wallet = async (w) => {
  const acc = curAcc();
  w.append(pageHead('Wallet', 'This account, its balance and what you can do with it.'));
  const { o } = await loadMine(20);
  const name = h('input', { value: acc.name, maxlength: 40, 'aria-label': 'Account name' });
  w.append(h('div', { class: 'grid g2' },
    card('Account', 'wallet', h('div', { class: 'stack' },
      h('div', { class: 'row' }, h('span', { class: 'av', style: 'width:40px;height:40px;font-size:16px', text: acc.name.slice(0, 1).toUpperCase() }), h('div', { class: 'grow' }, h('div', { style: 'font-size:15px;font-weight:500', text: acc.name }), h('div', { class: 'dim', text: o.nick ? '@' + o.nick : 'No nick yet' })), o.nick ? null : btn('Claim a nick', 'at-sign', () => go('nick'), 'sm')),
      h('div', { class: 'copyline' }, h('span', { class: 'addr sel', text: acc.address }), copyBtn(acc.address, 'Address copied')),
      h('div', { class: 'row' }, h('div', { class: 'grow' }, name), btn('Rename', 'check', async () => { try { await call('accounts.rename', { address: acc.address, name: name.value }); toast('Renamed'); shell(); } catch (e) { toast(e.message); } }, 'sm')))),
    card('Balance', 'coins', kv([['Available', xpc(o.free)], ['Delegated', xpc(o.stakedTotal)], ['Returning from delegation', xpc(o.maturing)], ['Not final yet', xpc(o.pending)], ['Locked in offers', xpc(lockedOther(o))], ['Total', h('b', { text: xpc(totalOf(o)) })]]))));
  w.append(card('Assets', 'coins', assetsTable(o), { pad: false }));
  w.append(card('Manage', 'settings', h('div', { class: 'row' },
    btn('Backup and recovery', 'key-round', () => go('settings', { tab: 'backup' })), btn('Change password', 'lock', () => go('settings', { tab: 'password' })),
    btn('Auto-lock', 'timer', () => go('settings', { tab: 'lock' })), btn('Export history', 'file-down', () => exportCsv()), h('span', { class: 'grow' }), btn('Lock', 'lock', () => call('accounts.lock'), 'ghost'))));
};

PAGES.transactions = async (w) => {
  w.append(pageHead('Transactions', 'Click a row to check it against every node and the seal. Right-click for more.', btn('Export CSV', 'file-down', () => exportCsv(), 'ghost')));
  const q = h('input', { placeholder: 'Search id, address, @nick, memo', spellcheck: 'false', 'aria-label': 'Search transactions' });
  let filter = 'all';
  const seg = h('div', { class: 'seg' }, [['all', 'All'], ['in', 'Received'], ['out', 'Sent'], ['reward', 'Rewards'], ['stake', 'Staking']].map(([k, l]) => h('button', { class: k === filter ? 'on' : '', type: 'button', text: l, onclick: (e) => { filter = k; for (const b of seg.children) b.classList.toggle('on', b === e.target); draw(); } })));
  const body = h('div', {}, skeleton(5));
  const count = h('span', { class: 'note' });
  w.append(h('div', { class: 'row' }, h('div', { class: 'grow', style: 'max-width:420px' }, q), seg, h('span', { class: 'grow' }), count));
  w.append(card(null, null, body, { pad: false }));
  const { items } = await loadMine(200);
  function draw() {
    const ql = q.value.trim().toLowerCase();
    const list = items.filter((i) => (filter === 'all' || (filter === 'reward' ? i.kind === 'reward' : filter === 'stake' ? (i.kind === 'stake' || i.dir === 'self') : i.dir === filter && i.kind !== 'reward'))
      && (!ql || [i.id, i.from, i.to, i.fromNick && '@' + i.fromNick, i.toNick && '@' + i.toNick, i.memo].some((v) => v && String(v).toLowerCase().includes(ql))));
    count.textContent = `${list.length} of ${items.length}`;
    clear(body).append(txTable(list));
  }
  q.addEventListener('input', draw);
  draw();
};

PAGES.send = async (w, args) => {
  w.append(pageHead('Send', 'To a @nick or an x… address. The address behind a nick is asked from every node; sending stops if they disagree.'));
  const o = cache.overview ?? (await loadMine(20)).o;
  const book = await call('contacts.list').catch(() => []);
  const to = h('input', { placeholder: '@nick, x… address or contact', spellcheck: 'false', autocomplete: 'off', value: args.to ?? '', list: 'send-contacts' });
  const who = h('div', { class: 'note' });
  const showWho = () => { const v = to.value.trim(); const c = book.find((x) => x.who === v || x.name.toLowerCase() === v.toLowerCase()); if (c && c.name.toLowerCase() === v.toLowerCase()) to.value = c.who; who.textContent = c ? `${tr('Contact')}: ${c.name}` : ''; };
  to.addEventListener('change', showWho);
  let invoice = null;
  const reqBox = h('div');
  async function useRequest(text) {
    try {
      const inv = await call('invoice.parse', { uri: text.trim() });
      invoice = inv; to.value = inv.to; amount.value = String(inv.units / UNIT); memo.value = inv.memo ?? ''; to.readOnly = amount.readOnly = memo.readOnly = true; summary();
      clear(reqBox).append(h('div', { class: inv.expired ? 'warnbox' : 'note' }, inv.signed ? badge('Signed request', 'ok', 'shield-check') : badge('Not signed', 'warn', 'triangle-alert'), ' ', inv.label ? `${inv.label} · ` : '', inv.expired ? tr('This request has expired.') : inv.expires ? `${tr('Valid until')} ${when(inv.expires)}` : '', ' ', btn('Clear', 'x', () => { invoice = null; to.readOnly = amount.readOnly = memo.readOnly = false; to.value = amount.value = memo.value = ''; clear(reqBox); summary(); }, 'sm ghost')));
    } catch (e) { toast(e.message); }
  }
  const asset = h('select', {}, h('option', { value: 'XPC', text: 'XPC · xchain' }));
  const amount = h('input', { inputmode: 'decimal', placeholder: '0.000', autocomplete: 'off', class: 'num' });
  const memo = h('input', { maxlength: 120, placeholder: 'Optional. Everyone can read it.' });
  const hold = h('select', {}, [['0', 'None'], ['30', '30 seconds'], ['300', '5 minutes'], ['3600', '1 hour']].map(([v, l]) => h('option', { value: v, text: l, selected: Number(v) === Number(getLook().defaultHold) })));
  const st = await call('settings.get').catch(() => ({ bigPayment: 0 }));
  const err = h('div', { class: 'err' });
  const review = h('button', { class: 'btn pri', type: 'submit' }, 'Review');
  const sum = h('div');
  function summary() {
    const n = Math.round(Number(amount.value || 0) * UNIT);
    clear(sum).append(kv([['Recipient', to.value.trim() || '—', 'mono'], ['Amount', n ? xpc(n) : '—'], ['Network fee', 'None'], ['Undo window', hold.value === '0' ? 'None' : hold.selectedOptions[0].text], ['Available after', n ? xpc(Math.max(0, o.free - n)) : xpc(o.free), n > o.free ? 'bad-t' : '']]));
  }
  for (const el of [to, amount, hold]) el.addEventListener('input', summary);
  const form = h('form', { onsubmit: async (e) => {
    e.preventDefault();
    const p = await prepare('send', { to: to.value, amount: amount.value, memo: memo.value || null, hold: Number(hold.value) }, review, err);
    if (!p) return;
    const contact = book.find((x) => x.who === p.to || (p.toNick && x.who === p.toNick));
    const big = st.bigPayment && p.amount >= st.bigPayment;
    confirmDialog(p, [big ? ['Warning', h('span', { class: 'warn-t', text: tr('This is a large payment. Check the address character by character.') })] : null, invoice ? ['Payment request', invoice.signed ? tr('Signed by the receiver') : tr('Not signed')] : null, contact ? ['Contact', contact.name, 'strong'] : null, ['To', p.toNick, 'strong'], ['Address', h('span', { class: 'mono', text: p.to })], ['Checked by', p.check], ['Amount', p.amountText, 'strong'], ['Network fee', p.fee ? xpc(p.fee) : 'None'], ['Memo', p.memo], ['Undo window', p.hold ? `${p.hold} s` : null]],
      (r) => { toast('Sent. Waiting for the next seal.'); const sent = to.value.trim(); if (!contact && !invoice) setTimeout(() => toast('Tip: save this address in Contacts from the transaction menu'), 2800); invoice = null; to.readOnly = amount.readOnly = memo.readOnly = false; clear(reqBox); to.value = amount.value = memo.value = ''; void sent; summary(); cache.overview = null; if (r.id) checkPayment({ id: r.id, amount: p.amount, from: state.open, to: p.to, time: Date.now(), memo: p.memo, kind: 'transfer', dir: 'out', state: 'pending' }); });
  } },
  h('datalist', { id: 'send-contacts' }, book.map((c) => h('option', { value: c.who, label: c.name }))),
  reqBox,
  h('label', {}, h('span', { class: 'row' }, tr('Recipient'), h('span', { class: 'grow' }), btn('Paste a payment request', 'clipboard-paste', () => {
    const t = h('textarea', { rows: 3, placeholder: 'xchain:pay?to=…', spellcheck: 'false', class: 'mono' });
    openModal(dialog('Pay a payment request', [h('div', { class: 'note', text: 'Paste the link a shop or a person sent you. The amount, address and memo come from it, and the signature is checked.' }), t], [btn('Cancel', null, closeModal), btn('Use it', 'check', () => { closeModal(); useRequest(t.value); }, 'pri')]));
    t.focus();
  }, 'sm ghost link')), to, who),
  h('div', { class: 'grid g2e' }, h('label', {}, 'Asset', asset), h('label', {}, 'Amount', h('div', { class: 'field' }, amount, h('span', { class: 'suffix' }, btn('Max', null, () => { amount.value = String(o.free / UNIT); summary(); }, 'sm ghost'))))),
  h('div', { class: 'grid g2e' }, h('label', {}, 'Memo', memo), h('label', {}, 'Undo window', hold)),
  err, h('div', { class: 'row' }, review, h('span', { class: 'note', text: 'You will see everything once more before signing.' })));
  summary();
  if (args.paste) setTimeout(() => form.querySelector('.link')?.click(), 50);
  w.append(h('div', { class: 'grid g2' }, card('Payment', 'arrow-up-right', form), card('Summary', 'circle-dashed', sum, { foot: h('div', { class: 'note', text: `Available now: ${xpc(o.free)}` }) })));
  (args.to ? amount : to).focus();
  if (args.to) showWho();
  if (args.request) useRequest(args.request);
};

PAGES.receive = async (w, args) => {
  w.append(pageHead('Receive', 'Share this address or your nick. Anyone can send to it; only this account can spend.'));
  const o = cache.overview ?? (await loadMine(20)).o;
  const qr = h('div', { class: 'qr' });
  qr.innerHTML = window.QR.qrSvg(state.open, 196); // drawn by our own encoder from the address (hex only)
  const id = await call('net.chainId').catch(() => null);
  w.append(h('div', { class: 'grid g2' },
    card('Your address', 'qr-code', h('div', { class: 'row', style: 'gap:20px;align-items:flex-start;flex-wrap:nowrap' }, qr,
      h('div', { class: 'stack grow' },
        o.nick ? h('div', {}, h('div', { class: 'k', text: 'Nick' }), h('div', { style: 'font-size:20px;font-weight:500', text: '@' + o.nick })) : null,
        h('div', {}, h('div', { class: 'k', style: 'margin-bottom:6px', text: 'Address' }), h('div', { class: 'copyline' }, h('span', { class: 'addr sel', text: state.open }), copyBtn(state.open, 'Address copied'))),
        h('div', { class: 'row' }, btn('Copy address', 'copy', () => copy(state.open, 'Address copied')), o.nick ? btn('Copy nick', 'at-sign', () => copy('@' + o.nick, 'Nick copied'), 'ghost') : btn('Claim a nick', 'at-sign', () => go('nick'), 'ghost'))))),
    card('Network', 'activity', kv([['Network', netLabel()], ['Asset', 'XPC and xchain tokens'], ['Final after', 'one seal'], ['Chain id', id ? h('span', { class: 'mono', title: id, text: shortId(id) }) : '—']]),
      { foot: h('div', { class: 'note', text: 'Before sharing, compare the first and last characters with what the other person sees.' }) })));
  const rc = requestCard();
  w.append(rc);
  if (args.request) { rc.scrollIntoView({ block: 'start' }); rc.querySelector('input')?.focus(); }
};

PAGES.staking = async (w) => {
  w.append(pageHead('Staking', 'Put XPC behind a validator to secure the network and share its rewards.'));
  const body = h('div', {}, skeleton(4));
  w.append(body);
  const [v, { o }] = await Promise.all([call('net.validators'), loadMine(20)]);
  const total = (v.stakes ?? []).reduce((s, x) => s + x.total, 0) || 1;
  const err = h('div', { class: 'err' });
  clear(body).append(h('div', { class: 'stack' },
    h('div', { class: 'grid g4' }, [['Delegated', xpc(o.stakedTotal)], ['Returning', xpc(o.maturing)], ['Unbonding time', v.rules?.unbond ?? '—'], ['Penalty for cheating', v.rules?.slashPct != null ? `${v.rules.slashPct}%` : '—']].map(([k, x]) => h('div', { class: 'card stat' }, h('div', { class: 'k', text: k }), h('div', { class: 'v', text: x })))),
    card('Validators', 'server', h('table', {},
      h('thead', {}, h('tr', {}, h('th', { text: 'Validator' }), h('th', { class: 'r', text: 'Stake' }), h('th', { class: 'r', text: 'Share' }), h('th', { class: 'r', text: 'Commission' }), h('th', { class: 'r', text: 'Turns / missed' }), h('th', { class: 'r', text: 'Yours' }), h('th', {}))),
      h('tbody', {}, (v.set ?? []).map((x) => {
        const st = (v.stakes ?? []).find((s) => s.name === x.name);
        const mine = o.staked.find((s) => s.validator === x.name);
        return h('tr', {}, h('td', {}, ic('server'), x.name), h('td', { class: 'r', text: st ? xpc(st.total) : '—' }), h('td', { class: 'r', text: st ? `${((st.total / total) * 100).toFixed(1)}%` : '—' }),
          h('td', { class: 'r', text: x.commission != null ? `${x.commission}%` : '—' }), h('td', { class: 'r', text: `${x.turns ?? 0} / ${x.misses ?? 0}` }), h('td', { class: 'r', text: mine ? xpc(mine.units) : '' }),
          h('td', { class: 'r' }, btn('Delegate', null, () => stakeForm(x.name), 'sm'), mine ? btn('Undelegate', null, () => unstakeForm(x.name, mine.units), 'sm ghost') : null));
      }))), { pad: false, foot: h('div', { class: 'note', text: 'Spread stake: when one validator holds too much, the network depends on it.' }) }), err));
  function stakeForm(name) {
    const amount = h('input', { inputmode: 'decimal', placeholder: '0.000', class: 'num' }); const e2 = h('div', { class: 'err' }); const b = h('button', { class: 'btn pri', type: 'submit', text: 'Review' });
    const f = h('form', { onsubmit: async (e) => {
      e.preventDefault(); const p = await prepare('stake', { validator: name, amount: amount.value }, b, e2); if (!p) return;
      confirmDialog(p, [['Validator', p.validator, 'strong'], ['Amount', p.amountText, 'strong'], ['Commission', p.commission != null ? `${p.commission}%` : null], ['To take back', p.unbond ? `takes ${p.unbond}` : null], ['Risk', p.slashPct != null ? `${p.slashPct}% if the validator cheats` : null]], () => { toast('Delegated'); go('staking'); });
    } }, h('label', {}, `Amount (available ${xpc(o.free)})`, amount), e2);
    openModal(dialog(`Delegate to ${name}`, f, [btn('Cancel', null, closeModal), b]));
    b.addEventListener('click', () => f.requestSubmit()); amount.focus();
  }
  function unstakeForm(name, units) {
    const amount = h('input', { inputmode: 'decimal', value: String(units / UNIT), class: 'num' }); const e2 = h('div', { class: 'err' }); const b = h('button', { class: 'btn pri', type: 'button', text: 'Review' });
    const f = h('form', { onsubmit: async (e) => {
      e.preventDefault(); const p = await prepare('unstake', { validator: name, amount: amount.value }, b, e2); if (!p) return;
      confirmDialog(p, [['Validator', p.validator], ['Amount', p.amountText, 'strong'], ['Spendable after', p.unbond]], () => { toast('Undelegating'); go('staking'); });
    } }, h('label', {}, 'Amount', amount), e2);
    openModal(dialog(`Undelegate from ${name}`, f, [btn('Cancel', null, closeModal), b]));
    b.addEventListener('click', () => f.requestSubmit()); amount.focus();
  }
};

PAGES.trade = async (w) => {
  w.append(pageHead('Trade', 'Swap XPC and tokens directly with other people. What an offer gives is locked until it is taken, cancelled or expires; both sides settle in the same seal.'));
  const body = h('div', {}, skeleton(4)); w.append(body);
  const [offers, tokens] = await Promise.all([call('net.offers', {}), call('net.tokens')]);
  const sym = (id) => (id === 'XPC' ? 'XPC' : tokens.find((t) => t.id === id)?.symbol ?? shortId(id));
  const amt = (id, n) => (id === 'XPC' ? xpcNum(n) : String(n));
  const err = h('div', { class: 'err' });
  async function act(kind, x, b) {
    const p = await prepare(kind, { id: x.id }, b, err); if (!p) return;
    confirmDialog(p, [['You give', kind === 'take' ? `${amt(x.want, x.wantAmount)} ${sym(x.want)}` : null, 'strong'], ['You get', kind === 'take' ? `${amt(x.give, x.giveAmount)} ${sym(x.give)}` : `${amt(x.give, x.giveAmount)} ${sym(x.give)} back`, 'strong'], ['Offer', h('span', { class: 'mono', text: x.id })]], () => { toast(kind === 'take' ? 'Offer taken' : 'Offer cancelled'); go('trade'); });
  }
  const list = offers.length ? h('table', {}, h('thead', {}, h('tr', {}, h('th', { text: 'Gives' }), h('th', { text: 'Wants' }), h('th', { text: 'By' }), h('th', { text: 'Until' }), h('th', {}))),
    h('tbody', {}, offers.map((x) => h('tr', {}, h('td', { text: `${amt(x.give, x.giveAmount)} ${sym(x.give)}` }), h('td', { text: `${amt(x.want, x.wantAmount)} ${sym(x.want)}` }), h('td', { class: 'mono dim', text: x.maker === state.open ? 'you' : short(x.maker) }), h('td', { class: 'dim', text: x.until ? when(x.until) : '—' }),
      h('td', { class: 'r' }, x.maker === state.open ? h('button', { class: 'btn sm danger', text: 'Cancel', onclick: (e) => act('cancel', x, e.currentTarget) }) : h('button', { class: 'btn sm', text: 'Take', onclick: (e) => act('take', x, e.currentTarget) }))))))
    : empty('repeat', 'No open offers right now. Make the first one.');
  const assets = [['XPC', 'XPC'], ...tokens.map((t) => [t.id, `${t.symbol} · ${t.name}`])];
  const give = h('select', {}, assets.map(([v, l]) => h('option', { value: v, text: l }))), want = h('select', {}, assets.map(([v, l]) => h('option', { value: v, text: l })));
  if (assets[1]) want.value = assets[1][0];
  const ga = h('input', { inputmode: 'decimal', class: 'num' }), wa = h('input', { inputmode: 'decimal', class: 'num' });
  const days = h('select', {}, [1, 7, 30, 90].map((d) => h('option', { value: d, text: `${d} day${d > 1 ? 's' : ''}`, selected: d === 7 })));
  const b = h('button', { class: 'btn pri', type: 'submit', text: 'Review' }); const e2 = h('div', { class: 'err' });
  const toUnits = (id, v) => (id === 'XPC' ? Math.round(Number(v) * UNIT) : Number(v));
  clear(body).append(h('div', { class: 'grid g2' }, card('Open offers', 'repeat', list, { pad: false }),
    card('Make an offer', 'plus', h('form', { onsubmit: async (e) => {
      e.preventDefault();
      const p = await prepare('offer', { give: give.value, giveAmount: toUnits(give.value, ga.value), want: want.value, wantAmount: toUnits(want.value, wa.value), days: Number(days.value) }, b, e2); if (!p) return;
      confirmDialog(p, [['You give', `${amt(p.give, p.giveAmount)} ${sym(p.give)}`, 'strong'], ['You want', `${amt(p.want, p.wantAmount)} ${sym(p.want)}`, 'strong'], ['Open for', `${p.days} days`], ['Until then', 'what you give is locked by the network']], () => { toast('Offer made'); go('trade'); });
    } }, h('div', { class: 'grid g2e' }, h('label', {}, 'You give', give), h('label', {}, 'Amount', ga)), h('div', { class: 'grid g2e' }, h('label', {}, 'You want', want), h('label', {}, 'Amount', wa)), h('label', {}, 'Open for', days), e2, h('div', { class: 'row' }, b)))), err);
};

// ── cross-chain swaps: XPC ⇄ BTC and XPC ⇄ ETH with hash locks ──
const swapGive = (x) => ((x.role === 'maker') === (x.dir === 'sell') ? xpc(x.xpc) : x.amtText);
const swapGet = (x) => ((x.role === 'maker') === (x.dir === 'sell') ? x.amtText : xpc(x.xpc));
const STAGE = { done: ['Done', 'ok', 'circle-check'], refunded: ['Refunded', '', 'rotate-ccw'], late: ['Not started', '', 'x'], bad: ['Stopped', 'bad', 'triangle-alert'] };
const stageBadge = (st) => (STAGE[st] ? badge(...STAGE[st]) : badge('In progress', 'warn', 'clock'));
// main networks first; test networks only when switched on in Settings → Swaps → Advanced
const SWAP_NETS = (s) => ({
  btc: [['bitcoin', 'Bitcoin'], ...(s.swapTestNets ? [['signet', 'Bitcoin signet (test)'], ['testnet4', 'Bitcoin testnet4 (test)']] : [])],
  eth: [['ethereum', 'Ethereum'], ...(s.swapTestNets ? [['sepolia', 'Ethereum Sepolia (test)']] : [])],
});
const ethContractOf = (s, n) => s.ethContract?.[n] || s.ethDefaults?.[n]?.contract || '';

PAGES.swap = async (w) => {
  w.append(pageHead('Cross-chain swaps', 'Swap XPC for BTC or ETH directly with another person. Both sides lock their coins under the same secret: either both are paid, or both get their coins back. No one in the middle holds anything.',
    h('div', { class: 'row' }, btn('Open an offer', 'clipboard-paste', () => openOffer(), 'ghost'), btn('New offer', 'plus', () => newSwap(), 'pri'))));
  const body = h('div', {}, skeleton(3)); w.append(body);
  let list = [];
  try { list = await call('swap.list'); } catch (e) { clear(body).append(card(null, null, h('div', { class: 'bad-t', text: e.message }))); return; }
  const how = card('How it works', 'info', h('ol', { class: 'howto' },
    h('li', { text: 'One person makes an offer and sends the link. The other opens it and sends back a reply code.' }),
    h('li', { text: 'The one who made the offer locks first, for 48 hours. The other checks it and locks their side, for 30 hours.' }),
    h('li', { text: 'The first takes the second lock with the secret. That makes the secret public, and the second uses it to take the first lock.' }),
    h('li', { text: 'If anyone stops, each lock goes back to its owner after its time.' }),
    h('li', { text: 'BTC is sent from any Bitcoin wallet. ETH is locked from your Ethereum swap address in this wallet, which also pays the network fees.' })));
  const table = list.length ? h('table', {}, h('thead', {}, h('tr', {}, h('th', { text: 'You give' }), h('th', { text: 'You get' }), h('th', { text: 'Network' }), h('th', { text: 'Started' }), h('th', { text: 'Role' }))),
    h('tbody', {}, list.map((x) => h('tr', { class: 'click', onclick: () => swapDialog(x.id) },
      h('td', { class: 'num', text: swapGive(x) }), h('td', { class: 'num', text: swapGet(x) }), h('td', { class: 'dim', text: x.netLabel }), h('td', { class: 'dim', text: ago(x.created) }),
      h('td', {}, badge(x.role === 'maker' ? 'Your offer' : 'You answered', ''))))))
    : empty('repeat', 'No swaps yet. Make an offer, or open one someone sent you.');
  clear(body).append(h('div', { class: 'grid g2' }, h('div', { class: 'stack' }, card('Your swaps', 'repeat', table, { pad: false }), ethCard()), how));
};

// the account's Ethereum swap address: where ETH for swaps and fees lives
function ethCard() {
  const s0 = {};
  const box = h('div', { class: 'stack', style: 'gap:8px' }, skeleton(2));
  const sel = h('select', {});
  const load = async () => {
    clear(box).append(skeleton(2));
    let a; try { a = await call('swap.ethAccount', { net: sel.value }); } catch (e) { clear(box).append(h('div', { class: 'bad-t', text: e.message })); return; }
    clear(box).append(...[
      h('div', { class: 'row' }, h('code', { class: 'mono grow', style: 'word-break:break-all', text: a.address }), copyBtn(a.address, 'Address copied')),
      a.error ? h('div', { class: 'note', text: a.error }) : facts([['Balance', a.balanceText, 'strong']]),
      h('div', { class: 'note', text: 'Send ETH here from any Ethereum wallet before you lock ETH or take it: it pays the network fees. ETH from swaps arrives here.' }),
      a.error ? null : h('div', { class: 'row' }, btn('Send ETH out', 'arrow-up-right', () => ethSendDialog(a), 'sm ghost'), btn('Refresh', 'refresh-cw', load, 'sm ghost'))].filter(Boolean));
  };
  call('settings.get').then((s) => { Object.assign(s0, s); for (const [v, l] of SWAP_NETS(s0).eth) sel.append(h('option', { value: v, text: l })); load(); }).catch(() => {});
  sel.addEventListener('change', load);
  return card('Ethereum swap address', 'wallet', box, { right: sel });
}
function ethSendDialog(a) {
  const to = h('input', { spellcheck: 'false', class: 'mono', placeholder: '0x…' });
  const amt = h('input', { inputmode: 'decimal', class: 'num', placeholder: '0.01' });
  const err = h('div', { class: 'err' });
  const b = h('button', { class: 'btn pri', type: 'button', text: 'Review' });
  b.addEventListener('click', async () => {
    const p = await prepare('ethSend', { net: a.net, to: to.value.trim(), amount: amt.value.trim() || 'all' }, b, err); if (!p) return;
    confirmDialog(p, [['Send', p.valueText, 'strong'], ['To', h('span', { class: 'mono', text: p.to })], ['Network fee, at most', p.feeText], ['Network', p.net]], () => { toast('Sent'); });
  });
  openModal(dialog('Send ETH out', [facts([['From', h('span', { class: 'mono', text: a.address })], ['Balance', a.balanceText]]), h('label', {}, 'To', to), h('label', {}, 'Amount, ETH (empty: everything, less the fee)', amt), err], [btn('Cancel', null, closeModal), b]));
  to.focus();
}

async function newSwap() {
  const s = await call('settings.get').catch(() => ({}));
  const NETS = SWAP_NETS(s);
  let dir = 'sell', coin = 'btc';
  const seg = h('div', { class: 'seg' });
  const drawSeg = () => clear(seg).append(...[['sell', `I give XPC, get ${coin.toUpperCase()}`], ['buy', `I give ${coin.toUpperCase()}, get XPC`]].map(([k, l]) => h('button', { type: 'button', class: k === dir ? 'on' : '', text: l, onclick: () => { dir = k; drawSeg(); } })));
  const xa = h('input', { inputmode: 'decimal', class: 'num', placeholder: '100' });
  const ca = h('input', { inputmode: 'decimal', class: 'num', placeholder: '0.001' });
  const caLabel = h('span', { text: 'BTC' });
  const netSel = h('select', {});
  const note = h('div', { class: 'note' });
  const coinSeg = h('div', { class: 'seg' });
  const drawNote = () => {
    const closed = coin === 'eth' && !ethContractOf(s, netSel.value);
    b.disabled = closed;
    note.textContent = tr(closed ? 'Ethereum swaps on this network open once the swap contract is published.'
      : coin === 'btc' ? 'Bitcoin is sent from any Bitcoin wallet. Start with a small amount.' : 'ETH is locked from your Ethereum swap address in this wallet. Top it up first.');
  };
  netSel.addEventListener('change', () => drawNote());
  const pick = (c) => {
    coin = c;
    for (const b of coinSeg.children) b.classList.toggle('on', b.dataset.c === c);
    caLabel.textContent = c.toUpperCase(); ca.placeholder = c === 'btc' ? '0.001' : '0.05';
    clear(netSel).append(...NETS[c].map(([v, l]) => h('option', { value: v, text: l })));
    drawNote(); drawSeg();
  };
  coinSeg.append(...[['btc', 'Bitcoin'], ['eth', 'Ethereum']].map(([c, l]) => { const b = h('button', { type: 'button', text: l, onclick: () => pick(c) }); b.dataset.c = c; return b; }));
  const hours = h('select', {}, [[6, '6 hours'], [24, '1 day'], [72, '3 days'], [168, '7 days']].map(([v, l]) => h('option', { value: v, text: l, selected: v === 24 })));
  const err = h('div', { class: 'err' });
  const b = h('button', { class: 'btn pri', type: 'button', text: 'Create the offer link' });
  b.addEventListener('click', async () => {
    err.textContent = '';
    try {
      const x = await call('swap.create', { dir, xpc: Math.round(Number(xa.value) * UNIT), coin, amount: ca.value.trim(), net: netSel.value, hours: Number(hours.value) });
      closeModal(); go('swap'); swapDialog(x.id);
    } catch (e) { err.textContent = e.message; }
  });
  pick('btc');
  openModal(dialog('New swap offer', [
    h('div', {}, coinSeg), h('div', {}, seg),
    h('div', { class: 'grid g2e' }, h('label', {}, 'XPC', xa), h('label', {}, caLabel, ca)),
    h('div', { class: 'grid g2e' }, h('label', {}, 'Network', netSel), h('label', {}, 'The offer is open for', hours)),
    note, err], [btn('Cancel', null, closeModal), b], { wide: true }));
  xa.focus();
}

function openOffer(link = '') {
  const i = h('textarea', { rows: 3, spellcheck: 'false', class: 'mono', placeholder: 'xchain:swap?…', style: 'width:100%' }); i.value = link;
  const res = h('div', {}); const err = h('div', { class: 'err' });
  const b = h('button', { class: 'btn pri', type: 'button', text: 'Check the offer' });
  b.addEventListener('click', async () => {
    err.textContent = '';
    let o; try { o = await call('swap.preview', { link: i.value.trim() }); } catch (e) { err.textContent = e.message; return; }
    const give = o.dir === 'sell' ? o.amtText : xpc(o.xpc), get = o.dir === 'sell' ? xpc(o.xpc) : o.amtText;
    const payout = o.needPayout ? h('input', { spellcheck: 'false', class: 'mono', placeholder: o.net === 'bitcoin' ? 'bc1…' : 'tb1…' }) : null;
    const go2 = h('button', { class: 'btn pri', type: 'button', text: 'Accept and make my reply code' });
    go2.addEventListener('click', async () => {
      err.textContent = '';
      try { const x = await call('swap.accept', { link: i.value.trim(), payout: payout ? payout.value.trim() : null }); closeModal(); go('swap'); swapDialog(x.id); } catch (e) { err.textContent = e.message; }
    });
    clear(res).append(facts([['You give', give, 'strong'], ['You get', get, 'strong'], ['Network', o.netLabel], ['From', h('span', { class: 'mono', text: o.makerX })], ['Offer open until', when(o.expires)]]),
      o.expired ? h('div', { class: 'bad-t', text: 'This offer has expired.' }) : !o.allowed ? h('div', { class: 'bad-t', text: 'This offer is on a test network. Test networks are off: Settings → Swaps → Advanced.' })
        : h('div', { class: 'stack', style: 'gap:8px' }, payout ? h('label', {}, 'Your Bitcoin address (where BTC comes to you, or comes back if the swap stops)', payout) : h('div', { class: 'note', text: 'ETH comes to your Ethereum swap address in this wallet, or comes back there if the swap stops.' }), h('div', { class: 'row' }, go2)));
    b.hidden = true; i.readOnly = true;
  });
  openModal(dialog('Open a swap offer', [h('label', {}, 'Offer link', i), res, err], [btn('Close', null, closeModal), b], { wide: true }));
  i.focus();
}

async function swapDialog(id) {
  const body = h('div', { class: 'stack' }, skeleton(4));
  const foot = h('div', { class: 'row grow' });
  openModal(dialog('Swap', body, foot, { wide: true }));
  let st;
  try { st = await call('swap.status', { id }); } catch (e) { clear(body).append(h('div', { class: 'bad-t', text: e.message })); clear(foot).append(btn('Refresh', 'refresh-cw', () => swapDialog(id), 'ghost'), btn('Close', null, closeModal)); return; }
  const x = st.view, t = x.terms, sym = x.sym, isBtc = x.coin === 'btc';
  const err = h('div', { class: 'err' });
  const refresh = btn('Refresh', 'refresh-cw', () => swapDialog(id), 'ghost');
  const parts = [];
  const lockWord = (v) => tr({ open: 'locked', released: 'taken' }[v] ?? 'returned');
  parts.push(h('div', { class: 'row' }, stageBadge(st.stage), h('span', { class: 'grow' }), t ? h('span', { class: 'note' }, 'Check code ', h('b', { class: 'mono', text: t.check })) : null));
  parts.push(h('div', { class: st.stage === 'bad' ? 'bad-t' : 'strong', text: st.text }));
  parts.push(facts([['You give', swapGive(x), 'strong'], ['You get', swapGet(x), 'strong'], ['Network', x.netLabel],
    ['Other side', h('span', { class: 'mono', text: (x.role === 'maker' ? x.takerX : x.makerX) || '—' })],
    ['Your Bitcoin address', isBtc && x.payout ? h('span', { class: 'mono', text: x.payout }) : null],
    ['Your Ethereum swap address', st.ethAccount ? h('span', { class: 'mono', text: st.ethAccount }) : null],
    ['Swap address (BTC)', t?.address ? h('span', { class: 'mono' }, t.address, ' ', copyBtn(t.address, 'Address copied')) : null],
    ['Lock id (ETH)', t?.lockId ? h('span', { class: 'mono dim', text: shortId(t.lockId) }) : null],
    ['First lock ends', t ? when(t.long) : null], ['Second lock ends', t ? when(t.short) : null]]));
  if (st.chains) {
    const c = st.chains;
    parts.push(facts([['XPC lock', c.xLock ? `${xpc(c.xLock.amount)} · ${lockWord(c.xLock.status)}` : 'not yet'],
      [`${sym} lock`, c.coin ? `${c.coin.valueText} · ${tr(`${c.coin.conf} of ${c.coin.need} confirmations`)}` : c.coinSpent ? (c.coinSpent.kind === 'claim' ? 'taken out with the secret' : 'taken back') : 'not yet'],
      ['BTC transaction', c.coin?.txid ? h('span', { class: 'mono dim', text: c.coin.txid }) : c.coinSpent?.txid ? h('span', { class: 'mono dim', text: c.coinSpent.txid }) : null]]));
  }
  if (st.stage === 'reply') {
    parts.push(h('div', { class: 'stack', style: 'gap:6px' }, h('b', { text: '1. Send this link to the other person' }),
      h('div', { class: 'row' }, h('code', { class: 'mono grow', style: 'word-break:break-all', text: x.link }), copyBtn(x.link, 'Offer link copied'))));
    if (!st.done) {
      const code = h('textarea', { rows: 2, spellcheck: 'false', class: 'mono', placeholder: 'xchain:swap-reply?…', style: 'width:100%' });
      const payout = isBtc ? h('input', { spellcheck: 'false', class: 'mono', placeholder: x.net === 'bitcoin' ? 'bc1…' : 'tb1…' }) : null;
      const add = btn('Add the reply', 'check', async () => { err.textContent = ''; try { await call('swap.reply', { id, code: code.value.trim(), payout: payout ? payout.value.trim() : null }); swapDialog(id); } catch (e) { err.textContent = e.message; } }, 'pri');
      parts.push(h('div', { class: 'stack', style: 'gap:8px' }, h('b', { text: '2. Paste their reply code' }), code, payout ? h('label', {}, 'Your Bitcoin address (where BTC comes to you, or comes back if the swap stops)', payout) : null, h('div', { class: 'row' }, add)));
    }
  }
  if (x.role === 'taker' && x.reply && ['waitFirst', 'waitConf'].includes(st.stage)) {
    parts.push(h('div', { class: 'stack', style: 'gap:6px' }, h('b', { text: 'Send this reply code to the other person' }),
      h('div', { class: 'row' }, h('code', { class: 'mono grow', style: 'word-break:break-all', text: x.reply }), copyBtn(x.reply, 'Reply code copied')),
      h('div', { class: 'note', text: `Compare the check code ${t?.check ?? ''} with them another way, for example by phone. If it differs, stop.` })));
  }
  if (st.pay) {
    const q = h('div', { class: 'qr' });
    try { q.innerHTML = window.QR.qrSvg(st.pay.uri, 168); } catch { q.hidden = true; } // our own encoder; the link is built from our own data
    parts.push(h('div', { class: 'row', style: 'align-items:flex-start;gap:16px' }, q, h('div', { class: 'stack grow', style: 'gap:6px' },
      h('b', { text: `Send exactly ${st.pay.amtText} to` }), h('div', { class: 'row' }, h('code', { class: 'mono grow', style: 'word-break:break-all', text: st.pay.address }), copyBtn(st.pay.address, 'Address copied')),
      h('div', { class: 'note', text: 'Use any Bitcoin wallet. One payment, the full amount. Then press Refresh.' }))));
  }
  if (st.stage === 'needPayout') {
    const payout = h('input', { spellcheck: 'false', class: 'mono', placeholder: x.net === 'bitcoin' ? 'bc1…' : 'tb1…' });
    parts.push(h('label', {}, 'Your Bitcoin address', payout), h('div', { class: 'row' }, btn('Save', 'check', async () => { try { await call('swap.payout', { id, payout: payout.value.trim() }); swapDialog(id); } catch (e) { err.textContent = e.message; } }, 'pri')));
  }
  const acts = [];
  if (st.action) {
    const label = { swapLock: 'Lock XPC', swapUnlock: 'Take the XPC', swapLockCoin: `Lock ${sym}`, swapClaimCoin: `Take the ${sym}`, swapRefundCoin: `Take the ${sym} back` }[st.action.kind];
    const b = h('button', { class: 'btn pri', type: 'button' }, ic('shield-check'), label);
    b.addEventListener('click', async () => {
      const p = await prepare(st.action.kind, { id }, b, err); if (!p) return;
      const rows = p.kind === 'swapLock' ? [['Amount to lock', p.amountText, 'strong'], ['For', h('span', { class: 'mono', text: p.to })], ['Until', when(p.until)], ['After that', 'the XPC come back to you by themselves']]
        : p.kind === 'swapUnlock' ? [['Take', p.amountText, 'strong'], ['Lock', h('span', { class: 'mono', text: shortId(p.lockId) })]]
          : p.kind === 'swapLockCoin' ? [['Amount to lock', p.lockText, 'strong'], ['For', h('span', { class: 'mono', text: p.to })], ['Until', when(p.until)], ['Network fee, at most', p.feeText], ['Network', p.net], ['Contract', h('span', { class: 'mono dim', text: p.contract })]]
            : [['You receive', p.valueText, 'strong'], ['To', h('span', { class: 'mono', text: p.to })], [p.coin === 'eth' ? 'Network fee, at most' : 'Bitcoin network fee', p.feeText], ['Network', p.net]];
      confirmDialog(p, rows, () => { toast('Done'); swapDialog(id); });
    });
    acts.push(b);
  }
  clear(body).append(...parts.filter(Boolean), err);
  clear(foot).append(...[st.done ? btn('Remove from the list', 'trash-2', async () => { await call('swap.hide', { id }); closeModal(); go('swap'); }, 'ghost') : null, h('span', { class: 'grow' }), refresh, btn('Close', null, closeModal), ...acts].filter(Boolean));
}

PAGES.nick = async (w) => {
  w.append(pageHead('Nick', 'A short name people can send to instead of the long address. One per account, kept by the network.'));
  const o = cache.overview ?? (await loadMine(20)).o;
  if (o.nick) { w.append(card('Your nick', 'at-sign', h('div', { class: 'row' }, h('div', { style: 'font-size:22px;font-weight:500', text: '@' + o.nick }), h('span', { class: 'grow' }), btn('Copy', 'copy', () => copy('@' + o.nick, 'Nick copied'))))); return; }
  const n = h('input', { placeholder: 'name', spellcheck: 'false', autocomplete: 'off', maxlength: 32 });
  const info = h('div', { class: 'note' }); const err = h('div', { class: 'err' }); const b = h('button', { class: 'btn pri', type: 'submit', text: 'Review' });
  let t = null;
  n.addEventListener('input', () => { clearTimeout(t); info.textContent = ''; info.className = 'note'; const v = n.value.trim().replace(/^@/, '').toLowerCase(); if (!v) return; t = setTimeout(async () => {
    try { const s = await call('net.nickStatus', { nick: v }); info.className = s.status === 'free' ? 'ok-t' : 'bad-t'; info.textContent = s.status === 'free' ? `@${s.name} is free · costs ${xpc(s.price)}` : s.status === 'invalid' ? 'Use a–z, 0–9 and _, up to 32 characters' : `@${s.name} is ${s.status}`; } catch (e) { info.textContent = e.message; }
  }, 300); });
  w.append(h('div', { class: 'grid g2' }, card('Claim a nick', 'at-sign', h('form', { onsubmit: async (e) => {
    e.preventDefault(); const p = await prepare('nick', { nick: n.value }, b, err); if (!p) return;
    confirmDialog(p, [['Nick', '@' + p.nick, 'strong'], ['Price', p.priceText], ['Note', p.work ? `a nick this short needs ${p.work >= 8 ? 'much ' : ''}more work, so signing takes longer` : null]], () => { toast('Nick claimed'); cache.overview = null; go('nick'); });
  } }, h('label', {}, 'Nick', n), info, err, h('div', { class: 'row' }, b)))));
  n.focus();
};

// ── Sign in with xchain: a site shows a code (or a link that opens the wallet here) ──
PAGES.signin = async (w, args = {}) => {
  w.append(pageHead('Sign in to a site', 'Sites that support Sign in with xchain show a code or a button. The site learns your address; nothing is sent from your account and nothing is spent.'));
  const code = h('textarea', { spellcheck: 'false', rows: 4, class: 'mono', style: 'width:100%', placeholder: 'Paste the code from the site (xl1.…)' });
  code.value = args.code ?? '';
  const err = h('div', { class: 'err' });
  const out = h('div');
  const b = btn('Check and sign in', 'log-in', () => run(), 'pri');
  async function run() {
    clear(out);
    const p = await prepare('login', { code: code.value.trim() }, b, err);
    if (!p) return;
    const left = Math.max(0, Math.round((p.expiresAt - Date.now()) / 60_000));
    confirmDialog(p, [
      ['Site', h('b', { text: p.domain })],
      ['The site says', p.statement],
      ['Account', p.nick ? `@${p.nick} · ${short(p.address)}` : short(p.address)],
      ['Asks for', p.needs.length ? p.needs.join(', ') : null],
      ['You have it', p.missing == null || !p.needs.length ? null : p.missing.length ? h('span', { class: 'bad-t', text: `Missing: ${p.missing.map(tr).join(', ')}. The site may refuse.` }) : h('span', { class: 'ok-t', text: 'Yes' })],
      ['Reply goes to', p.replyTo ?? 'Nowhere: you get a proof to paste on the site'],
      ['Valid for', `${left} min`],
    ], (r) => {
      const x = r.result ?? {};
      if (x.delivered) { code.value = ''; out.append(card(null, null, h('div', { class: 'row' }, ic('circle-check', 'ico ok-t'), h('b', { text: `Signed in to ${x.domain}.` }), h('span', { class: 'dim', text: 'Go back to the site.' })))); return; }
      const t = h('textarea', { readonly: true, rows: 5, class: 'mono', style: 'width:100%' }); t.value = x.proof ?? '';
      out.append(card('Proof for the site', 'shield-check', [h('p', { class: 'note', text: `This site gave no reply address. Paste this proof on ${x.domain} where it asks for it.` }), t], { right: copyBtn(x.proof ?? '', 'Proof copied') }));
    });
  }
  w.append(card('Code from the site', 'log-in', h('div', { class: 'stack' }, code, err, h('div', { class: 'row' }, b))), out);
  if (code.value) run();
};

PAGES.network = async (w) => {
  w.append(pageHead('Network', 'What the nodes you use report, compared with each other.', btn('Refresh', 'refresh-cw', () => go('network'), 'ghost')));
  const body = h('div', {}, skeleton(5)); w.append(body);
  const [s, st, v, id] = await Promise.all([call('net.status'), call('net.stats').catch(() => null), call('net.validators').catch(() => null), call('net.chainId').catch(() => null)]);
  state.status = s;
  const stat = (k, x) => h('div', { class: 'card stat' }, h('div', { class: 'k', text: k }), h('div', { class: 'v', text: x }));
  clear(body).append(h('div', { class: 'stack' },
    h('div', { class: 'grid g4' }, stat('Seal height', s.height ? `#${s.height.toLocaleString('en-US')}` : '—'), stat('Epoch', st?.epoch ?? '—'), stat('Validators', v?.set?.length ?? st?.validators ?? '—'), stat('Holders', st?.holders ?? '—')),
    h('div', { class: 'grid g2' },
      card('Nodes', 'server', h('table', {}, h('thead', {}, h('tr', {}, h('th', { text: 'Node' }), h('th', { text: 'Status' }), h('th', { class: 'r', text: 'Height' }), h('th', { class: 'r', text: 'Latency' }))),
        h('tbody', {}, s.nodes.map((n) => h('tr', {}, h('td', { class: 'mono', text: n.url.replace(/^https?:\/\//, '') + (n.local ? ' (own)' : '') }), h('td', {}, n.ok ? (n.behind > 1 ? badge(`${n.behind} behind`, 'warn') : badge('In step', 'ok')) : badge(n.error ?? 'Down', 'bad')), h('td', { class: 'r mono', text: n.height ? `#${n.height.toLocaleString('en-US')}` : '—' }), h('td', { class: 'r dim', text: n.ms != null ? `${n.ms} ms` : '—' }))))),
        { pad: false, right: btn('Manage', 'settings', () => go('settings', { tab: 'network' }), 'sm ghost') }),
      card('Chain', 'activity', kv([['Network', netName(s)], ['Chain id', id ? h('span', { class: 'mono', title: id, text: shortId(id) }) : '—'], ['Supply', st?.circulating != null ? xpc(st.circulating) : '—'], ['Minted by seals', st?.minted != null ? xpc(st.minted) : '—'], ['Burned', st?.burned != null ? xpc(st.burned) : '—'], ['Nicks', st?.nicks ?? '—'], ['Last seal by', st?.lastSeal?.proposer ?? '—']]))),
    card('Validators', 'shield-check', v?.set?.length ? h('table', {}, h('thead', {}, h('tr', {}, h('th', { text: 'Validator' }), h('th', { class: 'r', text: 'Stake' }), h('th', { class: 'r', text: 'Commission' }), h('th', { class: 'r', text: 'Turns' }), h('th', { class: 'r', text: 'Missed' }))),
      h('tbody', {}, v.set.map((x) => { const sk = (v.stakes ?? []).find((y) => y.name === x.name); return h('tr', {}, h('td', {}, ic('server'), x.name), h('td', { class: 'r', text: sk ? xpc(sk.total) : '—' }), h('td', { class: 'r', text: x.commission != null ? `${x.commission}%` : '—' }), h('td', { class: 'r', text: String(x.turns ?? 0) }), h('td', { class: `r ${x.misses ? 'warn-t' : 'dim'}`, text: String(x.misses ?? 0) })); }))) : empty('server', 'No validator list from the nodes.'), { pad: false })));
};

PAGES.explorer = async (w, args) => {
  w.append(pageHead('Explorer', 'Look up a payment id, an address, a @nick or a seal number.'));
  const q = h('input', { placeholder: 'Payment id, x… address, @nick or seal number', spellcheck: 'false', value: args.q ?? '' });
  const out = h('div');
  const b = h('button', { class: 'btn pri', type: 'submit' }, ic('search'), 'Look up');
  w.append(h('form', { class: 'row', style: 'flex-wrap:nowrap', onsubmit: (e) => { e.preventDefault(); look(); } }, h('div', { class: 'grow' }, q), b), out);
  const seals = h('div', {}, skeleton(6));
  const recentBox = h('div', {}, skeleton(6));
  w.append(h('div', { class: 'grid g2e' }, card('Recent seals', 'box', seals, { pad: false }), card('Recent activity', 'arrow-right-left', recentBox, { pad: false })));
  async function look() {
    const v = q.value.trim(); if (!v) return;
    clear(out).append(card(null, null, h('div', { class: 'note' }, h('span', { class: 'spin' }), 'Looking up…')));
    try {
      const r = await call('net.lookup', { q: v });
      if (r.type === 'action') clear(out).append(card('Payment', 'hash', kv([['Id', h('span', { class: 'mono', text: r.id })], ['Status', stateBadge(r.state)], ['Seal', r.h != null ? `#${r.h.toLocaleString('en-US')}` : '—'], ['Sealed at', r.sealTime ? when(r.sealTime) : '—']])));
      else if (r.type === 'seal') clear(out).append(sealCard(r.seal));
      else clear(out).append(card(r.nick ? '@' + r.nick : 'Address', 'wallet', h('div', { class: 'stack' }, kv([['Address', h('span', { class: 'mono', text: r.address })], ['Balance', xpc(r.total)]]), txTable(r.items, { compact: true })),
        { right: h('div', { class: 'row' }, copyBtn(r.address, 'Address copied'), r.address !== state.open ? btn('Send', 'arrow-up-right', () => go('send', { to: r.nick ? '@' + r.nick : r.address }), 'sm') : null) }));
    } catch (e) { clear(out).append(card(null, null, h('div', { class: 'bad-t', text: e.message }))); }
  }
  const sealCard = (s) => card(`Seal #${s.h.toLocaleString('en-US')}`, 'box', h('div', { class: 'stack' }, kv([['Time', when(s.time)], ['Proposer', s.proposer], ['Signed by', `${s.voters.length} validator${s.voters.length === 1 ? '' : 's'}`], ['Minted', xpc(s.mint)], ['End of epoch', s.epochEnd ? 'Yes' : 'No']]),
    s.xs.length ? h('div', {}, h('div', { class: 'k', style: 'margin-bottom:6px', text: `${s.xs.length} action${s.xs.length === 1 ? '' : 's'}` }), h('div', { class: 'stack', style: 'gap:4px' }, s.xs.map((x) => h('div', { class: 'mono dim', text: x })))) : h('div', { class: 'note', text: 'No actions in this seal.' })));
  if (args.q) look();
  const [ss, rec] = await Promise.all([call('net.seals', { last: 25 }).catch(() => []), call('net.recent').catch(() => [])]);
  clear(seals).append(ss.length ? h('table', {}, h('thead', {}, h('tr', {}, h('th', { text: 'Seal' }), h('th', { text: 'Time' }), h('th', { text: 'Proposer' }), h('th', { class: 'r', text: 'Actions' }))),
    h('tbody', {}, ss.map((s) => h('tr', { class: 'click', onclick: () => { clear(out).append(sealCard(s)); w.parentElement.scrollTop = 0; } }, h('td', { class: 'mono', text: `#${s.h.toLocaleString('en-US')}` }), h('td', { class: 'dim', text: ago(s.time) }), h('td', { class: 'ell', text: s.proposer }), h('td', { class: 'r', text: String(s.xs.length) }))))) : empty('box', 'No seals from the nodes.'));
  clear(recentBox).append(rec.length ? h('table', {}, h('thead', {}, h('tr', {}, h('th', { text: 'Type' }), h('th', { class: 'r', text: 'Amount' }), h('th', { class: 'r', text: 'When' }))),
    h('tbody', {}, rec.slice(0, 25).map((i) => h('tr', { class: 'click', title: i.id, onclick: () => { q.value = i.id; look(); w.parentElement.scrollTop = 0; } }, h('td', {}, ic(kindIcon({ ...i, dir: i.from === i.to ? 'self' : 'in' })), { reward: 'Reward', stake: 'Stake', transfer: 'Transfer', unstake: 'Unstake', 'nick-claim': 'Nick', 'nick-buy': 'Nick bought' }[i.kind] ?? i.kind), h('td', { class: 'r', text: `${xpcNum(i.amount)} XPC` }), h('td', { class: 'r dim', text: ago(i.time) }))))) : empty('arrow-right-left', 'Nothing recent.'));
};

// ── shared payments: several people pay into one payment; if the goal is not reached in time, all get their money back ──
const splitStatus = (x) => (x.status === 'open' ? badge('Collecting', 'warn', 'clock') : x.status === 'done' ? badge('Done', 'ok', 'circle-check') : badge(x.status === 'cancelled' ? 'Cancelled' : 'Expired', ''));
const nameOf = (n) => (n?.nick ? '@' + n.nick : n?.address === state.open ? 'you' : short(n?.address));
function splitProgress(x) {
  const pct = Math.min(100, Math.round((x.total / (x.goal || 1)) * 100));
  return h('div', { class: 'stack', style: 'gap:6px' },
    h('div', { class: 'split' }, h('i', { style: `flex:${pct};background:var(--ok)` }), h('i', { style: `flex:${100 - pct};background:transparent` })),
    h('div', { class: 'row note' }, h('span', { class: 'num', text: `${xpcNum(x.total)} of ${xpcNum(x.goal)} XPC` }), h('span', { class: 'grow' }), h('span', { text: `${pct}%` })));
}
async function splitDialog(id) {
  const body = h('div', {}, h('div', { class: 'note' }, h('span', { class: 'spin' }), 'Loading…'));
  openModal(dialog('Shared payment', body, null, { wide: true }));
  let x;
  try { x = await call('net.split', { id }); } catch (e) { clear(body).append(h('div', { class: 'bad-t', text: e.message })); return; }
  const me = state.open;
  const myPart = x.parts?.find((p) => p.address === me);
  const err = h('div', { class: 'err' });
  const amount = h('input', { inputmode: 'decimal', placeholder: '0.000', class: 'num' });
  const canPay = x.status === 'open' && (x.mode === 'open' || (myPart && !myPart.paid));
  const payBtn = h('button', { class: 'btn pri', type: 'button' }, ic('hand-coins'), x.mode === 'list' ? 'Pay my part' : 'Pay in');
  payBtn.addEventListener('click', async () => {
    const p = await prepare('chip', { id: x.id, amount: amount.value || '0' }, payBtn, err); if (!p) return;
    confirmDialog(p, [['Shared payment', h('span', { class: 'mono', text: shortId(p.split) })], ['Goes to', nameOf(x.to)], ['Memo', p.memo], ['You pay', p.amountText, 'strong'], ['Still missing after this', xpc(p.left)]], () => { toast('Paid in'); go('shared'); });
  });
  const cancelBtn = x.status === 'open' && x.creator.address === me ? h('button', { class: 'btn danger', type: 'button' }, ic('x'), 'Cancel and refund') : null;
  cancelBtn?.addEventListener('click', async () => {
    const p = await prepare('unsplit', { id: x.id }, cancelBtn, err); if (!p) return;
    confirmDialog(p, [['Shared payment', h('span', { class: 'mono', text: shortId(p.split) })], ['Refunded to payers', p.refundText, 'strong']], () => { toast('Cancelled. Everyone gets their money back.'); go('shared'); });
  });
  const payers = x.mode === 'list'
    ? h('table', {}, h('thead', {}, h('tr', {}, h('th', { text: 'Payer' }), h('th', { class: 'r', text: 'Part' }), h('th', { class: 'r', text: 'Paid' }))), h('tbody', {}, x.parts.map((p) => h('tr', {}, h('td', { class: 'mono', text: nameOf(p) }), h('td', { class: 'r', text: xpc(p.amount) }), h('td', { class: 'r' }, p.paid ? badge('Paid', 'ok', 'check') : badge('Not yet', ''))))))
    : x.paid.length ? h('table', {}, h('thead', {}, h('tr', {}, h('th', { text: 'Paid in by' }), h('th', { class: 'r', text: 'Amount' }))), h('tbody', {}, x.paid.map((p) => h('tr', {}, h('td', { class: 'mono', text: nameOf(p) }), h('td', { class: 'r', text: xpc(p.amount) })))))
      : empty('users', 'Nobody has paid in yet.');
  clear(body).append(h('div', { class: 'stack' },
    h('div', { class: 'row' }, h('div', { class: 'grow' }, h('div', { style: 'font-size:15px;font-weight:500', text: x.memo || 'Shared payment' }), h('div', { class: 'note', text: `${x.mode === 'list' ? 'Fixed list of payers' : 'Anyone can pay in'} · until ${when(x.until)}` })), splitStatus(x)),
    splitProgress(x),
    facts([['Goes to', h('span', { class: 'mono', text: x.to.nick ? '@' + x.to.nick : x.to.address })], ['Opened by', h('span', { class: 'mono', text: nameOf(x.creator) })], ['Id', h('span', { class: 'mono', text: x.id })]]),
    h('div', { class: 'card' }, payers),
    canPay && x.mode === 'open' ? h('label', {}, `Amount (still missing ${xpc(x.goal - x.total)})`, amount) : null,
    canPay && x.mode === 'list' ? h('div', { class: 'note', text: `Your part: ${xpc(myPart.amount)}` }) : null,
    h('div', { class: 'note', text: 'If the goal is not reached by the deadline, everyone gets their money back automatically.' }),
    err));
  const foot = $modal.querySelector('.dlg');
  foot.append(h('div', { class: 'df' }, btn('Copy id', 'hash', () => copy(x.id, 'Id copied'), 'ghost'), h('span', { class: 'grow' }), cancelBtn, canPay ? payBtn : null, btn('Close', null, closeModal)));
}

PAGES.shared = async (w) => {
  w.append(pageHead('Shared payments', 'Collect money from several people into one payment. If the goal is not reached by the deadline, everyone is refunded automatically.',
    h('div', { class: 'row' }, btn('Open by id', 'search', () => {
      const i = h('input', { placeholder: 'Shared payment id', spellcheck: 'false', class: 'mono' });
      openModal(dialog('Open a shared payment', h('label', {}, 'Id', i), [btn('Cancel', null, closeModal), btn('Open', null, () => { const v = i.value.trim(); if (v) { closeModal(); splitDialog(v); } }, 'pri')])); i.focus();
    }, 'ghost'), btn('New shared payment', 'plus', () => newSplit(), 'pri'))));
  const body = h('div', {}, skeleton(4)); w.append(body);
  let list = [];
  try { list = await call('net.splits'); } catch (e) { clear(body).append(card(null, null, h('div', { class: 'bad-t', text: e.message }))); return; }
  const me = state.open;
  const toPay = list.filter((x) => x.status === 'open' && x.parts?.some((p) => p.address === me && !p.paid));
  const row = (x) => h('tr', { class: 'click', onclick: () => splitDialog(x.id) },
    h('td', {}, ic('users'), x.memo || 'Shared payment'),
    h('td', { class: 'mono dim', text: x.creator.address === me ? `to ${nameOf(x.to)}` : `from ${nameOf(x.creator)}` }),
    h('td', { style: 'width:220px' }, splitProgress(x)),
    h('td', { class: 'dim', text: x.status === 'open' ? `until ${when(x.until)}` : when(x.closed ?? x.until) }),
    h('td', {}, splitStatus(x)));
  const table = (l) => (l.length ? h('table', {}, h('thead', {}, h('tr', {}, h('th', { text: 'What' }), h('th', { text: 'Who' }), h('th', { text: 'Progress' }), h('th', { text: 'Time' }), h('th', { text: 'Status' }))), h('tbody', {}, l.map(row))) : empty('users', 'No shared payments yet. Open one to split a bill or collect for something together.'));
  clear(body).append(h('div', { class: 'stack' },
    toPay.length ? card('Waiting for your part', 'hand-coins', table(toPay), { pad: false }) : null,
    h('div', { class: 'grid g4' }, [['Collecting', list.filter((x) => x.status === 'open').length], ['Done', list.filter((x) => x.status === 'done').length], ['Opened by you', list.filter((x) => x.creator.address === me).length], ['Waiting for you', toPay.length]].map(([k, v]) => h('div', { class: 'card stat' }, h('div', { class: 'k', text: k }), h('div', { class: 'v', text: String(v) })))),
    card('All shared payments', 'users', table(list), { pad: false })));
};
async function newSplit() {
  const book = await call('contacts.list').catch(() => []);
  const to = h('input', { placeholder: 'Leave empty to collect for yourself, or @nick / x…', spellcheck: 'false', list: 'contacts-dl' });
  let mode = 'open';
  const goal = h('input', { inputmode: 'decimal', placeholder: '0.000', class: 'num' });
  const memo = h('input', { maxlength: 120, placeholder: 'Dinner on Friday' });
  const deadline = h('select', {}, [[1 / 24, '1 hour'], [1, '1 day'], [3, '3 days'], [7, '7 days'], [14, '14 days'], [30, '30 days'], [90, '90 days']].map(([d, l]) => h('option', { value: d, text: l, selected: d === 7 })));
  const rows = h('div', { class: 'stack', style: 'gap:6px' });
  const total = h('span', { class: 'note num' });
  const addRow = (who = '', amt = '') => {
    const w = h('input', { placeholder: '@nick or x…', value: who, spellcheck: 'false', list: 'contacts-dl' }), a = h('input', { placeholder: '0.000', value: amt, inputmode: 'decimal', class: 'num' });
    const r = h('div', { class: 'row', style: 'flex-wrap:nowrap' }, h('div', { class: 'grow' }, w), h('div', { style: 'width:120px' }, a), h('button', { class: 'btn icon ghost', type: 'button', 'aria-label': 'Remove', onclick: () => { r.remove(); sum(); } }, ic('x')));
    a.addEventListener('input', sum); rows.append(r); sum();
  };
  function sum() { const n = [...rows.querySelectorAll('input.num')].reduce((s, i) => s + (Number(i.value) || 0), 0); total.textContent = `Total ${n.toLocaleString('en-US', { maximumFractionDigits: 3 })} XPC`; }
  const listBox = h('div', { class: 'stack', style: 'gap:8px' }, rows, h('div', { class: 'row' }, btn('Add a payer', 'user-plus', () => addRow(), 'sm ghost'), h('span', { class: 'grow' }), total));
  const goalBox = h('label', {}, 'Goal, XPC', goal);
  const modeSeg = h('div', { class: 'seg' }, [['open', 'Anyone pays in'], ['list', 'Fixed list of payers']].map(([k, l]) => h('button', { type: 'button', class: k === mode ? 'on' : '', text: l, onclick: (e) => { mode = k; for (const b of modeSeg.children) b.classList.toggle('on', b === e.currentTarget); goalBox.hidden = k !== 'open'; listBox.hidden = k !== 'list'; if (k === 'list' && !rows.children.length) { addRow(); addRow(); } } })));
  listBox.hidden = true;
  const err = h('div', { class: 'err' });
  const b = h('button', { class: 'btn pri', type: 'button', text: 'Review' });
  b.addEventListener('click', async () => {
    const parts = mode === 'list' ? [...rows.children].map((r) => { const [w, a] = r.querySelectorAll('input'); return { who: w.value.trim(), amount: a.value.trim() }; }).filter((x) => x.who || x.amount) : null;
    const p = await prepare('split', { to: to.value.trim(), goal: goal.value, parts, memo: memo.value || null, until: Date.now() + Math.round(Number(deadline.value) * 86_400_000) }, b, err); if (!p) return;
    confirmDialog(p, [['Goes to', h('span', { class: 'mono', text: p.to === state.open ? 'you' : p.to })], ['Goal', p.goalText, 'strong'], ['Payers', p.parts ? p.parts.map((x) => `${x.who} ${x.amountText}`).join(', ') : 'anyone'], ['Deadline', when(p.until)], ['Memo', p.memo]], () => { toast('Shared payment opened'); go('shared'); });
  });
  openModal(dialog('New shared payment', [
    h('datalist', { id: 'contacts-dl' }, book.map((c) => h('option', { value: c.who, label: c.name }))),
    h('label', {}, 'Who gets the money', to), h('div', {}, modeSeg), goalBox, listBox,
    h('div', { class: 'grid g2e' }, h('label', {}, 'What for', memo), h('label', {}, 'Deadline', deadline)), err], [btn('Cancel', null, closeModal), b], { wide: true }));
  memo.focus();
}

// ── contacts: names for addresses, kept on this computer ──
PAGES.contacts = async (w) => {
  w.append(pageHead('Contacts', 'Names for the addresses you pay often. Kept only on this computer.', btn('Add contact', 'user-plus', () => editContact(), 'pri')));
  const q = h('input', { placeholder: 'Search contacts', spellcheck: 'false' });
  const body = h('div');
  w.append(h('div', { class: 'row' }, h('div', { style: 'width:320px' }, q)), card(null, null, body, { pad: false }));
  let list = await call('contacts.list');
  function draw() {
    const ql = q.value.trim().toLowerCase();
    const l = list.filter((c) => !ql || [c.name, c.who, c.note].some((v) => v?.toLowerCase().includes(ql)));
    clear(body).append(l.length ? h('table', {}, h('thead', {}, h('tr', {}, h('th', { text: 'Name' }), h('th', { text: 'Address' }), h('th', { text: 'Note' }), h('th', {}))),
      h('tbody', {}, l.map((c) => h('tr', { oncontextmenu: (e) => { e.preventDefault(); openMenu(e.clientX, e.clientY, [{ label: 'Send', icon: 'arrow-up-right', run: () => go('send', { to: c.who }) }, { label: 'Copy address', icon: 'copy', run: () => copy(c.who, 'Copied') }, { label: 'Edit', icon: 'pencil', run: () => editContact(c) }, '-', { label: 'Delete', icon: 'trash-2', danger: true, run: () => del(c) }]); } },
        h('td', {}, h('div', { class: 'asset' }, h('span', { class: 'av', text: c.name.slice(0, 1).toUpperCase() }), h('b', { text: c.name }))), h('td', { class: 'mono dim', text: c.who.startsWith('@') ? c.who : short(c.who), title: c.who }), h('td', { class: 'dim ell', text: c.note || '' }),
        h('td', { class: 'r' }, btn('Send', 'arrow-up-right', () => go('send', { to: c.who }), 'sm ghost'), h('button', { class: 'btn icon ghost', 'aria-label': 'More', onclick: (e) => menuAt(e.currentTarget, [{ label: 'Copy address', icon: 'copy', run: () => copy(c.who, 'Copied') }, { label: 'Edit', icon: 'pencil', run: () => editContact(c) }, '-', { label: 'Delete', icon: 'trash-2', danger: true, run: () => del(c) }]) }, ic('chevron-down'))))))) : empty('book-user', list.length ? 'No contact matches.' : 'No contacts yet. Add the people and services you pay often.'));
  }
  async function del(c) { list = await call('contacts.remove', { id: c.id }); toast('Contact deleted'); draw(); }
  q.addEventListener('input', draw);
  draw();
};
function editContact(c = null, presetWho = '') {
  const name = h('input', { value: c?.name ?? '', maxlength: 40, placeholder: 'Olena' }), who = h('input', { value: c?.who ?? presetWho, placeholder: '@nick or x…', spellcheck: 'false', class: 'mono' }), note = h('input', { value: c?.note ?? '', maxlength: 120, placeholder: 'Optional' });
  const err = h('div', { class: 'err' });
  openModal(dialog(c ? 'Edit contact' : 'Add contact', [h('label', {}, 'Name', name), h('label', {}, 'Address or nick', who), h('label', {}, 'Note', note), err],
    [btn('Cancel', null, closeModal), btn('Save', 'check', async () => { try { await call('contacts.save', { id: c?.id ?? null, name: name.value, who: who.value, note: note.value }); closeModal(); toast('Saved'); if (state.page === 'contacts') go('contacts'); } catch (e) { err.textContent = e.message; } }, 'pri')]));
  name.focus();
}

// ── payment requests (signed xchain:pay links) ──
function requestCard() {
  const amount = h('input', { inputmode: 'decimal', placeholder: '0.000', class: 'num' }), memo = h('input', { maxlength: 120, placeholder: 'Invoice 42' }), label = h('input', { maxlength: 64, placeholder: 'Your name or shop (optional)' });
  const exp = h('select', {}, [[0, 'Never'], [1, '1 day'], [7, '7 days'], [30, '30 days']].map(([d, l]) => h('option', { value: d, text: l, selected: d === 7 })));
  const out = h('div'); const err = h('div', { class: 'err' });
  const make = btn('Create request', 'link', async () => {
    err.textContent = '';
    try {
      const n = Math.round(Number(amount.value) * UNIT);
      if (!(n > 0)) throw new Error('Amount must be more than 0');
      const r = await call('invoice.make', { units: n, memo: memo.value, label: label.value, days: Number(exp.value) });
      const q = h('div', { class: 'qr' });
      try { q.innerHTML = window.QR.qrSvg(r.short, 168); } catch { q.hidden = true; } // our own encoder; the request is built from our own data
      clear(out).append(h('div', { class: 'row', style: 'gap:16px;align-items:flex-start;flex-wrap:nowrap;margin-top:6px' }, q, h('div', { class: 'stack grow', style: 'gap:8px' },
        h('div', { class: 'row' }, badge('Link signed by this account', 'ok', 'shield-check'), btn('Copy signed link', 'copy', () => copy(r.uri, 'Signed request copied'), 'sm'), btn('Copy short link', 'link', () => copy(r.short, 'Short request copied'), 'sm ghost')),
        h('div', { class: 'note', text: 'Send the signed link: the payer pastes it into Send and their wallet checks that it really comes from you. The QR code holds the short link without the signature, for paying in person.' }),
        h('div', { class: 'mono dim', style: 'font-size:11.5px;word-break:break-all', text: r.short }))));
    } catch (e) { err.textContent = e.message; }
  }, 'pri');
  return card('Request a payment', 'link', h('div', { class: 'form' }, h('div', { class: 'grid g2e' }, h('label', {}, 'Amount, XPC', amount), h('label', {}, 'Expires', exp)), h('div', { class: 'grid g2e' }, h('label', {}, 'What for (memo)', memo), h('label', {}, 'From', label)), err, h('div', { class: 'row' }, make), out));
}

PAGES.settings = async (w, args) => {
  let tab = args.tab ?? 'profile', query = '';
  w.append(pageHead('Settings', 'Everything is kept on this computer. Nothing here is sent to the network.'));
  const sub = h('div', { class: 'subnav' });
  const body = h('div', { class: 'stack' });
  w.append(h('div', { class: 'setwrap' }, sub, body));
  const [s0, info, o] = await Promise.all([call('settings.get'), call('app.info'), (cache.overview ? Promise.resolve(cache.overview) : call('net.overview').catch(() => null))]);
  let s = s0;
  const acc = curAcc();
  const sw = (on, fn) => { const b = h('button', { class: `switch ${on ? 'on' : ''}`, role: 'switch', 'aria-checked': String(on), type: 'button' }); b.addEventListener('click', () => { const v = !b.classList.contains('on'); b.classList.toggle('on', v); b.setAttribute('aria-checked', String(v)); fn(v); }); return b; };
  const sel = (opts, cur, fn) => { const e = h('select', {}, opts.map(([v, l]) => h('option', { value: String(v), text: l, selected: String(v) === String(cur) }))); e.addEventListener('change', () => fn(e.value)); return e; };
  const save = (patch) => call('settings.set', patch).then((n) => { s = n; toast('Saved'); }).catch((e) => toast(e.message));
  const look = getLook();
  const pref = (patch, redraw = false) => { setLook(patch); Object.assign(look, patch); toast('Saved'); if (redraw) shell(); };

  // each section: [key, group, title, icon, rows()] ; a row: [title, text, control]
  const SECTIONS = [
    ['profile', 'Account', 'Profile', 'wallet', () => {
      const name = h('input', { value: acc.name, maxlength: 40, style: 'width:220px' });
      return [
        ['Account name', 'Shown only on this computer.', [name, btn('Rename', 'check', async () => { try { await call('accounts.rename', { address: acc.address, name: name.value }); toast('Renamed'); shell(); } catch (e) { toast(e.message); } }, 'sm')]],
        ['Address', acc.address, copyBtn(acc.address, 'Address copied')],
        ['Nick', o?.nick ? `@${o.nick} points to this address.` : 'A short name people can send to instead of the address.', o?.nick ? [h('span', { class: 'mono', text: '@' + o.nick }), copyBtn('@' + o.nick, 'Nick copied')] : btn('Claim a nick', 'at-sign', () => go('nick'), 'sm')],
        ['Receive', 'Your QR code and payment requests.', btn('Open', 'qr-code', () => go('receive'), 'sm ghost')],
      ];
    }],
    ['backup', 'Account', 'Backup and recovery', 'key-round', () => {
      const pw = h('input', { type: 'password', autocomplete: 'current-password', placeholder: 'Password', style: 'width:200px' });
      const need = () => { if (!pw.value) { toast('Type the password first'); pw.focus(); return null; } return pw.value; };
      const show = (title, node) => openModal(dialog(title, [h('div', { class: 'warnbox', text: 'Nobody else should see this screen. Never type these words into a website or send them to anyone, including support.' }), node], [btn('Done', 'check', closeModal, 'pri')], { wide: true }));
      return [
        ['Password', 'Needed for everything in this section.', pw],
        ['Show the 24 words', 'The words restore this account on any computer. Write them on paper.', btn('Show', 'eye', async () => {
          const p = need(); if (!p) return;
          try { const words = await call('accounts.words', { address: acc.address, password: p }); pw.value = ''; show('Your 24 words', h('div', { class: 'words sel' }, words.map((x, i) => h('div', {}, h('span', { class: 'mut', text: `${i + 1}` }), ' ', x)))); } catch (e) { toast(e.message); }
        }, 'sm')],
        ['Show three backup parts', 'Any two of the three parts restore the account; one part alone reveals nothing. Keep them in different places.', btn('Show', 'split', async () => {
          const p = need(); if (!p) return;
          try {
            const parts = await call('accounts.parts', { address: acc.address, password: p }); pw.value = '';
            show('Three backup parts', h('div', { class: 'stack' }, parts.map((x) => h('div', {}, h('div', { class: 'k', style: 'margin-bottom:6px', text: `Part ${x.n} of 3` }), h('div', { class: 'words sel' }, x.words.map((wd, i) => h('div', {}, h('span', { class: 'mut', text: `${i + 1}` }), ' ', wd)))))));
          } catch (e) { toast(e.message); }
        }, 'sm')],
        ['Save a key file', 'An encrypted copy of the key, for a USB stick. It gets its own password.', btn('Save…', 'download', () => {
          const p = need(); if (!p) return;
          const fp = h('input', { type: 'password', autocomplete: 'new-password' }); const fe = h('div', { class: 'err' });
          openModal(dialog('Key file', [h('div', { class: 'note', text: 'The key file needs its own password (10 or more characters). Keep that password apart from the file.' }), h('label', {}, 'Key file password', fp), fe],
            [btn('Cancel', null, closeModal), btn('Save…', 'download', async () => { try { const r = await call('accounts.keyFile', { address: acc.address, password: p, filePassword: fp.value }); closeModal(); pw.value = ''; if (r.saved) toast('Key file saved'); } catch (e) { fe.textContent = e.message; } }, 'pri')]));
          fp.focus();
        }, 'sm ghost')],
      ];
    }],
    ['password', 'Account', 'Password', 'lock', () => {
      const a = h('input', { type: 'password', autocomplete: 'current-password', placeholder: 'Current password', style: 'width:220px' });
      const b = h('input', { type: 'password', autocomplete: 'new-password', placeholder: 'New password', style: 'width:220px' });
      const c = h('input', { type: 'password', autocomplete: 'new-password', placeholder: 'New password again', style: 'width:220px' });
      return [
        ['Current password', null, a], ['New password', 'At least 10 characters. A few unrelated words are easy to remember and hard to guess.', b], ['Repeat it', null, c],
        ['Change the password', 'The key is encrypted again with the new password. The 24 words stay the same.', btn('Change', 'check', async () => {
          if (b.value !== c.value) { toast('The new passwords do not match'); return; }
          try { await call('accounts.changePassword', { address: acc.address, old: a.value, password: b.value }); a.value = b.value = c.value = ''; toast('Password changed'); } catch (e) { toast(e.message); }
        }, 'pri sm')],
      ];
    }],
    ['accounts', 'Account', 'Accounts', 'users', () => [
      ...state.accounts.map((x) => [x.name, short(x.address), x.address === state.open ? badge('Current', 'ok', 'check') : btn('Switch', 'repeat', () => call('accounts.lock'), 'sm ghost')]),
      ['Add an account', 'Create a new one or restore one from words, parts or a key file.', btn('Add', 'plus', () => call('accounts.lock').then(() => setTimeout(welcomeAdd, 50)), 'sm')],
      ['Remove this account from this computer', 'The coins stay on the network. Without a backup you will not get it back.', btn('Remove…', 'trash-2', () => {
        const p = h('input', { type: 'password', autocomplete: 'current-password' }); const e2 = h('div', { class: 'err' });
        openModal(dialog(`Remove ${acc.name}?`, [h('div', { class: 'warnbox', text: 'Make sure you have the 24 words, two backup parts or a key file. Without one of them this account is gone for good.' }), h('label', {}, 'Password', p), e2],
          [btn('Keep it', null, closeModal), btn('Remove', 'trash-2', async () => { try { await call('accounts.remove', { address: acc.address, password: p.value }); closeModal(); state.open = null; start(); } catch (e) { e2.textContent = e.message; } }, 'danger')]));
        p.focus();
      }, 'sm danger')],
    ]],

    ['lock', 'Security', 'Auto-lock', 'timer', () => [
      ['Lock after inactivity', 'The key is wiped from memory; the password opens it again.', sel([[1, '1 min'], [2, '2 min'], [5, '5 min'], [10, '10 min'], [15, '15 min'], [30, '30 min'], [60, '1 h'], [240, '4 h']], s.lockMinutes, (v) => save({ lockMinutes: Number(v) }))],
      ['Lock when the window is minimised', null, sw(s.lockOnMinimize, (v) => save({ lockOnMinimize: v }))],
      ['Lock when the computer locks or sleeps', 'Recommended.', sw(s.lockOnSleep, (v) => save({ lockOnSleep: v }))],
      ['Lock now', 'Shortcut: the lock button at the top right.', btn('Lock', 'lock', () => call('accounts.lock'), 'sm')],
    ]],
    ['signing', 'Security', 'Signing', 'shield-check', () => {
      const big = h('input', { inputmode: 'decimal', class: 'num', style: 'width:120px', value: s.bigPayment ? String(s.bigPayment / UNIT) : '', placeholder: 'Off' });
      big.addEventListener('change', () => save({ bigPayment: Math.round((Number(big.value) || 0) * UNIT) }));
      return [
        ['Ask for the password before every signature', 'Recommended. Without it, an open wallet signs after one click.', sw(s.askPassword, (v) => save({ askPassword: v }))],
        ['Warn about large payments', 'Payments from this amount (XPC) get an extra warning before signing. Empty: off.', big],
        ['Default undo window', 'How long a new payment can still be cancelled before it is sealed.', sel([[0, 'None'], [30, '30 seconds'], [300, '5 minutes'], [3600, '1 hour']], look.defaultHold ?? 0, (v) => pref({ defaultHold: Number(v) }))],
      ];
    }],
    ['privacy', 'Security', 'Privacy', 'eye-off', () => [
      ['Hide balances', 'Amounts are blurred until you point at them. Useful when sharing your screen.', sw(look.hideBal, (v) => pref({ hideBal: v }))],
      ['Clear copied text', 'Addresses and ids you copy are removed from the clipboard after a while.', sel([[0, 'Never'], [15, 'After 15 s'], [30, 'After 30 s'], [60, 'After 1 min'], [120, 'After 2 min']], s.clipboardClear, (v) => save({ clipboardClear: Number(v) }))],
      ['Memos are public', 'Everything written in a memo can be read by anyone on the network.', h('span', { class: 'dim', text: 'Info' })],
    ]],

    ['language', 'Preferences', 'Language and region', 'languages', () => [
      ['Language', 'The language of the wallet itself.', sel(LANGS, look.lang, (v) => pref({ lang: v }, true))],
      ['Time format', null, sel([['24', '24-hour'], ['12', '12-hour']], look.hour12 ? '12' : '24', (v) => pref({ hour12: v === '12' }, true))],
      ['Date format', null, sel([['en-GB', '13 Dec 2026'], ['en-US', 'Dec 13, 2026'], ['iso', '2026-12-13']], look.dateFmt ?? 'en-GB', (v) => pref({ dateFmt: v }, true))],
    ]],
    ['appearance', 'Preferences', 'Appearance', 'palette', () => {
      const chips = h('div', { class: 'chips' }, ACCENTS.map(([k, c]) => h('button', { class: `chip ${look.accent === k ? 'on' : ''}`, title: k, 'aria-label': k, style: `background:${c}`, onclick: (e) => { for (const x of chips.children) x.classList.toggle('on', x === e.currentTarget); pref({ accent: k }); } })));
      return [
        ['Theme', null, sel([['dark', 'Dark'], ['light', 'Light'], ['system', 'Same as the system']], look.theme, (v) => pref({ theme: v }))],
        ['Accent colour', 'For buttons, highlights and charts.', chips],
        ['Interface size', null, sel([[0.9, '90%'], [1, '100%'], [1.1, '110%'], [1.25, '125%']], look.zoom, (v) => pref({ zoom: Number(v) }))],
        ['Compact rows', 'Tighter tables, more on screen.', sw(look.compact, (v) => pref({ compact: v }))],
        ['Reduce motion', 'Turn off transitions and small animations.', sw(look.still, (v) => pref({ still: v }))],
      ];
    }],
    ['notifications', 'Preferences', 'Notifications', 'bell', () => [
      ['Incoming payments', 'When someone sends you XPC.', sw(s.notifyIncoming, (v) => save({ notifyIncoming: v }))],
      ['My payments are final', 'When a payment you sent gets into a seal.', sw(s.notifyFinal, (v) => save({ notifyFinal: v }))],
      ['Shared payments', 'When one waits for your part, or one you are in is done or refunded.', sw(s.notifyShared, (v) => save({ notifyShared: v }))],
      ['Test', 'System notifications show only while the wallet window is in the background.', btn('Send a test', 'bell', () => { toast('This is how a notification looks'); call('app.notify', { title: 'xchain Wallet', body: 'Notifications are on.' }); }, 'sm ghost')],
    ]],
    ['behaviour', 'Preferences', 'Behaviour', 'monitor', () => [
      ['Start page', 'What opens after you unlock.', sel(['overview', 'wallet', 'transactions', 'send', 'receive', 'shared', 'staking', 'network'].map((k) => [k, TITLES[k]]), look.startPage ?? 'overview', (v) => pref({ startPage: v }))],
      ['Open at sign-in', 'Start the wallet when you sign in to the computer. It opens locked.', sw(s.openAtLogin, async (v) => { try { await call('app.loginItem', { on: v }); toast('Saved'); } catch (e) { toast(e.message); } })],
      ['Keyboard shortcuts', 'Ctrl K: command palette. S send, R receive, T transactions, O overview, P shared payments, C contacts, N network, E explorer, comma: settings.', h('kbd', { text: 'Ctrl K' })],
    ]],

    ['nodes', 'Network', 'Nodes', 'server', () => {
      const nodes = h('textarea', { spellcheck: 'false', rows: 4, style: 'width:100%' }); nodes.value = s.nodes.join('\n');
      const st = state.status;
      // own node: a line that refreshes while this tab is open
      const own = h('span', { text: '…' });
      const wipe = btn('Delete its data', 'trash-2', async () => { if (!confirm(tr('Delete the node\'s data? It is downloaded again when the node runs.'))) return; try { await call('node.wipe'); toast('Deleted'); tick(); } catch (e) { toast(e.message); } }, 'sm ghost');
      const mb = (n) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.round(n / 1e6)} MB`);
      async function tick() {
        if (!own.isConnected && own.dataset.t) return;
        own.dataset.t = '1';
        try {
          const n = await call('node.state');
          const dl = n.runtime?.downloading ? `${tr('Downloading Node.js')} ${mb(n.runtime.got)}${n.runtime.total ? ` ${tr('of')} ${mb(n.runtime.total)}` : ''}` : null;
          own.textContent = dl ? dl
            : !n.on ? tr('Off') + (n.disk ? ` · ${mb(n.disk)} ${tr('kept')}` : '')
            : n.error && !n.running ? n.error
            : !n.height ? tr('Starting…')
            : `${n.synced ? tr('In step') : tr('Catching up')} · ${tr('seal')} #${n.height.toLocaleString('en-US')}${n.network && !n.synced ? ` ${tr('of')} #${n.network.toLocaleString('en-US')}` : ''} · ${n.peers} ${tr(n.peers === 1 ? 'peer' : 'peers')} · ${mb(n.disk)}`;
          own.className = n.on && n.synced ? 'ok-t' : n.error ? 'bad-t' : '';
          wipe.hidden = !n.disk;
        } catch (e) { own.textContent = e.message; }
        setTimeout(tick, 3000);
      }
      setTimeout(tick, 0);
      return [
        ['Run a node on this computer', 'It downloads the whole chain once and checks every seal itself; the wallet then asks it first. It takes disk space and traffic, so it is off unless you turn it on. It only watches the network: it is not a validator.', sw(s.embeddedNode, (v) => save({ embeddedNode: v }))],
        h('div', { class: 'setrow' }, h('div', { class: 't' }, h('b', { text: 'Own node' }), own), h('div', { class: 'ctl' }, wipe)),
        ...(st?.nodes ?? []).map((n) => [n.url.replace(/^https?:\/\//, ''), n.ok ? `Seal #${(n.height ?? 0).toLocaleString('en-US')}${n.ms != null ? ` · ${n.ms} ms` : ''}${n.behind ? ` · ${n.behind} behind` : ''}` : (n.error || 'Not answering'), badge(n.ok ? 'Answering' : 'Down', n.ok ? 'ok' : 'bad', n.ok ? 'circle-check' : 'triangle-alert')]),
        h('div', { class: 'setrow', style: 'display:block' }, h('div', { class: 't', style: 'margin-bottom:8px' }, h('b', { text: 'Node list' }), h('span', { text: 'One address per line. With two or more, every balance, nick and payment is cross-checked.' })), nodes,
          h('div', { class: 'row', style: 'margin-top:10px' }, btn('Save nodes', 'check', async () => { try { const l = nodes.value.split(/\s+/).filter(Boolean); await call('net.setNodes', { nodes: l }); s.nodes = l; toast('Saved'); refreshBar(); } catch (e) { toast(e.message); } }, 'pri sm'), btn('Use default', 'rotate-ccw', () => { nodes.value = info.defaultNodes.join('\n'); }, 'ghost sm'))),
      ];
    }],
    ['chain', 'Network', 'Network info', 'activity', () => [
      ['Network', netLabel(), null],
      ['Chain id', null, h('span', { class: 'mono dim', text: shortId(state.chainId ?? '') || '—' })],
      ['Seal height', null, h('span', { class: 'mono dim', text: state.status?.height ? `#${state.status.height.toLocaleString('en-US')}` : '—' })],
      ['Network status', 'Validators, nodes and the chain.', btn('Open', 'activity', () => go('network'), 'sm ghost')],
    ]],

    ['swaps', 'Network', 'Swaps', 'arrow-right-left', () => {
      const nets = Object.keys(s.btcDefaults ?? {});
      const inputs = Object.fromEntries(nets.map((n) => { const i = h('input', { spellcheck: 'false', class: 'mono', placeholder: s.btcDefaults[n], style: 'width:100%' }); i.value = s.btcApi?.[n] ?? ''; return [n, i]; }));
      const ethRows = Object.entries(s.ethDefaults ?? {}).map(([n, d]) => {
        const rpc = h('input', { spellcheck: 'false', class: 'mono', placeholder: d.rpc, style: 'width:100%' }); rpc.value = s.ethRpc?.[n] ?? '';
        const con = h('input', { spellcheck: 'false', class: 'mono', placeholder: d.contract || '0x…', style: 'width:100%' }); con.value = s.ethContract?.[n] ?? '';
        return h('div', { class: 'setrow', style: 'display:block' }, h('div', { class: 't', style: 'margin-bottom:8px' }, h('b', { text: d.label }), h('span', { text: 'The Ethereum node (empty: the public one shown in grey) and the address of the swap contract on this network. The node only reads the chain and sends signed transactions; it never sees a key.' })),
          h('div', { class: 'stack', style: 'gap:6px' }, h('label', {}, 'Ethereum node', rpc), h('label', {}, 'Swap contract', con)),
          h('div', { class: 'row', style: 'margin-top:10px' }, btn('Save', 'check', () => save({ ethRpc: { ...(s.ethRpc ?? {}), [n]: rpc.value.trim() }, ethContract: { ...(s.ethContract ?? {}), [n]: con.value.trim() } }), 'pri sm')));
      });
      // rarely needed: test networks and data sources, folded away
      const adv = h('details', { class: 'adv' }, h('summary', { text: 'Advanced' }),
        h('div', { class: 'setrow' }, h('div', { class: 't' }, h('b', { text: 'Show test networks' }), h('span', { text: 'Bitcoin signet and testnet4, Ethereum Sepolia: coins there are worthless. Only for trying swaps out.' })), h('div', { class: 'ctl' }, sw(s.swapTestNets, (v) => save({ swapTestNets: v })))),
        h('div', { class: 'setrow', style: 'display:block' }, h('div', { class: 't', style: 'margin-bottom:8px' }, h('b', { text: 'Bitcoin data source' }), h('span', { text: 'An Esplora API (the one mempool.space runs, or your own). Empty: the default shown in grey. It only reads the chain and sends signed transactions; it never sees a key.' })),
          h('div', { class: 'stack', style: 'gap:6px' }, nets.map((n) => h('label', {}, n, inputs[n]))),
          h('div', { class: 'row', style: 'margin-top:10px' }, btn('Save', 'check', () => save({ btcApi: Object.fromEntries(nets.map((n) => [n, inputs[n].value.trim()])) }), 'pri sm'))),
        ...ethRows);
      return [
        ['Swaps', 'Your swaps and their steps.', btn('Open', 'arrow-right-left', () => go('swap'), 'sm ghost')],
        adv,
      ];
    }],
    ['contactsSet', 'Data', 'Contacts', 'book-user', () => [
      ['Contacts', 'Names for addresses you pay often.', btn('Open contacts', 'book-user', () => go('contacts'), 'sm')],
      ['Add a contact', null, btn('Add', 'user-plus', () => editContact(), 'sm ghost')],
    ]],
    ['export', 'Data', 'Export', 'file-down', () => [
      ['Transaction history', 'A CSV file for a spreadsheet or your accountant: date, type, amount, from, to, memo, id, status.', btn('Export CSV…', 'file-down', () => exportCsv(), 'sm')],
    ]],
    ['storage', 'Data', 'Storage', 'folder-open', () => [
      ['Data folder', info.data, btn('Open folder', 'folder-open', () => call('app.openData'), 'sm ghost')],
      ['Reset settings', 'Back to the defaults. Accounts, contacts and nodes are kept.', btn('Reset', 'rotate-ccw', async () => { s = await call('settings.reset'); localStorage.removeItem('look'); applyLook(); toast('Settings reset'); shell(); }, 'sm ghost')],
    ]],

    ['about', 'Help', 'About', 'info', () => [
      ['Version', null, h('span', { class: 'mono dim', text: info.version })],
      ['System', null, h('span', { class: 'dim', text: info.platform })],
      ['License', 'Open source.', h('span', { class: 'dim', text: 'Apache-2.0' })],
      ['Fonts and icons', 'Geist and Geist Mono (SIL Open Font License), Lucide icons (ISC).', null],
      ['Website', null, btn('xchaincorex.com', 'external-link', () => window.open('https://xchaincorex.com'), 'sm ghost')],
      ['Source code', null, btn('GitHub', 'external-link', () => window.open('https://github.com/tutu4881/xchain-node'), 'sm ghost')],
    ]],
  ];

  const mkRow = (r) => (r instanceof Node ? r : h('div', { class: 'setrow' }, h('div', { class: 't' }, h('b', { text: r[0] }), r[1] ? h('span', { class: r[1].length > 60 && /^x[0-9a-f]{48}$/.test(r[1]) ? 'mono' : '', text: r[1] }) : null), r[2] != null ? h('div', { class: 'ctl' }, r[2]) : null));
  function draw() {
    const search = h('input', { placeholder: 'Search settings', value: query, spellcheck: 'false' });
    search.addEventListener('input', () => { query = search.value; drawBody(); });
    let g = null;
    clear(sub).append(search, ...SECTIONS.flatMap(([k, grp, title, icon]) => [grp !== g ? h('div', { class: 'gh', text: (g = grp) }) : null, h('button', { class: k === tab && !query ? 'on' : '', 'data-k': k, onclick: () => { tab = k; query = ''; draw(); } }, ic(icon), title)].filter(Boolean)));
    drawBody();
    if (query) { search.focus(); search.setSelectionRange(query.length, query.length); }
  }
  function drawBody() {
    clear(body);
    for (const b of sub.querySelectorAll('button')) b.classList.toggle('on', !query && b.dataset.k === tab);
    if (query) {
      const q = query.trim().toLowerCase();
      let n = 0;
      for (const [, , title, icon, rows] of SECTIONS) {
        const hit = rows().filter((r) => !(r instanceof Node) && [r[0], r[1]].some((x) => x && tr(x).toLowerCase().includes(q)));
        if (hit.length) { n += hit.length; body.append(card(title, icon, hit.map(mkRow), { pad: false })); }
      }
      if (!n) body.append(card(null, null, empty('search', 'No setting matches.')));
      return;
    }
    const [, , title, icon, rows] = SECTIONS.find((x) => x[0] === tab) ?? SECTIONS[0];
    body.append(card(title, icon, rows().filter(Boolean).map(mkRow), { pad: false }));
  }
  draw();
};

async function exportCsv() {
  try {
    const items = await call('net.history', { limit: 1000 });
    const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const lines = [['date', 'type', 'direction', 'amount_xpc', 'from', 'to', 'memo', 'id', 'status'].join(',')];
    for (const i of items) lines.push([new Date(i.time).toISOString(), i.kind, i.dir, (i.amount / UNIT).toFixed(3), i.fromNick ? '@' + i.fromNick : i.from ?? '', i.toNick ? '@' + i.toNick : i.to ?? '', i.memo ?? '', i.id, i.state].map(q).join(','));
    const r = await call('app.exportCsv', { text: lines.join('\r\n') + '\r\n', name: `xchain-${curAcc().name.replace(/[^\w-]+/g, '_')}-${new Date().toISOString().slice(0, 10)}.csv` });
    if (r.saved) toast(`Exported ${items.length} transactions`);
  } catch (e) { toast(e.message); }
}

// ── look (kept on this computer, in the window's own storage) ──
const LANGS = [['en', 'English'], ['uk', 'Українська'], ['es', 'Español'], ['pt', 'Português'], ['de', 'Deutsch'], ['fr', 'Français'], ['it', 'Italiano'], ['pl', 'Polski'], ['nl', 'Nederlands'],
  ['tr', 'Türkçe'], ['cs', 'Čeština'], ['ro', 'Română'], ['id', 'Bahasa Indonesia'], ['vi', 'Tiếng Việt'], ['zh', '中文（简体）'], ['ja', '日本語'], ['ko', '한국어'], ['hi', 'हिन्दी']].filter(([k]) => k === 'en' || window.I18N?.[k]);
const ACCENTS = [['silver', '#c2c7ce'], ['blue', '#7aa7e8'], ['green', '#5cc79a'], ['amber', '#e0b45a'], ['violet', '#a99af0']];
const LOOK0 = { compact: false, still: false, theme: 'dark', accent: 'silver', zoom: 1, lang: 'en', hour12: false, dateFmt: 'en-GB', startPage: 'overview', hideBal: false, defaultHold: 0 };
function getLook() { try { return { ...LOOK0, ...JSON.parse(localStorage.getItem('look') || '{}') }; } catch { return { ...LOOK0 }; } }
function setLook(p) { const l = { ...getLook(), ...p }; localStorage.setItem('look', JSON.stringify(l)); applyLook(); }
const sysLight = window.matchMedia('(prefers-color-scheme: light)');
sysLight.addEventListener('change', () => applyLook());
function applyLook() {
  const l = getLook(), c = document.documentElement.classList;
  c.toggle('compact', !!l.compact); c.toggle('still', !!l.still); c.toggle('hide-bal', !!l.hideBal);
  c.toggle('light', l.theme === 'light' || (l.theme === 'system' && sysLight.matches));
  for (const [k] of ACCENTS) c.toggle(`acc-${k}`, l.accent === k);
  document.documentElement.style.setProperty('--zoom', String([0.9, 1, 1.1, 1.25].includes(Number(l.zoom)) ? l.zoom : 1));
  LANG = I18N[l.lang] ? l.lang : 'en';
  document.documentElement.lang = LANG;
}

applyLook();
start().catch((e) => { clear($app).append(h('div', { class: 'center' }, h('div', { class: 'card cb bad-t', text: e.message }))); });
