import fs from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import { afterEach, beforeAll, beforeEach, describe, expect, test } from "vitest";
import git from "isomorphic-git";
import type { FsClient } from "isomorphic-git";
import { createCryptoGitContext, importMasterKey } from "../src/index.js";
import type { SecureBinaryData } from "../src/types.js";
import { createSecureBuffer, decodeSecureText } from "../src/utils.js";
import { parseCommit } from "../src/objects/parsers.js";
import { startGitHttpBackend, type GitHttpBackend } from "./helpers/gitHttpBackend.js";

const fsClient = fs.promises as unknown as FsClient;
const gitAvailable = spawnSync("git", ["--version"], { stdio: "ignore" }).status === 0;
const author = { name: "HTTPS Test", email: "https@example.com" };

let masterKey: CryptoKey;
let tempRoot: string;
let remoteGitdir: string;
let backend: GitHttpBackend;

/** Imports one deterministic 32-byte key for all local synchronization tests. */
beforeAll(async () => {
  const rawKey = createSecureBuffer(32);
  for (let index = 0; index < rawKey.length; index++) rawKey[index] = index;
  masterKey = await importMasterKey(rawKey);
});

/** Starts an authenticated bare Git remote with real smart-HTTP receive-pack enabled. */
beforeEach(async () => {
  tempRoot = await mkdtemp(join(".tmp", "node-https-"));
  remoteGitdir = join(tempRoot, "repo.git");
  await git.init({ fs: fsClient, dir: remoteGitdir, bare: true, defaultBranch: "main" });
  await git.setConfig({ fs: fsClient, dir: remoteGitdir, gitdir: remoteGitdir, path: "http.receivepack", value: "true" });
  backend = await startGitHttpBackend({
    gitdir: remoteGitdir,
    auth: { username: "test-user", password: "test-token" },
  });
});

/** Stops the loopback server and removes all temporary repositories. */
afterEach(async () => {
  await backend.close();
  await rm(tempRoot, { recursive: true, force: true });
});

/**
 * Creates a public manager configured for the current authenticated loopback remote.
 *
 * @param dir - Plaintext working-tree directory.
 * @param key - Master key used by this client.
 * @returns A manager with one registered Node HTTPS profile.
 */
function createManager(dir: string, key: CryptoKey = masterKey) {
  const manager = createCryptoGitContext();
  manager.addProfile({
    name: "repo",
    dir,
    url: backend.url,
    ref: "main",
    masterKey: key,
    runtime: "node",
    transport: {
      type: "https",
      username: "test-user",
      token: "test-token",
    },
  });
  return manager;
}

/**
 * Writes a UTF-8 note and creates its parent directories.
 *
 * @param dir - Working-tree root.
 * @param filepath - Relative note path.
 * @param content - Exact note contents.
 */
async function writeNote(dir: string, filepath: string, content: string): Promise<void> {
  const absolute = join(dir, filepath);
  await mkdir(dirname(absolute), { recursive: true });
  await writeFile(absolute, content, "utf8");
}

/**
 * Reads a note as UTF-8 for exact plaintext comparison.
 *
 * @param dir - Working-tree root.
 * @param filepath - Relative note path.
 * @returns The file contents.
 */
async function readNote(dir: string, filepath: string): Promise<string> {
  return readFile(join(dir, filepath), "utf8");
}

/** Runs an independent Git command against the bare remote. */
function gitRemote(args: string[]) {
  return spawnSync("git", ["--git-dir", remoteGitdir, ...args], { encoding: "utf8" });
}

describe("Node HTTPS synchronization", () => {
  /** Verifies the complete encrypted push, independent clone, and subsequent pull workflow. */
  test.skipIf(!gitAvailable)("pushes ciphertext and restores plaintext on clone and pull", async () => {
    const firstDir = join(tempRoot, "first-client");
    const firstManager = createManager(firstDir);
    await firstManager.init("repo");
    await writeNote(firstDir, "notes/secret.md", "Secret alpha\n");
    await writeNote(firstDir, "README.md", "Encrypted fixture\n");
    await firstManager.add("repo", ".");
    const firstOid = await firstManager.commit("repo", "first secret commit\n", author);
    await firstManager.push("repo");

    expect(gitRemote(["fsck", "--no-dangling"]).status).toBe(0);
    const remoteTree = gitRemote(["ls-tree", "-r", "--name-only", "main"]);
    expect(remoteTree.status).toBe(0);
    expect(remoteTree.stdout).not.toContain("secret.md");
    expect(remoteTree.stdout).not.toContain("README.md");
    expect(remoteTree.stdout).not.toContain("notes");
    const remoteMessage = gitRemote(["log", "-1", "--pretty=%B", "main"]);
    expect(remoteMessage.status).toBe(0);
    expect(remoteMessage.stdout).not.toContain("first secret commit");
    expect(gitRemote(["grep", "Secret alpha", "main"]).status).not.toBe(0);

    const secondDir = join(tempRoot, "second-client");
    const secondManager = createManager(secondDir);
    await secondManager.clone("repo");

    expect(await readNote(secondDir, "notes/secret.md")).toBe("Secret alpha\n");
    expect(await readNote(secondDir, "README.md")).toBe("Encrypted fixture\n");
    const clonedOid = await git.resolveRef({ fs: fsClient, dir: secondDir, ref: "main" });
    expect(clonedOid).toBe(firstOid);
    const clonedCommit = await git.readObject({
      fs: fsClient,
      dir: secondDir,
      oid: firstOid,
      format: "content",
    });
    expect(decodeSecureText(parseCommit(clonedCommit.object as SecureBinaryData).messageRaw))
      .toBe("first secret commit\n");
    expect(await git.getConfig({ fs: fsClient, dir: secondDir, path: "remote.origin.url" }))
      .toBe(backend.url);

    await writeNote(firstDir, "notes/secret.md", "Secret beta\n");
    await firstManager.add("repo", "notes/secret.md");
    const secondOid = await firstManager.commit("repo", "second secret commit\n", author);
    await firstManager.push("repo");
    await secondManager.pull("repo");

    expect(await readNote(secondDir, "notes/secret.md")).toBe("Secret beta\n");
    const pulledOid = await git.resolveRef({ fs: fsClient, dir: secondDir, ref: "main" });
    expect(pulledOid).toBe(secondOid);
  });

  /** Verifies a wrong master key fails before ciphertext can be checked out as plaintext. */
  test.skipIf(!gitAvailable)("rejects the wrong key without creating plaintext files", async () => {
    const sourceDir = join(tempRoot, "source-client");
    const sourceManager = createManager(sourceDir);
    await sourceManager.init("repo");
    await writeNote(sourceDir, "notes/secret.md", "Secret alpha\n");
    await sourceManager.add("repo", ".");
    await sourceManager.commit("repo", "secret\n", author);
    await sourceManager.push("repo");

    const wrongRawKey = createSecureBuffer(32);
    wrongRawKey.fill(0xff);
    const wrongKey = await importMasterKey(wrongRawKey);
    const wrongDir = join(tempRoot, "wrong-client");
    const wrongManager = createManager(wrongDir, wrongKey);

    await expect(wrongManager.clone("repo")).rejects.toThrow("Failed to authenticate encrypted payload");
    await expect(readNote(wrongDir, "notes/secret.md")).rejects.toThrow();
  });

  /** Verifies loopback HTTP is allowed for fixtures while remote plain HTTP remains rejected. */
  test("distinguishes loopback HTTP from remote HTTP", () => {
    expect(() => createManager(join(tempRoot, "loopback"))).not.toThrow();

    const manager = createCryptoGitContext();
    expect(() => manager.addProfile({
      name: "remote-http",
      dir: join(tempRoot, "remote-http"),
      url: "http://example.com/repo.git",
      masterKey,
      runtime: "node",
      transport: { type: "https" },
    })).toThrow("HTTPS transport requires an https:// repository URL");
  });
});
