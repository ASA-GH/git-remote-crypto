import fs from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import { afterEach, beforeAll, beforeEach, describe, expect, test } from "vitest";
import git from "isomorphic-git";
import nodeHttp from "isomorphic-git/http/node";
import type { FsClient } from "isomorphic-git";
import { createCryptoGitContext, importMasterKey, type RepoProfile } from "../src/index.js";
import type { SecureBinaryData } from "../src/types.js";
import { createSecureBuffer, decodeSecureText } from "../src/utils.js";
import { parseCommit } from "../src/objects/parsers.js";

const enabled = process.env.GIT_REMOTE_CRYPTO_E2E === "1";
const username = process.env.GIT_REMOTE_CRYPTO_TEST_USERNAME;
const token = process.env.GIT_REMOTE_CRYPTO_TEST_TOKEN;
const cleanupRemote = process.env.GIT_REMOTE_CRYPTO_E2E_CLEANUP === "1";
const repositoryUrl = "https://github.com/ASA-GH/pet-docs.git";
const fsClient = fs.promises as unknown as FsClient;
const author = { name: "Crypto E2E", email: "crypto-e2e@example.invalid" };

if (enabled && (!username || !token)) {
  throw new Error(
    "GIT_REMOTE_CRYPTO_TEST_USERNAME and GIT_REMOTE_CRYPTO_TEST_TOKEN are required when E2E is enabled",
  );
}

let masterKey: CryptoKey;
let tempRoot: string;
let testBranch = "";
let remoteBranchCreated = false;

/** Generates one random master key for all clients in the external E2E run. */
beforeAll(async () => {
  const rawKey = createSecureBuffer(32);
  crypto.getRandomValues(rawKey);
  masterKey = await importMasterKey(rawKey);
});

/** Creates an isolated checkout root and a unique non-destructive test branch name. */
beforeEach(() => {
  if (!enabled) return;
  const runId = crypto.randomUUID().replace(/-/g, "").slice(0, 12);
  testBranch = `crypto-e2e/${Date.now().toString(36)}-${runId}`;
  remoteBranchCreated = false;
});

/** Removes only explicitly enabled remote branches and all local checkouts. */
afterEach(async () => {
  if (enabled && cleanupRemote && remoteBranchCreated) {
    await git.push({
      fs: fsClient,
      http: nodeHttp,
      dir: tempRoot,
      gitdir: join(tempRoot, "first", ".git", "remote-crypto"),
      url: repositoryUrl,
      ref: testBranch,
      delete: true,
      onAuth: () => ({ username: username!, password: token! }),
    });
  }
  if (tempRoot) await rm(tempRoot, { recursive: true, force: true });
});

/**
 * Creates a profile for the public pet-docs repository with credentials supplied by the owner.
 *
 * @param dir - Local working-tree directory.
 * @param ref - Branch to fetch and push.
 * @returns A Node HTTPS profile for the external E2E scenario.
 */
function createProfile(dir: string, ref: string): RepoProfile {
  return {
    name: "pet-docs",
    dir,
    url: repositoryUrl,
    ref,
    masterKey,
    runtime: "node",
    transport: { type: "https", username, token },
  };
}

/** Creates an isolated temporary root for all E2E checkouts in one scenario. */
async function createTempRoot(): Promise<void> {
  tempRoot = await mkdtemp(join(".tmp", "pet-docs-e2e-"));
}

/** Writes one deterministic note and creates its parent directory. */
async function writeSecret(dir: string, contents: string): Promise<void> {
  const path = join(dir, "fixtures", "secret-note.md");
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, contents, "utf8");
}

/** Runs an independent regular Git command in a non-library checkout. */
function gitIn(dir: string, args: string[]) {
  return spawnSync("git", ["-C", dir, ...args], { encoding: "utf8" });
}

describe.skipIf(!enabled)("pet-docs external E2E", () => {
  /** Verifies encrypted push, independent ciphertext inspection, fresh clone, and subsequent pull. */
  test("synchronizes encrypted notes through ASA-GH/pet-docs", async () => {
    await createTempRoot();
    const firstDir = join(tempRoot, "first");
    const firstManager = createCryptoGitContext();
    firstManager.addProfile(createProfile(firstDir, "main"));
    await firstManager.clone("pet-docs");
    await readFile(join(firstDir, "README.md"), "utf8");

    await git.branch({ fs: fsClient, dir: firstDir, ref: testBranch, checkout: true });
    firstManager.removeProfile("pet-docs");
    firstManager.addProfile(createProfile(firstDir, testBranch));

    await writeSecret(firstDir, `Secret payload ${testBranch}\n`);
    await firstManager.add("pet-docs", ".");
    const firstOid = await firstManager.commit("pet-docs", `test: encrypted ${testBranch}\n`, author);
    await firstManager.push("pet-docs");
    remoteBranchCreated = true;

    const independentDir = join(tempRoot, "independent");
    await git.clone({
      fs: fsClient,
      http: nodeHttp,
      dir: independentDir,
      url: repositoryUrl,
      ref: testBranch,
      singleBranch: true,
      onAuth: () => ({ username: username!, password: token! }),
    });
    expect(gitIn(independentDir, ["fsck", "--no-dangling"]).status).toBe(0);
    expect(gitIn(independentDir, ["ls-tree", "-r", "--name-only", testBranch]).stdout)
      .not.toContain("secret-note.md");
    expect(gitIn(independentDir, ["log", "-1", "--pretty=%B", testBranch]).stdout)
      .not.toContain(testBranch);
    expect(gitIn(independentDir, ["grep", "Secret payload", testBranch]).status).not.toBe(0);

    const restoredDir = join(tempRoot, "restored");
    const restoredManager = createCryptoGitContext();
    restoredManager.addProfile(createProfile(restoredDir, testBranch));
    await restoredManager.clone("pet-docs");
    expect(await readFile(join(restoredDir, "fixtures", "secret-note.md"), "utf8"))
      .toBe(`Secret payload ${testBranch}\n`);
    expect(await git.resolveRef({ fs: fsClient, dir: restoredDir, ref: testBranch })).toBe(firstOid);
    const restoredCommit = await git.readObject({
      fs: fsClient,
      dir: restoredDir,
      oid: firstOid,
      format: "content",
    });
    expect(decodeSecureText(parseCommit(restoredCommit.object as SecureBinaryData).messageRaw))
      .toBe(`test: encrypted ${testBranch}\n`);

    await writeSecret(firstDir, `Updated payload ${testBranch}\n`);
    await firstManager.add("pet-docs", "fixtures/secret-note.md");
    const secondOid = await firstManager.commit("pet-docs", `test: pull ${testBranch}\n`, author);
    await firstManager.push("pet-docs");
    await restoredManager.pull("pet-docs");

    expect(await readFile(join(restoredDir, "fixtures", "secret-note.md"), "utf8"))
      .toBe(`Updated payload ${testBranch}\n`);
    expect(await git.resolveRef({ fs: fsClient, dir: restoredDir, ref: testBranch })).toBe(secondOid);

    console.log(`pet-docs E2E passed on branch ${testBranch}`);
  }, 120_000);
});
