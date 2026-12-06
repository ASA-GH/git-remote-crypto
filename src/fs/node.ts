import type { FsClient } from "isomorphic-git";

/**
 * Creates the default filesystem adapter for Node.js and Electron with Node integration.
 *
 * @returns The shared Node.js promises-based filesystem client.
 */
export async function createNodeFs(): Promise<FsClient> {
  const { default: nodeFs } = await import("node:fs");
  return nodeFs.promises as unknown as FsClient;
}
