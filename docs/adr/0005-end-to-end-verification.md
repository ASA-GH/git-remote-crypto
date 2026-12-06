# ADR-0005: End-to-end verification

- Status: `Proposed`
- Date: 2026-12-06
- Related decisions: ADR-0001–0004, ADR-0006

## Context

The current unit tests and mocks validate individual transformations but do not prove the library's main contract: an encrypted remote and plaintext restoration on another client.

The following repository is designated for manual and release verification:

```text
https://github.com/ASA-GH/pet-docs
```

At the time of writing, the repository contains only an empty plaintext README. This allows mixed-history verification without migrating a large existing project.

## Decision

### Verification levels

1. **Unit:** crypto test vectors, parsers, errors, and adapter selection.
2. **Object graph integration:** round trips and OIDs for blobs, trees, and commits without a network.
3. **Local transport integration:** real `clone`, `fetch`, `push`, and `pull` operations through a local standard Git remote without mocks.
4. **Runtime checks:** Node.js, the Electron-compatible Node adapter, and browser bundles/filesystems.
5. **Opt-in GitHub E2E:** real verification using `pet-docs` with credentials that are not stored in the repository.

Mocks are allowed for errors and edge cases but do not prove that Git or the network works.

### Required GitHub E2E scenario

The test runs on a unique branch such as `crypto-e2e/<run-id>`. The `main` branch is never overwritten or force-pushed.

1. Clone `main` through the library and verify that the plaintext README is accessible.
2. Create a test branch from the restored plaintext commit.
3. Add a file with a known path, such as `fixtures/secret-note.md`, and binary or UTF-8 contents.
4. Create a commit with a known message.
5. Push the test branch.
6. Independently retrieve the branch with regular Git:
   - `git fsck` confirms graph validity;
   - `git ls-tree` does not reveal original names;
   - `git cat-file` does not reveal original contents or the commit message;
   - the Git structure, author, and committer remain visible.
7. Clone the test branch through the library into a clean directory using the same master key.
8. Verify the original path, contents, and commit message byte for byte, as well as preservation of the plaintext README.
9. Attempt to read it with a different master key and receive an explicit crypto error without producing a plaintext working tree from ciphertext.
10. Verify a subsequent `pull` after adding another commit from an independent checkout.

A test branch is deleted only when cleanup is explicitly enabled. A regular test does not delete branches or change `main`.

### Environment matrix

| Check | Required minimum |
|---|---|
| Node.js + HTTPS | Full E2E |
| Electron-compatible Node runtime | Smoke E2E using the same filesystem and HTTP adapter |
| Browser + HTTPS | Full E2E against a CORS-compatible fixture; manual GitHub E2E when CORS or a proxy is available |
| Node.js + SSH | Full E2E after host-key verification is implemented |

### Filesystem contract verification

- An instrumented custom filesystem confirms that primary and shadow repositories receive the same instance and that default LightningFS is not created when the client provides a filesystem.
- Repeated operations use the cached `ProfileContext`, and `getProfileFs(name)` returns the same adapter.
- All filesystem access remains within `<dir>` and `<dir>/.git`; absolute paths and `../` supplied to `add` are rejected.
- Concurrent calls on one profile execute sequentially without overlapping in time.
- A filesystem with restricted permissions returns a clear error before push rather than a partial synchronization success.

### Test credentials and security

- Tokens and SSH keys are supplied only through protected environment variables or a local secret store.
- Credentials are never written to fixtures, documentation, Git config, logs, or snapshots.
- Plaintext must be absent not only from an independent clone's working tree but also from serialized Git objects.
- A crypto-operation error must never activate regular Git fallback.

### Implementation acceptance criterion

ADR-0001 through ADR-0004 can be considered implemented only after the required Node.js + HTTPS E2E and corresponding object-graph tests pass. Browser or SSH support requires its own matrix row to pass before it can be claimed.

## Alternatives

- **Mocks only:** rejected because they cannot detect errors in OIDs, packfiles, remote refs, or real authentication.
- **Tests directly on `main`:** rejected to keep verification separate from user history.
- **GitHub as the only test remote:** rejected; a local remote is required for fast, deterministic verification of every change.

## Consequences

- Full verification takes longer and requires credentials for external E2E tests.
- Test branches remain on GitHub unless cleanup is explicitly enabled.
- Runtime support is not documented before its corresponding E2E verification passes.
