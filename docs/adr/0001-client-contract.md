# ADR-0001: Client contract and library boundaries

- Status: `Proposed`
- Date: 2026-12-06

## Context

The library must run in Node.js, Electron, and browsers while using one master key per repository. It must provide basic Git operations and hide internal `isomorphic-git` adapters from consumers.

The consumer is responsible for master-key storage, file selection, and the user interface. The library is not a file manager and must not depend on Obsidian or any other specific application.

## Decision

### Repository profile

Each repository is described by an independent profile. The conceptual contract is:

```ts
interface RepoProfile {
  name: string;
  dir: string;
  url: string;
  ref?: string;
  remote?: string;
  masterKey: CryptoKey;
  runtime: "node" | "browser";
  transport: HttpsTransport | SshTransport;
  fs?: FsClient;
}
```

- `ref` defaults to `main`.
- `remote` defaults to `origin`.
- `runtime` is required and determines the filesystem and available transport implementations, but does not select the network protocol.
- Electron uses `runtime: "node"` when Node integration or a preload bridge is available.
- `transport` is required and explicitly configured by the client. The selected protocol is the only protocol allowed for all network operations in the profile.
- `fs` is an optional extension for a custom filesystem and tests; it is not used to detect the runtime.
- The library creates only the adapter for the transport selected by the client. Consumers do not provide HTTP/SSH adapters in the standard scenario.
- Low-level adapter replacement is allowed only through a separate advanced API for tests and non-standard environments.
- The transport type must match the repository URL.
- `runtime: "browser"` with `transport: "ssh"` is a configuration error and must not trigger a switch to HTTPS.

Node.js, Electron, and browser profiles all use the same `RepoProfile`, without runtime-specific interfaces or conditional generic types. Cross-field constraints are validated by `addProfile` before creating a `ProfileContext`, filesystem, or network operation:

- `runtime: "browser"` with `transport.type === "ssh"` is rejected;
- the URL must match the selected transport;
- credentials required by the selected transport must be present;
- `dir`, `url`, `masterKey`, and all other required fields undergo runtime validation because the consumer may use JavaScript without TypeScript.

Concrete TypeScript names may be refined during implementation without changing the meaning of the contract.

### Master key

- Each profile receives exactly one master key.
- The raw key is 32 bytes long and is imported through `importMasterKey` as a non-extractable `CryptoKey`.
- The library does not store the key in `.git`, on the remote, in a persisted profile configuration, or in logs.
- Key storage, backup, and transfer between devices are the consumer's responsibility.
- Keyrings, multiple recipients, and key rotation are outside the initial scope.

### Public operations

The manager provides:

```ts
init(name): Promise<void>
clone(name, options?): Promise<void>
add(name, filepath: string | string[]): Promise<void>
commit(name, message, author?): Promise<string>
pull(name): Promise<void>
push(name, remote?): Promise<void>
```

Operation semantics:

- `init` creates a repository and configures the selected remote URL.
- `clone` retrieves an encrypted or mixed repository and restores a plaintext working tree.
- `add` stages only explicitly supplied paths. Exclude patterns are handled by the consumer.
- `commit` creates a regular local plaintext commit, which is transformed for the remote according to ADR-0003.
- `push` sends the encrypted object graph.
- `pull` retrieves and decrypts the object graph, then integrates it with the local branch and performs checkout.

The library does not expose a separate API for arbitrary user-file reads and writes. The filesystem is used internally for the working tree, Git object database, and internal storage.

### Single filesystem and profile context

- Each profile has exactly one logical `FsClient`. No independent internal filesystem is created that could diverge from the client's files.
- A client-provided filesystem takes precedence and is used without creating LightningFS or any additional filesystem.
- If no filesystem is provided, the default adapter is created once and stored in `ProfileContext` together with the transport, agreed paths, and operation queue.
- Primary and shadow repositories use the same filesystem instance. The shadow repository differs only by its internal directory.
- A browser consumer that works directly with the working tree either provides its filesystem or retrieves the previously created adapter through the advanced `getProfileFs(name)` API. This provides access to the shared adapter, not a second file API or a new filesystem.
- The working tree, primary Git directory, and shadow directory reside within the agreed profile space. `add` accepts only relative paths inside the working tree; absolute paths and traversal through `..` are rejected.
- All library operations on a profile are serialized through its queue. This queue cannot block external client changes, so the consumer must coordinate its writes with `add`, `commit`, `pull`, and checkout.
- A custom filesystem must implement the operations required by `isomorphic-git`. Missing capabilities and access restrictions produce an explicit error before any network write.

### Errors

- Network, authentication, encryption, and decryption errors are propagated to the caller.
- A failure or unavailability of the selected transport never switches protocols: SSH is never replaced with HTTPS, and HTTPS is never replaced with SSH.
- Invalid or damaged ciphertext is never replaced with its original bytes.
- Plain Git fallback after a crypto-operation failure is forbidden.
- An operation does not report success unless the expected ref has been updated or checkout has completed.

## Alternatives

- **Multiple keys per profile:** deferred because the basic scenario does not require them.
- **Runtime detection through the presence of `fs` or `privateKey`:** rejected because optional fields are not reliable discriminants.
- **Consumer-provided `isomorphic-git` HTTP clients:** not part of the primary API because this would reintroduce a hidden dependency on library internals.
- **Public file API:** rejected as outside the boundaries of a Git crypto library.

## Consequences

- The current `RepoProfile`, `BrowserRepoProfile`, and `SshRepoProfile` contracts require migration to explicit runtime and transport configuration.
- Browsers support HTTPS but not SSH without a separate future decision.
- The consumer must construct file lists and apply its exclude patterns.
- The local repository remains plaintext; operating-system file protection and keychain integration are outside the library's responsibility.

## Verification

- `addProfile` rejects SSH for `runtime: "browser"`, transport/URL mismatches, and missing required credentials before creating a filesystem or network operation.
- Node.js and Electron profiles use the same Node filesystem adapter.
- A browser profile without `fs` selects LightningFS and Web HTTP regardless of other fields.
- Primary and shadow repositories receive the same `FsClient`; the default adapter is created once, and a client-provided filesystem is never replaced.
- Concurrent operations on a profile execute sequentially, and `add` paths cannot escape the working tree.
- `init → add → commit → push` uses the configured remote without manual `.git/config` edits.
- A profile with `runtime: "node"` and `transport: "ssh"` uses only SSH and does not import Node HTTP; an SSH failure never initiates an HTTPS request.
- A crypto error never results in a plaintext push.
