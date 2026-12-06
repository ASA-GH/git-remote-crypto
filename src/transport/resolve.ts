import type {
  HttpClient,
  RepositoryRuntime,
  RepoTransport,
  ResolvedTransport,
} from "../types.js";

/** Repository and transport data required to validate and resolve an adapter. */
interface TransportSelection {
  /** Unique repository profile name. */
  name: string;
  /** Remote repository URL. */
  url: string;
  /** Local working-tree directory. */
  dir: string;
  /** Encryption key retained in the profile but never used for transport authentication. */
  masterKey: CryptoKey;
  /** Runtime used to select the adapter implementation. */
  runtime: RepositoryRuntime;
  /** Explicit protocol and credential selection. */
  transport: RepoTransport;
}

/**
 * Validates an optional string field without coercing JavaScript input.
 *
 * @param value - Value supplied by the consumer.
 * @param field - Field name used in validation errors.
 * @throws {Error} If the value is defined but is not a string.
 */
function validateOptionalString(value: unknown, field: string): void {
  if (value !== undefined && typeof value !== "string") {
    throw new Error(`${field} must be a string`);
  }
}

/**
 * Checks whether a URL uses HTTP only on the local machine for Git test fixtures.
 *
 * @param url - Parsed repository URL.
 * @returns True for loopback localhost, IPv4, or IPv6 HTTP URLs.
 */
function isLoopbackHttpUrl(url: URL): boolean {
  return url.protocol === "http:" &&
    (url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]");
}

/**
 * Validates an HTTPS repository URL and rejects embedded credentials.
 * Loopback HTTP is permitted only for local Git smart-HTTP fixtures.
 *
 * @param url - Repository URL supplied in the profile.
 * @throws {Error} If the URL is malformed, uses a non-HTTPS remote host, or contains credentials.
 */
function validateHttpsUrl(url: string): void {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error("HTTPS transport requires an https:// repository URL");
  }

  if (!parsed.hostname || (parsed.protocol !== "https:" && !isLoopbackHttpUrl(parsed))) {
    throw new Error("HTTPS transport requires an https:// repository URL");
  }
  if (parsed.username || parsed.password) {
    throw new Error("HTTPS credentials must be configured in the transport, not the URL");
  }
}

/**
 * Validates supported SCP-like and standard ssh:// repository URLs.
 *
 * @param url - Repository URL supplied in the profile.
 * @throws {Error} If the URL or its port configuration is unsupported.
 */
function validateSshUrl(url: string): void {
  if (url.startsWith("ssh://")) {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      throw new Error("Invalid SSH repository URL");
    }

    if (parsed.protocol !== "ssh:" || !parsed.hostname || parsed.pathname === "/") {
      throw new Error("Invalid SSH repository URL");
    }
    if (parsed.port) {
      throw new Error("SSH port must be configured in the transport, not the URL");
    }
    return;
  }

  if (url.includes("://") || !/^(?:[^@\s]+@)?[^:\s]+:.+$/.test(url)) {
    throw new Error("SSH transport requires an SCP-like or ssh:// repository URL");
  }
}

/**
 * Validates a complete transport selection without creating adapters or network activity.
 *
 * @param selection - Runtime, repository URL, and explicit transport configuration.
 * @throws {Error} If the configuration, credentials, runtime, or URL is invalid.
 */
export function validateTransportSelection({
  url,
  runtime,
  transport,
}: TransportSelection): void {
  if (!transport || typeof transport !== "object") {
    throw new Error("Transport configuration is required");
  }

  if (transport.type === "https") {
    validateHttpsUrl(url);
    validateOptionalString(transport.username, "HTTPS username");
    validateOptionalString(transport.token, "HTTPS token");
    validateOptionalString(transport.corsProxy, "CORS proxy");

    const hasUsername = Boolean(transport.username?.trim());
    const hasToken = Boolean(transport.token?.trim());
    if (hasUsername !== hasToken) {
      throw new Error("HTTPS username and token must be provided together");
    }

    if (transport.corsProxy?.trim()) {
      let proxy: URL;
      try {
        proxy = new URL(transport.corsProxy);
      } catch {
        throw new Error("Invalid CORS proxy URL");
      }
      if (proxy.protocol !== "http:" && proxy.protocol !== "https:") {
        throw new Error("CORS proxy must use HTTP or HTTPS");
      }
    }
    return;
  }

  if (transport.type === "ssh") {
    if (runtime === "browser") {
      throw new Error("SSH transport is not supported in browser runtime");
    }
    validateSshUrl(url);
    if (typeof transport.privateKey !== "string" || !transport.privateKey.trim()) {
      throw new Error("SSH privateKey is required");
    }
    validateOptionalString(transport.passphrase, "SSH passphrase");
    if (
      transport.port !== undefined &&
      (!Number.isInteger(transport.port) || transport.port < 1 || transport.port > 65535)
    ) {
      throw new Error("SSH port must be an integer between 1 and 65535");
    }
    return;
  }

  throw new Error("Unsupported transport type");
}

/**
 * Resolves only the explicitly selected transport using lazy runtime-specific imports.
 *
 * @param selection - Complete repository and transport selection.
 * @returns The resolved client and its transport configuration.
 * @throws {Error} If validation or adapter construction fails.
 */
export async function resolveTransport(
  selection: TransportSelection,
): Promise<ResolvedTransport> {
  validateTransportSelection(selection);
  const { name, url, dir, masterKey, runtime, transport } = selection;

  if (transport.type === "https") {
    let client: HttpClient;
    if (runtime === "node") {
      const { createNodeHttpsClient } = await import("./httpsNode.js");
      client = await createNodeHttpsClient();
    } else {
      const { createBrowserHttpsClient } = await import("./httpsBrowser.js");
      client = await createBrowserHttpsClient();
    }
    return { type: "https", client, config: transport };
  }

  const { createSshHttpClient } = await import("./ssh.js");
  const client = createSshHttpClient({
    name,
    url,
    dir,
    key: masterKey,
    privateKey: transport.privateKey,
    passphrase: transport.passphrase,
    port: transport.port,
  }) as HttpClient;

  return { type: "ssh", client, config: transport };
}
