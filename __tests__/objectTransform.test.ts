import { beforeAll, describe, expect, test } from "vitest";
import type { GitObject, TreeEntry } from "../src/types.js";
import { createSecureBuffer, encodeSecureText } from "../src/utils.js";
import { importMasterKey } from "../src/crypto/keys.js";
import { decodeBase64Url } from "../src/crypto/format.js";
import {
  bytesToOid,
  computeGitOid,
  oidToBytes,
} from "../src/objects/oid.js";
import {
  parseCommit,
  parseTree,
  serializeCommit,
  serializeTree,
  sortTreeEntries,
  type CommitHeader,
} from "../src/objects/parsers.js";
import {
  decryptGitObject,
  encryptGitObject,
} from "../src/objects/transform.js";

const TREE_OID = "0000000000000000000000000000000000000001";
const FIRST_PARENT_OID = "0000000000000000000000000000000000000002";
const SECOND_PARENT_OID = "0000000000000000000000000000000000000003";
const EXTRA_PARENT_OID = "0000000000000000000000000000000000000004";

let masterKey: CryptoKey;

/** Imports one sequential 32-byte key shared by all transformation scenarios. */
beforeAll(async () => {
  const rawKey = createSecureBuffer(32);
  for (let index = 0; index < rawKey.length; index++) rawKey[index] = index;
  masterKey = await importMasterKey(rawKey);
});

/**
 * Provides a reversible hexadecimal mapping for testing child-OID replacement.
 *
 * @param oid - Object ID to reverse.
 * @returns The same forty hexadecimal characters in reverse order.
 */
function reverseOid(oid: string): string {
  return Array.from(oid).reverse().join("");
}

/**
 * Creates a raw commit header suitable for byte-preservation tests.
 *
 * @param name - Header name.
 * @param value - First-line header value.
 * @returns A header containing its exact serialized raw block.
 */
function makeHeader(name: string, value: string): CommitHeader {
  return {
    name,
    value,
    raw: encodeSecureText(`${name} ${value}\n`),
  };
}

/** Options used to build commits with different messages and parent structures. */
interface CommitOptions {
  /** Raw commit message, including any trailing newlines. */
  message: string;
  /** Optional parent OIDs; one parent is used by default. */
  parents?: string[];
  /** Additional headers appended after author and committer. */
  extraHeaders?: CommitHeader[];
}

/**
 * Builds a valid unsigned commit with stable test references and metadata.
 *
 * @param options - Message, parent OIDs, and optional raw headers.
 * @returns A Git commit object ready for OID calculation and transformation.
 */
function createCommit(options: CommitOptions): GitObject {
  const parents = options.parents ?? [FIRST_PARENT_OID];
  const headers = [
    makeHeader("tree", TREE_OID),
    ...parents.map((parent) => makeHeader("parent", parent)),
    makeHeader("author", "Test Author <author@example.com> 1700000000 +0000"),
    makeHeader("committer", "Test Committer <committer@example.com> 1700000001 +0000"),
    ...(options.extraHeaders ?? []),
  ];
  return {
    type: "commit",
    object: serializeCommit(headers, encodeSecureText(options.message)),
  };
}

/**
 * Builds an intentionally unsorted tree containing binary OIDs and Unicode names.
 *
 * @returns A valid serialized Git tree object.
 */
function createTree(): GitObject {
  const entries: TreeEntry[] = [
    { mode: "100644", type: "blob", name: "z-last.md", hash: oidToBytes(TREE_OID) },
    { mode: "40000", type: "tree", name: "src", hash: oidToBytes(FIRST_PARENT_OID) },
    { mode: "100755", type: "blob", name: "run.sh", hash: oidToBytes(SECOND_PARENT_OID) },
    { mode: "120000", type: "blob", name: "latest", hash: oidToBytes(EXTRA_PARENT_OID) },
    { mode: "100644", type: "blob", name: "секрет.md", hash: oidToBytes(TREE_OID) },
  ];
  return { type: "tree", object: serializeTree(entries) };
}

describe("blob transformation", () => {
  /** Verifies binary blobs round-trip exactly and encrypted OIDs match encrypted bytes. */
  test("restores arbitrary binary content and the original plaintext OID", async () => {
    const original: GitObject = {
      type: "blob",
      object: new Uint8Array([0, 1, 2, 3, 65, 66, 255]) as GitObject["object"],
    };
    original.oid = await computeGitOid(original.type, original.object);

    const encrypted = await encryptGitObject(original, { masterKey });
    expect(encrypted.oid).not.toBe(original.oid);
    expect(encrypted.object).not.toStrictEqual(original.object);
    expect(Array.from(encrypted.object.slice(0, 4))).toEqual([0x45, 0x4e, 0x43, 0x02]);
    expect(encrypted.oid).toBe(await computeGitOid(encrypted.type, encrypted.object));

    const restored = await decryptGitObject(encrypted, { masterKey });
    expect(restored.object).toStrictEqual(original.object);
    expect(restored.oid).toBe(original.oid);
  });

  /** Verifies legacy plaintext blobs pass through decryption without modification. */
  test("preserves legacy plaintext through identity mapping", async () => {
    const original: GitObject = {
      type: "blob",
      object: encodeSecureText("legacy plaintext"),
    };

    expect(await decryptGitObject(original, { masterKey })).toBe(original);
  });

  /** Verifies wrong keys and damaged ciphertext abort object transformation without fallback. */
  test("rejects wrong keys and damaged ciphertext without returning the original", async () => {
    const original: GitObject = {
      type: "blob",
      object: encodeSecureText("fail closed"),
    };
    const encrypted = await encryptGitObject(original, { masterKey });
    const otherRawKey = createSecureBuffer(32);
    otherRawKey.fill(0xff);
    const otherKey = await importMasterKey(otherRawKey);

    await expect(decryptGitObject(encrypted, { masterKey: otherKey }))
      .rejects.toThrow("Failed to authenticate encrypted payload");

    const tampered = {
      ...encrypted,
      object: encrypted.object.slice() as GitObject["object"],
    };
    tampered.object[tampered.object.length - 1] ^= 0x01;
    await expect(decryptGitObject(tampered, { masterKey }))
      .rejects.toThrow("Failed to authenticate encrypted payload");
  });
});

describe("tree transformation", () => {
  /** Verifies names, child OIDs, sort order, and plaintext OIDs survive a tree round trip. */
  test("restores names, references, ordering, and the original tree OID", async () => {
    const original = createTree();
    original.oid = await computeGitOid(original.type, original.object);
    const originalEntries = parseTree(original.object).entries;

    const encrypted = await encryptGitObject(original, { masterKey, mapOid: reverseOid });
    const encryptedEntries = parseTree(encrypted.object).entries;
    const originalNames = new Set(originalEntries.map((entry) => entry.name));

    expect(encrypted.oid).not.toBe(original.oid);
    expect(encrypted.oid).toBe(await computeGitOid(encrypted.type, encrypted.object));
    expect(encryptedEntries.every((entry) => !originalNames.has(entry.name))).toBe(true);
    expect(encryptedEntries).toEqual(sortTreeEntries(encryptedEntries));
    expect(encryptedEntries.map((entry) => bytesToOid(entry.hash)).sort())
      .toEqual(originalEntries.map((entry) => reverseOid(bytesToOid(entry.hash))).sort());

    const restored = await decryptGitObject(encrypted, { masterKey, mapOid: reverseOid });
    expect(restored.object).toStrictEqual(original.object);
    expect(restored.oid).toBe(original.oid);
  });

  /** Verifies already transformed trees and plaintext trees are idempotent in both directions. */
  test("keeps encryption and decryption idempotent", async () => {
    const original = createTree();
    const encryptedOnce = await encryptGitObject(original, { masterKey, mapOid: reverseOid });
    const encryptedTwice = await encryptGitObject(encryptedOnce, { masterKey, mapOid: reverseOid });
    expect(encryptedTwice).toBe(encryptedOnce);

    const decryptedOnce = await decryptGitObject(encryptedOnce, { masterKey, mapOid: reverseOid });
    const decryptedTwice = await decryptGitObject(decryptedOnce, { masterKey, mapOid: reverseOid });
    expect(decryptedTwice).toBe(decryptedOnce);
  });

  /** Verifies an empty tree uses identity mapping and retains Git's canonical empty-tree OID. */
  test("preserves the canonical empty tree", async () => {
    const original: GitObject = { type: "tree", object: serializeTree([]) };
    original.oid = await computeGitOid(original.type, original.object);

    const transformed = await encryptGitObject(original, { masterKey, mapOid: reverseOid });

    expect(transformed).toBe(original);
    expect(transformed.oid).toBe("4b825dc642cb6eb9a060e54bf8d69288fbee4904");
  });

  /** Verifies a caller's malformed child OID is rejected instead of producing a broken tree. */
  test("rejects invalid child-OID mappings", async () => {
    await expect(encryptGitObject(createTree(), {
      masterKey,
      mapOid: () => "invalid",
    })).rejects.toThrow("40 hexadecimal characters");
  });
});

describe("commit transformation", () => {
  /** Verifies commit references, raw metadata, message, and plaintext OID survive a round trip. */
  test("restores all headers, parents, message, and the original commit OID", async () => {
    const original = createCommit({
      message: "feat: encrypt notes\n\nWith a multiline body\n",
      parents: [FIRST_PARENT_OID, SECOND_PARENT_OID],
      extraHeaders: [
        makeHeader("encoding", "UTF-8"),
        {
          name: "x-meta",
          value: "first",
          raw: encodeSecureText("x-meta first\n continuation line\n"),
        },
      ],
    });
    original.oid = await computeGitOid(original.type, original.object);

    const encrypted = await encryptGitObject(original, { masterKey, mapOid: reverseOid });
    const encryptedCommit = parseCommit(encrypted.object);
    const originalCommit = parseCommit(original.object);

    expect(encryptedCommit.headers.find((header) => header.name === "tree")?.value)
      .toBe(reverseOid(TREE_OID));
    expect(encryptedCommit.headers.filter((header) => header.name === "parent").map((header) => header.value))
      .toEqual([reverseOid(FIRST_PARENT_OID), reverseOid(SECOND_PARENT_OID)]);
    expect(encryptedCommit.messageRaw).not.toStrictEqual(originalCommit.messageRaw);
    expect(encrypted.oid).toBe(await computeGitOid(encrypted.type, encrypted.object));

    for (const header of encryptedCommit.headers) {
      if (header.name === "author" || header.name === "committer" || header.name === "encoding" || header.name === "x-meta") {
        const originalHeader = originalCommit.headers.find((candidate) => candidate.name === header.name);
        expect(header.raw).toStrictEqual(originalHeader?.raw);
      }
    }

    const restored = await decryptGitObject(encrypted, { masterKey, mapOid: reverseOid });
    expect(restored.object).toStrictEqual(original.object);
    expect(restored.oid).toBe(original.oid);
  });

  /** Verifies empty, single-line, and multiline messages are all encrypted and restored exactly. */
  test.each(["", "single line\n", "subject\n\nbody\n"])(
    "round-trips commit message %j",
    async (message) => {
      const original = createCommit({ message, parents: [] });
      original.oid = await computeGitOid(original.type, original.object);

      const encrypted = await encryptGitObject(original, { masterKey, mapOid: reverseOid });
      const restored = await decryptGitObject(encrypted, { masterKey, mapOid: reverseOid });

      expect(restored.object).toStrictEqual(original.object);
      expect(restored.oid).toBe(original.oid);
    },
  );

  /** Verifies plaintext commits use identity mapping when no encryption marker is present. */
  test("preserves a legacy plaintext commit", async () => {
    const original = createCommit({ message: "legacy message\n" });

    expect(await decryptGitObject(original, { masterKey })).toBe(original);
  });

  /** Verifies signed commits are rejected rather than invalidated or silently stripped. */
  test("rejects signed commits", async () => {
    const signed = createCommit({
      message: "signed\n",
      extraHeaders: [{
        name: "gpgsig",
        value: "-----BEGIN PGP SIGNATURE-----",
        raw: encodeSecureText("gpgsig -----BEGIN PGP SIGNATURE-----\n signature\n"),
      }],
    });

    await expect(encryptGitObject(signed, { masterKey }))
      .rejects.toThrow("Signed commits are not supported");
  });

  /** Verifies tag objects fail explicitly instead of passing through as unsupported content. */
  test("rejects tag objects", async () => {
    const tag: GitObject = { type: "tag", object: encodeSecureText("tag data") };

    await expect(encryptGitObject(tag, { masterKey }))
      .rejects.toThrow("Tag objects are not supported");
  });
});

describe("strict object parsing", () => {
  /** Verifies truncated object IDs inside a tree are rejected. */
  test("rejects a tree truncated inside an object ID", () => {
    const malformed = createSecureBuffer(12 + 5);
    malformed.set(encodeSecureText("100644 a\0"), 0);

    expect(() => parseTree(malformed)).toThrow("unexpected end of data inside object ID");
  });

  /** Verifies gitlink entries are rejected explicitly during tree parsing. */
  test("rejects gitlink entries", () => {
    const header = encodeSecureText("160000 submodule\0");
    const malformed = createSecureBuffer(header.length + 20);
    malformed.set(header, 0);

    expect(() => parseTree(malformed)).toThrow("Gitlink entries are not supported");
  });

  /** Verifies invalid UTF-8 in a tree entry name fails without replacement characters. */
  test("rejects invalid UTF-8 tree entry names", () => {
    const prefix = encodeSecureText("100644 ");
    const malformed = createSecureBuffer(prefix.length + 3 + 20);
    malformed.set(prefix, 0);
    malformed.set([0xc3, 0x28, 0], prefix.length);

    expect(() => parseTree(malformed)).toThrow("Invalid UTF-8 tree entry name");
  });

  /** Verifies a commit without its header/message separator is rejected. */
  test("rejects a commit without the header separator", () => {
    expect(() => parseCommit(encodeSecureText("tree abc\nauthor Test\n")))
      .toThrow("header/message separator not found");
  });

  /** Verifies Base64URL tree names produced by transformation remain decodable. */
  test("keeps encrypted tree names Base64URL-compatible", async () => {
    const encrypted = await encryptGitObject(createTree(), { masterKey, mapOid: reverseOid });
    const entries = parseTree(encrypted.object).entries;

    for (const entry of entries) {
      expect(entry.name).toMatch(/^[A-Za-z0-9_-]+$/);
      expect(Array.from(decodeBase64Url(entry.name).slice(0, 4)))
        .toEqual([0x45, 0x4e, 0x43, 0x02]);
    }
  });
});
