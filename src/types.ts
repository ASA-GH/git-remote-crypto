import type { FsClient } from "isomorphic-git";

/**
 * Strict binary array ensuring the use of a standard ArrayBuffer.
 * Eliminates the risks of using SharedArrayBuffer with the Web Crypto API.
 */
export type SecureBinaryData = Uint8Array & { buffer: ArrayBuffer };

/**
 * Configuration options required to initialize the cryptographic plugin.
 */
export interface CryptoPluginOptions {
  /** The non-extractable master CryptoKey used for HKDF derivation. */
  masterKey: CryptoKey;
}

/**
 * Low-level Git object representation used by isomorphic-git.
 */
export interface GitObject {
  oid?: string;
  type: "blob" | "commit" | "tree" | "tag";
  object: SecureBinaryData;
}

/**
 * Configuration profile for the low-level SSH adapter in Node.js or Electron environments.
 */
export interface SshRepoProfile {
  name: string;
  key: CryptoKey;
  url: string;
  dir: string;
  remote?: string;
  ref?: string;
  fs?: any;
  /** The raw OpenSSH private key contents as a string. */
  privateKey: string;
  /** Optional passphrase if the private key is encrypted. */
  passphrase?: string;
  /** Optional custom port for the SSH connection (defaults to 22). */
  port?: number;
}

/**
 * HTTP client interface compatible with isomorphic-git's smart-HTTP protocol.
 * Used by clone, pull, push, and other network-bound Git operations.
 */
export interface HttpClient {
  request: (request: {
    url: string;
    method?: string;
    headers?: Record<string, string>;
    body?: any;
  }) => Promise<{
    url: string;
    method?: string;
    headers?: Record<string, string>;
    statusCode: number;
    statusMessage: string;
  }>;
}

/**
 * Representation of an individual entry within a Git tree object.
 */
export interface TreeEntry {
  /** The file mode, e.g., "100644" for files or "40000" for subdirectories. */
  mode: string;
  /** The type of the object pointed to by this entry. */
  type: "blob" | "tree";
  /** The raw 20-byte SHA-1 hash of the target object. */
  hash: Uint8Array;
  /** The filename or directory name. */
  name: string;
}

/** Runtime environment used to select filesystem and network adapters. */
export type RepositoryRuntime = "node" | "browser";

/** HTTPS transport configuration and credentials. */
export interface HttpsTransport {
  /** Selects HTTPS as the only permitted network protocol. */
  type: "https";
  /** Optional username used for authenticated HTTPS requests. */
  username?: string;
  /** Optional token passed as the password through isomorphic-git's onAuth callback. */
  token?: string;
  /** Optional CORS proxy URL for browser HTTP requests. */
  corsProxy?: string;
}

/** SSH transport configuration and credentials. */
export interface SshTransport {
  /** Selects SSH as the only permitted network protocol. */
  type: "ssh";
  /** Raw OpenSSH private key used only for transport authentication. */
  privateKey: string;
  /** Optional passphrase for an encrypted private key. */
  passphrase?: string;
  /** Optional SSH port, defaulting to 22. */
  port?: number;
}

/** Explicit transport selection for a repository profile. */
export type RepoTransport = HttpsTransport | SshTransport;

/** Network adapter and immutable configuration resolved for a profile context. */
export type ResolvedTransport =
  | { type: "https"; client: HttpClient; config: HttpsTransport }
  | { type: "ssh"; client: HttpClient; config: SshTransport };

/** Shared repository profile used by the public crypto Git manager. */
export interface RepoProfile {
  /** Unique profile name within a manager. */
  name: string;
  /** Working-tree directory interpreted using the selected runtime's path semantics. */
  dir: string;
  /** Remote repository URL matching the selected transport. */
  url: string;
  /** Optional branch name, defaulting to main. */
  ref?: string;
  /** Optional remote name, defaulting to origin. */
  remote?: string;
  /** Single non-extractable key used for repository encryption and decryption. */
  masterKey: CryptoKey;
  /** Runtime used to select filesystem and transport implementations. */
  runtime: RepositoryRuntime;
  /** Explicit protocol and credentials used for all network operations. */
  transport: RepoTransport;
  /** Optional client-owned shared filesystem overriding the runtime default. */
  fs?: FsClient;
}

/** @deprecated Use RepoProfile with runtime "browser" instead. */
export type BrowserRepoProfile = RepoProfile;
