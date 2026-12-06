import type { HttpClient } from "../types.js";

/**
 * Creates the standard isomorphic-git HTTPS client for Node.js and Electron.
 *
 * @returns The lazily imported Node HTTP client.
 */
export async function createNodeHttpsClient(): Promise<HttpClient> {
  const mod = await import("isomorphic-git/http/node");
  return mod.default as HttpClient;
}
