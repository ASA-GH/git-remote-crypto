# ADR-0006: Module boundaries within `src`

- Status: `Proposed`
- Date: 2026-12-06
- Related decisions: ADR-0001, ADR-0003, ADR-0004

## Context

The current `src` structure is organized around `gitFsAdapter.ts` and `plugin.ts`, which implement the rejected model of encrypting loose objects after their OIDs have been calculated. It also lacks an explicit owner for the filesystem, transport, and profile-path lifecycles.

The new model requires bounded modules that prevent filesystem, crypto, object-graph, and network responsibilities from being mixed again. The structure should remain small and avoid splitting every function into its own file.

## Decision

### Target structure

```text
src/
├── index.ts                  # Public API and createCryptoGitContext
├── core.ts                   # Low-level public exports
├── types.ts                  # Public profiles, results, and errors
├── utils.ts                  # Independent binary/text utilities
│
├── manager/
│   ├── context.ts            # ProfileContext: FS, transport, paths, queue
│   └── operations.ts         # init/clone/add/commit/pull/push
│
├── crypto/
│   ├── keys.ts               # importMasterKey and HKDF
│   ├── format.ts             # Marker, version, domains, ciphertext layout
│   └── deterministic.ts      # AES-GCM encrypt/decrypt
│
├── objects/
│   ├── parsers.ts            # Raw blob/tree/commit formats
│   ├── transform.ts          # Plaintext ↔ encrypted object
│   └── graph.ts              # Recursive graph transform and OID mapping
│
├── repository/
│   ├── local.ts              # Primary plaintext Git and checkout/merge
│   ├── shadow.ts             # Shadow object database and fetch/push
│   └── paths.ts              # dir/gitdir/shadow and filepath validation
│
├── fs/
│   ├── resolve.ts            # The single FsClient for ProfileContext
│   ├── node.ts               # node:fs.promises
│   └── browser.ts            # Provided FS or LightningFS
│
└── transport/
    ├── resolve.ts            # Only the explicitly selected transport
    ├── httpsNode.ts
    ├── httpsBrowser.ts
    └── ssh.ts
```

Files are created as their corresponding ADRs are implemented. Empty directories and code-free placeholders are unnecessary.

### State ownership

A `ProfileContext` is created once per profile and contains:

- the immutable profile;
- the single `FsClient`;
- the selected transport;
- normalized primary and shadow paths;
- the profile operation queue.

`repository/local` and `repository/shadow` do not create filesystems or transports. They receive them from the context. `objects` and `crypto` have no knowledge of `ProfileContext`, filesystems, or networking.

### Dependency direction

```text
index → manager → repository → objects → crypto
                    │
                    ├── fs (through shared ProfileContext)
                    └── transport (through shared ProfileContext)
```

- `crypto` does not import modules above its level.
- `objects` depends only on `crypto`, parsers, and independent utilities.
- `fs` and `transport` do not import manager or repository modules.
- `repository/paths` is the only place that calculates internal paths and validates containment within the profile.
- `index.ts` exports the API but does not implement operations.

### Existing-file migration

- `crypto.ts` is gradually split into `crypto/keys`, `crypto/format`, and `crypto/deterministic`.
- `parsers.ts` moves to `objects/parsers`.
- Useful transformations from `plugin.ts` move to `objects/transform`; silent fallback is not carried over.
- `gitFsAdapter.ts` receives no new role and is removed after object-graph and shadow-based scenarios replace the old implementation.
- The existing `transport/ssh.ts` remains in the corresponding module after its contract and host-key verification are corrected.

## Alternatives

- **Keep the flat structure:** rejected because orchestration, filesystems, and graph transformation have different reasons to change and would become mixed in `index.ts`.
- **Keep the filesystem inside a shared `runtime/` directory:** rejected so that the single-filesystem contract and lifecycle remain visible in the project structure.
- **Create separate filesystems for primary and shadow repositories:** rejected because of differences in permissions, storage, and custom-filesystem behavior.
- **Move all existing files immediately:** rejected; migration happens alongside behavior replacement and tests rather than as a separate mass rename.

## Consequences

- Old and new modules may temporarily coexist during migration, but new operations must not depend on `gitFsAdapter`.
- Internal file moves are not public API; changes to `core.ts` and entry points require a separate compatibility check.
- `ProfileContext` becomes the only place where infrastructure adapters and the operation queue are created, simplifying filesystem-contract verification.

## Verification

- No repository module calls `resolveFs` or creates a transport.
- Every repository operation receives the same `FsClient` from `ProfileContext`.
- `objects` and `crypto` are tested without a filesystem or network.
- Import analysis finds no `manager ↔ repository ↔ objects` cycles.
- The browser entry point does not include the Node filesystem, Node HTTP, or SSH.
- After scenario replacement, `gitFsAdapter.ts` is absent from the production import graph.
