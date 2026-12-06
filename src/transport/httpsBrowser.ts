import type { HttpClient } from "../types.js";

/**
 * Creates the standard isomorphic-git HTTPS client for browser runtimes.
 *
 * @returns The lazily imported browser HTTP client.
 */
export async function createBrowserHttpsClient(): Promise<HttpClient> {
  const mod = await import("isomorphic-git/http/web");
  return mod.default as HttpClient;
}
