# ADR-0004: Runtime adapters and transports

- Status: `Proposed`
- Date: 2026-12-06
- Related decisions: ADR-0001, ADR-0003

## Context

The library must use one crypto and object-graph implementation across Node.js, Electron, and browsers. Only filesystem and network adapters should differ.

The current browser-profile detection based on the presence of `fs` is unreliable, while the static root export of the SSH module loads `ssh2` even for HTTPS and creates a risk for browser bundles.

## Decision

### Adapter matrix

| Runtime | Filesystem | HTTPS | SSH |
|---|---|---|---|
| Node.js | `node:fs.promises` | `isomorphic-git/http/node` | `ssh2` |
| Electron with Node integration/preload | `node:fs.promises` | `isomorphic-git/http/node` | `ssh2` |
| Browser | Provided filesystem or `LightningFS("git-remote-crypto")` | `isomorphic-git/http/web` | Not supported |

Electron without access to Node APIs uses a browser profile with an appropriate filesystem and HTTPS.

Adapters are loaded lazily after the profile is selected. The browser-compatible root module must not statically import `ssh2`, `node:fs`, or Node HTTP. Direct access to the SSH client, when required, remains available through the separate `git-remote-crypto/transport/ssh` entry point.

### Filesystem lifecycle

The single-filesystem rules from ADR-0001 apply to every row of the matrix.

- `ProfileContext` is created once and stores the filesystem, transport, and operation queue; `resolveFs` is not called again for each Git invocation.
- A custom filesystem already represents the shared contract with the client and is not wrapped in a second independent storage system.
- The default LightningFS instance is created at most once per profile. The same instance is available to the consumer through the advanced `getProfileFs(name)` API.
- In Node.js and Electron, separate filesystem objects used by the client and library may access the same operating system, but this does not eliminate external write races.
- A Node `dir` is normalized once during profile registration. Browser paths follow the semantics of the provided filesystem and are never resolved through `process.cwd()`.
- The library accesses only `<dir>`, `<dir>/.git`, and their agreed descendants. A custom filesystem may impose additional access restrictions.

### HTTPS

The profile contains optional `username` and `token` fields.

- Credentials are passed to `isomorphic-git` through `onAuth`, with the token used as the password.
- The token is never added to the URL, `.git/config`, logs, or error messages.
- A public read-only remote may be used without credentials; a private remote and push normally require them.
- Loopback HTTP on `localhost`, `127.0.0.1`, or `[::1]` is allowed only for local smart-HTTP fixtures. Every non-loopback HTTP URL is rejected and must use HTTPS instead.
- A browser profile may additionally accept `corsProxy`, because CORS support depends on the hosting provider.

### SSH

The profile contains `privateKey`, optional `passphrase`, and `port`, which defaults to `22`.

- Both `git@host:path/repo.git` and `ssh://git@host/path/repo.git` are supported.
- A URL port does not duplicate the separate profile setting; ambiguous combinations are rejected.
- SSH is available only in Node.js and Electron.
- The SSH private key is a transport credential and plays no role in data encryption.
- SSH remains experimental until host-key verification is implemented and must not be advertised as a stable secure transport before that work is complete.

### Remote configuration

- `init` writes `remote.<name>.url` and the selected branch.
- Network operations either use the profile URL directly or validate its match with the persisted remote.
- `push` and `pull` do not depend on the process's incidental current directory and do not require manual `.git/config` setup.
- Local plaintext refs and encrypted shadow refs never share a ref namespace.

### Errors and dependencies

- Missing Node APIs or required adapters produce a clear error identifying the runtime and profile.
- HTTP and SSH never fall back to each other.
- Crypto fallback to plain Git is forbidden.
- Browser- and Node-specific dependency boundaries are verified through builds, not only mocked unit tests.

## Alternatives

- **Runtime detection through `window`, `fs`, or `privateKey`:** rejected in favor of explicit runtime and transport contracts.
- **A single mandatory `ssh2` dependency for all bundles:** rejected for browser builds.
- **Browser SSH in the initial version:** deferred until a separate compatible transport exists.
- **Tokens in URLs:** rejected because of persistence and disclosure risks.

## Consequences

- Browser HTTPS may require a CORS proxy; this is an environment limitation rather than a crypto-layer concern.
- Electron requires the correct runtime selection based on its available Node capabilities.
- Node SSH and Node HTTPS use different dependencies and are tested independently.
- Moving SSH away from the static root export may require migration for consumers that use this export directly.

## Verification

- Profile tests confirm the correct filesystem and transport pair for every matrix row.
- A client-provided filesystem is reused without creating a default adapter, and `getProfileFs(name)` returns the identical instance.
- Browser paths do not depend on `process.cwd()`, and no access occurs outside the agreed profile space.
- The browser bundle does not contain `ssh2`, `node:fs`, or `isomorphic-git/http/node`.
- The HTTPS mock/fake server receives credentials through `onAuth`, while the token is absent from URLs and logs.
- Loopback HTTP is accepted by the local fixture, while a non-loopback HTTP URL is rejected before adapter creation.
- `init → commit → push` does not fail with `MissingParameterError` due to a missing remote URL.
- SCP-like and `ssh://` URLs produce equally valid SSH connection parameters.
- SSH without host-key verification is not marked stable.
