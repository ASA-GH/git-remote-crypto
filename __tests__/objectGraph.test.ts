import fs from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { afterEach, beforeAll, beforeEach, describe, expect, test } from "vitest";
import git from "isomorphic-git";
import type { FsClient } from "isomorphic-git";
import type { GitObject } from "../src/types.js";
import { createSecureBuffer, encodeSecureText } from "../src/utils.js";
import { importMasterKey } from "../src/crypto/keys.js";
import { computeGitOid, oidToBytes } from "../src/objects/oid.js";
import { parseCommit, serializeCommit, serializeTree, type CommitHeader } from "../src/objects/parsers.js";
import { transformObjectGraph, publishObjectGraph } from "../src/objects/graph.js";
import {
  createGitObjectStore,
  type ObjectStore,
} from "../src/repository/objectStore.js";
import { createShadowRepository } from "../src/repository/shadow.js";
import type { RepositoryPaths } from "../src/repository/paths.js";

const fsClient = fs.promises as unknown as FsClient;
const gitAvailable = spawnSync("git", ["--version"], { stdio: "ignore" }).status === 0;
const EMPTY_OID = "0000000000000000000000000000000000000000";

let masterKey: CryptoKey;
let tempRoot: string;

/** Creates the shared master key and the ignored temporary-test parent directory. */
beforeAll(async () => {
  const rawKey = createSecureBuffer(32);
  for (let index = 0; index < rawKey.length; index++) rawKey[index] = index;
  masterKey = await importMasterKey(rawKey);
  await mkdir(".tmp", { recursive: true });
});

/** Creates an isolated temporary repository root for each integration scenario. */
beforeEach(async () => {
  tempRoot = await mkdtemp(join(".tmp", "object-graph-"));
});

/** Removes all temporary repositories after each scenario. */
afterEach(async () => {
  await rm(tempRoot, { recursive: true, force: true });
});

/** A plaintext object store and its normalized primary/shadow paths. */
interface TestRepository {
  /** Normalized primary and shadow repository paths. */
  paths: RepositoryPaths;
  /** Plaintext object store. */
  store: ObjectStore;
}

/**
 * Initializes a bare plaintext repository inside the scenario's temporary root.
 *
 * @param name - Unique repository directory name within the scenario.
 * @returns The object store and its primary/shadow paths.
 */
async function createRepository(name: string): Promise<TestRepository> {
  const dir = join(tempRoot, name);
  const gitdir = join(dir, ".git");
  await git.init({ fs: fsClient, dir, gitdir, bare: true });
  return {
    paths: { dir, gitdir, shadowGitdir: join(gitdir, "remote-crypto") },
    store: createGitObjectStore({ fs: fsClient, dir, gitdir }),
  };
}

/**
 * Creates a raw commit header for history fixtures.
 *
 * @param name - Header name.
 * @param value - Header value.
 * @returns A header with its exact raw representation.
 */
function makeHeader(name: string, value: string): CommitHeader {
  return { name, value, raw: encodeSecureText(`${name} ${value}\n`) };
}

/**
 * Compares binary values without depending on Buffer or Uint8Array prototypes.
 *
 * @param actual - Binary data produced by the implementation.
 * @param expected - Expected plaintext bytes.
 */
function expectBytesEqual(actual: Uint8Array, expected: Uint8Array): void {
  expect(Buffer.from(actual).equals(Buffer.from(expected))).toBe(true);
}

/**
 * Writes an unsigned commit into a test object store.
 *
 * @param store - Destination plaintext store.
 * @param tree - Root tree OID referenced by the commit.
 * @param parents - Parent commit OIDs.
 * @param message - Plaintext commit message.
 * @returns The commit OID calculated by the object store.
 */
async function writeCommit(
  store: ObjectStore,
  tree: string,
  parents: string[],
  message: string,
): Promise<string> {
  const headers = [
    makeHeader("tree", tree),
    ...parents.map((parent) => makeHeader("parent", parent)),
    makeHeader("author", "Graph Test <graph@example.com> 1700000000 +0000"),
    makeHeader("committer", "Graph Test <graph@example.com> 1700000000 +0000"),
  ];
  return store.write({
    type: "commit",
    object: serializeCommit(headers, encodeSecureText(message)),
  });
}

/** Objects and original values needed to verify a complete graph round trip. */
interface HistoryFixture {
  /** Root commit with two parents. */
  rootOid: string;
  /** First plaintext parent commit. */
  firstParentOid: string;
  /** Second plaintext parent commit. */
  secondParentOid: string;
  /** Secret blob whose bytes must be restored exactly. */
  secretBlobOid: string;
  /** Original binary secret content. */
  secretContent: Uint8Array;
  /** Original root commit read from the plaintext store. */
  originalRoot: GitObject;
  /** All object IDs in the fixture, used for packfile creation. */
  oids: string[];
}

/**
 * Builds nested trees, binary and Unicode blobs, and a two-parent commit history.
 *
 * @param store - Plaintext object store receiving the fixture.
 * @returns The root commit and verification data.
 */
async function createHistory(store: ObjectStore): Promise<HistoryFixture> {
  const publicBlobOid = await store.write({
    type: "blob",
    object: encodeSecureText("# Public README\n"),
  });
  const secretContent = new Uint8Array([0, 1, 2, 3, 65, 66, 255]);
  const secretBlobOid = await store.write({
    type: "blob",
    object: secretContent as GitObject["object"],
  });
  const unicodeBlobOid = await store.write({
    type: "blob",
    object: encodeSecureText("Приватная заметка\n"),
  });

  const srcTreeOid = await store.write({
    type: "tree",
    object: serializeTree([
      { mode: "100644", type: "blob", name: "secret.bin", hash: oidToBytes(secretBlobOid) },
    ]),
  });
  const rootTreeOid = await store.write({
    type: "tree",
    object: serializeTree([
      { mode: "100644", type: "blob", name: "README.md", hash: oidToBytes(publicBlobOid) },
      { mode: "40000", type: "tree", name: "src", hash: oidToBytes(srcTreeOid) },
      { mode: "100644", type: "blob", name: "секрет.md", hash: oidToBytes(unicodeBlobOid) },
    ]),
  });

  const firstParentOid = await writeCommit(store, rootTreeOid, [], "initial public\n");
  const secondParentOid = await writeCommit(store, rootTreeOid, [], "second public\n");
  const rootOid = await writeCommit(
    store,
    rootTreeOid,
    [firstParentOid, secondParentOid],
    "feat: add private notes\n",
  );

  return {
    rootOid,
    firstParentOid,
    secondParentOid,
    secretBlobOid,
    secretContent,
    originalRoot: await store.read(rootOid),
    oids: [
      publicBlobOid,
      secretBlobOid,
      unicodeBlobOid,
      srcTreeOid,
      rootTreeOid,
      firstParentOid,
      secondParentOid,
      rootOid,
    ],
  };
}

/**
 * Publishes an encrypted root into a shadow repository through the standard graph API.
 *
 * @param repository - Plaintext repository containing the root.
 * @param rootOid - Root commit to transform.
 * @returns The shadow repository and graph conversion result.
 */
async function publishEncrypted(repository: TestRepository, rootOid: string) {
  const shadow = await createShadowRepository({ fs: fsClient, paths: repository.paths });
  const result = await publishObjectGraph(rootOid, {
    source: repository.store,
    destination: shadow.store,
    shadow,
    masterKey,
    mode: "encrypt",
    ref: "refs/heads/main",
  });
  return { shadow, result };
}

describe("recursive object graph synchronization", () => {
  /** Verifies full encrypted graph validity and exact plaintext root restoration. */
  test("round-trips a complete history and passes git fsck", async () => {
    const repository = await createRepository("plaintext");
    const history = await createHistory(repository.store);
    const { shadow, result } = await publishEncrypted(repository, history.rootOid);

    expect(result.rootOid).not.toBe(history.rootOid);
    expect(result.mappedOids).toBeGreaterThan(0);
    expect(result.writtenOids).toBeGreaterThan(0);
    expect(await shadow.readRef("refs/heads/main")).toBe(result.rootOid);
    expect(shadow.fs).toBe(fsClient);
    expect(shadow.store.fs).toBe(fsClient);
    expect(repository.store.fs).toBe(fsClient);

    if (gitAvailable) {
      const check = spawnSync("git", ["--git-dir", shadow.gitdir, "fsck", "--no-dangling"]);
      expect(check.status).toBe(0);
    }

    const restoredRepository = await createRepository("restored");
    const restored = await transformObjectGraph(result.rootOid, {
      source: shadow.store,
      destination: restoredRepository.store,
      masterKey,
      mode: "decrypt",
    });

    expect(restored.rootOid).toBe(history.rootOid);
    const restoredRoot = await restoredRepository.store.read(restored.rootOid);
    expect(restoredRoot.object).toStrictEqual(history.originalRoot.object);
    const restoredSecret = await restoredRepository.store.read(history.secretBlobOid);
    expectBytesEqual(restoredSecret.object, history.secretContent);
  });

  /** Verifies repeated and fresh-cache conversions produce identical OIDs without duplicates. */
  test("is deterministic and avoids duplicate destination writes", async () => {
    const repository = await createRepository("plaintext");
    const history = await createHistory(repository.store);
    const first = await publishEncrypted(repository, history.rootOid);
    const second = await publishObjectGraph(history.rootOid, {
      source: repository.store,
      destination: first.shadow.store,
      shadow: first.shadow,
      masterKey,
      mode: "encrypt",
      ref: "refs/heads/main",
    });

    expect(second.rootOid).toBe(first.result.rootOid);
    expect(second.writtenOids).toBe(0);

    const freshShadow = await createShadowRepository({ fs: fsClient, paths: repository.paths });
    const fresh = await publishObjectGraph(history.rootOid, {
      source: repository.store,
      destination: freshShadow.store,
      shadow: freshShadow,
      masterKey,
      mode: "encrypt",
      ref: "refs/heads/main",
    });
    expect(fresh.rootOid).toBe(first.result.rootOid);
  });

  /** Verifies existing plaintext parents keep identity while a new child is encrypted. */
  test("supports mixed legacy plaintext history", async () => {
    const repository = await createRepository("plaintext");
    const history = await createHistory(repository.store);
    const shadow = await createShadowRepository({ fs: fsClient, paths: repository.paths });

    await shadow.store.write(await repository.store.read(history.firstParentOid));
    await shadow.store.write(await repository.store.read(history.secondParentOid));
    expect(await shadow.store.has(history.firstParentOid)).toBe(true);
    expect(await shadow.store.has(history.secondParentOid)).toBe(true);
    await shadow.writeRef("refs/heads/main", history.firstParentOid);

    const result = await publishObjectGraph(history.rootOid, {
      source: repository.store,
      destination: shadow.store,
      shadow,
      masterKey,
      mode: "encrypt",
      ref: "refs/heads/main",
    });
    const encryptedRoot = await shadow.store.read(result.rootOid);
    const parents = parseCommit(encryptedRoot.object)
      .headers.filter((header) => header.name === "parent");

    expect(parents.map((header) => header.value)).toEqual([
      history.firstParentOid,
      history.secondParentOid,
    ]);

    const restoredRepository = await createRepository("restored-mixed");
    const restored = await transformObjectGraph(result.rootOid, {
      source: shadow.store,
      destination: restoredRepository.store,
      masterKey,
      mode: "decrypt",
    });
    expect(restored.rootOid).toBe(history.rootOid);
  });

  /** Verifies a wrong key cannot replace an already published shadow ref. */
  test("does not update the shadow ref after a crypto failure", async () => {
    const repository = await createRepository("plaintext");
    const history = await createHistory(repository.store);
    const { shadow, result } = await publishEncrypted(repository, history.rootOid);
    const otherRawKey = createSecureBuffer(32);
    otherRawKey.fill(0xff);
    const otherKey = await importMasterKey(otherRawKey);

    await expect(publishObjectGraph(result.rootOid, {
      source: shadow.store,
      destination: shadow.store,
      shadow,
      masterKey: otherKey,
      mode: "decrypt",
      ref: "refs/heads/main",
    })).rejects.toThrow("Failed to authenticate encrypted payload");

    expect(await shadow.readRef("refs/heads/main")).toBe(result.rootOid);
  });

  /** Verifies a destination write failure leaves the previously published ref unchanged. */
  test("does not update the shadow ref after a filesystem failure", async () => {
    const repository = await createRepository("plaintext");
    const history = await createHistory(repository.store);
    const shadow = await createShadowRepository({ fs: fsClient, paths: repository.paths });
    await shadow.writeRef("refs/heads/main", history.firstParentOid);
    const failingStore: ObjectStore = {
      ...shadow.store,
      async write() {
        throw new Error("simulated filesystem failure");
      },
    };

    await expect(publishObjectGraph(history.rootOid, {
      source: repository.store,
      destination: failingStore,
      shadow: { ...shadow, store: failingStore },
      masterKey,
      mode: "encrypt",
      ref: "refs/heads/main",
    })).rejects.toThrow("simulated filesystem failure");

    expect(await shadow.readRef("refs/heads/main")).toBe(history.firstParentOid);
  });

  /** Verifies malformed parent cycles are detected instead of recursing forever. */
  test("rejects cyclic history", async () => {
    const repository = await createRepository("plaintext");
    const shadow = await createShadowRepository({ fs: fsClient, paths: repository.paths });
    const cyclicOid = "1111111111111111111111111111111111111111";
    const treeOid = "2222222222222222222222222222222222222222";
    const cyclicStore: ObjectStore = {
      fs: fsClient,
      gitdir: "memory-cycle",
      async read(oid) {
        if (oid === treeOid) return { type: "tree", object: serializeTree([]) };
        if (oid === cyclicOid) {
          return {
            type: "commit",
            object: serializeCommit([
              makeHeader("tree", treeOid),
              makeHeader("parent", cyclicOid),
            ], encodeSecureText("cycle\n")),
          };
        }
        throw new Error(`Missing test object: ${oid}`);
      },
      async write() {
        throw new Error("Cycle fixture must not write objects");
      },
      async has() {
        return false;
      },
    };

    await expect(transformObjectGraph(cyclicOid, {
      source: cyclicStore,
      destination: shadow.store,
      masterKey,
      mode: "encrypt",
    })).rejects.toThrow(`Cycle detected in Git object graph at ${cyclicOid}`);
  });
});

describe("object store integration", () => {
  /** Verifies packed objects remain readable after their loose copies are removed. */
  test("reads objects from a packfile without a network", async () => {
    const repository = await createRepository("packed");
    const history = await createHistory(repository.store);
    const packed = await git.packObjects({
      fs: fsClient,
      dir: repository.paths.dir,
      gitdir: repository.paths.gitdir,
      oids: history.oids,
      write: true,
    });
    if (!packed.filename) throw new Error("Packfile was not written");

    await git.indexPack({
      fs: fsClient,
      dir: repository.paths.dir,
      gitdir: repository.paths.gitdir,
      filepath: join(".git", "objects", "pack", packed.filename),
    });
    for (const oid of history.oids) {
      await rm(join(repository.paths.gitdir, "objects", oid.slice(0, 2), oid.slice(2)), { force: true });
    }

    const restored = await repository.store.read(history.rootOid);
    expect(restored.object).toStrictEqual(history.originalRoot.object);
    expect(await repository.store.has(history.rootOid)).toBe(true);
  });

  /** Verifies missing objects and missing shadow refs are reported without conflating errors. */
  test("reports missing objects and refs", async () => {
    const repository = await createRepository("empty");
    const shadow = await createShadowRepository({ fs: fsClient, paths: repository.paths });

    expect(await repository.store.has(EMPTY_OID)).toBe(false);
    expect(await shadow.readRef("refs/heads/missing")).toBeUndefined();
  });

  /** Verifies store writes independently recompute the exact Git OID. */
  test("verifies object IDs on writes", async () => {
    const repository = await createRepository("oid-check");
    const object: GitObject = {
      type: "blob",
      object: encodeSecureText("store OID\n"),
    };
    const oid = await repository.store.write(object);

    expect(oid).toBe(await computeGitOid(object.type, object.object));
    expectBytesEqual((await repository.store.read(oid)).object, object.object);
  });
});
