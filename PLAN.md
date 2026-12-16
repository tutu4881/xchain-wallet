# xchain Wallet — plan

A desktop wallet for xchain (Windows, macOS, Linux). Public beta and open code (Apache-2.0) on 1 January 2027.
Focus: what it can do and how safe it is. Design: simple and professional, no decoration for its own sake.

## Principles

1. **Keys never leave the main process.** The window (renderer) is only a screen: sandboxed, no Node.js, a strict
   Content-Security-Policy, no remote content, no `eval`. It asks the main process for figures and for actions through
   a narrow, typed IPC list. The 24 words are shown once, at creation, and never again unless the password is typed.
2. **Nothing is signed without a confirmation screen** that shows exactly what is signed: recipient (nick and full
   address), amount, fee, memo, hold, and how many nodes agree on the nick's address. Sign-in requests show the site's
   domain as the wallet sees it, not as the site claims.
3. **The wallet does not trust one node.** It asks several nodes and compares (balances, nick → address, finality);
   checks seals and validator signatures itself (light client from a pinned checkpoint); pins the mainnet id.
   Its own embedded node, when on, is the first node it asks.
4. **Encrypted at rest.** Each account is a key box (the same format as the web and console wallets, so a key moves
   between them), written atomically with owner-only permissions. Auto-lock after inactivity (default 10 min) and on
   system sleep/lock. Wrong-password back-off.
5. **Updates only with the release signature.** The app reads a signed manifest (the same release key as nodes and the
   console wallet), checks SHA-384 of the installer, shows what is new, and installs only when the person agrees.
6. **Zero runtime dependencies** besides Electron itself. The chain code (SDK, crypto, light client, trust) is copied
   from the xchain repository by `tools/sync-core.mjs`, with the source commit recorded.

## Architecture

```
main.mjs            app lifecycle, window, security settings, xchain:// protocol, auto-lock
src/vault.mjs       accounts on disk: create, restore, lock/unlock, key files, backup checks
src/net.mjs         nodes: list, cross-check (core/app/cc-trust), light client (core/app/cc-light), embedded node first
src/actions.mjs     everything that signs: send, undo, nick, stake/unstake, offers, sign-in; each needs a confirmed request
src/ipc.mjs         the only door between window and main: a fixed list of calls, inputs validated
src/node.mjs        embedded node: start/stop the xchain node (Electron's own Node.js), data in the app folder
src/update.mjs      signed update check
preload.cjs         exposes window.wallet.* (the IPC list) and nothing else
renderer/           index.html, app.js, style.css — plain HTML/JS, no framework
core/               copied from xchain: sdk/xchain.mjs, sdk/xcrypto.mjs, sdk/msg.mjs, sdk/mlkem.mjs, app/cc-light.mjs, app/cc-trust.mjs, app/cc-checkpoint.mjs
```

## Version 1 (1 January 2027)

- Accounts: create (words shown once + check of 3 words), restore from 24 words / two backup parts / key file,
  several accounts, rename, remove (with password), export key file.
- Overview: XPC balance (free, held, staked), tokens, network status (height, last seal, nodes agreeing).
- History: transfers in and out, memos, status (pending / final), receipt check.
- Send: to @nick or address, amount, memo, optional hold (undo window); confirmation screen; undo while held.
- Receive: address, nick, QR code, copy.
- Nick: check, claim (fee and work shown).
- Delegation: validators list (stake, commission, turns/misses), stake, unstake (14-day unbond shown), rewards.
- Exchange: open offers XPC ⇄ tokens, take, make (give/want/days), cancel own.
- Sign in with xchain: `xchain://login?...` links and a local confirm; shows the domain; signs the login proof.
- Embedded node: on/off; follows the network, serves the wallet first; shows height and peers. Not a validator.
- Settings: nodes (add/remove, status), auto-lock time, about (version, build, release key fingerprint).
- Updates: signed check, manual install.
- English first; the text lives in one table so the 11 site languages can follow.

## Builds

- Windows: NSIS installer (x64). macOS: dmg (x64 + arm64), not notarised: first open with right-click → Open.
  Linux: AppImage + deb. Not code-signed for now (owner's decision); the release signature proves the files.
- macOS builds need a Mac: GitHub Actions macOS runner.

## Timeline

| Dates | Work |
|---|---|
| 13–16 Dec | skeleton, security settings, vault (create/restore/lock), overview, history, send/receive |
| 17–20 Dec | nicks, delegation, exchange, confirmation screens for all of them |
| 21–24 Dec | sign in with xchain, embedded node, multi-node checks + light client in the UI |
| 25–28 Dec | signed updates, builds for 3 systems, own audit of the app |
| 29–31 Dec | beta with a few people, fixes, release signed by the owner |
| 1 Jan | public: download page, code on GitHub (Apache-2.0) |

## Later

Phone (Android, then iOS), Windows Hello / Touch ID unlock, hardware keys, messenger, 11 languages, code signing.
