import type { SecureBinaryData } from "../types.js";
import { createSecureBuffer, toSBD } from "../utils.js";
import { deriveAesKey, deriveHmacKey } from "./keys.js";
import {
  assertCryptoDomain,
  createPayload,
  domainToBytes,
  IV_LENGTH,
  parsePayload,
  type CryptoDomain,
} from "./format.js";

/**
 * Validates plaintext and ensures a standard ArrayBuffer backing for Web Crypto.
 *
 * @param plain - Plaintext supplied by the consumer.
 * @returns The validated plaintext view.
 */
function normalizePlaintext(plain: SecureBinaryData): SecureBinaryData {
  if (!(plain instanceof Uint8Array)) {
    throw new Error("Plaintext must be a Uint8Array");
  }
  return toSBD(plain);
}

/**
 * Calculates the deterministic 12-byte IV for a domain and plaintext.
 *
 * @param plain - Plaintext covered by the IV.
 * @param domain - Authenticated payload domain.
 * @param hmacKey - Derived HMAC-SHA256 key.
 * @returns The first 12 bytes of the domain-separated HMAC signature.
 */
async function computeIv(
  plain: SecureBinaryData,
  domain: CryptoDomain,
  hmacKey: CryptoKey,
): Promise<SecureBinaryData> {
  const domainBytes = domainToBytes(domain);
  const input = createSecureBuffer(domainBytes.byteLength + 1 + plain.byteLength);
  input.set(domainBytes, 0);
  input[domainBytes.byteLength] = 0;
  input.set(plain, domainBytes.byteLength + 1);

  const signature = await crypto.subtle.sign("HMAC", hmacKey, input);
  const iv = createSecureBuffer(IV_LENGTH);
  iv.set(new Uint8Array(signature, 0, IV_LENGTH));
  return iv;
}

/**
 * Compares two IVs without early exit on the first different byte.
 *
 * @param left - IV stored in the payload.
 * @param right - IV recomputed from decrypted plaintext.
 * @returns True only when every byte matches.
 */
function ivMatches(left: SecureBinaryData, right: SecureBinaryData): boolean {
  let difference = left.byteLength === right.byteLength ? 0 : 1;
  const length = Math.min(left.byteLength, right.byteLength);
  for (let index = 0; index < length; index++) {
    difference |= left[index] ^ right[index];
  }
  return difference === 0;
}

/**
 * Encrypts plaintext deterministically using domain-separated AES-256-GCM.
 *
 * @param plain - Plaintext bytes to encrypt.
 * @param masterKey - Non-extractable HKDF master key.
 * @param domain - Authenticated purpose of the payload.
 * @returns A complete version 2 encrypted payload.
 */
export async function encryptDeterministic(
  plain: SecureBinaryData,
  masterKey: CryptoKey,
  domain: CryptoDomain,
): Promise<SecureBinaryData> {
  assertCryptoDomain(domain);
  const normalized = normalizePlaintext(plain);
  const [hmacKey, aesKey] = await Promise.all([
    deriveHmacKey(masterKey),
    deriveAesKey(masterKey, "encrypt"),
  ]);
  const iv = await computeIv(normalized, domain, hmacKey);
  const encrypted = await crypto.subtle.encrypt(
    {
      name: "AES-GCM",
      iv,
      additionalData: domainToBytes(domain),
      tagLength: 128,
    },
    aesKey,
    normalized,
  );

  return createPayload(iv, toSBD(new Uint8Array(encrypted)));
}

/**
 * Authenticates and decrypts a complete version 2 payload.
 *
 * @param payload - Encoded payload containing the marker, version, IV, ciphertext, and tag.
 * @param masterKey - Non-extractable HKDF master key.
 * @param domain - Expected authenticated purpose of the payload.
 * @returns The decrypted plaintext bytes.
 * @throws {Error} If validation, authentication, or deterministic IV verification fails.
 */
export async function decryptDeterministic(
  payload: SecureBinaryData,
  masterKey: CryptoKey,
  domain: CryptoDomain,
): Promise<SecureBinaryData> {
  assertCryptoDomain(domain);
  const { iv, ciphertext } = parsePayload(payload);
  const [hmacKey, aesKey] = await Promise.all([
    deriveHmacKey(masterKey),
    deriveAesKey(masterKey, "decrypt"),
  ]);

  let decrypted: ArrayBuffer;
  try {
    decrypted = await crypto.subtle.decrypt(
      {
        name: "AES-GCM",
        iv,
        additionalData: domainToBytes(domain),
        tagLength: 128,
      },
      aesKey,
      ciphertext,
    );
  } catch {
    throw new Error("Failed to authenticate encrypted payload");
  }

  const plaintext = createSecureBuffer(decrypted.byteLength);
  plaintext.set(new Uint8Array(decrypted));
  const expectedIv = await computeIv(plaintext, domain, hmacKey);
  if (!ivMatches(iv, expectedIv)) {
    throw new Error("Deterministic IV verification failed");
  }

  return plaintext;
}
