// A small QR code encoder (byte mode, error correction level M, versions 1–10), no dependencies.
// qrMatrix(text) → array of rows of booleans (true = dark). Enough for an xchain address or a payment link.
'use strict';
(function () {
  const EC = [null, [10, [[1, 16]]], [16, [[1, 28]]], [26, [[1, 44]]], [18, [[2, 32]]], [24, [[2, 43]]], [16, [[4, 27]]], [18, [[4, 31]]], [22, [[2, 38], [2, 39]]], [22, [[3, 36], [2, 37]]], [26, [[4, 43], [1, 44]]]];
  const ALIGN = [null, [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]];

  const EXP = new Uint8Array(512), LOG = new Uint8Array(256);
  for (let i = 0, x = 1; i < 255; i++) { EXP[i] = x; LOG[x] = i; x <<= 1; if (x & 256) x ^= 0x11d; }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
  const mul = (a, b) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);
  function rsGen(n) {
    let g = [1];
    for (let i = 0; i < n; i++) {
      const next = new Array(g.length + 1).fill(0);
      for (let j = 0; j < g.length; j++) { next[j] ^= g[j]; next[j + 1] ^= mul(g[j], EXP[i]); }
      g = next;
    }
    return g;
  }
  function rsRem(data, n) {
    const g = rsGen(n), r = new Array(n).fill(0);
    for (const d of data) {
      const f = d ^ r.shift(); r.push(0);
      for (let i = 0; i < n; i++) r[i] ^= mul(g[i + 1], f);
    }
    return r;
  }

  function encode(bytes) {
    let v = 1;
    for (; v <= 10; v++) {
      const cap = EC[v][1].reduce((s, [n, k]) => s + n * k, 0);
      if (4 + (v < 10 ? 8 : 16) + bytes.length * 8 <= cap * 8) break;
    }
    if (v > 10) throw new Error('too long for a QR code here');
    const [ecLen, groups] = EC[v];
    const cap = groups.reduce((s, [n, k]) => s + n * k, 0);
    const bits = [];
    const put = (val, len) => { for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1); };
    put(4, 4); put(bytes.length, v < 10 ? 8 : 16);
    for (const b of bytes) put(b, 8);
    put(0, Math.min(4, cap * 8 - bits.length));
    while (bits.length % 8) bits.push(0);
    const data = [];
    for (let i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i, i + 8).join(''), 2));
    for (let p = 0; data.length < cap; p ^= 1) data.push(p ? 0x11 : 0xec);
    const blocks = [];
    let at = 0;
    for (const [n, k] of groups) for (let i = 0; i < n; i++) { const d = data.slice(at, at + k); at += k; blocks.push({ d, e: rsRem(d, ecLen) }); }
    const out = [];
    const maxK = Math.max(...blocks.map((b) => b.d.length));
    for (let i = 0; i < maxK; i++) for (const b of blocks) if (i < b.d.length) out.push(b.d[i]);
    for (let i = 0; i < ecLen; i++) for (const b of blocks) out.push(b.e[i]);
    return { v, codewords: out };
  }

  function qrMatrix(text) {
    const bytes = Array.from(new TextEncoder().encode(String(text)));
    const { v, codewords } = encode(bytes);
    const size = 17 + 4 * v;
    const m = Array.from({ length: size }, () => new Array(size).fill(null));
    const fn = Array.from({ length: size }, () => new Array(size).fill(false));
    const set = (r, c, d) => { m[r][c] = d; fn[r][c] = true; };
    const finder = (r0, c0) => {
      for (let r = -1; r <= 7; r++) for (let c = -1; c <= 7; c++) {
        const R = r0 + r, C = c0 + c;
        if (R < 0 || C < 0 || R >= size || C >= size) continue;
        const ring = Math.max(Math.abs(r - 3), Math.abs(c - 3));
        set(R, C, ring !== 2 && ring !== 4);
      }
    };
    finder(0, 0); finder(0, size - 7); finder(size - 7, 0);
    for (let i = 8; i < size - 8; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
    const al = ALIGN[v];
    for (const r of al) for (const c of al) {
      if ((r === 6 && c === 6) || (r === 6 && c === al[al.length - 1]) || (r === al[al.length - 1] && c === 6)) continue;
      for (let y = -2; y <= 2; y++) for (let x = -2; x <= 2; x++) set(r + y, c + x, Math.max(Math.abs(y), Math.abs(x)) !== 1);
    }
    set(size - 8, 8, true); // the dark module
    for (let i = 0; i < 9; i++) { if (!fn[8][i]) set(8, i, false); if (!fn[i][8]) set(i, 8, false); }
    for (let i = 0; i < 8; i++) { if (!fn[8][size - 1 - i]) set(8, size - 1 - i, false); if (!fn[size - 1 - i][8]) set(size - 1 - i, 8, false); }
    if (v >= 7) {
      let rem = v; for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
      const vb = (v << 12) | rem;
      for (let i = 0; i < 18; i++) { const d = ((vb >>> i) & 1) === 1; set(size - 11 + (i % 3), Math.floor(i / 3), d); set(Math.floor(i / 3), size - 11 + (i % 3), d); }
    }
    // data, in the zigzag order
    const bitsOut = [];
    for (const cw of codewords) for (let i = 7; i >= 0; i--) bitsOut.push((cw >>> i) & 1);
    let k = 0;
    for (let right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (let vert = 0; vert < size; vert++) for (let j = 0; j < 2; j++) {
        const c = right - j, up = ((right + 1) & 2) === 0, r = up ? size - 1 - vert : vert;
        if (fn[r][c]) continue;
        m[r][c] = k < bitsOut.length ? bitsOut[k] === 1 : false; k++;
      }
    }
    const MASKS = [(r, c) => (r + c) % 2 === 0, (r) => r % 2 === 0, (_r, c) => c % 3 === 0, (r, c) => (r + c) % 3 === 0, (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0, (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0, (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0, (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0];
    function withMask(mi) {
      const g = m.map((row, r) => row.map((d, c) => (fn[r][c] ? d : d !== MASKS[mi](r, c))));
      let data = (0 << 3) | mi; // level M = 00
      let rem = data; for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
      const bitsF = ((data << 10) | rem) ^ 0x5412;
      const b = (i) => ((bitsF >>> i) & 1) === 1;
      for (let i = 0; i <= 5; i++) g[i][8] = b(i);
      g[7][8] = b(6); g[8][8] = b(7); g[8][7] = b(8);
      for (let i = 9; i < 15; i++) g[8][14 - i] = b(i);
      for (let i = 0; i < 8; i++) g[8][size - 1 - i] = b(i);
      for (let i = 8; i < 15; i++) g[size - 15 + i][8] = b(i);
      g[size - 8][8] = true;
      return g;
    }
    function penalty(g) {
      let p = 0;
      for (let pass = 0; pass < 2; pass++) for (let a = 0; a < size; a++) {
        let run = 1;
        for (let b = 1; b < size; b++) {
          const cur = pass ? g[b][a] : g[a][b], prev = pass ? g[b - 1][a] : g[a][b - 1];
          if (cur === prev) { run++; if (b === size - 1 && run >= 5) p += run - 2; } else { if (run >= 5) p += run - 2; run = 1; }
        }
      }
      for (let r = 0; r < size - 1; r++) for (let c = 0; c < size - 1; c++) { const d = g[r][c]; if (d === g[r][c + 1] && d === g[r + 1][c] && d === g[r + 1][c + 1]) p += 3; }
      const pat = [true, false, true, true, true, false, true, false, false, false, false];
      for (let r = 0; r < size; r++) for (let c = 0; c <= size - 11; c++) for (const rev of [false, true]) {
        let row = true, col = true;
        for (let i = 0; i < 11; i++) { const want = rev ? pat[10 - i] : pat[i]; if (g[r][c + i] !== want) row = false; if (g[c + i][r] !== want) col = false; }
        if (row) p += 40; if (col) p += 40;
      }
      const dark = g.reduce((s, row) => s + row.filter(Boolean).length, 0);
      p += Math.floor(Math.abs((dark * 100) / (size * size) - 50) / 5) * 10;
      return p;
    }
    let best = null;
    for (let mi = 0; mi < 8; mi++) { const g = withMask(mi), pen = penalty(g); if (!best || pen < best.pen) best = { g, pen }; }
    return best.g;
  }

  // <svg> markup for a matrix, with a quiet zone of 4 modules.
  function qrSvg(text, px = 220) {
    const g = qrMatrix(text), n = g.length + 8;
    let d = '';
    g.forEach((row, r) => row.forEach((on, c) => { if (on) d += `M${c + 4} ${r + 4}h1v1h-1z`; }));
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n} ${n}" width="${px}" height="${px}" shape-rendering="crispEdges" role="img" aria-label="QR code"><rect width="${n}" height="${n}" fill="#fff"/><path d="${d}" fill="#000"/></svg>`;
  }
  const api = { qrMatrix, qrSvg };
  if (typeof module !== 'undefined') module.exports = api; else window.QR = api;
})();
