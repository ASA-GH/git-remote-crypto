import { beforeEach, describe, expect, test, vi } from "vitest";
import nodeFs from "node:fs";
import type { FsClient } from "isomorphic-git";
import {
  createProfileContextRegistry,
  type RepoProfile,
} from "../src/manager/context.js";

/** Shared HTTP clients and constructor spy used to verify adapter selection and caching. */
const adapterMocks = vi.hoisted(() => ({
  nodeHttp: { request: vi.fn() },
  webHttp: { request: vi.fn() },
  lightningConstructor: vi.fn(),
}));

/** Provides a mock Node HTTPS client without loading the real network adapter. */
vi.mock("isomorphic-git/http/node", () => ({
  default: adapterMocks.nodeHttp,
}));

/** Provides a mock browser HTTPS client without loading the real network adapter. */
vi.mock("isomorphic-git/http/web", () => ({
  default: adapterMocks.webHttp,
}));

/** Tracks LightningFS construction while avoiding real IndexedDB access in tests. */
vi.mock("@isomorphic-git/lightning-fs", () => ({
  default: class MockLightningFs {
    constructor(public name: string) {
      adapterMocks.lightningConstructor(name);
    }
  },
}));

/** Placeholder CryptoKey used by profiles that never perform crypto operations. */
const masterKey = {} as CryptoKey;

/**
 * Creates a valid Node.js HTTPS profile with optional scenario-specific overrides.
 *
 * @param overrides - Profile fields replaced for a particular validation or adapter test.
 * @returns A complete profile accepted by the context under normal conditions.
 */
function createHttpsProfile(overrides: Partial<RepoProfile> = {}): RepoProfile {
  return {
    name: "node-repo",
    dir: "/tmp/node-repo",
    url: "https://github.com/org/repo.git",
    masterKey,
    runtime: "node",
    transport: { type: "https" },
    ...overrides,
  };
}

/**
 * Creates a client-owned filesystem double with no backing storage.
 *
 * @returns A mock FsClient whose identity can be checked across the context.
 */
function createCustomFs(): FsClient {
  return {
    readFile: vi.fn(),
    writeFile: vi.fn(),
  } as unknown as FsClient;
}

/**
 * Creates a manually released promise gate for operation-queue tests.
 *
 * @returns A pending promise and the function that releases it.
 */
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/** Clears constructor and request call history before each isolated scenario. */
beforeEach(() => {
  vi.clearAllMocks();
});

describe("ProfileContext validation", () => {
  /** Ensures browser SSH is rejected during registration before any adapter can be created. */
  test("rejects browser SSH before creating adapters", async () => {
    const registry = createProfileContextRegistry();
    const profile = createHttpsProfile({
      name: "browser-ssh",
      runtime: "browser",
      url: "git@github.com:org/repo.git",
      transport: { type: "ssh", privateKey: "private-key" },
    });

    expect(() => registry.addProfile(profile)).toThrow(
      "SSH transport is not supported in browser runtime",
    );
    await expect(registry.getProfileContext(profile.name)).rejects.toThrow("not found");
    expect(adapterMocks.lightningConstructor).not.toHaveBeenCalled();
    expect(adapterMocks.nodeHttp.request).not.toHaveBeenCalled();
    expect(adapterMocks.webHttp.request).not.toHaveBeenCalled();
  });

  /** Ensures an SSH-formatted repository URL cannot be used with HTTPS transport. */
  test("rejects transport and URL mismatch", () => {
    const registry = createProfileContextRegistry();
    const profile = createHttpsProfile({ url: "git@github.com:org/repo.git" });

    expect(() => registry.addProfile(profile)).toThrow(
      "HTTPS transport requires an https:// repository URL",
    );
  });

  /** Ensures HTTPS credentials are supplied as a complete username/token pair. */
  test("requires HTTPS username and token together", () => {
    const registry = createProfileContextRegistry();
    const profile = createHttpsProfile({
      transport: { type: "https", username: "user" },
    });

    expect(() => registry.addProfile(profile)).toThrow(
      "HTTPS username and token must be provided together",
    );
  });

  /** Ensures an SSH profile cannot be registered with an empty private key. */
  test("requires SSH private key", () => {
    const registry = createProfileContextRegistry();
    const profile = createHttpsProfile({
      url: "git@github.com:org/repo.git",
      transport: { type: "ssh", privateKey: "" },
    });

    expect(() => registry.addProfile(profile)).toThrow("SSH privateKey is required");
  });

  /** Ensures the encryption key and runtime are explicitly validated for JavaScript inputs. */
  test("requires a master key and valid runtime", () => {
    const registry = createProfileContextRegistry();

    expect(() => registry.addProfile(createHttpsProfile({ masterKey: undefined as unknown as CryptoKey })))
      .toThrow("masterKey is required");
    expect(() => registry.addProfile(createHttpsProfile({ runtime: "worker" as RepoProfile["runtime"] })))
      .toThrow("runtime must be 'node' or 'browser'");
  });
});

describe("ProfileContext adapters", () => {
  /** Verifies concurrent Node context requests share one context and the standard Node FS. */
  test("caches Node defaults and returns the same context and filesystem", async () => {
    const registry = createProfileContextRegistry();
    const profile = createHttpsProfile();
    registry.addProfile(profile);

    const [first, second] = await Promise.all([
      registry.getProfileContext(profile.name),
      registry.getProfileContext(profile.name),
    ]);

    expect(first).toBe(second);
    expect(first.fs).toBe(nodeFs.promises);
    expect(first.transport.type).toBe("https");
    expect(first.transport.client).toBe(adapterMocks.nodeHttp);
    expect(adapterMocks.lightningConstructor).not.toHaveBeenCalled();
    expect(await registry.getProfileFs(profile.name)).toBe(first.fs);
  });

  /** Verifies browser defaults combine one LightningFS instance with the Web HTTP adapter. */
  test("creates LightningFS and Web HTTP once for a browser profile", async () => {
    const registry = createProfileContextRegistry();
    const profile = createHttpsProfile({
      name: "browser-repo",
      dir: "/vault",
      runtime: "browser",
    });
    registry.addProfile(profile);

    const first = await registry.getProfileContext(profile.name);
    const second = await registry.getProfileContext(profile.name);

    expect(first).toBe(second);
    expect(first.fs).toBe(second.fs);
    expect(first.transport.type).toBe("https");
    expect(first.transport.client).toBe(adapterMocks.webHttp);
    expect(adapterMocks.lightningConstructor).toHaveBeenCalledTimes(1);
    expect(await registry.getProfileFs(profile.name)).toBe(first.fs);
  });

  /** Verifies a client-owned FS is reused exactly and never replaced with LightningFS. */
  test("uses a client-provided filesystem without creating a default", async () => {
    const registry = createProfileContextRegistry();
    const fs = createCustomFs();
    const profile = createHttpsProfile({
      name: "custom-browser",
      runtime: "browser",
      fs,
    });
    registry.addProfile(profile);

    const context = await registry.getProfileContext(profile.name);

    expect(context.fs).toBe(fs);
    expect(context.transport.client).toBe(adapterMocks.webHttp);
    expect(adapterMocks.lightningConstructor).not.toHaveBeenCalled();
    expect(await registry.getProfileFs(profile.name)).toBe(fs);
  });

  /** Verifies an SSH profile creates only an SSH client and never resolves either HTTP client. */
  test("uses only SSH for an SSH profile", async () => {
    const registry = createProfileContextRegistry();
    const profile = createHttpsProfile({
      name: "ssh-repo",
      url: "git@github.com:org/repo.git",
      transport: { type: "ssh", privateKey: "private-key" },
    });
    registry.addProfile(profile);

    const context = await registry.getProfileContext(profile.name);

    expect(context.transport.type).toBe("ssh");
    expect(context.transport.client.request).toBeTypeOf("function");
    expect(context.transport.client).not.toBe(adapterMocks.nodeHttp);
    expect(context.transport.client).not.toBe(adapterMocks.webHttp);
  });

  /** Verifies a standard ssh:// URL passes validation and SSH adapter construction. */
  test("creates an SSH adapter for a standard ssh:// URL", async () => {
    const registry = createProfileContextRegistry();
    const profile = createHttpsProfile({
      name: "ssh-url-repo",
      url: "ssh://git@github.com/org/repo.git",
      transport: { type: "ssh", privateKey: "private-key" },
    });
    registry.addProfile(profile);

    const context = await registry.getProfileContext(profile.name);

    expect(context.transport.type).toBe("ssh");
    expect(context.transport.client.request).toBeTypeOf("function");
  });
});

describe("ProfileContext operation queue", () => {
  /** Verifies operations execute in submission order and preserve their individual results. */
  test("serializes operations and preserves their results", async () => {
    const registry = createProfileContextRegistry();
    const profile = createHttpsProfile({ fs: createCustomFs() });
    registry.addProfile(profile);
    const context = await registry.getProfileContext(profile.name);
    const gate = deferred();
    const events: string[] = [];

    const first = context.runExclusive(async () => {
      events.push("first:start");
      await gate.promise;
      events.push("first:end");
      return 1;
    });
    const second = context.runExclusive(async () => {
      events.push("second:start");
      events.push("second:end");
      return 2;
    });

    await Promise.resolve();
    await Promise.resolve();
    expect(events).toEqual(["first:start"]);

    gate.resolve();
    await expect(first).resolves.toBe(1);
    await expect(second).resolves.toBe(2);
    expect(events).toEqual(["first:start", "first:end", "second:start", "second:end"]);
  });

  /** Verifies a rejected operation does not poison or stop the profile's operation queue. */
  test("continues the queue after an operation fails", async () => {
    const registry = createProfileContextRegistry();
    const profile = createHttpsProfile({ fs: createCustomFs() });
    registry.addProfile(profile);
    const context = await registry.getProfileContext(profile.name);

    await expect(context.runExclusive(() => {
      throw new Error("operation failed");
    })).rejects.toThrow("operation failed");

    await expect(context.runExclusive(() => "next result")).resolves.toBe("next result");
  });

  /** Verifies independent profiles can execute their queues concurrently with each other. */
  test("keeps queues independent between profiles", async () => {
    const registry = createProfileContextRegistry();
    const firstProfile = createHttpsProfile({ name: "first", fs: createCustomFs() });
    const secondProfile = createHttpsProfile({ name: "second", fs: createCustomFs() });
    registry.addProfile(firstProfile);
    registry.addProfile(secondProfile);
    const firstContext = await registry.getProfileContext(firstProfile.name);
    const secondContext = await registry.getProfileContext(secondProfile.name);
    const firstGate = deferred();
    const secondGate = deferred();
    const events: string[] = [];

    const first = firstContext.runExclusive(async () => {
      events.push("first:start");
      await firstGate.promise;
      events.push("first:end");
    });
    const second = secondContext.runExclusive(async () => {
      events.push("second:start");
      await secondGate.promise;
      events.push("second:end");
    });

    await Promise.resolve();
    await Promise.resolve();
    expect(events).toEqual(expect.arrayContaining(["first:start", "second:start"]));

    firstGate.resolve();
    secondGate.resolve();
    await Promise.all([first, second]);
  });
});
