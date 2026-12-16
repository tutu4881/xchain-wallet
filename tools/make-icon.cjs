// Draws build/icon.png (1024 px) from the wallet's mark: npx electron tools/make-icon.cjs, then python tools/make-icon.py
const { app, BrowserWindow } = require('electron');
const { writeFileSync } = require('node:fs');
const { join } = require('node:path');
const BG = '#0b0b0c';
const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="1024" height="1024">
<rect x="40" y="40" width="944" height="944" rx="210" fill="${BG}"/>
<g transform="translate(212 212) scale(6)" fill="#f4f4f5">
<path d="M50 0 L93.3 25 L93.3 75 L50 100 L6.7 75 L6.7 25 Z"/>
<path d="M50 0.8 C46 22, 34 47, 6.7 75 C35 66.5, 65 66.5, 93.3 75 C66 47, 54 22, 50 0.8 Z" fill="${BG}"/>
<path d="M50 24 L57.4 34.8 C52.4 34.2, 47.6 34.2, 42.6 34.8 Z"/>
<path d="M40.6 38.2 C46.8 37.2, 53.2 37.2, 59.4 38.2 L65 46.4 C55 44.6, 45 44.6, 35 46.4 Z"/>
<path d="M32.6 49.6 C44 47.6, 56 47.6, 67.4 49.6 L74.6 57.8 C58.4 54.6, 41.6 54.6, 25.4 57.8 Z"/>
</g></svg>`;
app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  const w = new BrowserWindow({ width: 1024, height: 1024, show: false, frame: false, transparent: true, webPreferences: { offscreen: true } });
  await w.loadURL('data:text/html,' + encodeURIComponent(`<html><body style="margin:0;background:transparent">${svg}</body></html>`));
  await new Promise((r) => setTimeout(r, 800));
  const img = await w.webContents.capturePage({ x: 0, y: 0, width: 1024, height: 1024 });
  writeFileSync(join(__dirname, '..', 'build', 'icon.png'), img.resize({ width: 1024, height: 1024 }).toPNG());
  app.quit();
});
