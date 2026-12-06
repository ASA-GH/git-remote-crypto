import type { FsClient } from "isomorphic-git";

/**
 * Creates the default IndexedDB-backed browser filesystem.
 *
 * @returns A newly created LightningFS client using the library storage namespace.
 */
export async function createBrowserFs(): Promise<FsClient> {
  const { default: LightningFS } = await import("@isomorphic-git/lightning-fs");
  return new LightningFS("git-remote-crypto") as unknown as FsClient;
}
