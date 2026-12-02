// Everything the page asks of the chain: queries and the transactions it builds.
import { calculateFee, GasPrice } from '@cosmjs/stargate';
import type { OfflineSigner } from '@cosmjs/proto-signing';
import {
  sign,
  swapSignBytes,
  toBase64,
  withdrawSignBytes,
  type SwapAuth,
  type WithdrawAuth,
} from '@shared/auth-encoding.ts';
import { MeClient } from '@shared/me-client.ts';
import type { Network } from './config.ts';
import { executeWithMeWallet } from './mewallet.ts';

export interface AccountState {
  registered: boolean;
  nonce: number;
  mec: string;
  demo: string;
}

export interface PoolState {
  mec_reserve: string;
  demo_reserve: string;
  fee_bps: number;
  active: boolean;
}

export interface TxResult {
  transactionHash: string;
  gasUsed: bigint;
  height: number;
}

const jsonBase64 = (value: unknown): string => btoa(JSON.stringify(value));

type Coins = { denom: string; amount: string }[];

/** Stands in for a signer when the Meta Earth Wallet extension does the signing. */
const NO_SIGNER: OfflineSigner = {
  getAccounts: async () => [],
  signDirect: async () => {
    throw new Error('這個錢包不在頁面內簽署');
  },
};

export class Dex {
  private constructor(
    readonly network: Network,
    readonly client: MeClient,
    readonly sender: string,
    /** True when transactions go through the Meta Earth Wallet extension instead of the in-page test wallet. */
    readonly viaMeWallet: boolean,
  ) {}

  /** `signer` is the in-page test wallet; pass null to submit through the Meta Earth Wallet extension. */
  static async connect(network: Network, signer: OfflineSigner | null, sender: string): Promise<Dex> {
    const client = await MeClient.connectMe(network.rpc, signer ?? NO_SIGNER, { gasPrice: GasPrice.fromString(network.gasPrice) });
    const chainId = await client.getChainId();
    if (chainId !== network.chainId) throw new Error(`節點回報的鏈是 ${chainId}，不是 ${network.chainId}`);
    return new Dex(network, client, sender, signer === null);
  }

  /** Executes one contract message from the ordinary wallet, whichever kind it is. */
  private async execute(contract: string, message: object, funds: Coins = []): Promise<TxResult> {
    if (!this.viaMeWallet) return this.client.execute(this.sender, contract, message, 'auto', '', funds);
    const hash = await executeWithMeWallet(this.sender, contract, message, funds);
    // The wallet broadcasts on its own; wait for the transaction to show up on this chain.
    for (let attempt = 0; attempt < 40; attempt += 1) {
      const tx = await this.client.getTx(hash).catch(() => null);
      if (tx) {
        if (tx.code !== 0) throw new Error(`Error when broadcasting tx ${hash} at height ${tx.height}. Code: ${tx.code}; Raw log: ${tx.rawLog}`);
        return { transactionHash: hash, gasUsed: tx.gasUsed, height: tx.height };
      }
      await new Promise((resolve) => setTimeout(resolve, 1500));
    }
    throw new Error(`錢包回報已送出 ${hash}，但在${this.network.label}上找不到這筆交易。請確認 Meta Earth Wallet 的網路切到了${this.network.label}`);
  }

  // ---- queries

  account(accountId: string): Promise<AccountState> {
    return this.client.queryContractSmart(this.network.dex, { account: { account_id: accountId } });
  }

  pool(): Promise<PoolState> {
    return this.client.queryContractSmart(this.network.dex, { pool: {} });
  }

  async quote(offerAsset: number, offerAmount: bigint): Promise<bigint> {
    const result = await this.client.queryContractSmart(this.network.dex, {
      simulate_swap: { offer_asset: offerAsset, offer_amount: offerAmount.toString() },
    });
    return BigInt(result.receive_amount);
  }

  async walletMec(): Promise<string> {
    return (await this.client.getBalance(this.sender, 'umec')).amount;
  }

  async walletDemo(): Promise<string> {
    return (await this.client.queryContractSmart(this.network.demoToken, { balance: { address: this.sender } })).balance;
  }

  /** Block time of the latest block, in seconds. Deadlines are measured against this, not the local clock. */
  async chainTime(): Promise<number> {
    return Math.floor(Date.parse((await this.client.getBlock()).header.time) / 1000);
  }

  // ---- transactions that need no post-quantum signature

  register(publicKey: Uint8Array): Promise<TxResult> {
    return this.execute(this.network.dex, { register: { public_key: toBase64(publicKey) } });
  }

  depositMec(accountId: string, amount: bigint): Promise<TxResult> {
    return this.execute(this.network.dex, { deposit_mec: { account_id: accountId } }, [{ denom: 'umec', amount: amount.toString() }]);
  }

  depositDemo(accountId: string, amount: bigint): Promise<TxResult> {
    return this.execute(this.network.demoToken, {
      send: { contract: this.network.dex, amount: amount.toString(), msg: jsonBase64({ deposit: { account_id: accountId } }) },
    });
  }

  // ---- post-quantum authorizations

  swapBytes(auth: SwapAuth): Uint8Array {
    return swapSignBytes(this.network.chainId, this.network.dex, auth);
  }

  withdrawBytes(auth: WithdrawAuth): Uint8Array {
    return withdrawSignBytes(this.network.chainId, this.network.dex, auth);
  }

  signSwap(auth: SwapAuth, secretKey: Uint8Array): SignedSwap {
    return { swap: { auth, signature: toBase64(sign(this.swapBytes(auth), secretKey)) } };
  }

  signWithdraw(auth: WithdrawAuth, secretKey: Uint8Array): SignedWithdraw {
    return { withdraw: { auth, signature: toBase64(sign(this.withdrawBytes(auth), secretKey)) } };
  }

  /** Relays a signed authorization. The wallet only pays the fee; it cannot alter the message. */
  submit(message: SignedSwap | SignedWithdraw): Promise<TxResult> {
    return this.execute(this.network.dex, message);
  }

  /**
   * Relays a message without simulating it first, so that a message the contract will
   * refuse still reaches the chain and fails there, on the record.
   */
  submitWithoutSimulation(message: object): Promise<TxResult> {
    // The extension simulates every transaction before sending, so it cannot send one that is bound to fail.
    if (this.viaMeWallet) return Promise.reject(new Error('攻擊示範要用頁面內的測試錢包送出'));
    const fee = calculateFee(1_500_000, GasPrice.fromString(this.network.gasPrice));
    return this.client.execute(this.sender, this.network.dex, message, fee);
  }
}

export interface SignedSwap {
  swap: { auth: SwapAuth; signature: string };
}

export interface SignedWithdraw {
  withdraw: { auth: WithdrawAuth; signature: string };
}

/** Pulls the contract's own error text out of a failed-transaction error. */
export function contractError(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  const match = /message index: \d+: (.*?)(: execute wasm contract failed|$)/s.exec(text);
  return match ? match[1] : text;
}

/** True when the error is a transaction that was included in a block and failed there. */
export function failedOnChain(error: unknown): { hash: string; height: string } | null {
  const text = error instanceof Error ? error.message : String(error);
  const match = /broadcasting tx ([0-9A-F]+) at height (\d+)/i.exec(text);
  return match ? { hash: match[1], height: match[2] } : null;
}

const EXPLANATIONS: [RegExp, string][] = [
  [/signature verification failed/, '簽章驗證失敗：內容和簽署時不一樣，或不是這把金鑰簽的'],
  [/nonce mismatch/, '序號不符：這筆授權已經用過，或順序不對'],
  [/authorization expired/, '授權已過期'],
  [/insufficient balance/, '帳號餘額不足'],
  [/below the minimum/, '換到的數量低於你設定的最少收到數量'],
  [/account is not registered/, '帳號尚未註冊'],
  [/pool is not active/, '換幣池尚未注入流動性'],
  [/amount must not be zero/, '數量不可為零，或換出的數量太小'],
  [/insufficient funds/, '一般錢包餘額不足以支付'],
  [/out of gas/, '手續費設定的 gas 不夠，交易在鏈上中途停止'],
  [/account .* not found/, '一般錢包在這條鏈上還沒有任何資產，付不了手續費。請先讓這個地址收到一些 MEC'],
];

/** A plain-language reading of a contract or chain error, followed by the original text. */
export function explainError(error: unknown): string {
  const text = contractError(error);
  const known = EXPLANATIONS.find(([pattern]) => pattern.test(text));
  return known ? `${known[1]}（${text}）` : text;
}
