# User Scenarios

## Prerequisites — key initialization

Every client that needs to read or write encrypted history uses the same 32-byte master key for that repository.

```ts
import { importMasterKey } from "git-remote-crypto";

const rawKeyBytes = crypto.getRandomValues(new Uint8Array(32));
const masterKey = await importMasterKey(rawKeyBytes);
```

The key is non-extractable after import. HTTPS credentials or an SSH private key authorize Git access but do not encrypt documents.

Back up the raw key. If it is lost, encrypted documents cannot be recovered.

## Scenario: Initialize a repository (Node.js / HTTPS)

**Goal:** Create a local plaintext repository that can push encrypted history.

1. Create `const manager = createCryptoGitContext()`.
2. Register a profile with `name`, `dir`, `url`, `ref`, `masterKey`, `runtime: "node"`, and an HTTPS transport.
3. Call `manager.init(name)`.
4. The library initializes `.git` and writes `core.encrypted = true`, the remote URL, and branch metadata.

No manual `.git/config` setup is required. The local working tree and primary object database remain plaintext.

## Scenario: Add, commit, and push

**Goal:** Send a commit to a standard Git remote without exposing protected fields.

1. Write files into the profile's `dir`.
2. Stage them with `manager.add(name, filepath)` or `manager.add(name, ".")`.
3. Create a plaintext commit with `manager.commit(name, message, author)`.
4. Call `manager.push(name)`.

The push pipeline:

1. Resolves the current plaintext branch root.
2. Recursively transforms blobs, tree entry names, and commit messages.
3. Replaces child OIDs with encrypted-graph OIDs and writes a self-consistent shadow graph.
4. Updates the shadow ref only after complete conversion.
5. Pushes that shadow ref through Node HTTPS.

The remote sees a valid Git graph with encrypted protected fields. The local commit OID returned by `commit` remains the plaintext OID; the remote encrypted OID is usually different.

## Scenario: Clone with the same key

**Goal:** Restore plaintext files and plaintext history on another device.

1. Register the same remote and master key in a new empty directory.
2. Call `manager.clone(name)`.
3. Encrypted refs and packfiles are fetched into the shadow repository.
4. Individual objects are decrypted and written into the primary plaintext object store.
5. The original plaintext root is restored, written to the local branch, and checked out.

Expected result:

- original file and directory names are restored;
- file bytes and commit messages match the originals;
- the local plaintext root OID equals the OID in the source client's plaintext repository.

A regular Git clone without the library remains a valid repository but contains ciphertext in protected fields.

## Scenario: Pull a subsequent commit

**Goal:** Integrate a new remote commit into an existing plaintext clone.

1. Another client adds a commit and pushes it.
2. Call `manager.pull(name)` on the first client.
3. The updated encrypted branch is fetched into shadow and decrypted into primary storage.
4. If the local branch has no root, the restored root is written and checked out.
5. If it can fast-forward, the local ref is updated directly and checked out.
6. Otherwise a local merge is created using identity from the current local commit.

Merge conflicts and filesystem errors are propagated. No plaintext or protocol fallback is used.

## Scenario: Mixed legacy plaintext history

**Goal:** Add encrypted commits to a repository that already contains plaintext objects.

Unmarked legacy objects use identity mapping. If the remote already contains a plaintext parent, a new encrypted child can reference that same parent without re-encrypting it.

New protected fields are encrypted even when older objects remain plaintext. This does not remove or rewrite old plaintext history. A separate migration is required if historical plaintext must be eliminated.

## Scenario: Wrong master key

**Condition:** A client clones or pulls encrypted objects with a different key.

AES-GCM authentication fails, and the operation rejects with a crypto error. The library does not return ciphertext as if it were plaintext and does not complete a successful checkout of the protected files.

## Scenario: Push before the first commit

**Condition:** `push` is called on a repository with no local root commit.

The operation rejects with `Cannot push profile "<name>" before its first commit`, before any network request is attempted.

## Scenario: Missing profile

**Condition:** A method references an unregistered profile name.

The context lookup rejects with `Profile "<name>" not found`. Register the profile through `addProfile` before calling Git operations.

## Scenario: Concurrent operations

Operations registered on one profile are serialized through its queue. A rejected operation does not prevent the next queued operation from running.

Independent profiles have independent queues and may proceed concurrently. The queue cannot prevent external writes by the consumer, so callers must coordinate edits while `add`, `commit`, `pull`, or checkout is running.

## Scenario: HTTPS authentication

HTTPS `username` and `token` must be provided together. They are passed through `onAuth`, with the token used as the password.

Credentials are not written into the repository URL, `.git/config`, or logs. Loopback HTTP is supported only for local test fixtures; remote plain HTTP is rejected.

## Scenario: Unsupported inputs

The current workflow rejects these cases explicitly rather than silently producing an incompatible repository:

- `runtime: "browser"` with SSH transport;
- shallow clone depth;
- signed commits and annotated tags;
- gitlinks/submodules;
- invalid UTF-8 tree entry names;
- malformed objects or cyclic history;
- absolute or parent-traversing paths supplied to `add`.

Browser and SSH synchronization are not covered by the verified public workflow described in these scenarios.

## Scenario: Key loss

The master key is required to decrypt documents. Repository access alone is not enough. Losing the key makes encrypted data permanently unrecoverable, so every device must obtain the key through a secure out-of-band channel and retain a backup.
