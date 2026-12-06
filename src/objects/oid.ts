import type { GitObject, SecureBinaryData } from "../types.js";
import { createSecureBuffer, encodeSecureText } from "../utils.js";

/** Number of raw bytes in a SHA-1 Git object ID. */
export const OID_BYTE_LENGTH = 20;
/** Number of lowercase hexadecimal characters in a SHA-1 Git object ID. */
export const OID_HEX_LENGTH = 40;

/**
 * Converts binary data to lowercase hexadecimal without depending on a Node runtime.
 *
 * @param data - Binary data to encode.
 * @returns Lowercase hexadecimal text.
 */
export function bytesToHex(data: Uint8Array): string {
  return Array.from(data, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * Validates and converts a 20-byte binary OID to its hexadecimal representation.
 *
 * @param oid - Binary object ID to convert.
 * @returns Forty lowercase hexadecimal characters.
 * @throws {Error} If the input does not contain exactly 20 bytes.
 */
export function bytesToOid(oid: Uint8Array): string {
  if (oid.byteLength !== OID_BYTE_LENGTH) {
    throw new Error("Binary OID must contain exactly 20 bytes");
  }
  return bytesToHex(oid);
}

/**
 * Validates and decodes a hexadecimal Git object ID.
 *
 * @param oid - Forty-character hexadecimal object ID.
 * @returns Twenty bytes in a secure buffer.
 * @throws {Error} If the OID has an invalid length or contains non-hexadecimal characters.
 */
export function oidToBytes(oid: string): SecureBinaryData {
  if (typeof oid !== "string" || !/^[0-9a-fA-F]{40}$/.test(oid)) {
    throw new Error("OID must contain exactly 40 hexadecimal characters");
  }

  const result = createSecureBuffer(OID_BYTE_LENGTH);
  for (let index = 0; index < result.length; index++) {
    result[index] = Number.parseInt(oid.slice(index * 2, index * 2 + 2), 16);
  }
  return result;
}

/**
 * Computes a Git-compatible SHA-1 object ID from actual object contents.
 *
 * @param type - Git object type written into the frame header.
 * @param object - Raw object contents excluding the frame header.
 * @returns The 40-character lowercase SHA-1 object ID.
 */
export async function computeGitOid(
  type: GitObject["type"],
  object: SecureBinaryData,
): Promise<string> {
  const header = encodeSecureText(`${type} ${object.byteLength}\0`);
  const framed = createSecureBuffer(header.byteLength + object.byteLength);
  framed.set(header, 0);
  framed.set(object, header.byteLength);

  const digest = await crypto.subtle.digest("SHA-1", framed);
  return bytesToHex(new Uint8Array(digest));
}
