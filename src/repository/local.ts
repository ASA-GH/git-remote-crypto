import git from "isomorphic-git";
import type { FsClient } from "isomorphic-git";
import type { RepositoryPaths } from "./paths.js";
import { createGitObjectStore, type ObjectStore } from "./objectStore.js";

/** Primary plaintext repository and its object store. */
export interface LocalRepository {
  /** Shared profile filesystem. */
  readonly fs: FsClient;
  /** Working-tree root. */
  readonly dir: string;
  /** Primary plaintext Git directory. */
  readonly gitdir: string;
  /** Plaintext object store. */
  readonly store: ObjectStore;
}

/** Inputs for opening a local repository without changing its configuration. */
export interface LocalRepositoryOptions {
  /** Shared profile filesystem. */
  fs: FsClient;
  /** Normalized primary and shadow paths. */
  paths: RepositoryPaths;
}

/** Inputs for initializing and configuring a plaintext repository. */
export interface InitializeLocalRepositoryOptions extends LocalRepositoryOptions {
  /** Remote URL persisted for Git interoperability. */
  url: string;
  /** Remote name, defaulting to origin. */
  remote: string;
  /** Local branch name. */
  ref: string;
}

/**
 * Opens a plaintext object store without creating adapters or changing repository state.
 *
 * @param options - Shared filesystem and normalized paths.
 * @returns The primary plaintext repository.
 */
export function openLocalRepository({ fs, paths }: LocalRepositoryOptions): LocalRepository {
  return {
    fs,
    dir: paths.dir,
    gitdir: paths.gitdir,
    store: createGitObjectStore({ fs, dir: paths.dir, gitdir: paths.gitdir }),
  };
}

/**
 * Initializes a plaintext repository and configures its remote and branch metadata.
 *
 * @param options - Shared filesystem, paths, remote URL, remote name, and branch.
 * @returns The initialized plaintext repository.
 */
export async function initLocalRepository({
  fs,
  paths,
  url,
  remote,
  ref,
}: InitializeLocalRepositoryOptions): Promise<LocalRepository> {
  await git.init({ fs, dir: paths.dir, gitdir: paths.gitdir, defaultBranch: ref });
  await git.setConfig({ fs, dir: paths.dir, gitdir: paths.gitdir, path: `remote.${remote}.url`, value: url });
  await git.setConfig({ fs, dir: paths.dir, gitdir: paths.gitdir, path: `branch.${ref}.remote`, value: remote });
  await git.setConfig({
    fs,
    dir: paths.dir,
    gitdir: paths.gitdir,
    path: `branch.${ref}.merge`,
    value: `refs/heads/${ref}`,
  });
  await git.setConfig({ fs, dir: paths.dir, gitdir: paths.gitdir, path: "core.encrypted", value: "true" });

  return openLocalRepository({ fs, paths });
}

/**
 * Resolves a local branch ref or returns undefined for an unborn branch.
 *
 * @param fs - Shared profile filesystem.
 * @param paths - Primary repository paths.
 * @param ref - Branch name to resolve.
 * @returns The plaintext commit OID or undefined.
 */
export async function resolveLocalRef(
  fs: FsClient,
  paths: RepositoryPaths,
  ref: string,
): Promise<string | undefined> {
  try {
    return await git.resolveRef({ fs, dir: paths.dir, gitdir: paths.gitdir, ref });
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "NotFoundError") {
      return undefined;
    }
    throw error;
  }
}

/**
 * Writes a plaintext branch ref after a complete graph restoration.
 *
 * @param fs - Shared profile filesystem.
 * @param paths - Primary repository paths.
 * @param ref - Branch name to update.
 * @param oid - Plaintext commit OID to assign.
 */
export async function writeLocalRef(
  fs: FsClient,
  paths: RepositoryPaths,
  ref: string,
  oid: string,
): Promise<void> {
  await git.writeRef({ fs, dir: paths.dir, gitdir: paths.gitdir, ref: `refs/heads/${ref}`, value: oid, force: true });
}

/**
 * Checks out a local plaintext branch into the working tree.
 *
 * @param fs - Shared profile filesystem.
 * @param paths - Primary repository paths.
 * @param ref - Branch name to check out.
 */
export async function checkoutLocalRef(
  fs: FsClient,
  paths: RepositoryPaths,
  ref: string,
): Promise<void> {
  await git.checkout({ fs, dir: paths.dir, gitdir: paths.gitdir, ref, force: true });
}

/**
 * Merges a restored plaintext root into the current branch and checks out the result.
 *
 * @param fs - Shared profile filesystem.
 * @param paths - Primary repository paths.
 * @param ref - Current local branch.
 * @param theirs - Restored plaintext root commit to merge.
 */
export async function mergeLocalRef(
  fs: FsClient,
  paths: RepositoryPaths,
  ref: string,
  theirs: string,
): Promise<void> {
  const fastForward = await git.isDescendent({
    fs,
    dir: paths.dir,
    gitdir: paths.gitdir,
    oid: theirs,
    ancestor: ref,
    depth: -1,
  });
  if (fastForward) {
    await writeLocalRef(fs, paths, ref, theirs);
    await checkoutLocalRef(fs, paths, ref);
    return;
  }

  const [current] = await git.log({ fs, dir: paths.dir, gitdir: paths.gitdir, ref, depth: 1 });
  const identity = current?.commit.committer ?? current?.commit.author;
  await git.merge({
    fs,
    dir: paths.dir,
    gitdir: paths.gitdir,
    ours: ref,
    theirs,
    author: identity,
    committer: identity,
  });
  await checkoutLocalRef(fs, paths, ref);
}
