// Runs one transaction of each kind against an already deployed pq-dex and writes the
// hashes, gas and confirmation times to deployments/<chain-id>.records.json.
// This is the "it really ran on this chain" evidence, and the source of on-chain cost numbers.
//
// Run: RPC=<rpc url> npx tsx records.ts      (needs deployments/<chain-id>.json from deploy.ts)
import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { calculateFee } from '@cosmjs/stargate';
import { ml_dsa44 } from '@noble/post-quantum/ml-dsa.js';
import { accountId, ASSET_DEMO, ASSET_MEC, sign, swapSignBytes, toBase64, withdrawSignBytes, type SwapAuth, type WithdrawAuth } from './auth-encoding.ts';
import { GAS_PRICE, RPC, toJsonBase64 } from './deploy.ts';
import { MeClient } from './me-client.ts';
import { loadWallet } from './wallet.ts';

const here = dirname(fileURLToPath(import.meta.url));
const { wallet, address } = await loadWallet();
const client = await MeClient.connectMe(RPC, wallet, { gasPrice: GAS_PRICE, broadcastPollIntervalMs: 500 });
const chainId = await client.getChainId();
const deployment = JSON.parse(readFileSync(resolve(here, `../deployments/${chainId}.json`), 'utf8'));
const dex: string = deployment.dex;
const token: string = deployment.demoToken;
console.log(`chain ${chainId}  contract ${dex}  wallet ${address}`);

interface Row {
  what: string;
  outcome: 'succeeded' | 'rejected by the contract';
  transactionHash: string;
  height: number;
  gasUsed: string;
  txBytes: number;
  /** Wall-clock time from starting the request to seeing the transaction in a block. */
  secondsToConfirm: number;
  error?: string;
}
const rows: Row[] = [];

async function record(what: string, send: () => Promise<{ transactionHash: string; height: number; gasUsed: bigint }>): Promise<void> {
  const started = Date.now();
  const result = await send();
  const seconds = (Date.now() - started) / 1000;
  const tx = await client.getTx(result.transactionHash);
  rows.push({
    what,
    outcome: 'succeeded',
    transactionHash: result.transactionHash,
    height: result.height,
    gasUsed: result.gasUsed.toString(),
    txBytes: tx ? tx.tx.length : -1,
    secondsToConfirm: Number(seconds.toFixed(1)),
  });
  console.log(`  ok        ${what}  ${result.transactionHash}`);
}

// A fresh key that exists only for this run.
const keys = ml_dsa44.keygen(randomBytes(32));
const id = toBase64(accountId(keys.publicKey));
const account = () => client.queryContractSmart(dex, { account: { account_id: id } });
const deadline = Math.floor(Date.parse((await client.getBlock()).header.time) / 1000) + 600;

await record('bank transfer (baseline)', () => client.sendTokens(address, address, [{ denom: 'umec', amount: '1' }], 'auto'));
await record('register public key', () => client.execute(address, dex, { register: { public_key: toBase64(keys.publicKey) } }, 'auto'));
await record('deposit MEC', () => client.execute(address, dex, { deposit_mec: { account_id: id } }, 'auto', '', [{ denom: 'umec', amount: '5000000' }]));
await record('deposit DEMO', () =>
  client.execute(address, token, { send: { contract: dex, amount: '5000000', msg: toJsonBase64({ deposit: { account_id: id } }) } }, 'auto'),
);

const quote = (await client.queryContractSmart(dex, { simulate_swap: { offer_asset: ASSET_MEC, offer_amount: '2000000' } })).receive_amount;
const swap: SwapAuth = { account_id: id, nonce: 0, deadline, offer_asset: ASSET_MEC, offer_amount: '2000000', min_receive: quote };
const signedSwap = { swap: { auth: swap, signature: toBase64(sign(swapSignBytes(chainId, dex, swap), keys.secretKey)) } };
await record('swap (signed)', () => client.execute(address, dex, signedSwap, 'auto'));

const withdrawMec: WithdrawAuth = { account_id: id, nonce: 1, deadline, asset: ASSET_MEC, amount: '3000000', recipient: address };
await record('withdraw MEC (signed)', () =>
  client.execute(address, dex, { withdraw: { auth: withdrawMec, signature: toBase64(sign(withdrawSignBytes(chainId, dex, withdrawMec), keys.secretKey)) } }, 'auto'),
);
const demoHeld = (await account()).demo;
const withdrawDemo: WithdrawAuth = { account_id: id, nonce: 2, deadline, asset: ASSET_DEMO, amount: demoHeld, recipient: address };
await record('withdraw DEMO (signed)', () =>
  client.execute(address, dex, { withdraw: { auth: withdrawDemo, signature: toBase64(sign(withdrawSignBytes(chainId, dex, withdrawDemo), keys.secretKey)) } }, 'auto'),
);

// Rejections: sent with a fixed fee so they reach the chain and fail there.
const fixedFee = calculateFee(1_500_000, GAS_PRICE);
async function recordRejection(what: string, msg: object, expected: string): Promise<void> {
  const before = JSON.stringify(await account());
  let error = '';
  try {
    await client.execute(address, dex, msg, fixedFee);
  } catch (e) {
    error = String(e);
  }
  const match = /broadcasting tx ([0-9A-F]+) at height (\d+)/i.exec(error);
  if (!match || !error.includes(expected)) throw new Error(`${what}: expected an on-chain "${expected}" failure, got: ${error || 'success'}`);
  if (JSON.stringify(await account()) !== before) throw new Error(`${what}: the account changed`);
  const tx = await client.getTx(match[1]);
  rows.push({
    what,
    outcome: 'rejected by the contract',
    transactionHash: match[1],
    height: Number(match[2]),
    gasUsed: tx ? tx.gasUsed.toString() : '?',
    txBytes: tx ? tx.tx.length : -1,
    secondsToConfirm: 0,
    error: expected,
  });
  console.log(`  rejected  ${what}  ${match[1]}`);
}

const next: SwapAuth = { account_id: id, nonce: 3, deadline, offer_asset: ASSET_MEC, offer_amount: '100000', min_receive: '1' };
const nextSignature = toBase64(sign(swapSignBytes(chainId, dex, next), keys.secretKey));
await recordRejection('tampered swap (amount raised after signing)', { swap: { auth: { ...next, offer_amount: '2000000' }, signature: nextSignature } }, 'signature verification failed');
await recordRejection('replayed swap (already executed)', signedSwap, 'nonce mismatch');
const expired: SwapAuth = { ...next, deadline: deadline - 3600 };
await recordRejection('expired swap', { swap: { auth: expired, signature: toBase64(sign(swapSignBytes(chainId, dex, expired), keys.secretKey)) } }, 'authorization expired');

const final = await account();
if (final.nonce !== 3 || final.demo !== '0') throw new Error(`unexpected final account state: ${JSON.stringify(final)}`);

const out = resolve(here, `../deployments/${chainId}.records.json`);
writeFileSync(out, JSON.stringify({ chainId, contract: dex, demoToken: token, accountId: id, recordedAt: new Date().toISOString(), transactions: rows }, null, 2) + '\n');
console.log(`\n  operation                                     gas    bytes  seconds`);
for (const row of rows) {
  console.log(`  ${row.what.padEnd(40)} ${row.gasUsed.padStart(8)} ${String(row.txBytes).padStart(8)} ${row.outcome === 'succeeded' ? String(row.secondsToConfirm).padStart(8) : '       -'}`);
}
console.log(`wrote ${out}`);
