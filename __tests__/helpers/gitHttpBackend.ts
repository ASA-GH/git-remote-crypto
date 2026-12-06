import http from "node:http";
import { spawn } from "node:child_process";
import { dirname } from "node:path";
import { once } from "node:events";

/** Optional Basic-auth credentials required by the loopback fixture. */
export interface GitHttpAuth {
  /** Required username. */
  username: string;
  /** Required password or token. */
  password: string;
}

/** Configuration for one loopback Git smart-HTTP backend. */
export interface GitHttpBackendOptions {
  /** Bare repository directory served through git http-backend. */
  gitdir: string;
  /** Optional credentials required for every Git endpoint. */
  auth?: GitHttpAuth;
}

/** Running loopback backend and its cleanup operation. */
export interface GitHttpBackend {
  /** Repository URL using the dynamically assigned loopback port. */
  url: string;
  /** Bare repository directory used for independent Git inspection. */
  gitdir: string;
  /** Stops the HTTP server and all outstanding connections. */
  close(): Promise<void>;
}

/**
 * Parses a CGI response into Node HTTP status, headers, and binary body.
 *
 * @param output - Complete stdout produced by git http-backend.
 * @returns The parsed HTTP response components.
 */
function parseCgiResponse(output: Buffer): {
  status: number;
  headers: Record<string, string>;
  body: Buffer;
} {
  let separator = output.indexOf("\r\n\r\n");
  let separatorLength = 4;
  if (separator === -1) {
    separator = output.indexOf("\n\n");
    separatorLength = 2;
  }
  if (separator === -1) throw new Error("Invalid CGI response from git http-backend");

  const lines = output.subarray(0, separator).toString("latin1").split(/\r?\n/);
  let status = 200;
  const headers: Record<string, string> = {};
  for (const line of lines) {
    const colon = line.indexOf(":");
    if (colon === -1) continue;
    const name = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    if (name === "status") {
      status = Number.parseInt(value.split(" ")[0], 10);
    } else {
      headers[name] = value;
    }
  }

  return {
    status,
    headers,
    body: output.subarray(separator + separatorLength),
  };
}

/**
 * Starts a real Git smart-HTTP server on an ephemeral loopback port.
 *
 * @param options - Bare repository path and optional Basic-auth requirement.
 * @returns The repository URL and an idempotent server cleanup function.
 */
export async function startGitHttpBackend({
  gitdir,
  auth,
}: GitHttpBackendOptions): Promise<GitHttpBackend> {
  const server = http.createServer(async (request, response) => {
    try {
      const requestUrl = new URL(request.url ?? "/", "http://127.0.0.1");
      if (auth) {
        const expected = `Basic ${Buffer.from(`${auth.username}:${auth.password}`).toString("base64")}`;
        if (request.headers.authorization !== expected) {
          response.writeHead(401, { "www-authenticate": "Basic realm=git-test" });
          response.end();
          return;
        }
      }

      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const requestBody = Buffer.concat(chunks);
      const child = spawn("git", ["http-backend"], {
        env: {
          ...process.env,
          GATEWAY_INTERFACE: "CGI/1.1",
          GIT_PROJECT_ROOT: dirname(gitdir),
          GIT_HTTP_EXPORT_ALL: "1",
          PATH_INFO: requestUrl.pathname,
          QUERY_STRING: requestUrl.searchParams.toString(),
          REQUEST_METHOD: request.method ?? "GET",
          CONTENT_TYPE: request.headers["content-type"] ?? "",
          CONTENT_LENGTH: String(requestBody.byteLength),
          SERVER_PROTOCOL: "HTTP/1.1",
        },
      });
      const stdout: Buffer[] = [];
      const stderr: Buffer[] = [];
      child.stdout.on("data", (chunk) => stdout.push(Buffer.from(chunk)));
      child.stderr.on("data", (chunk) => stderr.push(Buffer.from(chunk)));
      child.stdin.end(requestBody);

      const [code] = await once(child, "close") as [number];
      if (code !== 0) {
        throw new Error(`git http-backend exited with ${code}: ${Buffer.concat(stderr).toString("utf8")}`);
      }
      const parsed = parseCgiResponse(Buffer.concat(stdout));
      response.writeHead(parsed.status, parsed.headers);
      response.end(parsed.body);
    } catch (error) {
      response.writeHead(500, { "content-type": "text/plain; charset=utf-8" });
      response.end(error instanceof Error ? error.message : String(error));
    }
  });

  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Unable to determine loopback Git server port");
  }

  let closed = false;
  return {
    url: `http://127.0.0.1:${address.port}/${gitdir.split("/").pop()}`,
    gitdir,
    async close() {
      if (closed) return;
      closed = true;
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => {
        server.close((error) => error ? reject(error) : resolve());
      });
    },
  };
}
