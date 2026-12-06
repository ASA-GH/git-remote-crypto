import type { SecureBinaryData } from "../types.js";
import { createSecureBuffer, encodeSecureText, toSBD } from "../utils.js";

/** Version byte stored immediately after the ENC marker. */
export const ENCRYPTION_VERSION = 0x02;
/** Number of deterministic IV bytes stored in every payload. */
export const IV_LENGTH = 12;
/** Number of authentication tag bytes appended by AES-GCM. */
export const GCM_TAG_LENGTH = 16;
/** Combined length of the three-letter marker and one-byte version. */
export const PAYLOAD_HEADER_LENGTH = 4;
/** Minimum valid payload size for an empty plaintext. */
export const MIN_PAYLOAD_LENGTH = PAYLOAD_HEADER_LENGTH + IV_LENGTH + GCM_TAG_LENGTH;

const MARKER = new Uint8Array([0x45, 0x4e, 0x43]);
const strictUtf8Decoder = new TextDecoder("utf-8", { fatal: true });

/** Authenticated purpose of a version 2 encrypted payload. */
export type CryptoDomain = "blob" | "tree-name" | "commit-message";

/** Parsed IV and ciphertext components of a version 2 payload. */
export interface ParsedPayload {
  /** Twelve-byte deterministic initialization vector. */
  iv: SecureBinaryData;
  /** Ciphertext followed by the 16-byte GCM authentication tag. */
  ciphertext: SecureBinaryData;
}

/**
 * Validates a domain supplied by TypeScript or JavaScript consumers.
 *
 * @param domain - Domain value to validate.
 * @throws {Error} If the domain is not supported by format version 2.
 */
export function assertCryptoDomain(domain: unknown): asserts domain is CryptoDomain {
  if (domain !== "blob" && domain !== "tree-name" && domain !== "commit-message") {
    throw new Error(`Unsupported crypto domain: ${String(domain)}`);
  }
}

/**
 * Encodes an authenticated domain for IV derivation and AES-GCM additional data.
 *
 * @param domain - Validated crypto domain.
 * @returns UTF-8 domain bytes.
 */
export function domainToBytes(domain: CryptoDomain): SecureBinaryData {
  return encodeSecureText(domain);
}

/**
 * Assembles a complete version 2 payload from its IV and authenticated ciphertext.
 *
 * @param iv - Twelve-byte deterministic initialization vector.
 * @param ciphertext - Ciphertext including the 16-byte GCM tag.
 * @returns The encoded version 2 payload.
 */
export function createPayload(
  iv: SecureBinaryData,
  ciphertext: SecureBinaryData,
): SecureBinaryData {
  if (iv.byteLength !== IV_LENGTH) {
    throw new Error("Initialization vector must contain exactly 12 bytes");
  }
  if (ciphertext.byteLength < GCM_TAG_LENGTH) {
    throw new Error("Ciphertext must include a 16-byte GCM tag");
  }

  const result = createSecureBuffer(PAYLOAD_HEADER_LENGTH + IV_LENGTH + ciphertext.byteLength);
  result.set(MARKER, 0);
  result[PAYLOAD_HEADER_LENGTH - 1] = ENCRYPTION_VERSION;
  result.set(iv, PAYLOAD_HEADER_LENGTH);
  result.set(ciphertext, PAYLOAD_HEADER_LENGTH + IV_LENGTH);
  return result;
}

/**
 * Validates and splits a complete version 2 payload.
 *
 * @param payload - Encoded payload supplied for decryption.
 * @returns The IV and ciphertext slices copied into secure buffers.
 * @throws {Error} If the payload is truncated, unmarked, or has an unsupported version.
 */
export function parsePayload(payload: SecureBinaryData): ParsedPayload {
  if (!(payload instanceof Uint8Array) || payload.byteLength < MIN_PAYLOAD_LENGTH) {
    throw new Error("Crypto payload is too short");
  }
  if (payload[0] !== MARKER[0] || payload[1] !== MARKER[1] || payload[2] !== MARKER[2]) {
    throw new Error("Invalid crypto payload marker");
  }
  if (payload[3] !== ENCRYPTION_VERSION) {
    throw new Error(`Unsupported crypto payload version: ${payload[3]}`);
  }

  return {
    iv: toSBD(payload.slice(PAYLOAD_HEADER_LENGTH, PAYLOAD_HEADER_LENGTH + IV_LENGTH)),
    ciphertext: toSBD(payload.slice(PAYLOAD_HEADER_LENGTH + IV_LENGTH)),
  };
}

/**
 * Encodes binary data as unpadded Base64URL for encrypted tree entry names.
 *
 * @param data - Binary data to encode.
 * @returns A Base64URL string without padding.
 */
export function encodeBase64Url(data: Uint8Array): string {
  let binary = "";
  for (const byte of data) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/**
 * Decodes an unpadded Base64URL tree entry name into secure binary data.
 *
 * @param value - Base64URL text supplied by a tree entry.
 * @returns Decoded bytes in a secure buffer.
 * @throws {Error} If the input contains invalid characters or length.
 */
export function decodeBase64Url(value: string): SecureBinaryData {
  if (!/^[A-Za-z0-9_-]*$/.test(value) || value.length % 4 === 1) {
    throw new Error("Invalid Base64URL payload");
  }

  const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
  let binary: string;
  try {
    binary = atob(padded);
  } catch {
    throw new Error("Invalid Base64URL payload");
  }

  const result = createSecureBuffer(binary.length);
  for (let index = 0; index < binary.length; index++) {
    result[index] = binary.charCodeAt(index);
  }
  return result;
}

/**
 * Encodes a valid JavaScript string as UTF-8 bytes.
 *
 * @param value - Tree entry name or domain text.
 * @returns UTF-8 bytes in a secure buffer.
 */
export function encodeUtf8(value: string): SecureBinaryData {
  return encodeSecureText(value);
}

/**
 * Decodes UTF-8 without silently replacing invalid byte sequences.
 *
 * @param data - Binary UTF-8 data to decode.
 * @returns The decoded tree entry name.
 * @throws {Error} If the byte sequence is not valid UTF-8.
 */
export function decodeUtf8(data: SecureBinaryData): string {
  try {
    return strictUtf8Decoder.decode(data);
  } catch {
    throw new Error("Invalid UTF-8 tree entry name");
  }
}
