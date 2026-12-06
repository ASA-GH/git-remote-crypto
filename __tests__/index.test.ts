import fs from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, test } from "vitest";
import git from "isomorphic-git";
import type { FsClient } from "isomorphic-git";
import type { RepoProfile } from "../src/types.js";
import { createCryptoGitContext, importMasterKey } from "../src/index.js";
import { createSecureBuffer } from "../src/utils.js";

const fsClient = fs.promises as unknown as FsClient;
let masterKey: CryptoKey;
let tempRoot: string;

/** Imports a deterministic 32-byte key used by public manager tests. */
beforeAll(async () => {
  const rawKey = createSecureBuffer(32);
  for (let index = 0; index < rawKey.length; index++) rawKey[index] = index;
  masterKey = await importMasterKey(rawKey);
});

/** Creates a unique temporary working-tree root for each public manager scenario. */
beforeEach(async () => {
  tempRoot = await mkdtemp(join(".tmp", "public-manager-"));
});

/** Removes the temporary working tree after each scenario. */
afterEach(async () => {
  await rm(tempRoot, { recursive: true, force: true });
});

/**
 * Creates a valid local Node HTTPS profile without performing network activity.
 *
 * @param dir - Working-tree directory for the test repository.
 * @returns A complete profile accepted by createCryptoGitContext.
 */
function createProfile(dir: string): RepoProfile {
  return {
    name: "public-repo",
    dir,
    url: "https://example.invalid/repo.git",
    ref: "main",
    masterKey,
    runtime: "node",
    transport: { type: "https" },
  };
}

describe("createCryptoGitContext", () => {
  /** Verifies profile registration, default values, shared FS access, and removal. */
  test("manages the profile lifecycle and shared filesystem", async () => {
    const manager = createCryptoGitContext();
    const profile = createProfile(join(tempRoot, "repo"));

    expect(manager.getProfile(profile.name)).toBeUndefined();
    manager.addProfile(profile);
    expect(manager.getProfile(profile.name)?.ref).toBe("main");
    expect(manager.getProfile(profile.name)?.remote).toBe("origin");

    const firstFs = await manager.getProfileFs(profile.name);
    const secondFs = await manager.getProfileFs(profile.name);
    expect(secondFs).toBe(firstFs);

    manager.removeProfile(profile.name);
    expect(manager.getProfile(profile.name)).toBeUndefined();
  });

  /** Verifies real local init, staging, commit creation, and remote configuration. */
  test("initializes, stages, and commits plaintext files", async () => {
    const dir = join(tempRoot, "repo");
    const manager = createCryptoGitContext();
    const profile = createProfile(dir);
    manager.addProfile(profile);

    await manager.init(profile.name);
    await mkdir(join(dir, "notes"), { recursive: true });
    await writeFile(join(dir, "notes", "secret.md"), "plaintext note\n", "utf8");
    await manager.add(profile.name, ".");
    const oid = await manager.commit(profile.name, "local plaintext commit\n", {
      name: "Public Test",
      email: "public@example.com",
    });

    expect(await git.resolveRef({ fs: fsClient, dir, ref: "main" })).toBe(oid);
    expect(await git.getConfig({ fs: fsClient, dir, path: "remote.origin.url" }))
      .toBe(profile.url);
    expect(await git.getConfig({ fs: fsClient, dir, path: "core.encrypted" })).toBe("true");
    expect(await readFile(join(dir, "notes", "secret.md"), "utf8")).toBe("plaintext note\n");
  });

  /** Verifies push fails clearly before a local root commit exists and before network activity. */
  test("rejects push before the first commit", async () => {
    const dir = join(tempRoot, "repo");
    const manager = createCryptoGitContext();
    const profile = createProfile(dir);
    manager.addProfile(profile);
    await manager.init(profile.name);

    await expect(manager.push(profile.name))
      .rejects.toThrow(`Cannot push profile "${profile.name}" before its first commit`);
  });
});
