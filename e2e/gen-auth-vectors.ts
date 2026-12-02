// Writes contracts/pq-dex/testdata/auth-vectors.json: one swap and one withdrawal
// authorization, encoded by auth-encoding.ts and signed with @noble/post-quantum,
// the library the browser uses.
//
// The Rust unit tests must rebuild the same bytes and accept these signatures, so a
// passing `cargo test` means the contract and the signing side agree.
//
// The authorizations target the chain ID, contract address and block time of
// cosmwasm-std's mock environment, so the unit tests can also execute them.
//
// Run: npx tsx gen-auth-vectors.ts
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ml_dsa44 } from '@noble/post-quantum/ml-dsa.js';
import {
  accountId,
  ASSET_DEMO,
  ASSET_MEC,
  CONTEXT,
  sign,
  swapSignBytes,
  toBase64,
  withdrawSignBytes,
  type SwapAuth,
  type WithdrawAuth,
} from './auth-encoding.ts';

// Values of cosmwasm_std::testing::mock_env().
const CHAIN_ID = 'cosmos-testnet-14002';
const CONTRACT = 'cosmos2contract';
const BLOCK_TIME = 1_571_797_419;

// Fixed seed so the file is reproducible. This key is public test data, never use it.
const { publicKey, secretKey } = ml_dsa44.keygen(Uint8Array.from({ length: 32 }, (_, i) => i));
const id = toBase64(accountId(publicKey));

const swap: SwapAuth = {
  account_id: id,
  nonce: 0,
  deadline: BLOCK_TIME + 600,
  offer_asset: ASSET_MEC,
  offer_amount: '1000000',
  min_receive: '900000',
};
const withdraw: WithdrawAuth = {
  account_id: id,
  nonce: 1,
  deadline: BLOCK_TIME + 600,
  asset: ASSET_DEMO,
  amount: '500000',
  recipient: 'recipient',
};

const swapBytes = swapSignBytes(CHAIN_ID, CONTRACT, swap);
const withdrawBytes = withdrawSignBytes(CHAIN_ID, CONTRACT, withdraw);
// Deterministic only so that this file stays stable in git.
const swapSignature = sign(swapBytes, secretKey, { deterministic: true });
const withdrawSignature = sign(withdrawBytes, secretKey, { deterministic: true });

for (const [bytes, signature] of [[swapBytes, swapSignature], [withdrawBytes, withdrawSignature]]) {
  if (!ml_dsa44.verify(signature, bytes, publicKey, { context: CONTEXT })) {
    throw new Error('self-check failed: library does not verify its own signature');
  }
  if (ml_dsa44.verify(signature, bytes, publicKey)) {
    throw new Error('self-check failed: signature verified without the context string');
  }
}

const vectors = {
  context: toBase64(CONTEXT),
  chain_id: CHAIN_ID,
  contract: CONTRACT,
  public_key: toBase64(publicKey),
  account_id: id,
  swap: { auth: swap, sign_bytes: toBase64(swapBytes), signature: toBase64(swapSignature) },
  withdraw: { auth: withdraw, sign_bytes: toBase64(withdrawBytes), signature: toBase64(withdrawSignature) },
};

const out = resolve(dirname(fileURLToPath(import.meta.url)), '../contracts/pq-dex/testdata/auth-vectors.json');
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify(vectors, null, 2) + '\n');
console.log(`swap bytes ${swapBytes.length}, withdraw bytes ${withdrawBytes.length}, signature ${swapSignature.length}`);
console.log(`wrote ${out}`);
