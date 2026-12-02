// Deploys the DEMO token (stock cw20-base) and the pq-dex contract, then seeds the pool.
//
// Run: npx tsx deploy.ts
// Env: RPC         (default http://127.0.0.1:36657, the local chain)
//      GAS_PRICE   (default 0.02umec)
//      POOL_MEC    umec put into the pool          (default 10000000000)
//      POOL_DEMO   DEMO base units put into the pool (default 10000000000)
//      DEMO_SUPPLY total DEMO base units minted to the deployer (default 100000000000000)
// Writes the addresses to deployments/<chain-id>.json.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GasPrice } from '@cosmjs/stargate';
import { MeClient } from './me-client.ts';
import { loadWallet } from './wallet.ts';

const here = dirname(fileURLToPath(import.meta.url));
export const RPC = process.env.RPC ?? 'http://127.0.0.1:36657';
export const GAS_PRICE = GasPrice.fromString(process.env.GAS_PRICE ?? '0.02umec');
const CW20_WASM = resolve(here, '../.cache/cw20/cw20_base.wasm');
const DEX_WASM = resolve(here, '../contracts/pq-dex/artifacts/pq_dex.wasm');
/** cw20-base v1.1.2 as published by CosmWasm/cw-plus. */
const CW20_SHA256 = 'b29237070ebbc51c1130718cf1269d1b7fa4bdebef08edfe491c173e2eb31e4e';

/** MEC has 8 decimals on ME Hub; DEMO uses the same so the two read alike. */
export const DECIMALS = 8;

export const toJsonBase64 = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString('base64');

export interface GasRecord {
  gasUsed: bigint;
  transactionHash: string;
}

export interface Deployment {
  chainId: string;
  deployer: string;
  demoCodeId: number;
  demoToken: string;
  dexCodeId: number;
  dex: string;
  dexWasmSha256: string;
  dexWasmBytes: number;
  poolMec: string;
  poolDemo: string;
  gas: Record<string, GasRecord>;
}

/** Uploads both contracts and creates the DEMO token with the whole supply in `deployer`. */
export async function deployToken(client: MeClient, deployer: string, supply: string) {
  const cw20 = readFileSync(CW20_WASM);
  const got = createHash('sha256').update(cw20).digest('hex');
  if (got !== CW20_SHA256) throw new Error(`cw20_base.wasm hash ${got} is not the official v1.1.2 build`);
  const upload = await client.upload(deployer, cw20, 'auto');
  // No minter and no admin: the supply is fixed and the token cannot be upgraded.
  const token = await client.instantiate(
    deployer,
    upload.codeId,
    {
      name: 'Demo Token',
      symbol: 'DEMO',
      decimals: DECIMALS,
      initial_balances: [{ address: deployer, amount: supply }],
    },
    'DEMO test token',
    'auto',
  );
  return { codeId: upload.codeId, address: token.contractAddress, upload, instantiate: token };
}

export async function uploadDex(client: MeClient, deployer: string) {
  const wasm = readFileSync(DEX_WASM);
  const upload = await client.upload(deployer, wasm, 'auto');
  return { codeId: upload.codeId, upload, sha256: createHash('sha256').update(wasm).digest('hex'), bytes: wasm.length };
}

/** Creates one pq-dex contract (no admin) and seeds both sides of its pool in a single transaction. */
export async function createDex(
  client: MeClient,
  deployer: string,
  dexCodeId: number,
  demoToken: string,
  poolMec: string,
  poolDemo: string,
) {
  const created = await client.instantiate(deployer, dexCodeId, { demo_token: demoToken }, 'pq-dex', 'auto');
  const dex = created.contractAddress;
  // Both sides in one transaction: either the pool ends up fully seeded or not at all.
  const seed = await client.executeMultiple(
    deployer,
    [
      { contractAddress: dex, msg: { seed_mec: {} }, funds: [{ denom: 'umec', amount: poolMec }] },
      {
        contractAddress: demoToken,
        msg: { send: { contract: dex, amount: poolDemo, msg: toJsonBase64({ seed_demo: {} }) } },
      },
    ],
    'auto',
  );
  return { address: dex, instantiate: created, seed };
}

export async function deploy(client: MeClient, deployer: string, poolMec: string, poolDemo: string, supply: string): Promise<Deployment> {
  const token = await deployToken(client, deployer, supply);
  const code = await uploadDex(client, deployer);
  const dex = await createDex(client, deployer, code.codeId, token.address, poolMec, poolDemo);
  const record = (r: { gasUsed: bigint; transactionHash: string }): GasRecord => ({
    gasUsed: r.gasUsed,
    transactionHash: r.transactionHash,
  });
  return {
    chainId: await client.getChainId(),
    deployer,
    demoCodeId: token.codeId,
    demoToken: token.address,
    dexCodeId: code.codeId,
    dex: dex.address,
    dexWasmSha256: code.sha256,
    dexWasmBytes: code.bytes,
    poolMec,
    poolDemo,
    gas: {
      uploadDemo: record(token.upload),
      instantiateDemo: record(token.instantiate),
      uploadDex: record(code.upload),
      instantiateDex: record(dex.instantiate),
      seedPool: record(dex.seed),
    },
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { wallet, address } = await loadWallet();
  const client = await MeClient.connectMe(RPC, wallet, { gasPrice: GAS_PRICE });
  const chainId = await client.getChainId();
  console.log(`chain ${chainId}  deployer ${address}`);
  const result = await deploy(
    client,
    address,
    process.env.POOL_MEC ?? '10000000000',
    process.env.POOL_DEMO ?? '10000000000',
    process.env.DEMO_SUPPLY ?? '100000000000000',
  );
  const out = resolve(here, `../deployments/${chainId}.json`);
  mkdirSync(dirname(out), { recursive: true });
  const json = JSON.stringify(result, (_, v) => (typeof v === 'bigint' ? v.toString() : v), 2);
  writeFileSync(out, json + '\n');
  console.log(json);
  console.log(`wrote ${out}`);
}
