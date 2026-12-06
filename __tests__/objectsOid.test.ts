import { spawnSync } from "node:child_process";
import { describe, expect, test } from "vitest";
import { createSecureBuffer, encodeSecureText } from "../src/utils.js";
import { serializeTree } from "../src/objects/parsers.js";
import {
  bytesToOid,
  computeGitOid,
  oidToBytes,
} from "../src/objects/oid.js";

/** Indicates whether an independent Git executable is available for OID verification. */
const gitAvailable = spawnSync("git", ["--version"], { stdio: "ignore" }).status === 0;

describe("Git object IDs", () => {
  /** Verifies the canonical SHA-1 object ID of an empty blob. */
  test("computes the empty blob OID", async () => {
    await expect(computeGitOid("blob", createSecureBuffer(0)))
      .resolves.toBe("e69de29bb2d1d6434b8b29ae775ad8c2e48c5391");
  });

  /** Verifies the canonical SHA-1 object ID of the hello-world blob. */
  test("computes the hello blob OID", async () => {
    await expect(computeGitOid("blob", encodeSecureText("hello\n")))
      .resolves.toBe("ce013625030ba8dba906f756967f9e9ca394464a");
  });

  /** Verifies the canonical SHA-1 object ID of an empty tree. */
  test("computes the empty tree OID", async () => {
    await expect(computeGitOid("tree", serializeTree([])))
      .resolves.toBe("4b825dc642cb6eb9a060e54bf8d69288fbee4904");
  });

  /** Verifies binary and hexadecimal OID conversion preserves all twenty bytes. */
  test("round-trips binary and hexadecimal OIDs", () => {
    const hexadecimal = "0123456789abcdef0123456789abcdef01234567";
    const binary = oidToBytes(hexadecimal);

    expect(binary.byteLength).toBe(20);
    expect(bytesToOid(binary)).toBe(hexadecimal);
  });

  /** Verifies malformed hexadecimal and binary OIDs are rejected explicitly. */
  test("rejects invalid OID representations", () => {
    expect(() => oidToBytes("not-an-oid")).toThrow("40 hexadecimal characters");
    expect(() => bytesToOid(new Uint8Array(19))).toThrow("exactly 20 bytes");
  });

  /** Compares the implementation with the independent git hash-object command when available. */
  test.skipIf(!gitAvailable)("matches git hash-object for the hello blob", async () => {
    const result = spawnSync("git", ["hash-object", "--stdin"], {
      input: Buffer.from("hello\n"),
    });

    expect(result.status).toBe(0);
    await expect(computeGitOid("blob", encodeSecureText("hello\n")))
      .resolves.toBe(result.stdout.toString().trim());
  });
});
