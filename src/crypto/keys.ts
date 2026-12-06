import type { SecureBinaryData } from "../types.js";
import { encodeSecureText, toSBD } from "../utils.js";

const HMAC_HKDF_INFO = "git-remote-crypto:hmac";
const AES_HKDF_INFO = "git-remote-crypto:aes";

/**
 * Imports exactly 32 raw bytes as a non-extractable HKDF master key.
 *
 * @param rawKey - Raw 256-bit master-key bytes supplied by the consumer.
 * @returns A non-extractable CryptoKey usable only for key derivation.
 * @throws {Error} If the input is not a Uint8Array containing exactly 32 bytes.
 */
export async function importMasterKey(rawKey: SecureBinaryData): Promise<CryptoKey> {
  if (!(rawKey instanceof Uint8Array) || rawKey.byteLength !== 32) {
    throw new Error("Master key must contain exactly 32 bytes");
  }

  return crypto.subtle.importKey(
    "raw",
    toSBD(rawKey),
    { name: "HKDF" },
    false,
    ["deriveKey"],
  );
}

/**
 * Derives the HMAC-SHA256 key used for deterministic IV calculation.
 *
 * @param masterKey - Non-extractable HKDF master key.
 * @returns A non-extractable HMAC key with signing permission.
 */
export async function deriveHmacKey(masterKey: CryptoKey): Promise<CryptoKey> {
  return crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: new Uint8Array(0),
      info: encodeSecureText(HMAC_HKDF_INFO),
    },
    masterKey,
    { name: "HMAC", hash: "SHA-256", length: 256 },
    false,
    ["sign"],
  );
}

/**
 * Derives an AES-256-GCM key for one requested operation.
 *
 * @param masterKey - Non-extractable HKDF master key.
 * @param usage - Whether the derived key may encrypt or decrypt.
 * @returns A non-extractable AES key restricted to the requested operation.
 */
export async function deriveAesKey(
  masterKey: CryptoKey,
  usage: "encrypt" | "decrypt",
): Promise<CryptoKey> {
  return crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: new Uint8Array(0),
      info: encodeSecureText(AES_HKDF_INFO),
    },
    masterKey,
    { name: "AES-GCM", length: 256 },
    false,
    [usage],
  );
}
