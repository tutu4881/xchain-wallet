// A one-process Ethereum for tests: @ethereumjs/vm behind the few JSON-RPC methods the wallet uses.
// Every sent transaction is mined at once in its own block, at the time `chain.time` (seconds), which tests move.
import { createVM, runTx } from '@ethereumjs/vm';
import { createTxFromRLP } from '@ethereumjs/tx';
import { createBlock } from '@ethereumjs/block';
import { createCustomCommon, Mainnet, Hardfork } from '@ethereumjs/common';
import { createAddressFromString, createAccount, bytesToHex, hexToBytes } from '@ethereumjs/util';

export async function localEvm({ chainId = 11155111, time = 1_800_000_000 } = {}) {
  const common = createCustomCommon({ chainId }, Mainnet, { hardfork: Hardfork.Cancun });
  const vm = await createVM({ common });
  const chain = { time, number: 1, baseFee: 1_000_000_000n, receipts: new Map(), common };
  const header = () => ({ number: BigInt(chain.number), timestamp: BigInt(chain.time), baseFeePerGas: chain.baseFee, gasLimit: 30_000_000n, coinbase: createAddressFromString('0x' + '00'.repeat(19) + '01') });
  const blk = () => createBlock({ header: header() }, { common });
  const addr = (a) => createAddressFromString(String(a).toLowerCase());

  chain.fund = async (a, wei) => { await vm.stateManager.putAccount(addr(a), createAccount({ balance: BigInt(wei), nonce: 0n })); };
  chain.balance = async (a) => (await vm.stateManager.getAccount(addr(a)))?.balance ?? 0n;
  async function call({ from, to, value, data }, keep = false) {
    await vm.stateManager.checkpoint();
    try {
      return await vm.evm.runCall({ caller: from ? addr(from) : undefined, to: to ? addr(to) : undefined, value: BigInt(value ?? 0), data: hexToBytes(data ?? '0x'), gasLimit: 10_000_000n, block: blk() });
    } finally { if (keep) await vm.stateManager.commit(); else await vm.stateManager.revert(); }
  }
  const handlers = {
    eth_chainId: () => '0x' + chainId.toString(16),
    eth_getBlockByNumber: () => ({ number: '0x' + chain.number.toString(16), timestamp: '0x' + chain.time.toString(16), baseFeePerGas: '0x' + chain.baseFee.toString(16) }),
    eth_getBalance: async ([a]) => '0x' + (await chain.balance(a)).toString(16),
    eth_getTransactionCount: async ([a]) => '0x' + ((await vm.stateManager.getAccount(addr(a)))?.nonce ?? 0n).toString(16),
    eth_maxPriorityFeePerGas: () => '0x' + (1_000_000_000).toString(16),
    eth_call: async ([t]) => { const r = await call(t); if (r.execResult.exceptionError) throw Object.assign(new Error('execution reverted'), { rpc: true }); return bytesToHex(r.execResult.returnValue); },
    eth_estimateGas: async ([t]) => { const r = await call(t); if (r.execResult.exceptionError) throw Object.assign(new Error('execution reverted'), { rpc: true }); return '0x' + (r.execResult.executionGasUsed + 21_000n + 16n * BigInt((t.data?.length ?? 2) / 2) + (t.to ? 0n : 32_000n)).toString(16); },
    eth_sendRawTransaction: async ([raw]) => {
      const tx = createTxFromRLP(hexToBytes(raw), { common });
      if (!tx.verifySignature()) throw new Error('bad signature');
      chain.number++;
      const r = await runTx(vm, { tx, block: blk(), skipBlockGasLimitValidation: true });
      const hash = bytesToHex(tx.hash());
      chain.receipts.set(hash, { status: r.execResult.exceptionError ? '0x0' : '0x1', blockNumber: '0x' + chain.number.toString(16), contractAddress: r.createdAddress ? r.createdAddress.toString() : null, gasUsed: '0x' + r.totalGasSpent.toString(16), from: tx.getSenderAddress().toString() });
      return hash;
    },
    eth_getTransactionReceipt: ([h]) => chain.receipts.get(h) ?? null,
  };
  chain.fetchFn = async (url, opt) => {
    const req = JSON.parse(opt.body);
    let body;
    try { const f = handlers[req.method]; if (!f) throw new Error('method not found: ' + req.method); body = { jsonrpc: '2.0', id: req.id, result: await f(req.params ?? []) }; }
    catch (e) { body = { jsonrpc: '2.0', id: req.id, error: { code: -32000, message: e.message } }; }
    return { ok: true, status: 200, json: async () => body };
  };
  chain.mine = (n = 1) => { chain.number += n; };
  return chain;
}
