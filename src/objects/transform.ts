import type { GitObject, SecureBinaryData, TreeEntry } from "../types.js";
import { encodeSecureText, toSBD } from "../utils.js";
import { decryptDeterministic, encryptDeterministic } from "../crypto/deterministic.js";
import {
  decodeBase64Url,
  decodeUtf8,
  encodeBase64Url,
  encodeUtf8,
  ENCRYPTION_VERSION,
} from "../crypto/format.js";
import { bytesToOid, computeGitOid, oidToBytes } from "./oid.js";
import {
  parseCommit,
  parseTree,
  serializeCommit,
  serializeTree,
  type CommitHeader,
} from "./parsers.js";

/** Direction used when applying a caller-supplied object-ID mapping. */
export type ObjectTransformMode = "encrypt" | "decrypt";

/** Maps one child object ID to its counterpart in the other object graph. */
export type OidMapper = (oid: string) => string | Promise<string>;

/** Master key and optional graph-level mapping used by object transformations. */
export interface ObjectTransformOptions {
  /** Non-extractable master key shared by both object graphs. */
  masterKey: CryptoKey;
  /** Optional child-OID mapping; identity mapping is used when omitted. */
  mapOid?: OidMapper;
}

/**
 * Checks whether binary data carries the version 2 encryption marker.
 *
 * @param data - Payload to inspect.
 * @returns True when the payload starts with ENC and format version 2.
 */
function hasEncryptionMarker(data: SecureBinaryData): boolean {
  return data.byteLength >= 4 &&
    data[0] === 0x45 &&
    data[1] === 0x4e &&
    data[2] === 0x43 &&
    data[3] === ENCRYPTION_VERSION;
}

/**
 * Checks whether a tree entry name contains a marked Base64URL ciphertext.
 *
 * @param name - Stored tree entry name.
 * @returns True when decoding yields a version 2 encrypted payload.
 */
function hasEncryptedTreeName(name: string): boolean {
  try {
    return hasEncryptionMarker(decodeBase64Url(name));
  } catch {
    return false;
  }
}

/**
 * Recomputes an OID only when an object changed, preserving identity mapping otherwise.
 *
 * @param original - Original object returned for identity mappings.
 * @param object - Transformed object body.
 * @param changed - Whether any protected field or child reference changed.
 * @returns The original object or a transformed object with its actual Git OID.
 */
async function finalizeTransform(
  original: GitObject,
  object: SecureBinaryData,
  changed: boolean,
): Promise<GitObject> {
  if (!changed) return original;
  return {
    ...original,
    object,
    oid: await computeGitOid(original.type, object),
  };
}

/**
 * Encrypts or decrypts a complete blob while retaining legacy plaintext identity.
 *
 * @param gitObject - Blob object to transform.
 * @param mode - Encryption or decryption direction.
 * @param masterKey - Repository master key.
 * @returns The transformed blob with an OID matching its stored bytes.
 */
async function transformBlob(
  gitObject: GitObject,
  mode: ObjectTransformMode,
  masterKey: CryptoKey,
): Promise<GitObject> {
  const marked = hasEncryptionMarker(gitObject.object);
  if ((mode === "encrypt" && marked) || (mode === "decrypt" && !marked)) {
    return gitObject;
  }

  const transformed = mode === "encrypt"
    ? await encryptDeterministic(gitObject.object, masterKey, "blob")
    : await decryptDeterministic(gitObject.object, masterKey, "blob");
  return finalizeTransform(gitObject, transformed, true);
}

/**
 * Transforms tree entry names and their child OIDs, then restores Git sort order.
 *
 * @param gitObject - Tree object to transform.
 * @param mode - Encryption or decryption direction.
 * @param options - Master key and child-OID mapping.
 * @returns The transformed tree or the original object for an identity mapping.
 */
async function transformTree(
  gitObject: GitObject,
  mode: ObjectTransformMode,
  options: ObjectTransformOptions,
): Promise<GitObject> {
  const { entries } = parseTree(gitObject.object);
  const mapOid = options.mapOid ?? ((oid: string) => oid);
  const transformedEntries: TreeEntry[] = [];
  let changed = false;

  for (const entry of entries) {
    const marked = hasEncryptedTreeName(entry.name);
    if ((mode === "encrypt" && marked) || (mode === "decrypt" && !marked)) {
      transformedEntries.push(entry);
      continue;
    }

    let transformedName: string;
    if (mode === "encrypt") {
      const encryptedName = await encryptDeterministic(encodeUtf8(entry.name), options.masterKey, "tree-name");
      transformedName = encodeBase64Url(encryptedName);
    } else {
      const encryptedName = decodeBase64Url(entry.name);
      const decryptedName = await decryptDeterministic(encryptedName, options.masterKey, "tree-name");
      transformedName = decodeUtf8(decryptedName);
    }

    const currentOid = bytesToOid(entry.hash);
    const mappedOid = await mapOid(currentOid);
    const mappedHash = oidToBytes(mappedOid);
    if (mappedOid !== currentOid) changed = true;

    transformedEntries.push({
      ...entry,
      name: transformedName,
      hash: mappedHash,
    });
    if (transformedName !== entry.name) changed = true;
  }

  return finalizeTransform(gitObject, serializeTree(transformedEntries), changed);
}

/**
 * Replaces commit tree and parent OIDs while preserving every unrelated raw header.
 *
 * @param headers - Original commit headers in their stored order.
 * @param mapOid - Caller-supplied mapping for tree and parent IDs.
 * @returns Updated headers and whether any reference changed.
 */
async function transformCommitReferences(
  headers: CommitHeader[],
  mapOid: OidMapper,
): Promise<{ headers: CommitHeader[]; changed: boolean }> {
  const transformed: CommitHeader[] = [];
  let changed = false;

  for (const header of headers) {
    if (header.name !== "tree" && header.name !== "parent") {
      transformed.push(header);
      continue;
    }

    oidToBytes(header.value);
    const mappedOid = await mapOid(header.value);
    oidToBytes(mappedOid);
    if (mappedOid !== header.value) changed = true;

    transformed.push(mappedOid === header.value
      ? header
      : {
          name: header.name,
          value: mappedOid,
          raw: encodeSecureText(`${header.name} ${mappedOid}\n`),
        });
  }

  return { headers: transformed, changed };
}

/**
 * Transforms commit references and message while rejecting signatures that cannot survive.
 *
 * @param gitObject - Commit object to transform.
 * @param mode - Encryption or decryption direction.
 * @param options - Master key and tree/parent OID mapping.
 * @returns The transformed commit or the original object for an identity mapping.
 */
async function transformCommit(
  gitObject: GitObject,
  mode: ObjectTransformMode,
  options: ObjectTransformOptions,
): Promise<GitObject> {
  const { headers, messageRaw } = parseCommit(gitObject.object);
  if (headers.some((header) =>
    header.name === "gpgsig" || header.name === "gpgsig-sha256" || header.name === "mergetag"
  )) {
    throw new Error("Signed commits are not supported");
  }

  const marked = hasEncryptionMarker(messageRaw);
  if ((mode === "encrypt" && marked) || (mode === "decrypt" && !marked)) {
    return gitObject;
  }

  const mapOid = options.mapOid ?? ((oid: string) => oid);
  const references = await transformCommitReferences(headers, mapOid);
  const transformedMessage = mode === "encrypt"
    ? await encryptDeterministic(messageRaw, options.masterKey, "commit-message")
    : await decryptDeterministic(messageRaw, options.masterKey, "commit-message");
  const transformed = serializeCommit(references.headers, transformedMessage);

  return finalizeTransform(gitObject, transformed, true);
}

/**
 * Applies a reversible transformation to one supported Git object without traversing history.
 *
 * @param gitObject - Blob, tree, or unsigned commit to transform.
 * @param mode - Encryption or decryption direction.
 * @param options - Master key and optional child-OID mapping.
 * @returns A valid transformed object with an OID computed from its actual bytes.
 * @throws {Error} For tags, malformed input, invalid mappings, signatures, or crypto failures.
 */
async function transformObject(
  gitObject: GitObject,
  mode: ObjectTransformMode,
  options: ObjectTransformOptions,
): Promise<GitObject> {
  if (gitObject.type === "tag") {
    throw new Error("Tag objects are not supported");
  }

  if (gitObject.type === "blob") return transformBlob(gitObject, mode, options.masterKey);
  if (gitObject.type === "tree") return transformTree(gitObject, mode, options);
  if (gitObject.type === "commit") return transformCommit(gitObject, mode, options);
  throw new Error(`Unsupported Git object type: ${String(gitObject.type)}`);
}

/**
 * Encrypts one Git object and replaces child references through the supplied mapping.
 *
 * @param gitObject - Plaintext blob, tree, or unsigned commit.
 * @param options - Master key and optional child-OID mapping.
 * @returns The encrypted object and its encrypted-graph OID.
 */
export async function encryptGitObject(
  gitObject: GitObject,
  options: ObjectTransformOptions,
): Promise<GitObject> {
  return transformObject(gitObject, "encrypt", options);
}

/**
 * Decrypts one Git object and restores its original plaintext representation.
 *
 * @param gitObject - Encrypted blob, tree, or unsigned commit.
 * @param options - Master key and optional reverse child-OID mapping.
 * @returns The restored plaintext object and its original plaintext OID.
 */
export async function decryptGitObject(
  gitObject: GitObject,
  options: ObjectTransformOptions,
): Promise<GitObject> {
  return transformObject(gitObject, "decrypt", options);
}
