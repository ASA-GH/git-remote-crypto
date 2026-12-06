# ADR-0003: Git object graph and OIDs

- Status: `Proposed`
- Date: 2026-12-06
- Related decisions: ADR-0001, ADR-0002, ADR-0004

## Context

A Git OID is calculated from the object type, length, and actual contents. The current implementation modifies a loose object after `isomorphic-git` has already calculated its OID and selected its path. This creates inconsistencies between refs, the object graph, and the stored bytes.

In addition, `clone`, `fetch`, and `pull` normally receive packfiles. Byte-level replacement of loose objects in the filesystem does not process objects inside packs and cannot provide a valid encrypted remote.

The design requires a standard Git remote without server extensions, a plaintext working tree, and deterministic synchronization across multiple clients.

## Decision

### Two linked object graphs

The primary local repository remains a regular plaintext Git repository. The remote contains a transformed, encrypted object graph.

The OID of a local plaintext commit and the OID of its corresponding remote encrypted commit may differ. This is expected. The library must maintain a deterministic, reversible mapping between the graphs instead of claiming that their OIDs are identical.

### Transformation rules

**Blob**

- A plaintext blob is transformed into a blob containing ciphertext according to ADR-0002.
- Its encrypted OID is calculated by Git over the actual encrypted bytes.

**Tree**

- Every entry name is replaced with its encrypted Base64URL name.
- The OID of every child blob or tree is replaced with the OID of its corresponding transformed object.
- Entry modes and types are preserved.
- Entries are sorted again according to Git rules using the stored encrypted names.
- Reverse transformation restores the names, child OIDs, and plaintext Git sort order.

**Commit**

- `tree` is replaced with the OID of the transformed tree.
- Every `parent` is replaced with the OID of its corresponding transformed parent commit.
- The commit message is encrypted and restored when read.
- Author, committer, timestamps, and other supported headers are preserved.
- The transformation changes only the defined fields and must preserve all other header bytes so that a round trip restores the original plaintext OID.

**Legacy plaintext**

- Unmarked remote objects use an identity mapping.
- This supports repositories that already contain a regular README or plaintext history.
- New commits may reference a plaintext parent if that parent already exists on the remote without transformation.

**Signatures**

- Signed commits and tags are not supported in the initial version.
- The presence of `gpgsig` or an equivalent cryptographic signature produces an explicit error. A signature must never be silently retained as valid or removed.

### Shadow object database

An internal shadow object database is created in the same filesystem to support standard Git protocols and public `isomorphic-git` APIs. It is not the consumer's working tree.

Primary and shadow repositories use the same cached `FsClient` from `ProfileContext`, not two independent adapters. The library defines the baseline paths:

```text
working tree:  <dir>
primary gitdir: <dir>/.git
shadow gitdir:  <dir>/.git/remote-crypto
```

- The shadow repository is not created in a temporary system filesystem and never leaves the permitted profile space.
- Its location inside the primary `.git` keeps it out of `add` and the consumer's working tree. Consumers must exclude `.git` changes from their file watchers and repeated synchronization.
- Custom `gitdir` locations and separate worktrees are outside the initial version to avoid ambiguous paths and permissions.
- Failure to create or read internal directories is detected before any network operation and returned as a filesystem error.

**Push:**

1. Read reachable objects from the regular local plaintext graph.
2. Recursively create missing encrypted objects in the shadow database.
3. Point the shadow ref at the transformed commit OID.
4. Run a regular `isomorphic-git.push` from the shadow database without a decrypting filesystem.
5. The remote receives a self-consistent graph in which refs, commit headers, tree entries, and the pack all use encrypted OIDs.

**Clone and pull:**

1. Retrieve encrypted objects and refs into the shadow database through the regular Git transport.
2. Read objects at the semantic level, including objects stored in packfiles.
3. Recursively transform them into plaintext objects in the primary local repository.
4. Restore the plaintext commit and ref.
5. Perform checkout or merge locally through `isomorphic-git` without downloading from the remote again.

A packfile is never encrypted or decrypted as a single binary block. Individual Git objects are transformed after being read from the pack.

The plaintext OID ↔ encrypted OID mapping may be cached. The cache is an optimization, not a source of correctness: the mapping must be reproducible through a repeated deterministic transformation.

### Operation integrity

- A shadow ref is updated only after the complete encrypted graph has been built.
- Local refs and the working tree are updated only after the plaintext graph has been restored successfully.
- A transformation or key error aborts the operation without plaintext fallback.
- A network push is limited to one explicitly selected branch; orphaned remote objects are not considered successfully pushed history unless the ref is updated.

## Alternatives

### Current decrypting filesystem over loose objects

Rejected: the OID has already been calculated before the write, push reads and decrypts objects before packing, and incoming packfiles bypass the transformation.

### Encrypted objects as the primary local object database

Deferred: local and remote OIDs would match, but object reads would require much deeper replacement for the index, checkout, diff, and merge. A plaintext local graph is simpler and safer to validate in the initial version.

### Encrypting the outgoing packfile as a whole

Rejected: the remote would not receive a valid standard Git object graph and could not serve refs or subsequent fetch requests.

## Consequences

- A regular Git client without the library sees a valid repository but ciphertext in protected fields.
- Local OIDs and GitHub OIDs for one logical version usually differ. User-facing commit links must use the remote OID if a corresponding API is exposed.
- Initial synchronization of a large history requires recursive object transformation. Caching becomes an important optimization but does not change the protocol.
- Plaintext remains on the local disk; reading the local `.git` is outside the threat model addressed here.
- Signed history requires a separate future decision.

## Verification

- `plaintext → encrypted → plaintext` restores blobs, trees, and unsigned commits byte for byte; the resulting plaintext OID matches the original.
- Every encrypted object OID matches its actual bytes and the references from its parent objects.
- A regular `git fsck` accepts the remote object graph.
- An independent regular Git client cannot find original names, contents, or commit messages in pushed objects.
- A fresh library clone restores the original names, file bytes, messages, and plaintext refs.
- Primary and shadow repositories perform all reads and writes through one cached `FsClient` within the agreed directories; `add` does not stage the shadow repository.
- A plaintext README and mixed plaintext/encrypted history survive a round trip.
- A signed commit produces a clear error without a network write.
