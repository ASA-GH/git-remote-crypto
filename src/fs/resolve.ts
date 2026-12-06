import type { FsClient } from "isomorphic-git";
import type { RepositoryRuntime } from "../types.js";

/** Filesystem selection inputs supplied by a repository profile. */
interface FsSelection {
  /** Runtime used to select the default adapter when no filesystem is supplied. */
  runtime: RepositoryRuntime;
  /** Optional client-owned filesystem that takes precedence over defaults. */
  fs?: FsClient;
}

/**
 * Resolves the single logical filesystem for a profile.
 *
 * @param selection - Runtime and optional client-provided filesystem.
 * @returns The supplied filesystem or one lazily created runtime default.
 */
export async function resolveFs({ runtime, fs }: FsSelection): Promise<FsClient> {
  if (fs !== undefined) return fs;

  if (runtime === "node") {
    const { createNodeFs } = await import("./node.js");
    return createNodeFs();
  }

  const { createBrowserFs } = await import("./browser.js");
  return createBrowserFs();
}
