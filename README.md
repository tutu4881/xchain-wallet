# xchain Wallet

The desktop wallet of [xchain](https://xchaincorex.com) for Windows, macOS and Linux.

- Send and receive XPC to an address or a `@nick`, with a payment note and an undo window you choose.
- Checks the chain itself: every balance and payment is checked against the validators' signatures on the seals
  (a light client from a checkpoint built into the app), so no node has to be believed.
- Stake with a validator; trade tokens with on-chain offers.
- Swap XPC with Bitcoin, and with Ether where the swap contract is deployed, person to person with hash locks: both
  sides happen, or both get their coins back after the deadline.
- Sign in to sites that use Sign in with xchain: paste the request code, or click an `xchain:` link.
- Optional own node: an observer node on your computer that the wallet asks first. Off unless you switch it on.
- 24 recovery words, a key file, or three parts of which any two restore the account. The key is kept encrypted with
  your password and never leaves the main process.

Downloads: https://xchaincorex.com/app (the files are the ones on this repository's Releases page, with their SHA-256).

## Build from source

Node.js 20 or newer.

```sh
npm ci
npm start              # run it
npm test               # the tests
npm run dist:win       # or dist:mac, dist:linux: installers in dist/
```

The release files are built by [.github/workflows/build.yml](.github/workflows/build.yml). The apps are not signed
with a paid Apple or Microsoft certificate; the download page explains how to open them the first time.

## Layout

| Path | What it is |
|---|---|
| `main.mjs`, `preload.cjs` | the main process: keys, signing, network; one narrow IPC channel to the window |
| `renderer/` | the window: sandboxed, no Node.js, a strict Content-Security-Policy; 18 languages in `renderer/lang/` |
| `src/` | accounts and vault, network and light client, actions, swaps (`btc.mjs`, `eth.mjs`, `swaps.mjs`), own node and its runtime |
| `core/` | code copied from the xchain node repository by `tools/sync-core.mjs`; fix it there, not here (`core/SOURCE.json` names the commit) |
| `contracts/` | `XchainHashLock.sol`, the Ethereum side of swaps, with its build and tests |
| `test/` | tests (`npm test`) |

The own node downloads the official Node.js runtime from nodejs.org on first use and accepts it only if its SHA-256
matches the value pinned in `src/runtime.mjs`.

## Security

Found a vulnerability? Please report it privately (Security tab, Report a vulnerability), not in a public issue.

## License

Apache License 2.0: see [LICENSE](LICENSE) and [NOTICE](NOTICE). Copyright 2026 xchain contributors.
