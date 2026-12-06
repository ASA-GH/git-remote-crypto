import git from "isomorphic-git";
import type { FsClient } from "isomorphic-git";
import type { RepositoryPaths } from "./paths.js";
import { createGitObjectStore, type ObjectStore } from "./objectStore.js";
import { oidToBytes } from "../objects/oid.js";

/** Initialized bare shadow object database and its ref operations. */
export interface ShadowRepository {
  /** Shared filesystem used by the shadow object store. */
  readonly fs: FsClient;
  /** Bare shadow Git directory inside the primary .git directory. */
  readonly gitdir: string;
  /** Object store containing the encrypted graph. */
  readonly store: ObjectStore;
  /** Resolves a shadow ref or returns undefined when it does not exist. */
  readRef(ref: string): Promise<string | undefined>;
  /** Writes a shadow ref only after the caller has built the complete graph. */
  writeRef(ref: string, oid: string): Promise<void>;
}

/** Shared profile filesystem and normalized repository paths. */
export interface ShadowRepositoryOptions {
  /** Filesystem shared with the primary repository. */
  fs: FsClient;
  /** Primary and shadow paths owned by the profile. */
  paths: RepositoryPaths;
  /** Remote name whose fetch refspec is configured, defaulting to origin. */
  remote?: string;
  /** Optional remote URL persisted for Git interoperability. */
  url?: string;
}

/**
 * Checks whether a ref-resolution error represents a missing ref.
 *
 * @param error - Error thrown by resolveRef.
 * @returns True only for a confirmed NotFoundError.
 */
function isMissingRef(error: unknown): boolean {
  return typeof error === "object" && error !== null &&
    "code" in error && error.code === "NotFoundError";
}

/**
 * Initializes or opens the bare shadow repository without creating another filesystem.
 *
 * @param options - Shared filesystem and the profile's primary/shadow paths.
 * @returns The shadow object store and its ref accessors.
 */
export async function createShadowRepository({
  fs,
  paths,
  remote = "origin",
  url,
}: ShadowRepositoryOptions): Promise<ShadowRepository> {
  await git.init({
    fs,
    dir: paths.dir,
    gitdir: paths.shadowGitdir,
    bare: true,
    defaultBranch: "main",
  });
  await git.setConfig({
    fs,
    dir: paths.dir,
    gitdir: paths.shadowGitdir,
    path: `remote.${remote}.fetch`,
    value: `+refs/heads/*:refs/remotes/${remote}/*`,
  });
  if (url !== undefined) {
    await git.setConfig({ fs, dir: paths.dir, gitdir: paths.shadowGitdir, path: `remote.${remote}.url`, value: url });
  }
  const store = createGitObjectStore({
    fs,
    dir: paths.dir,
    gitdir: paths.shadowGitdir,
  });

  return {
    fs,
    gitdir: paths.shadowGitdir,
    store,
    async readRef(ref) {
      try {
        return await git.resolveRef({ fs, dir: paths.dir, gitdir: paths.shadowGitdir, ref });
      } catch (error) {
        if (isMissingRef(error)) return undefined;
        throw error;
      }
    },
    async writeRef(ref, oid) {
      oidToBytes(oid);
      await git.writeRef({
        fs,
        dir: paths.dir,
        gitdir: paths.shadowGitdir,
        ref,
        value: oid,
        force: true,
      });
    },
  };
}
