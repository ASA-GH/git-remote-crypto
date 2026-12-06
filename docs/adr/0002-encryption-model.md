# ADR-0002: Data and encryption model

- Status: `Proposed`
- Date: 2026-12-06
- Related decisions: ADR-0001, ADR-0003

## Context

File contents and names must be hidden on a standard Git remote while preserving a readable Git structure and allowing independent clients to deterministically reproduce the same encrypted object graph.

Each repository uses one master key. Local working files and the primary local Git repository remain plaintext.

## Decision

### Data states

| Area | State |
|---|---|
| Consumer working tree | Plaintext |
| Primary local Git object database | Plaintext |
| Internal shadow object database used for synchronization | Matches the encrypted remote |
| Git remote | Encrypted protected fields with an open Git structure |

Local-at-rest data protection is outside this model and must not be claimed as a library feature.

### Protected data

- Blob contents are encrypted in full, including binary files.
- Each tree entry name is encrypted independently. This applies to both files and directories.
- A full path is not encrypted as one string: the tree hierarchy is preserved, and encrypted names are restored at each level.
- Commit message text is encrypted.

### Public data

- The commit graph, refs, and parent relationships.
- Tree hierarchy, object types, and tree entry modes.
- `tree`, `parent`, `author`, `committer`, and other unsigned commit headers, except for replaced OIDs.
- Encrypted object OIDs, ciphertext sizes, and the fact that data changed.

The remote must not receive original names, file contents, or commit messages, but it can observe the shape of the history and its metadata.

### Algorithm

AES-256-GCM with keys derived from the master key through HKDF-SHA256 is used for deterministic mapping from plaintext objects to encrypted objects.

Proposed version 2 format:

```text
["ENC" | 0x02][12-byte IV][ciphertext || 16-byte GCM tag]
```

- Separate HMAC and AES keys are derived through HKDF.
- The IV is the first 12 bytes of `HMAC-SHA256(hmacKey, domain || 0x00 || plaintext)`.
- The domain is supplied to AES-GCM as additional authenticated data.
- Domains are `blob`, `tree-name`, and `commit-message`.
- An encrypted tree entry name is encoded as Base64URL without padding.
- Decryption validates the marker, version, minimum length, domain, and GCM tag. After decryption, the deterministic IV is also compared with a newly calculated value.

Determinism is intentional: identical plaintext, domain, and master key produce identical ciphertext and therefore the same encrypted OID on every client.

### Plaintext and errors

- Unmarked objects are treated as legacy plaintext and may be read for compatibility with existing repositories, including an initial README.
- Every new protected field written for the remote must be encrypted.
- A missing marker is not a decryption error, but a marked payload with the wrong key or a damaged tag is an error.
- An encryption failure aborts the operation. Returning the original plaintext as the result of failed encryption is forbidden.
- Filenames in the initial version must be valid UTF-8. Invalid names are explicitly rejected rather than damaged during decoding.

## Alternatives

- **A random IV for each write:** rejected for the remote object graph because different clients would produce different ciphertext and OIDs for identical plaintext.
- **Preserving the plaintext object OID:** rejected because a Git OID must correspond to the bytes actually stored.
- **Encrypting an entire tree or commit:** rejected because it would hide the required open Git structure.
- **Silent error handling:** rejected because it could send or display incorrect data.

## Consequences

- Deterministic encryption reveals equality of contents and names within the scope of one key.
- Ciphertext is larger than plaintext, and Base64URL further increases remote name lengths.
- Equal plaintext and encrypted OIDs are neither guaranteed nor claimed.
- Format version 2 requires an explicit migration from the current `ENC\x01`. The old version is not claimed to be compatible until that migration is implemented.
- Changing the master key changes the object-graph mapping and requires a separate future decision.

## Verification

- Test vectors are recorded for all three domains.
- Repeated encryption produces identical results; changing the domain or key produces a different result.
- A blob containing arbitrary binary data is restored byte for byte.
- Unicode tree entry names are restored without loss.
- The wrong key, an invalid version, truncated data, and modified ciphertext all produce errors.
- Legacy plaintext is readable, while every new write creates protected fields.
