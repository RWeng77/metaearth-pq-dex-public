// End-to-end test of pq-dex against a real chain. Deploys fresh contracts every run.
//
// Covers the verification table of the team presentation: the full flow with balanced
// books, and rejection of tampered, wrongly signed, replayed, expired, cross-contract
// and cross-chain authorizations. Every rejection is a real failed transaction on
// chain, and the contract's state is compared before and after it.
//
// Run: npx tsx dex.test.ts
// Env: RPC (default http://127.0.0.1:36657), GAS_PRICE (default 0.02umec)
import { randomBytes } from 'node:crypto';
import { DirectSecp256k1HdWallet } from '@cosmjs/proto-signing';
import { calculateFee } from '@cosmjs/stargate';
import { ml_dsa44 } from '@noble/post-quantum/ml-dsa.js';
import {
  accountId,
  ASSET_DEMO,
  ASSET_MEC,
  sign,
  swapSignBytes,
  toBase64,
  withdrawSignBytes,
  type SwapAuth,
  type WithdrawAuth,
} from './auth-encoding.ts';
import { createDex, deployToken, GAS_PRICE, RPC, toJsonBase64, uploadDex } from './deploy.ts';
import { MeClient } from './me-client.ts';
import { loadWallet } from './wallet.ts';

const POOL = '10000000';
const DEPOSIT = '2000000';
// Rejection cases skip gas simulation (which would refuse to send them) by paying a fixed fee.
const FIXED_FEE = calculateFee(2_000_000, GAS_PRICE);

let passed = 0;
function check(condition: boolean, what: string): void {
  if (!condition) throw new Error(`FAILED: ${what}`);
  passed += 1;
  console.log(`  ok   ${what}`);
}
const section = (title: string) => console.log(`\n${title}`);

// ------------------------------------------------------------------ setup

const { wallet, address: user } = await loadWallet();
const client = await MeClient.connectMe(RPC, wallet, { gasPrice: GAS_PRICE });
const chainId = await client.getChainId();
console.log(`chain ${chainId}  wallet ${user}`);

// A second ordinary wallet with no relation to any account: it only relays.
const relayerWallet = await DirectSecp256k1HdWallet.generate(12, { prefix: 'me' });
const relayer = (await relayerWallet.getAccounts())[0].address;
const relayerClient = await MeClient.connectMe(RPC, relayerWallet, { gasPrice: GAS_PRICE });
const recipient = (await (await DirectSecp256k1HdWallet.generate(12, { prefix: 'me' })).getAccounts())[0].address;

const gas: { what: string; gasUsed: bigint; hash: string }[] = [];
const measure = <T extends { gasUsed: bigint; transactionHash: string }>(what: string, result: T): T => {
  gas.push({ what, gasUsed: result.gasUsed, hash: result.transactionHash });
  return result;
};

section('Deploy');
const token = await deployToken(client, user, '100000000000000');
const code = await uploadDex(client, user);
measure('upload pq-dex', code.upload);
const dexA = (await createDex(client, user, code.codeId, token.address, POOL, POOL)).address;
const dexB = (await createDex(client, user, code.codeId, token.address, POOL, POOL)).address;
check(dexA !== dexB, `two deployments of the same code (${code.bytes} bytes): ${dexA} and ${dexB}`);
const info = await client.getContract(dexA);
check(!info.admin, 'contract has no admin, so it cannot be upgraded');
measure('bank transfer (baseline)', await client.sendTokens(user, relayer, [{ denom: 'umec', amount: '5000000' }], 'auto'));
measure('DEMO transfer (baseline)', await client.execute(user, token.address, { transfer: { recipient: relayer, amount: '1' } }, 'auto'));

// ------------------------------------------------------------------ helpers

interface Key {
  publicKey: Uint8Array;
  secretKey: Uint8Array;
  id: string;
}
function newKey(): Key {
  const keys = ml_dsa44.keygen(randomBytes(32));
  return { ...keys, id: toBase64(accountId(keys.publicKey)) };
}

const chainTime = async (): Promise<number> => Math.floor(Date.parse((await client.getBlock()).header.time) / 1000);
const account = (dex: string, id: string) => client.queryContractSmart(dex, { account: { account_id: id } });
const pool = (dex: string) => client.queryContractSmart(dex, { pool: {} });
const demoBalance = async (address: string): Promise<bigint> =>
  BigInt((await client.queryContractSmart(token.address, { balance: { address } })).balance);
const mecBalance = async (address: string): Promise<bigint> => BigInt((await client.getBalance(address, 'umec')).amount);

const accountsOf: Record<string, string[]> = { [dexA]: [], [dexB]: [] };

/** Everything observable about a deployment: accounts, pool, and what it really holds. */
async function snapshot(dex: string): Promise<string> {
  const accounts = await Promise.all(accountsOf[dex].map((id) => account(dex, id)));
  return JSON.stringify({
    accounts,
    pool: await pool(dex),
    mec: (await mecBalance(dex)).toString(),
    demo: (await demoBalance(dex)).toString(),
  });
}

/** What the contract holds must equal the pool reserve plus all account balances, per asset. */
async function checkBooks(dex: string, when: string): Promise<void> {
  const accounts = await Promise.all(accountsOf[dex].map((id) => account(dex, id)));
  const p = await pool(dex);
  const mec = accounts.reduce((sum, a) => sum + BigInt(a.mec), BigInt(p.mec_reserve));
  const demo = accounts.reduce((sum, a) => sum + BigInt(a.demo), BigInt(p.demo_reserve));
  const ok = mec === (await mecBalance(dex)) && demo === (await demoBalance(dex));
  check(ok, `books balance ${when}`);
}

const signedSwap = (key: Key, dex: string, auth: SwapAuth, signFor = { chainId, dex }) => ({
  swap: { auth, signature: toBase64(sign(swapSignBytes(signFor.chainId, signFor.dex, auth), key.secretKey)) },
});
const signedWithdraw = (key: Key, dex: string, auth: WithdrawAuth) => ({
  withdraw: { auth, signature: toBase64(sign(withdrawSignBytes(chainId, dex, auth), key.secretKey)) },
});

/** Sends a message that must fail on chain with `expected`, leaving the deployment untouched. */
async function expectRejected(
  what: string,
  dex: string,
  msg: object,
  expected: string,
  options: { target?: string; funds?: { denom: string; amount: string }[]; as?: 'relayer' | 'user' } = {},
): Promise<void> {
  const before = await snapshot(dex);
  const [sender, senderClient] = options.as === 'user' ? [user, client] : [relayer, relayerClient];
  let error = '';
  try {
    await senderClient.execute(sender, options.target ?? dex, msg, FIXED_FEE, '', options.funds);
  } catch (e) {
    error = String(e);
  }
  if (!error) throw new Error(`FAILED: ${what}: the transaction succeeded`);
  if (!error.includes('at height')) throw new Error(`FAILED: ${what}: not an on-chain failure: ${error}`);
  if (!error.includes(expected)) throw new Error(`FAILED: ${what}: expected "${expected}", got: ${error}`);
  check((await snapshot(dex)) === before, `rejected, nothing changed: ${what}`);
}

// ------------------------------------------------------------------ full flow

section('Full flow');
const key = newKey();
accountsOf[dexA].push(key.id);
const publicKey = toBase64(key.publicKey);

// Anyone may register a key: here the relayer does it.
measure('register public key', await relayerClient.execute(relayer, dexA, { register: { public_key: publicKey } }, 'auto'));
let state = await account(dexA, key.id);
check(state.registered && state.nonce === 0, 'account registered with nonce 0');

measure('deposit MEC', await client.execute(user, dexA, { deposit_mec: { account_id: key.id } }, 'auto', '', [{ denom: 'umec', amount: DEPOSIT }]));
measure(
  'deposit DEMO',
  await client.execute(user, token.address, { send: { contract: dexA, amount: DEPOSIT, msg: toJsonBase64({ deposit: { account_id: key.id } }) } }, 'auto'),
);
state = await account(dexA, key.id);
check(state.mec === DEPOSIT && state.demo === DEPOSIT, `deposited ${DEPOSIT} of each asset`);
await checkBooks(dexA, 'after deposits');

const deadline = (await chainTime()) + 600;

// The contract must rebuild exactly the bytes this side signs.
const probeSwap: SwapAuth = { account_id: key.id, nonce: 0, deadline, offer_asset: ASSET_MEC, offer_amount: '500000', min_receive: '1' };
const probeWithdraw: WithdrawAuth = { account_id: key.id, nonce: 0, deadline, asset: ASSET_DEMO, amount: '7', recipient };
check(
  (await client.queryContractSmart(dexA, { swap_sign_bytes: { auth: probeSwap } })).sign_bytes === toBase64(swapSignBytes(chainId, dexA, probeSwap)),
  'contract and signer build identical swap bytes',
);
check(
  (await client.queryContractSmart(dexA, { withdraw_sign_bytes: { auth: probeWithdraw } })).sign_bytes ===
    toBase64(withdrawSignBytes(chainId, dexA, probeWithdraw)),
  'contract and signer build identical withdrawal bytes',
);

// Swap MEC -> DEMO, submitted by the relayer.
let quote = (await client.queryContractSmart(dexA, { simulate_swap: { offer_asset: ASSET_MEC, offer_amount: '500000' } })).receive_amount;
const firstSwap = signedSwap(key, dexA, { ...probeSwap, min_receive: quote });
measure('swap (signed)', await relayerClient.execute(relayer, dexA, firstSwap, 'auto'));
state = await account(dexA, key.id);
check(state.nonce === 1, 'swap accepted when submitted by an unrelated wallet; nonce is now 1');
check(BigInt(state.mec) === BigInt(DEPOSIT) - 500000n && BigInt(state.demo) === BigInt(DEPOSIT) + BigInt(quote), `MEC -> DEMO paid 500000, received ${quote}, as quoted`);
await checkBooks(dexA, 'after swap MEC -> DEMO');

// Swap DEMO -> MEC.
quote = (await client.queryContractSmart(dexA, { simulate_swap: { offer_asset: ASSET_DEMO, offer_amount: '300000' } })).receive_amount;
const mecBefore = BigInt(state.mec);
await relayerClient.execute(
  relayer,
  dexA,
  signedSwap(key, dexA, { account_id: key.id, nonce: 1, deadline, offer_asset: ASSET_DEMO, offer_amount: '300000', min_receive: quote }),
  'auto',
);
state = await account(dexA, key.id);
check(state.nonce === 2 && BigInt(state.mec) === mecBefore + BigInt(quote), `DEMO -> MEC paid 300000, received ${quote}, as quoted`);
await checkBooks(dexA, 'after swap DEMO -> MEC');

// Withdraw each asset to an address that has never held anything.
measure(
  'withdraw MEC (signed)',
  await relayerClient.execute(relayer, dexA, signedWithdraw(key, dexA, { account_id: key.id, nonce: 2, deadline, asset: ASSET_MEC, amount: '400000', recipient }), 'auto'),
);
check((await mecBalance(recipient)) === 400000n, 'recipient received 400000 umec');
measure(
  'withdraw DEMO (signed)',
  await relayerClient.execute(relayer, dexA, signedWithdraw(key, dexA, { account_id: key.id, nonce: 3, deadline, asset: ASSET_DEMO, amount: '200000', recipient }), 'auto'),
);
check((await demoBalance(recipient)) === 200000n, 'recipient received 200000 DEMO');
state = await account(dexA, key.id);
check(state.nonce === 4, 'nonce is 4 after four authorized operations');
await checkBooks(dexA, 'after withdrawals');

// Registering the same key again must not reset anything.
await client.execute(user, dexA, { register: { public_key: publicKey } }, 'auto');
check(JSON.stringify(await account(dexA, key.id)) === JSON.stringify(state), 'registering the same key again changes nothing');

// ------------------------------------------------------------------ rejections

const SIG = 'signature verification failed';
const swapAuth = (overrides: Partial<SwapAuth> = {}): SwapAuth => ({
  account_id: key.id,
  nonce: 4,
  deadline,
  offer_asset: ASSET_MEC,
  offer_amount: '100000',
  min_receive: '1',
  ...overrides,
});
const withdrawAuth = (overrides: Partial<WithdrawAuth> = {}): WithdrawAuth => ({
  account_id: key.id,
  nonce: 4,
  deadline,
  asset: ASSET_MEC,
  amount: '100000',
  recipient,
  ...overrides,
});

section('Tampered authorizations');
const goodSwap = signedSwap(key, dexA, swapAuth());
const tamperSwap = (overrides: Partial<SwapAuth>) => ({ swap: { auth: { ...goodSwap.swap.auth, ...overrides }, signature: goodSwap.swap.signature } });
await expectRejected('swap: offer amount raised', dexA, tamperSwap({ offer_amount: '1000000' }), SIG);
await expectRejected('swap: minimum receive lowered', dexA, tamperSwap({ min_receive: '0' }), SIG);
await expectRejected('swap: offered asset switched', dexA, tamperSwap({ offer_asset: ASSET_DEMO }), SIG);
await expectRejected('swap: deadline extended', dexA, tamperSwap({ deadline: deadline + 3600 }), SIG);
const goodWithdraw = signedWithdraw(key, dexA, withdrawAuth());
const tamperWithdraw = (overrides: Partial<WithdrawAuth>) => ({
  withdraw: { auth: { ...goodWithdraw.withdraw.auth, ...overrides }, signature: goodWithdraw.withdraw.signature },
});
await expectRejected('withdraw: recipient replaced by the relayer', dexA, tamperWithdraw({ recipient: relayer }), SIG);
await expectRejected('withdraw: amount raised', dexA, tamperWithdraw({ amount: '1000000' }), SIG);
await expectRejected('withdraw: asset switched', dexA, tamperWithdraw({ asset: ASSET_DEMO }), SIG);

section('Wrong signatures');
const stranger = newKey();
await expectRejected('signed by a different key', dexA, signedSwap(stranger, dexA, swapAuth()), SIG);
const flipped = Buffer.from(goodSwap.swap.signature, 'base64');
flipped[1234] ^= 0x01;
await expectRejected('one bit of the signature flipped', dexA, { swap: { auth: swapAuth(), signature: flipped.toString('base64') } }, SIG);
const otherContext = sign(swapSignBytes(chainId, dexA, swapAuth()), key.secretKey, { context: new TextEncoder().encode('some-other-app/v1') });
await expectRejected('signed with a different context string', dexA, { swap: { auth: swapAuth(), signature: toBase64(otherContext) } }, SIG);
await expectRejected('swap signature reused as a withdrawal', dexA, { withdraw: { auth: withdrawAuth(), signature: goodSwap.swap.signature } }, SIG);

section('Replay and expiry');
await expectRejected('replay of the first, already executed swap', dexA, firstSwap, 'nonce mismatch');
await expectRejected('nonce skipped ahead', dexA, signedSwap(key, dexA, swapAuth({ nonce: 5 })), 'nonce mismatch');
const past = (await chainTime()) - 60;
await expectRejected('swap with a deadline in the past', dexA, signedSwap(key, dexA, swapAuth({ deadline: past })), 'authorization expired');
await expectRejected('withdrawal with a deadline in the past', dexA, signedWithdraw(key, dexA, withdrawAuth({ deadline: past })), 'authorization expired');

section('Other contract, other chain');
// Same key, registered and funded on deployment B as well. Its nonce there is 0.
accountsOf[dexB].push(key.id);
await client.execute(user, dexB, { register: { public_key: publicKey } }, 'auto');
await client.execute(user, dexB, { deposit_mec: { account_id: key.id } }, 'auto', '', [{ denom: 'umec', amount: DEPOSIT }]);
const forB = swapAuth({ nonce: 0 });
await expectRejected('authorization signed for deployment A, submitted to deployment B', dexB, signedSwap(key, dexB, forB, { chainId, dex: dexA }), SIG);
await expectRejected('authorization signed for another chain ID', dexB, signedSwap(key, dexB, forB, { chainId: `${chainId}-other`, dex: dexB }), SIG);
await relayerClient.execute(relayer, dexB, signedSwap(key, dexB, forB), 'auto');
check((await account(dexB, key.id)).nonce === 1, 'the same authorization signed for deployment B itself is accepted there');
await checkBooks(dexB, 'on deployment B');

section('Failed actions');
await expectRejected('swap asking for more than the pool gives', dexA, signedSwap(key, dexA, swapAuth({ min_receive: '100000' })), 'below the minimum');
await expectRejected('swap of more than the account holds', dexA, signedSwap(key, dexA, swapAuth({ offer_amount: '900000000' })), 'insufficient balance');
await expectRejected('withdrawal of more than the account holds', dexA, signedWithdraw(key, dexA, withdrawAuth({ amount: '900000000' })), 'insufficient balance');
await expectRejected('authorization from an unregistered key', dexA, signedSwap(stranger, dexA, swapAuth({ account_id: stranger.id, nonce: 0 })), 'account is not registered');
await expectRejected('deposit to an unregistered account', dexA, { deposit_mec: { account_id: stranger.id } }, 'account is not registered', {
  funds: [{ denom: 'umec', amount: '1000' }],
});
await expectRejected('funds attached to a swap', dexA, goodSwap, 'does not accept funds', { funds: [{ denom: 'umec', amount: '1000' }] });
await expectRejected('pool seeding by someone other than the deployer', dexA, { seed_mec: {} }, 'unauthorized', { funds: [{ denom: 'umec', amount: '1000' }] });
await expectRejected('second pool seeding by the deployer', dexA, { seed_mec: {} }, 'already been seeded', {
  funds: [{ denom: 'umec', amount: '1000' }],
  as: 'user',
});
await expectRejected(
  'DEMO pool seeding by someone other than the deployer',
  dexA,
  { send: { contract: dexA, amount: '1', msg: toJsonBase64({ seed_demo: {} }) } },
  'unauthorized',
  { target: token.address },
);

section('Nonce survives failures');
check((await account(dexA, key.id)).nonce === 4, 'nonce is still 4 after every rejected transaction above');
await relayerClient.execute(relayer, dexA, goodSwap, 'auto');
check((await account(dexA, key.id)).nonce === 5, 'the untampered authorization with nonce 4 is then accepted');
await checkBooks(dexA, 'at the end');

// ------------------------------------------------------------------ measurements

section('Cost per operation');
console.log('  operation                     gas used   tx bytes');
for (const row of gas) {
  const tx = await client.getTx(row.hash);
  console.log(`  ${row.what.padEnd(26)} ${row.gasUsed.toString().padStart(11)} ${String(tx ? tx.tx.length : '?').padStart(10)}`);
}

const bytes = swapSignBytes(chainId, dexA, swapAuth());
const rounds = 20;
let started = performance.now();
for (let i = 0; i < rounds; i++) sign(bytes, key.secretKey);
const signMs = (performance.now() - started) / rounds;
started = performance.now();
for (let i = 0; i < rounds; i++) ml_dsa44.keygen(randomBytes(32));
const keygenMs = (performance.now() - started) / rounds;
console.log(`\n  signing: ${signMs.toFixed(1)} ms per signature, key generation: ${keygenMs.toFixed(1)} ms (Node.js, average of ${rounds})`);
console.log(`  signed bytes: ${bytes.length}, signature: 2420 bytes, public key: 1312 bytes`);

console.log(`\nALL ${passed} CHECKS PASSED`);
