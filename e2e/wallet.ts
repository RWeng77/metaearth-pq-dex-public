// Ordinary (secp256k1) test wallet used to pay fees and submit transactions.
// The mnemonic is generated once and kept in .cache/, which git ignores.
// It only ever holds local or testnet funds.
//
// Print the address: npx tsx wallet.ts
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DirectSecp256k1HdWallet } from '@cosmjs/proto-signing';

const here = dirname(fileURLToPath(import.meta.url));
const FILE = process.env.WALLET_FILE ?? resolve(here, '../.cache/test-wallet-mnemonic.txt');

export async function loadWallet(): Promise<{ wallet: DirectSecp256k1HdWallet; address: string }> {
  let wallet: DirectSecp256k1HdWallet;
  if (existsSync(FILE)) {
    wallet = await DirectSecp256k1HdWallet.fromMnemonic(readFileSync(FILE, 'utf8').trim(), { prefix: 'me' });
  } else {
    wallet = await DirectSecp256k1HdWallet.generate(24, { prefix: 'me' });
    mkdirSync(dirname(FILE), { recursive: true });
    writeFileSync(FILE, wallet.mnemonic + '\n', { mode: 0o600 });
  }
  const [account] = await wallet.getAccounts();
  return { wallet, address: account.address };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  console.log((await loadWallet()).address);
}
