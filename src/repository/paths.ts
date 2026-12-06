import type { RepositoryRuntime } from "../types.js";

/** Normalized primary and shadow repository locations owned by a profile. */
export interface RepositoryPaths {
  /** Working-tree root supplied by the profile and normalized for its runtime. */
  dir: string;
  /** Primary plaintext Git directory. */
  gitdir: string;
  /** Internal encrypted shadow Git directory. */
  shadowGitdir: string;
}

/**
 * Normalizes a browser directory without consulting the process working directory.
 *
 * @param dir - Browser filesystem path supplied by the consumer.
 * @returns A normalized absolute or custom-FS-relative directory.
 * @throws {Error} If the path contains traversal, a null byte, or no directory.
 */
function normalizeBrowserDir(dir: string): string {
  const raw = dir.trim().replace(/\\/g, "/");
  if (raw.includes("\0")) throw new Error("Repository dir contains a null byte");

  const absolute = raw.startsWith("/");
  const segments: string[] = [];

  for (const segment of raw.split("/")) {
    if (!segment || segment === ".") continue;
    if (segment === "..") {
      throw new Error("Repository dir must not contain '..'");
    }
    segments.push(segment);
  }

  const normalized = segments.join("/");
  if (absolute) return normalized ? `/${normalized}` : "/";
  if (!normalized) throw new Error("Browser repository dir must identify a directory");
  return normalized;
}

/**
 * Appends an internal directory using browser filesystem path semantics.
 *
 * @param dir - Normalized parent directory.
 * @param child - Child directory name.
 * @returns The joined browser path.
 */
function appendBrowserPath(dir: string, child: string): string {
  return dir === "/" ? `/${child}` : `${dir}/${child}`;
}

/**
 * Resolves primary and shadow repository paths for the selected runtime.
 *
 * @param dir - Working-tree directory supplied by the profile.
 * @param runtime - Runtime whose path semantics should be used.
 * @returns Normalized working-tree, primary Git, and shadow Git directories.
 */
export async function resolveRepositoryPaths(
  dir: string,
  runtime: RepositoryRuntime,
): Promise<RepositoryPaths> {
  if (runtime === "node") {
    const { resolve, join } = await import("node:path");
    const normalizedDir = resolve(dir);
    const gitdir = join(normalizedDir, ".git");
    return {
      dir: normalizedDir,
      gitdir,
      shadowGitdir: join(gitdir, "remote-crypto"),
    };
  }

  const normalizedDir = normalizeBrowserDir(dir);
  const gitdir = appendBrowserPath(normalizedDir, ".git");
  return {
    dir: normalizedDir,
    gitdir,
    shadowGitdir: appendBrowserPath(gitdir, "remote-crypto"),
  };
}

/**
 * Validates that an add path stays within the working tree.
 *
 * @param filepath - Relative file or directory path supplied by the consumer.
 * @returns The trimmed, validated filepath.
 * @throws {Error} If the path is empty, absolute, contains a null byte, or traverses upward.
 */
export function validateAddFilepath(filepath: string): string {
  if (typeof filepath !== "string" || !filepath.trim()) {
    throw new Error("Filepath must be a non-empty string");
  }

  const normalized = filepath.trim();
  if (normalized.includes("\0")) {
    throw new Error("Filepath contains a null byte");
  }
  if (normalized === ".") return normalized;
  if (
    normalized.startsWith("/") ||
    normalized.startsWith("\\") ||
    /^[A-Za-z]:[\\/]/.test(normalized) ||
    normalized.startsWith("\\\\")
  ) {
    throw new Error("Filepath must be relative to the working tree");
  }

  if (normalized.replace(/\\/g, "/").split("/").includes("..")) {
    throw new Error("Filepath must not leave the working tree");
  }

  return normalized;
}
