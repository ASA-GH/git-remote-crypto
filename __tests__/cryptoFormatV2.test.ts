import { beforeAll, describe, expect, test } from "vitest";
import type { SecureBinaryData } from "../src/types.js";
import { createSecureBuffer } from "../src/utils.js";
import { deriveAesKey, importMasterKey } from "../src/crypto/keys.js";
import {
  createPayload,
  decodeBase64Url,
  decodeUtf8,
  domainToBytes,
  encodeBase64Url,
  encodeUtf8,
  ENCRYPTION_VERSION,
  MIN_PAYLOAD_LENGTH,
  parsePayload,
  type CryptoDomain,
} from "../src/crypto/format.js";
import {
  decryptDeterministic,
  encryptDeterministic,
} from "../src/crypto/deterministic.js";

/** Fixed plaintext and expected payload pairs for each authenticated domain. */
interface TestVector {
  /** Domain used for encryption and authenticated decryption. */
  domain: CryptoDomain;
  /** Original plaintext encoded as hexadecimal. */
  plaintextHex: string;
  /** Independently generated expected version 2 payload encoded as hexadecimal. */
  expectedPayloadHex: string;
}

/** Sequential bytes 00 through 1f used as the deterministic test master key. */
const TEST_KEY_HEX = "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f";

/** Expected payloads independently generated from the version 2 specification. */
const TEST_VECTORS: TestVector[] = [
  {
    domain: "blob",
    plaintextHex: "000102034142ff",
    expectedPayloadHex: "454e43024d7317583f94b27c6cc0daffdacde30f6fdd73a1f13271063221b384c1a23ba6ab08af",
  },
  {
    domain: "tree-name",
    plaintextHex: "d181d0b5d0bad180d0b5d1822e6d64",
    expectedPayloadHex: "454e4302b98fe8a2ba25c747e374f6e8148d8d0dc333a1ecb0b97afb8e2665e5381227f78324b0d8c12b2f418145a1",
  },
  {
    domain: "commit-message",
    plaintextHex: "666561743a2061646420656e63727970746564206e6f7465730a",
    expectedPayloadHex: "454e4302caf11ff9a279857f68c31743f3f42be95382bcbf5b25162eabd3d747206af7f457c0a50533dc684a50f0dda4d4440705ddcf6150959d",
  },
];

/**
 * Converts fixed hexadecimal test data into secure binary data.
 *
 * @param hex - Hexadecimal input containing complete bytes.
 * @returns Decoded bytes in a secure buffer.
 */
function bytesFromHex(hex: string): SecureBinaryData {
  const result = createSecureBuffer(hex.length / 2);
  for (let index = 0; index < result.length; index++) {
    result[index] = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16);
  }
  return result;
}

/**
 * Converts binary output to hexadecimal for exact vector comparisons.
 *
 * @param data - Binary data to format.
 * @returns Lowercase hexadecimal bytes.
 */
function bytesToHex(data: Uint8Array): string {
  return Array.from(data, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

const masterKeyBytes = bytesFromHex(TEST_KEY_HEX);
let masterKey: CryptoKey;

/** Imports the fixed master key once for all independent crypto scenarios. */
beforeAll(async () => {
  masterKey = await importMasterKey(masterKeyBytes);
});

describe("crypto format v2 test vectors", () => {
  /** Verifies exact version 2 bytes and a lossless round trip for every authenticated domain. */
  test.each(TEST_VECTORS)("matches the fixed $domain vector", async (vector) => {
    const plaintext = bytesFromHex(vector.plaintextHex);
    const encrypted = await encryptDeterministic(plaintext, masterKey, vector.domain);

    expect(bytesToHex(encrypted)).toBe(vector.expectedPayloadHex);
    expect(encrypted.slice(0, 4)).toStrictEqual(new Uint8Array([0x45, 0x4e, 0x43, ENCRYPTION_VERSION]));

    const decrypted = await decryptDeterministic(encrypted, masterKey, vector.domain);
    expect(bytesToHex(decrypted)).toBe(vector.plaintextHex);
  });
});

describe("deterministic crypto behavior", () => {
  /** Verifies repeated encryption with the same key and domain produces identical bytes. */
  test("produces identical ciphertext for identical input", async () => {
    const plaintext = encodeUtf8("repeatable content");

    const first = await encryptDeterministic(plaintext, masterKey, "blob");
    const second = await encryptDeterministic(plaintext, masterKey, "blob");

    expect(second).toStrictEqual(first);
  });

  /** Verifies domains produce different ciphertext and reject cross-domain substitution. */
  test("separates authenticated domains", async () => {
    const plaintext = encodeUtf8("same content in two contexts");
    const blob = await encryptDeterministic(plaintext, masterKey, "blob");
    const treeName = await encryptDeterministic(plaintext, masterKey, "tree-name");

    expect(treeName).not.toStrictEqual(blob);
    await expect(decryptDeterministic(blob, masterKey, "tree-name"))
      .rejects.toThrow("Failed to authenticate encrypted payload");
  });

  /** Verifies another master key produces different ciphertext and cannot decrypt the original. */
  test("rejects decryption with a different master key", async () => {
    const plaintext = encodeUtf8("key-specific content");
    const encrypted = await encryptDeterministic(plaintext, masterKey, "blob");
    const otherRawKey = createSecureBuffer(32);
    otherRawKey.fill(0xff);
    const otherKey = await importMasterKey(otherRawKey);
    const otherCiphertext = await encryptDeterministic(plaintext, otherKey, "blob");

    expect(otherCiphertext).not.toStrictEqual(encrypted);
    await expect(decryptDeterministic(encrypted, otherKey, "blob"))
      .rejects.toThrow("Failed to authenticate encrypted payload");
  });

  /** Verifies unsupported payload versions fail before AES decryption begins. */
  test("rejects an unsupported payload version", async () => {
    const encrypted = await encryptDeterministic(encodeUtf8("versioned"), masterKey, "blob");
    encrypted[3] = 0x01;

    await expect(decryptDeterministic(encrypted, masterKey, "blob"))
      .rejects.toThrow("Unsupported crypto payload version: 1");
  });

  /** Verifies payloads shorter than the header, IV, and GCM tag are rejected. */
  test("rejects truncated payloads", async () => {
    const encrypted = await encryptDeterministic(encodeUtf8("truncated"), masterKey, "blob");
    const truncated = encrypted.slice(0, MIN_PAYLOAD_LENGTH - 1) as SecureBinaryData;

    await expect(decryptDeterministic(truncated, masterKey, "blob"))
      .rejects.toThrow("Crypto payload is too short");
  });

  /** Verifies unmarked plaintext is not silently accepted as an encrypted payload. */
  test("rejects an invalid marker", async () => {
    const plaintext = createSecureBuffer(MIN_PAYLOAD_LENGTH);

    await expect(decryptDeterministic(plaintext, masterKey, "blob"))
      .rejects.toThrow("Invalid crypto payload marker");
  });

  /** Verifies any ciphertext modification is detected by GCM authentication. */
  test("rejects tampered ciphertext", async () => {
    const encrypted = await encryptDeterministic(encodeUtf8("tamper evidence"), masterKey, "blob");
    const tampered = encrypted.slice() as SecureBinaryData;
    tampered[tampered.length - 1] ^= 0x01;

    await expect(decryptDeterministic(tampered, masterKey, "blob"))
      .rejects.toThrow("Failed to authenticate encrypted payload");
  });

  /** Verifies a valid GCM payload with a non-deterministic IV fails canonical IV verification. */
  test("rejects a non-canonical IV after authenticated decryption", async () => {
    const plaintext = encodeUtf8("non-canonical IV");
    const nonCanonicalIv = createSecureBuffer(12);
    nonCanonicalIv.fill(0x09);
    const aesKey = await deriveAesKey(masterKey, "encrypt");
    const ciphertext = new Uint8Array(await crypto.subtle.encrypt(
      {
        name: "AES-GCM",
        iv: nonCanonicalIv,
        additionalData: domainToBytes("blob"),
        tagLength: 128,
      },
      aesKey,
      plaintext,
    ));
    const payload = createPayload(nonCanonicalIv, ciphertext);

    await expect(decryptDeterministic(payload, masterKey, "blob"))
      .rejects.toThrow("Deterministic IV verification failed");
  });
});

describe("format helpers", () => {
  /** Verifies Base64URL output is unpadded and restores arbitrary binary input. */
  test("round-trips Base64URL without padding", () => {
    const binary = new Uint8Array([0xfb, 0xff, 0xfe]);
    const encoded = encodeBase64Url(binary);

    expect(encoded).toBe("-__-");
    expect(encoded).not.toContain("=");
    expect(decodeBase64Url(encoded)).toStrictEqual(binary);
  });

  /** Verifies malformed Base64URL characters and impossible lengths are rejected. */
  test("rejects invalid Base64URL input", () => {
    expect(() => decodeBase64Url("a")).toThrow("Invalid Base64URL payload");
    expect(() => decodeBase64Url("abc$")).toThrow("Invalid Base64URL payload");
  });

  /** Verifies Unicode names survive UTF-8 encoding and decoding without loss. */
  test("round-trips Unicode tree entry names", () => {
    const encoded = encodeUtf8("секрет.md");

    expect(decodeUtf8(encoded)).toBe("секрет.md");
  });

  /** Verifies malformed UTF-8 is rejected instead of being replaced with U+FFFD. */
  test("rejects invalid UTF-8", () => {
    const invalid = new Uint8Array([0xc3, 0x28]) as SecureBinaryData;

    expect(() => decodeUtf8(invalid)).toThrow("Invalid UTF-8 tree entry name");
  });

  /** Verifies payload parsing returns the stored IV for format-level inspection. */
  test("parses the stored IV from a version 2 payload", async () => {
    const encrypted = await encryptDeterministic(encodeUtf8("IV inspection"), masterKey, "blob");
    const { iv, ciphertext } = parsePayload(encrypted);

    expect(iv).toStrictEqual(encrypted.slice(4, 16));
    expect(ciphertext).toStrictEqual(encrypted.slice(16));
  });
});

describe("master key import", () => {
  /** Verifies imported keys are non-extractable and restricted to HKDF derivation. */
  test("imports a non-extractable 32-byte HKDF key", () => {
    expect(masterKey.extractable).toBe(false);
    expect(masterKey.algorithm.name).toBe("HKDF");
    expect(masterKey.usages).toStrictEqual(["deriveKey"]);
  });

  /** Verifies raw keys shorter or longer than 256 bits are rejected. */
  test.each([0, 16, 31, 33])("rejects a raw key of %i bytes", async (size) => {
    await expect(importMasterKey(createSecureBuffer(size)))
      .rejects.toThrow("Master key must contain exactly 32 bytes");
  });
});
