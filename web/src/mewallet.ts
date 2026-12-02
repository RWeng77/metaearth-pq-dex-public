// The official Meta Earth Wallet browser extension, used as the ordinary wallet that pays
// fees and submits transactions. It injects `window.meWallet`.
//
// The extension has no published developer documentation. The request shapes below were
// read from version 3.5.10 of the extension and exercised on the testnet on 2026-12-02: every method takes its parameters as one JSON
// string and resolves to a plain object. The wallet itself chooses the network, shows its
// own approval window for each transaction, simulates the transaction to set the fee, and
// broadcasts it; the page only receives the transaction hash.

interface MeWalletApi {
  connect(params: string): Promise<unknown>;
  disconnect(params: string): Promise<unknown>;
  requestTransaction(params: string): Promise<unknown>;
}

declare global {
  interface Window {
    meWallet?: MeWalletApi;
  }
}

interface WalletReply {
  status?: string;
  code?: string;
  message?: string;
  txHash?: string;
  addressList?: (string | { address?: string; isActive?: boolean })[];
}

const CANCELLED = new Set(['cancelled', 'AUTH_USER_REJECTED', 'AUTH_POPUP_CLOSED', 'TX_USER_REJECTED', 'TX_POPUP_CLOSED']);

export const meWalletInstalled = (): boolean => typeof window.meWallet?.requestTransaction === 'function';

function check(reply: unknown, doing: string): WalletReply {
  const value = (reply ?? {}) as WalletReply;
  if (value.status === 'error') {
    if (CANCELLED.has(value.code ?? '') || CANCELLED.has(value.message ?? '')) throw new Error(`你在 Meta Earth Wallet 取消了${doing}`);
    if (value.code === 'BRIDGE_REQUEST_TIMEOUT') {
      throw new Error(
        `等不到 Meta Earth Wallet 對${doing}的回應。如果錢包視窗裡 GasFee 顯示「--」、確認鍵按不下去，多半是錢包還在主網：請在錢包切換到 Meta Earth Testnet 後再試一次`,
      );
    }
    throw new Error(`Meta Earth Wallet 拒絕${doing}：${value.message ?? value.code ?? '沒有說明原因'}`);
  }
  return value;
}

/** Asks the wallet which address this site may use. Opens the wallet's approval window. */
export async function connectMeWallet(): Promise<string> {
  if (!window.meWallet) throw new Error('這個瀏覽器沒有安裝 Meta Earth Wallet 擴充功能');
  const reply = check(await window.meWallet.connect('{}'), '連線');
  const entries = (reply.addressList ?? []).map((entry) => (typeof entry === 'string' ? { address: entry, isActive: false } : entry));
  const chosen = entries.find((entry) => entry.isActive) ?? entries[0];
  if (!chosen?.address) throw new Error('Meta Earth Wallet 沒有回傳地址');
  return chosen.address;
}

export async function disconnectMeWallet(): Promise<void> {
  await window.meWallet?.disconnect('{}').catch(() => undefined);
}

/**
 * Asks the wallet to execute a contract message. Resolves to the transaction hash once
 * the user has approved it in the wallet and the wallet has broadcast it.
 */
export async function executeWithMeWallet(
  sender: string,
  contract: string,
  message: object,
  funds: { denom: string; amount: string }[] = [],
): Promise<string> {
  if (!window.meWallet) throw new Error('這個瀏覽器沒有安裝 Meta Earth Wallet 擴充功能');
  const request: Record<string, string> = {
    transactionType: 'ContractExecution',
    initiatingAddress: sender,
    contractAddress: contract,
    msg: JSON.stringify(message),
  };
  if (funds.length > 0) request.funds = JSON.stringify(funds);
  const reply = check(await window.meWallet.requestTransaction(JSON.stringify(request)), '這筆交易');
  if (!reply.txHash) throw new Error('Meta Earth Wallet 沒有回傳交易雜湊');
  return reply.txHash.toUpperCase();
}
