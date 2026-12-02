// In-page test wallet: an ordinary secp256k1 key that pays fees and submits transactions.
// Its mnemonic sits unencrypted in this browser's storage, so it must only ever hold
// test assets. It has no authority over a post-quantum account's funds.
import { DirectSecp256k1HdWallet } from '@cosmjs/proto-signing';

const STORAGE_KEY = 'pqdex.testWallet.mnemonic';

export interface TestWallet {
  signer: DirectSecp256k1HdWallet;
  address: string;
  mnemonic: string;
}

async function open(mnemonic: string): Promise<TestWallet> {
  const signer = await DirectSecp256k1HdWallet.fromMnemonic(mnemonic.trim().replace(/\s+/g, ' '), { prefix: 'me' });
  const [account] = await signer.getAccounts();
  return { signer, address: account.address, mnemonic: signer.mnemonic };
}

export async function loadTestWallet(): Promise<TestWallet | null> {
  const mnemonic = localStorage.getItem(STORAGE_KEY);
  return mnemonic ? open(mnemonic) : null;
}

export async function createTestWallet(): Promise<TestWallet> {
  const signer = await DirectSecp256k1HdWallet.generate(12, { prefix: 'me' });
  localStorage.setItem(STORAGE_KEY, signer.mnemonic);
  return open(signer.mnemonic);
}

export async function importTestWallet(mnemonic: string): Promise<TestWallet> {
  const wallet = await open(mnemonic);
  localStorage.setItem(STORAGE_KEY, wallet.mnemonic);
  return wallet;
}

export function forgetTestWallet(): void {
  localStorage.removeItem(STORAGE_KEY);
}
