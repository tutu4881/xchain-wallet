// Development: drive a running wallet over the Chrome DevTools protocol (XCHAIN_WALLET_DEBUG_PORT).
//   node tools/drive.mjs <port> eval "<js>"       run JavaScript in the window, print the result
//   node tools/drive.mjs <port> shot <file.png>    save a screenshot of the window
//   node tools/drive.mjs <port> reload             load the screen code again
import { writeFileSync } from 'node:fs';
const [port, cmd, arg] = process.argv.slice(2);
setTimeout(() => { console.error("timed out"); process.exit(3); }, 60_000).unref();
const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
const page = list.find((t) => t.type === 'page' && t.url.startsWith('file:'));
if (!page) throw new Error('no wallet window');
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no; });
let n = 0; const wait = new Map();
ws.onmessage = (m) => { const j = JSON.parse(m.data); if (j.id && wait.has(j.id)) { wait.get(j.id)(j); wait.delete(j.id); } };
const send = (method, params = {}) => new Promise((ok) => { const id = ++n; wait.set(id, ok); ws.send(JSON.stringify({ id, method, params })); });
if (cmd === 'eval') {
  const r = await send('Runtime.evaluate', { expression: arg, awaitPromise: true, returnByValue: true });
  console.log(JSON.stringify(r.result?.result?.value ?? r.result?.exceptionDetails?.exception?.description ?? r, null, 1));
} else if (cmd === 'reload') {
  await send('Page.reload', { ignoreCache: true }); console.log('reloaded');
} else if (cmd === 'shot') {
  await send('Page.bringToFront');
  const r = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(arg, Buffer.from(r.result.data, 'base64')); console.log('saved', arg);
}
ws.close();
