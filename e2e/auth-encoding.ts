// The bytes an account owner signs, and helpers to sign them.
//
// This is the signing-side twin of contracts/pq-dex/src/auth.rs: the two must build
// identical bytes. contracts/pq-dex/testdata/auth-vectors.json pins that, and the
// contract's `swap_sign_bytes` / `withdraw_sign_bytes` queries let you compare live.
//
// Uses only browser-safe APIs, so the front end imports this file unchanged.
import { sha256 } from '@noble/hashes/sha2.js';
import { ml_dsa44 } from '@noble/post-quantum/ml-dsa.js';

/** FIPS 204 context string. Must equal CONTEXT in auth.rs. */
export const CONTEXT = new TextEncoder().encode('metaearth-pq-dex/v1');

export const FORMAT_VERSION = 1;
export const ACTION_SWAP = 1;
export const ACTION_WITHDRAW = 2;

export const ASSET_MEC = 1;
export const ASSET_DEMO = 2;

/** Same shape as the contract's `SwapAuth` JSON, so one object serves both. */
export interface SwapAuth {
  /** base64 of the 32-byte account id */
  account_id: string;
  nonce: number;
  /** Unix time in seconds */
  deadline: number;
  offer_asset: number;
  /** decimal string, in the asset's smallest unit */
  offer_amount: string;
  min_receive: string;
}

/** Same shape as the contract's `WithdrawAuth` JSON. */
export interface WithdrawAuth {
  account_id: string;
  nonce: number;
  deadline: number;
  asset: number;
  amount: string;
  recipient: string;
}

export function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

export function fromBase64(text: string): Uint8Array {
  return Uint8Array.from(atob(text), (char) => char.charCodeAt(0));
}

/** The account id of a public key: its SHA-256. */
export function accountId(publicKey: Uint8Array): Uint8Array {
  return sha256(publicKey);
}

/** Big-endian unsigned integer of a fixed width. */
function uint(value: bigint | number | string, bytes: number): Uint8Array {
  let rest = BigInt(value);
  if (rest < 0n || rest >= 1n << BigInt(bytes * 8)) {
    throw new Error(`${value} does not fit in ${bytes} bytes`);
  }
  const out = new Uint8Array(bytes);
  for (let i = bytes - 1; i >= 0; i--) {
    out[i] = Number(rest & 0xffn);
    rest >>= 8n;
  }
  return out;
}

/** Text with a 2-byte big-endian length in front. */
function text(value: string): Uint8Array[] {
  const bytes = new TextEncoder().encode(value);
  return [uint(bytes.length, 2), bytes];
}

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function header(
  action: number,
  chainId: string,
  contract: string,
  auth: { account_id: string; nonce: number; deadline: number },
): Uint8Array[] {
  const id = fromBase64(auth.account_id);
  if (id.length !== 32) throw new Error('account id must be 32 bytes');
  return [
    uint(FORMAT_VERSION, 1),
    uint(action, 1),
    ...text(chainId),
    ...text(contract),
    id,
    uint(auth.nonce, 8),
    uint(auth.deadline, 8),
  ];
}

export function swapSignBytes(chainId: string, contract: string, auth: SwapAuth): Uint8Array {
  return concat([
    ...header(ACTION_SWAP, chainId, contract, auth),
    uint(auth.offer_asset, 1),
    uint(auth.offer_amount, 16),
    uint(auth.min_receive, 16),
  ]);
}

export function withdrawSignBytes(chainId: string, contract: string, auth: WithdrawAuth): Uint8Array {
  return concat([
    ...header(ACTION_WITHDRAW, chainId, contract, auth),
    uint(auth.asset, 1),
    uint(auth.amount, 16),
    ...text(auth.recipient),
  ]);
}

/**
 * Pure ML-DSA-44 signature (no pre-hash) with the fixed context string.
 * Signing is randomized by default, as FIPS 204 recommends. Pass
 * `deterministic: true` only to produce reproducible test vectors.
 */
export function sign(
  bytes: Uint8Array,
  secretKey: Uint8Array,
  options: { deterministic?: boolean; context?: Uint8Array } = {},
): Uint8Array {
  return ml_dsa44.sign(bytes, secretKey, {
    context: options.context ?? CONTEXT,
    ...(options.deterministic ? { extraEntropy: false as const } : {}),
  });
}
