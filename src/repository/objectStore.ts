import git from "isomorphic-git";
import type { FsClient } from "isomorphic-git";
import type { GitObject } from "../types.js";
import { toSBD } from "../utils.js";
import { computeGitOid } from "../objects/oid.js";

/** Object-level storage operations required by graph transformation. */
export interface ObjectStore {
  /** Shared filesystem used for every read and write. */
  readonly fs: FsClient;
  /** Git directory containing this object database. */
  readonly gitdir: string;
  /** Optional working-tree directory passed to isomorphic-git. */
  readonly dir?: string;
  /** Reads a raw Git object by its OID. */
  read(oid: string): Promise<GitObject>;
  /** Writes a raw Git object and verifies the returned OID. */
  write(gitObject: GitObject): Promise<string>;
  /** Checks whether an object exists without treating other read errors as absence. */
  has(oid: string): Promise<boolean>;
}

/** Filesystem and repository location used to construct an object store. */
export interface ObjectStoreOptions {
  /** Shared filesystem supplied by the profile context. */
  fs: FsClient;
  /** Primary or shadow Git directory. */
  gitdir: string;
  /** Optional working-tree directory used by isomorphic-git. */
  dir?: string;
}

/**
 * Checks whether an error is isomorphic-git's missing-object error.
 *
 * @param error - Error thrown by an object read.
 * @returns True only for a confirmed NotFoundError.
 */
function isNotFoundError(error: unknown): boolean {
  return typeof error === "object" && error !== null &&
    "code" in error && error.code === "NotFoundError";
}

/**
 * Creates an object store using only public isomorphic-git object APIs.
 *
 * @param options - Shared filesystem and repository location.
 * @returns Raw object reads, verified writes, and existence checks.
 */
export function createGitObjectStore({
  fs,
  gitdir,
  dir,
}: ObjectStoreOptions): ObjectStore {
  return {
    fs,
    gitdir,
    dir,

    async read(oid) {
      const result = await git.readObject({
        fs,
        dir,
        gitdir,
        oid,
        format: "content",
      });
      if (!(result.object instanceof Uint8Array)) {
        throw new Error(`Object ${oid} is not available in binary content format`);
      }
      return {
        oid: result.oid,
        type: result.type as GitObject["type"],
        object: toSBD(result.object),
      };
    },

    async write(gitObject) {
      const expectedOid = gitObject.oid ?? await computeGitOid(gitObject.type, gitObject.object);
      const oid = await git.writeObject({
        fs,
        dir,
        gitdir,
        type: gitObject.type,
        object: gitObject.object,
        format: "content",
      });
      if (oid !== expectedOid) {
        throw new Error(`Object store OID mismatch: expected ${expectedOid}, received ${oid}`);
      }
      return oid;
    },

    async has(oid) {
      try {
        await git.readObject({ fs, dir, gitdir, oid, format: "content" });
        return true;
      } catch (error) {
        if (isNotFoundError(error)) return false;
        throw error;
      }
    },
  };
}
