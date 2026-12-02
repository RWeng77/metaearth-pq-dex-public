// CosmJS client for ME Hub.
//
// ME Hub stores accounts as Ethermint `EthAccount`, which stock CosmJS refuses to
// decode ("Unsupported type"). An EthAccount is just a normal BaseAccount plus a code
// hash, so this client unwraps it.
//
// ME Hub also rejects any transaction whose total fee is below 10000 umec, however
// little gas it uses, so automatic fees are raised to that floor.
import { SigningCosmWasmClient, type SigningCosmWasmClientOptions } from '@cosmjs/cosmwasm-stargate';
import type { EncodeObject, OfflineSigner } from '@cosmjs/proto-signing';
import {
  accountFromAny,
  calculateFee,
  type Account,
  type DeliverTxResponse,
  type GasPrice,
  type StdFee,
} from '@cosmjs/stargate';
import { Tendermint37Client } from '@cosmjs/tendermint-rpc';
import { BinaryReader } from 'cosmjs-types/binary';

const ETH_ACCOUNT = '/ethermint.types.v1.EthAccount';
const BASE_ACCOUNT = '/cosmos.auth.v1beta1.BaseAccount';

export const FEE_DENOM = 'umec';
/** Smallest total fee the chain accepts for any transaction. */
export const MIN_FEE = 10_000n;
/** Simulated gas is multiplied by this to leave headroom. */
const GAS_MULTIPLIER = 1.4;

/** EthAccount { BaseAccount base_account = 1; string code_hash = 2; } -> BaseAccount bytes */
function baseAccountBytes(ethAccount: Uint8Array): Uint8Array {
  const reader = new BinaryReader(ethAccount);
  while (reader.pos < reader.len) {
    const tag = reader.uint32();
    if (tag >>> 3 === 1) return reader.bytes();
    reader.skipType(tag & 7);
  }
  throw new Error('EthAccount has no base_account field');
}

/** Raises a fee to the chain's minimum if it is below it. */
export function withMinFee(fee: StdFee): StdFee {
  const paid = BigInt(fee.amount.find((coin) => coin.denom === FEE_DENOM)?.amount ?? '0');
  if (paid >= MIN_FEE) return fee;
  return { ...fee, amount: [{ denom: FEE_DENOM, amount: MIN_FEE.toString() }] };
}

export class MeClient extends SigningCosmWasmClient {
  private meGasPrice?: GasPrice;

  static async connectMe(
    rpc: string,
    signer: OfflineSigner,
    options: SigningCosmWasmClientOptions = {},
  ): Promise<MeClient> {
    const client = new MeClient(await Tendermint37Client.connect(rpc), signer, options);
    client.meGasPrice = options.gasPrice;
    return client;
  }

  override async signAndBroadcast(
    signerAddress: string,
    messages: readonly EncodeObject[],
    fee: StdFee | 'auto' | number,
    memo = '',
  ): Promise<DeliverTxResponse> {
    let stdFee: StdFee;
    if (fee === 'auto' || typeof fee === 'number') {
      if (!this.meGasPrice) throw new Error('automatic fees need a gasPrice option');
      const simulated = await this.simulate(signerAddress, messages, memo);
      const multiplier = typeof fee === 'number' ? fee : GAS_MULTIPLIER;
      stdFee = calculateFee(Math.ceil(simulated * multiplier), this.meGasPrice);
    } else {
      stdFee = fee;
    }
    return super.signAndBroadcast(signerAddress, messages, withMinFee(stdFee), memo);
  }

  override async getAccount(address: string): Promise<Account | null> {
    const any = await this.forceGetQueryClient().auth.account(address);
    if (!any) return null;
    if (any.typeUrl === ETH_ACCOUNT) {
      return accountFromAny({ typeUrl: BASE_ACCOUNT, value: baseAccountBytes(any.value) });
    }
    return accountFromAny(any);
  }
}
