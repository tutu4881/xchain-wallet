# Deploying XchainHashLock

The contract has no owner, no admin keys and no upgrades. Whoever deploys it has no special power over it; the
deploying account only pays the deployment fee once. Deploy on **Sepolia** first, test a swap there, and only then on
Ethereum mainnet.

## What you need

- A browser wallet (for example MetaMask) with an account you control.
- A little Sepolia ETH on it for the fee (from a Sepolia faucet). For mainnet: about 0.01 ETH, depending on fees.

## Deploy with Remix

1. Open https://remix.ethereum.org.
2. Create a file named exactly `XchainHashLock.sol` and paste the content of `contracts/XchainHashLock.sol`.
3. In "Solidity compiler": compiler **0.8.30**, open "Advanced configurations", optimization **on** with **200** runs,
   EVM version **cancun**. Press "Compile XchainHashLock.sol".
4. In "Deploy & run transactions": environment **Injected Provider – MetaMask**. Check that MetaMask shows
   **Sepolia**. Contract: `XchainHashLock`. Press **Deploy** and confirm in MetaMask.
5. When the transaction is confirmed, copy the contract address from "Deployed Contracts".

## Check it

From `xchain-wallet/contracts`:

```
node verify.mjs <contract address> sepolia
```

It must print `code matches XchainHashLock: YES`.

## Use it in the wallet

Settings → Swaps → Ethereum Sepolia → Swap contract: paste the address and press Save. Once the address is final, it
can also go into `ETH_NETS` in `src/eth.mjs`, so every wallet uses it by default.

For mainnet repeat the same with MetaMask on **Ethereum Mainnet**, then `node verify.mjs <address> ethereum`.
