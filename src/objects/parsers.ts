import type { SecureBinaryData, TreeEntry } from "../types.js";
import { createSecureBuffer, decodeSecureText, encodeSecureText, toSBD } from "../utils.js";
import { decodeUtf8, encodeUtf8 } from "../crypto/format.js";

/** Parsed binary Git tree with entries retained in their stored order. */
export interface ParsedTree {
  /** File and directory entries decoded from the tree body. */
  entries: TreeEntry[];
}

/** Commit header with both its logical first-line value and exact raw bytes. */
export interface CommitHeader {
  /** Header name before the first space. */
  name: string;
  /** First-line header value after the name and space. */
  value: string;
  /** Complete header block, including continuation lines and trailing newlines. */
  raw: SecureBinaryData;
}

/** Parsed unsigned commit headers and raw message bytes. */
export interface ParsedCommit {
  /** Headers in their original order, including repeated parent headers. */
  headers: CommitHeader[];
  /** Message bytes following the blank header/message separator line. */
  messageRaw: SecureBinaryData;
}

/**
 * Compares two unsigned byte arrays using Git's bytewise tree-name ordering.
 *
 * @param left - First byte array.
 * @param right - Second byte array.
 * @returns A negative, zero, or positive comparison result.
 */
function compareBytes(left: Uint8Array, right: Uint8Array): number {
  const length = Math.min(left.byteLength, right.byteLength);
  for (let index = 0; index < length; index++) {
    if (left[index] !== right[index]) return left[index] - right[index];
  }
  return left.byteLength - right.byteLength;
}

/**
 * Builds the byte sequence used to sort a tree entry, appending slash for trees.
 *
 * @param entry - Tree entry to encode for comparison.
 * @returns UTF-8 entry name with the Git directory marker when required.
 */
function treeEntrySortBytes(entry: TreeEntry): SecureBinaryData {
  const name = encodeUtf8(entry.name);
  const suffixLength = entry.type === "tree" ? 1 : 0;
  const result = createSecureBuffer(name.byteLength + suffixLength);
  result.set(name, 0);
  if (suffixLength) result[result.length - 1] = 0x2f;
  return result;
}

/**
 * Sorts tree entries by Git's raw-name rules and rejects duplicate stored names.
 *
 * @param entries - Tree entries to sort without mutating the input array.
 * @returns Entries sorted for serialization.
 */
export function sortTreeEntries(entries: TreeEntry[]): TreeEntry[] {
  const sorted = [...entries].sort((left, right) =>
    compareBytes(treeEntrySortBytes(left), treeEntrySortBytes(right))
  );

  for (let index = 1; index < sorted.length; index++) {
    if (compareBytes(treeEntrySortBytes(sorted[index - 1]), treeEntrySortBytes(sorted[index])) === 0) {
      throw new Error(`Duplicate tree entry name: ${sorted[index].name}`);
    }
  }
  return sorted;
}

/**
 * Parses a raw binary Git tree and validates every entry boundary and name.
 *
 * @param data - Raw tree body without the Git object frame header.
 * @returns Entries in their original stored order.
 * @throws {Error} If the tree is truncated, malformed, or contains unsupported entries.
 */
export function parseTree(data: SecureBinaryData): ParsedTree {
  const entries: TreeEntry[] = [];
  let position = 0;

  while (position < data.byteLength) {
    const modeEnd = data.indexOf(0x20, position);
    if (modeEnd === -1) throw new Error("Malformed tree: entry mode is missing a separator");
    const mode = decodeSecureText(toSBD(data.slice(position, modeEnd)));

    const nameEnd = data.indexOf(0, modeEnd + 1);
    if (nameEnd === -1) throw new Error("Malformed tree: entry name is missing a terminator");
    const name = decodeUtf8(toSBD(data.slice(modeEnd + 1, nameEnd)));
    if (!name || name.includes("/")) {
      throw new Error("Malformed tree: entry name must be non-empty and contain no slash");
    }

    const hashStart = nameEnd + 1;
    if (hashStart + 20 > data.byteLength) {
      throw new Error("Malformed tree: unexpected end of data inside object ID");
    }
    const hash = toSBD(data.slice(hashStart, hashStart + 20));

    let type: TreeEntry["type"];
    if (mode === "40000") {
      type = "tree";
    } else if (mode === "100644" || mode === "100755" || mode === "120000") {
      type = "blob";
    } else if (mode === "160000") {
      throw new Error("Gitlink entries are not supported");
    } else {
      throw new Error(`Unsupported tree entry mode: ${mode}`);
    }

    entries.push({ mode, type, name, hash });
    position = hashStart + 20;
  }

  return { entries };
}

/**
 * Serializes entries into Git's binary tree format after applying Git sort order.
 *
 * @param entries - Tree entries to encode.
 * @returns A valid raw tree body.
 */
export function serializeTree(entries: TreeEntry[]): SecureBinaryData {
  const sorted = sortTreeEntries(entries);
  const parts: Uint8Array[] = [];
  let bodyLength = 0;

  for (const entry of sorted) {
    if (entry.hash.byteLength !== 20) {
      throw new Error("Tree entry object ID must contain exactly 20 bytes");
    }
    const mode = encodeSecureText(entry.mode);
    const name = encodeUtf8(entry.name);
    parts.push(mode, new Uint8Array([0x20]), name, new Uint8Array([0]), entry.hash);
    bodyLength += mode.byteLength + 1 + name.byteLength + 1 + entry.hash.byteLength;
  }

  const result = createSecureBuffer(bodyLength);
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.byteLength;
  }
  return result;
}

/**
 * Parses commit headers while retaining exact raw blocks for lossless serialization.
 *
 * @param data - Raw commit body without the Git object frame header.
 * @returns Ordered headers and the unmodified message bytes.
 * @throws {Error} If the header separator or a header line is malformed.
 */
export function parseCommit(data: SecureBinaryData): ParsedCommit {
  let separator = -1;
  for (let index = 0; index < data.byteLength - 1; index++) {
    if (data[index] === 0x0a && data[index + 1] === 0x0a) {
      separator = index;
      break;
    }
  }
  if (separator === -1) {
    throw new Error("Invalid commit: header/message separator not found");
  }

  const headers: CommitHeader[] = [];
  let position = 0;

  while (position < separator) {
    const lineEnd = data.indexOf(0x0a, position);
    if (lineEnd === -1 || lineEnd > separator) {
      throw new Error("Invalid commit: unterminated header line");
    }

    const spaceIndex = data.indexOf(0x20, position);
    if (spaceIndex === -1 || spaceIndex > lineEnd || spaceIndex === position) {
      throw new Error("Invalid commit: malformed header line");
    }

    const name = decodeSecureText(toSBD(data.slice(position, spaceIndex)));
    const value = decodeSecureText(toSBD(data.slice(spaceIndex + 1, lineEnd)));
    let rawEnd = lineEnd + 1;

    while (rawEnd < separator && data[rawEnd] === 0x20) {
      const continuationEnd = data.indexOf(0x0a, rawEnd);
      if (continuationEnd === -1 || continuationEnd > separator) {
        throw new Error("Invalid commit: unterminated header continuation");
      }
      rawEnd = continuationEnd + 1;
    }

    headers.push({
      name,
      value,
      raw: toSBD(data.slice(position, rawEnd)),
    });
    position = rawEnd;
  }

  if (position !== separator && position !== separator + 1) {
    throw new Error("Invalid commit: inconsistent header boundaries");
  }

  return {
    headers,
    messageRaw: toSBD(data.slice(separator + 2)),
  };
}

/**
 * Serializes commit headers and a message using the original raw header blocks.
 *
 * @param headers - Ordered headers to write before the blank separator line.
 * @param messageRaw - Raw commit message bytes.
 * @returns A raw commit body preserving untouched header bytes exactly.
 */
export function serializeCommit(
  headers: CommitHeader[],
  messageRaw: SecureBinaryData,
): SecureBinaryData {
  const bodyLength = headers.reduce((length, header) => length + header.raw.byteLength, 1) + messageRaw.byteLength;
  const result = createSecureBuffer(bodyLength);
  let offset = 0;

  for (const header of headers) {
    if (header.raw.byteLength === 0 || header.raw[header.raw.byteLength - 1] !== 0x0a) {
      throw new Error("Commit header raw data must end with a newline");
    }
    result.set(header.raw, offset);
    offset += header.raw.byteLength;
  }

  result[offset] = 0x0a;
  result.set(messageRaw, offset + 1);
  return result;
}
