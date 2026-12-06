import type { FsClient } from "isomorphic-git";
import { resolveFs } from "../fs/resolve.js";
import { resolveRepositoryPaths, type RepositoryPaths } from "../repository/paths.js";
import { resolveTransport, validateTransportSelection } from "../transport/resolve.js";
import type {
  RepositoryRuntime,
  RepoTransport,
  ResolvedTransport,
} from "../types.js";

/** Shared repository configuration used for Node.js, Electron, and browser profiles. */
export interface RepoProfile {
  /** Unique profile name within a context registry. */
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

/** Cached infrastructure and operation serialization owned by one repository profile. */
export interface ProfileContext {
  /** Validated and shallow-frozen repository profile. */
  readonly profile: Readonly<RepoProfile>;
  /** Single logical filesystem shared by primary and shadow repositories. */
  readonly fs: FsClient;
  /** Explicitly selected transport adapter and configuration. */
  readonly transport: ResolvedTransport;
  /** Normalized primary and shadow repository paths. */
  readonly paths: RepositoryPaths;
  /**
   * Runs an operation after all previously queued operations for this profile have settled.
   *
   * @param operation - Synchronous or asynchronous operation to execute exclusively.
   * @returns The operation's result without blocking subsequent operations after a failure.
   */
  runExclusive<T>(operation: () => T | Promise<T>): Promise<T>;
}

/**
 * Validates and trims a required string field.
 *
 * @param value - JavaScript value supplied by the consumer.
 * @param field - Field name used in validation errors.
 * @returns The trimmed string.
 * @throws {Error} If the value is not a non-empty string.
 */
function requireString(value: unknown, field: string): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`${field} must be a non-empty string`);
  }
  return value.trim();
}

/**
 * Validates and normalizes a repository profile without creating infrastructure adapters.
 *
 * @param profile - Profile supplied by the consumer.
 * @returns A normalized and shallow-frozen profile with default ref and remote values.
 */
function normalizeProfile(profile: RepoProfile): RepoProfile {
  if (!profile || typeof profile !== "object") {
    throw new Error("Repository profile must be an object");
  }

  const name = requireString(profile.name, "Profile name");
  const dir = requireString(profile.dir, "Repository dir");
  const url = requireString(profile.url, "Repository URL");
  const ref = profile.ref === undefined ? "main" : requireString(profile.ref, "Repository ref");
  const remote = profile.remote === undefined
    ? "origin"
    : requireString(profile.remote, "Repository remote");

  if (!profile.masterKey || typeof profile.masterKey !== "object") {
    throw new Error("masterKey is required");
  }
  if (profile.runtime !== "node" && profile.runtime !== "browser") {
    throw new Error("runtime must be 'node' or 'browser'");
  }
  if (profile.fs !== undefined && (!profile.fs || typeof profile.fs !== "object")) {
    throw new Error("fs must be a valid filesystem client");
  }

  validateTransportSelection({
    name,
    url,
    dir,
    masterKey: profile.masterKey,
    runtime: profile.runtime,
    transport: profile.transport,
  });

  return Object.freeze({
    ...profile,
    name,
    dir,
    url,
    ref,
    remote,
    transport: Object.freeze({ ...profile.transport }),
  });
}

/**
 * Creates a promise queue that executes one operation at a time and recovers after failures.
 *
 * @returns An exclusive-operation runner for a single profile context.
 */
function createOperationQueue() {
  let tail: Promise<void> = Promise.resolve();

  return async function runExclusive<T>(operation: () => T | Promise<T>): Promise<T> {
    const result = tail.then(operation);
    tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  };
}

/**
 * Creates and freezes a profile context after resolving its shared adapters and paths.
 *
 * @param profile - Validated repository profile.
 * @returns A fully initialized profile context.
 */
async function createProfileContext(profile: RepoProfile): Promise<ProfileContext> {
  const [paths, fs, transport] = await Promise.all([
    resolveRepositoryPaths(profile.dir, profile.runtime),
    resolveFs(profile),
    resolveTransport(profile),
  ]);

  return Object.freeze({
    profile,
    fs,
    transport,
    paths,
    runExclusive: createOperationQueue(),
  });
}

/**
 * Creates an internal registry that validates profiles and lazily caches their contexts.
 *
 * @returns Profile registration, cached-context access, and shared-filesystem accessors.
 */
export function createProfileContextRegistry() {
  const profiles = new Map<string, Readonly<RepoProfile>>();
  const contexts = new Map<string, Promise<ProfileContext>>();

  /** Validates and registers a unique profile without creating adapters or network activity. */
  function addProfile(profile: RepoProfile): void {
    const normalized = normalizeProfile(profile);
    if (profiles.has(normalized.name)) {
      throw new Error(`Profile "${normalized.name}" is already registered`);
    }
    profiles.set(normalized.name, normalized);
  }

  /** Returns the cached context promise or initializes the profile context once. */
  async function getProfileContext(name: string): Promise<ProfileContext> {
    const cached = contexts.get(name);
    if (cached) return cached;

    const profile = profiles.get(name);
    if (!profile) throw new Error(`Profile "${name}" not found`);

    const pending = createProfileContext(profile);
    contexts.set(name, pending);
    pending.catch(() => {
      if (contexts.get(name) === pending) contexts.delete(name);
    });
    return pending;
  }

  /** Returns the exact shared filesystem held by the profile's cached context. */
  async function getProfileFs(name: string): Promise<FsClient> {
    const context = await getProfileContext(name);
    return context.fs;
  }

  return { addProfile, getProfileContext, getProfileFs };
}
