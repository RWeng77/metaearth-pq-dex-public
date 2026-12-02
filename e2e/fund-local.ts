// Sends local-chain MEC and DEMO from the test wallet to an address, so that a wallet
// created in the web page has something to work with. Local chain only.
//
// Run: npx tsx fund-local.ts <me1... address> [MEC amount, default 50] [DEMO amount, default 20]
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GasPrice } from '@cosmjs/stargate';
import { MeClient } from './me-client.ts';
import { loadWallet } from './wallet.ts';

const LOCAL_CHAIN = 'mechain_2401-1';
const [to, mec = '50', demo = '20'] = process.argv.slice(2);
if (!to?.startsWith('me1')) throw new Error('usage: npx tsx fund-local.ts <me1... address> [MEC] [DEMO]');

const here = dirname(fileURLToPath(import.meta.url));
const deployment = JSON.parse(readFileSync(resolve(here, `../deployments/${LOCAL_CHAIN}.json`), 'utf8'));
const { wallet, address } = await loadWallet();
const client = await MeClient.connectMe('http://127.0.0.1:36657', wallet, { gasPrice: GasPrice.fromString('0.02umec') });
if ((await client.getChainId()) !== LOCAL_CHAIN) throw new Error('this script only funds wallets on the local chain');

const units = (amount: string) => (BigInt(Math.round(Number(amount) * 1e4)) * 10n ** 4n).toString();
await client.sendTokens(address, to, [{ denom: 'umec', amount: units(mec) }], 'auto');
await client.execute(address, deployment.demoToken, { transfer: { recipient: to, amount: units(demo) } }, 'auto');
console.log(`sent ${mec} MEC and ${demo} DEMO to ${to}`);
