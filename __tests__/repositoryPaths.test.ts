import { describe, expect, test } from "vitest";
import nodePath from "node:path";
import {
  resolveRepositoryPaths,
  validateAddFilepath,
} from "../src/repository/paths.js";

describe("repository paths", () => {
  /** Verifies Node working-tree, primary Git, and shadow paths use normalized absolute paths. */
  test("normalizes Node paths once", async () => {
    const dir = nodePath.resolve("relative/repo");
    const gitdir = nodePath.join(dir, ".git");

    await expect(resolveRepositoryPaths("relative/repo", "node")).resolves.toEqual({
      dir,
      gitdir,
      shadowGitdir: nodePath.join(gitdir, "remote-crypto"),
    });
  });

  /** Verifies browser paths are normalized using FS semantics rather than process.cwd(). */
  test("normalizes browser paths without process.cwd", async () => {
    await expect(resolveRepositoryPaths("/vault/./notes", "browser")).resolves.toEqual({
      dir: "/vault/notes",
      gitdir: "/vault/notes/.git",
      shadowGitdir: "/vault/notes/.git/remote-crypto",
    });

    await expect(resolveRepositoryPaths("vault\\notes", "browser")).resolves.toEqual({
      dir: "vault/notes",
      gitdir: "vault/notes/.git",
      shadowGitdir: "vault/notes/.git/remote-crypto",
    });
  });

  /** Verifies a repository directory cannot escape its agreed root through parent segments. */
  test("rejects traversal in repository dir", async () => {
    await expect(resolveRepositoryPaths("/vault/../outside", "browser"))
      .rejects.toThrow("Repository dir must not contain '..'");
  });
});

describe("add filepath validation", () => {
  /** Verifies the working-tree root and ordinary relative file paths remain supported. */
  test("accepts working-tree-relative paths", () => {
    expect(validateAddFilepath(".")).toBe(".");
    expect(validateAddFilepath("notes/daily.md")).toBe("notes/daily.md");
    expect(validateAddFilepath("notes/./daily.md")).toBe("notes/./daily.md");
  });

  /** Verifies absolute paths, traversal, Windows paths, and empty inputs are rejected. */
  test.each([
    "/absolute/path",
    "../outside",
    "notes/../../outside",
    "C:\\outside\\file.md",
    "\\\\server\\share\\file.md",
    "",
    "   ",
  ])("rejects unsafe filepath %j", (filepath) => {
    expect(() => validateAddFilepath(filepath)).toThrow();
  });
});
