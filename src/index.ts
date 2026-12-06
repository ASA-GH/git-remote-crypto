import type { FsClient } from "isomorphic-git";
import type { RepoProfile } from "./types.js";
import { createProfileContextRegistry } from "./manager/context.js";
import { createGitOperations, type CloneOptions } from "./manager/operations.js";

export { importMasterKey } from "./crypto/keys.js";
export { createSshHttpClient } from "./transport/ssh.js";
export type {
  RepoProfile,
  BrowserRepoProfile,
  SshRepoProfile,
  HttpClient,
  RepositoryRuntime,
  RepoTransport,
  HttpsTransport,
  SshTransport,
  ResolvedTransport,
  SecureBinaryData,
} from "./types.js";

/** Public manager for validated encrypted Git repository profiles. */
export interface CryptoGitManager {
  /** Registers and validates a unique repository profile without creating network activity. */
  addProfile(profile: RepoProfile): void;
  /** Removes a profile and its cached adapters without deleting repository files. */
  removeProfile(name: string): void;
  /** Looks up a registered profile without initializing its adapters. */
  getProfile(name: string): Readonly<RepoProfile> | undefined;
  /** Returns the exact shared filesystem held by a profile's cached context. */
  getProfileFs(name: string): Promise<FsClient>;
  /** Initializes a plaintext repository and configures its remote. */
  init(name: string): Promise<void>;
  /** Clones and decrypts a complete remote branch into a plaintext working tree. */
  clone(name: string, options?: CloneOptions): Promise<void>;
  /** Stages one or more working-tree-relative paths. */
  add(name: string, filepath: string | string[]): Promise<void>;
  /** Creates a plaintext commit in the primary repository. */
  commit(
    name: string,
    message: string,
    author?: { name: string; email: string },
  ): Promise<string>;
  /** Fetches, decrypts, and integrates the configured remote branch. */
  pull(name: string): Promise<void>;
  /** Transforms and pushes the current plaintext branch as encrypted history. */
  push(name: string, remote?: string): Promise<void>;
}

/**
 * Creates a crypto Git manager backed by validated profile contexts and shadow graphs.
 *
 * @returns A manager for local and encrypted-remote Git operations.
 */
export function createCryptoGitContext(): CryptoGitManager {
  const registry = createProfileContextRegistry();
  const operations = createGitOperations(registry);

  return {
    addProfile: registry.addProfile,
    removeProfile: registry.removeProfile,
    getProfile: registry.getProfile,
    getProfileFs: registry.getProfileFs,
    ...operations,
  };
}
