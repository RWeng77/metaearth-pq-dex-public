// The post-quantum (ML-DSA-44) key that authorizes swaps and withdrawals.
//
// Only the 32-byte seed is kept, encrypted with a password (PBKDF2-SHA-256 then
// AES-256-GCM). The same encrypted record is what the backup file contains.
// There is no recovery: the contract cannot change an account's key, so a lost
// key or password means the funds in that account stay there forever.
import { ml_dsa44 } from '@noble/post-quantum/ml-dsa.js';
import { accountId, fromBase64, toBase64 } from '@shared/auth-encoding.ts';

const STORAGE_KEY = 'pqdex.pqKey';
const PBKDF2_ITERATIONS = 600_000;

export interface StoredKey {
  format: 'pq-dex-key/v1';
  algorithm: 'ML-DSA-44';
  /** base64 of sha256(public key) */
  accountId: string;
  publicKey: string;
  kdf: { name: 'PBKDF2'; hash: 'SHA-256'; iterations: number; salt: string };
  cipher: { name: 'AES-GCM'; iv: string; ciphertext: string };
  /** True once the user has downloaded the backup file. */
  backedUp: boolean;
}

export interface UnlockedKey {
  accountId: string;
  publicKey: Uint8Array;
  secretKey: Uint8Array;
}

async function aesKey(password: string, salt: Uint8Array, iterations: number): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt: salt as BufferSource, iterations },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

export async function createKey(password: string): Promise<StoredKey> {
  const seed = crypto.getRandomValues(new Uint8Array(32));
  const { publicKey } = ml_dsa44.keygen(seed);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await aesKey(password, salt, PBKDF2_ITERATIONS);
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, seed));
  seed.fill(0);
  return {
    format: 'pq-dex-key/v1',
    algorithm: 'ML-DSA-44',
    accountId: toBase64(accountId(publicKey)),
    publicKey: toBase64(publicKey),
    kdf: { name: 'PBKDF2', hash: 'SHA-256', iterations: PBKDF2_ITERATIONS, salt: toBase64(salt) },
    cipher: { name: 'AES-GCM', iv: toBase64(iv), ciphertext: toBase64(ciphertext) },
    backedUp: false,
  };
}

/** Decrypts the seed and rebuilds the key pair. Throws if the password is wrong. */
export async function unlockKey(stored: StoredKey, password: string): Promise<UnlockedKey> {
  const key = await aesKey(password, fromBase64(stored.kdf.salt), stored.kdf.iterations);
  let seed: Uint8Array;
  try {
    seed = new Uint8Array(
      await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: fromBase64(stored.cipher.iv) as BufferSource },
        key,
        fromBase64(stored.cipher.ciphertext) as BufferSource,
      ),
    );
  } catch {
    throw new Error('密碼錯誤');
  }
  const { publicKey, secretKey } = ml_dsa44.keygen(seed);
  seed.fill(0);
  if (toBase64(publicKey) !== stored.publicKey) throw new Error('金鑰檔內容不一致');
  return { accountId: stored.accountId, publicKey, secretKey };
}

export function loadStoredKey(): StoredKey | null {
  const text = localStorage.getItem(STORAGE_KEY);
  return text ? (JSON.parse(text) as StoredKey) : null;
}

export function saveStoredKey(stored: StoredKey): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(stored));
}

export function forgetStoredKey(): void {
  localStorage.removeItem(STORAGE_KEY);
}

/** Parses a backup file. Only checks its shape; the password check happens on unlock. */
export function parseBackup(text: string): StoredKey {
  const parsed = JSON.parse(text) as Partial<StoredKey>;
  if (parsed.format !== 'pq-dex-key/v1' || !parsed.publicKey || !parsed.cipher || !parsed.kdf || !parsed.accountId) {
    throw new Error('這不是 pq-dex 的金鑰備份檔');
  }
  return { ...(parsed as StoredKey), backedUp: true };
}

export function downloadBackup(stored: StoredKey): void {
  const { backedUp: _, ...file } = stored;
  const blob = new Blob([JSON.stringify(file, null, 2)], { type: 'application/json' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = `pq-dex-key-${hexPrefix(stored.accountId)}.json`;
  link.click();
  URL.revokeObjectURL(link.href);
}

/** First 8 hex characters of an account id, for display and file names. */
export function hexPrefix(accountIdBase64: string, bytes = 4): string {
  return Array.from(fromBase64(accountIdBase64).slice(0, bytes), (b) => b.toString(16).padStart(2, '0')).join('');
}

export function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}
