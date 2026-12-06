# Architecture

## Overview

`git-remote-crypto` synchronizes two related Git object graphs through public `isomorphic-git` APIs:

- a normal plaintext graph in the primary local repository;
- an encrypted graph in a shadow repository and on the standard Git remote.

The public manager does not use the old loose-object filesystem encryption adapter. Objects are transformed semantically before their encrypted OIDs are calculated.

## Verified runtime boundary

The currently verified public workflow is Node.js/Electron with Node integration over HTTPS. It covers `init`, `clone`, `add`, `commit`, `push`, and `pull` against a real Git smart-HTTP remote.

Browser and SSH adapters exist at lower levels, but their complete synchronization workflows are outside the verified boundary.

## Module map

```text
src/
├── index.ts                  # Public createCryptoGitContext and exports
├── types.ts                  # RepoProfile, transport, and shared types
├── core.ts                   # Legacy low-level public exports
│
├── manager/
│   ├── context.ts            # Validation, cached adapters, paths, operation queue
│   └── operations.ts         # Public init/clone/add/commit/pull/push
│
├── crypto/
│   ├── keys.ts               # 32-byte key import and HKDF derivation
│   ├── format.ts             # ENC\x02, domains, Base64URL, strict UTF-8
│   └── deterministic.ts      # Deterministic AES-256-GCM
│
├── objects/
│   ├── oid.ts                # Git SHA-1 object IDs and conversion
│   ├── parsers.ts            # Raw blob/tree/commit formats
│   ├── transform.ts          # Reversible object transformations
│   └── graph.ts              # Recursive graph mapping and publication
│
├── repository/
│   ├── paths.ts              # Primary/shadow paths and filepath validation
│   ├── objectStore.ts        # Public isomorphic-git object-store boundary
│   ├── local.ts              # Plaintext init, refs, checkout, and merge
│   ├── shadow.ts             # Bare shadow repository and refs
│   └── sync.ts               # Encrypted push and fetch/decrypt pipelines
│
├── fs/
│   ├── resolve.ts            # One shared FsClient per profile
│   ├── node.ts               # node:fs.promises
│   └── browser.ts            # LightningFS for browser profiles
│
└── transport/
    ├── resolve.ts            # Explicit transport validation and selection
    ├── httpsNode.ts          # Lazy Node HTTPS adapter
    ├── httpsBrowser.ts       # Lazy browser HTTPS adapter
    └── ssh.ts                # Low-level SSH adapter
```

Legacy `crypto.ts`, `plugin.ts`, and `gitFsAdapter.ts` remain available for low-level compatibility, but they are not used by the new public manager.

## Filesystem ownership

Each profile owns one cached `ProfileContext` containing:

- the validated immutable profile;
- one shared `FsClient`;
- the explicitly selected transport;
- normalized primary and shadow paths;
- a per-profile operation queue.

A client-provided filesystem takes precedence and is never replaced. Node defaults to `node:fs.promises`; browser defaults to one cached LightningFS instance. `getProfileFs(name)` returns the same adapter held by the context.

Primary and shadow repositories use the same filesystem:

```text
working tree:  <dir>
primary gitdir: <dir>/.git
shadow gitdir:  <dir>/.git/remote-crypto
```

Operations on one profile cannot overlap. External client writes are not blocked by this queue and must be coordinated by the consumer.

## Push pipeline

```text
plaintext branch ref
    ↓
read plaintext commit/tree/blob graph
    ↓
encrypt protected fields and replace child OIDs
    ↓
write self-consistent encrypted graph into shadow
    ↓
publish shadow ref only after complete conversion
    ↓
isomorphic-git.push from shadow through Node HTTPS
    ↓
standard Git remote with encrypted protected fields
```

The destination is checked before transforming an object. This preserves existing plaintext parents in mixed history and avoids duplicate writes.

HTTPS credentials are passed through `onAuth`. The remote URL is passed explicitly, so the workflow does not depend on the process working directory or a missing `remote OR url` parameter.

## Clone and pull pipeline

```text
fetch encrypted refs and packs into shadow
    ↓
read individual objects through the object store
    ↓
decrypt protected fields and restore child OIDs
    ↓
write plaintext objects into the primary repository
    ↓
restore plaintext branch root
    ↓
clone checkout or pull merge into working tree
```

Packfiles are not encrypted as binary units. Individual objects are transformed after being read from the pack. The remote is downloaded only once per operation.

A missing local branch is written and checked out directly. An existing branch uses fast-forward when possible; otherwise `git.merge` runs with identity derived from the current local commit. Merge conflicts are propagated instead of being hidden.

## Object and OID model

Git OIDs are calculated from the actual bytes stored for each representation:

- plaintext blob/tree/commit OIDs belong to the local graph;
- encrypted OIDs belong to the shadow and remote graph.

These OIDs normally differ. Deterministic recursive mapping restores the original plaintext bytes and root OID during a round trip.

Tree entry names are encrypted independently, encoded as Base64URL, and sorted according to Git rules after transformation. Commit tree and parent headers point to transformed OIDs while unrelated raw headers remain unchanged.

Legacy unmarked objects retain identity mapping. New protected fields are always encrypted; crypto errors never cause plaintext fallback.

## Crypto format v2

Protected payloads use:

```text
["ENC" | 0x02][12-byte IV][ciphertext || 16-byte GCM tag]
```

- Master key: exactly 32 bytes, imported as non-extractable HKDF key material.
- HMAC and AES keys: independently derived through HKDF-SHA256.
- IV: first 12 bytes of `HMAC-SHA256(hmacKey, domain || 0x00 || plaintext)`.
- AES: AES-256-GCM with the domain as additional authenticated data.
- Domains: `blob`, `tree-name`, and `commit-message`.
- Decryption validates marker, version, length, domain, GCM tag, and the deterministic IV.

Determinism allows independent clients to produce identical encrypted graphs, at the cost of revealing plaintext equality under one key.

## Public profile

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

`runtime` and `transport` are explicit. Profile validation rejects `browser + ssh`, transport/URL mismatches, missing credentials, and missing required fields before adapters are created. Loopback HTTP is accepted only for local Git fixtures; remote URLs must use HTTPS.

## Verification boundary

The integration suite uses a real loopback Git smart-HTTP backend with Basic authentication and independently verifies:

- encrypted names, contents, and commit messages on the remote;
- `git fsck` validity of the encrypted graph;
- exact plaintext files and root OIDs after clone;
- subsequent commit and fast-forward pull;
- wrong-key failure before checkout;
- loopback HTTP versus remote HTTP validation.

An opt-in `pet-docs` scenario applies the same checks to a real GitHub branch without changing `main`.
