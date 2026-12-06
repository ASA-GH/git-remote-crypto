# git-remote-crypto

`git-remote-crypto` is a client-side encryption layer for Git repositories built on [`isomorphic-git`](https://isomorphic-git.org/). It keeps a normal plaintext working tree locally while synchronizing an encrypted object graph with a standard Git remote.

New protected fields are encrypted before they leave the client:

- file contents in blobs;
- file and directory names in trees;
- commit messages.

The commit graph, refs, tree hierarchy, object types, author/committer metadata, and timestamps remain visible on the remote.

## Current runtime status

| Runtime | Transport | Status |
|---|---|---|
| Node.js and Electron with Node integration | HTTPS | Verified through a real local smart-HTTP push/clone/pull workflow |
| Browser | HTTPS | Runtime adapters exist, but the complete synchronization workflow is not yet verified |
| Node.js / Electron | SSH | Low-level adapter exists; host-key verification and synchronization E2E are not complete |

The public manager currently accepts only Node.js/Electron HTTPS synchronization. Browser and SSH support must not be inferred from the presence of their low-level adapters.

## Installation

```bash
npm install git-remote-crypto
```

## Initialize a master key

The master key is separate from HTTPS credentials or SSH keys. It encrypts repository data and must be backed up securely.

```ts
import { importMasterKey } from "git-remote-crypto";

const rawKeyBytes = crypto.getRandomValues(new Uint8Array(32));
const masterKey = await importMasterKey(rawKeyBytes);
```

Exactly 32 bytes are required. The imported key is non-extractable and is used through HKDF.

## Quick start — Node.js / Electron HTTPS

```ts
import { createCryptoGitContext, importMasterKey } from "git-remote-crypto";

const masterKey = await importMasterKey(rawKeyBytes);
const manager = createCryptoGitContext();

manager.addProfile({
  name: "my-repo",
  dir: "./my-local-repo",
  url: "https://github.com/user/repo.git",
  ref: "main",
  masterKey,
  runtime: "node",
  transport: {
    type: "https",
    username: "my-username",
    token: process.env.GIT_TOKEN,
  },
});

await manager.init("my-repo");
await manager.add("my-repo", ["notes/secret.md"]);
const localCommitOid = await manager.commit(
  "my-repo",
  "feat: add encrypted notes",
  { name: "User", email: "user@example.com" },
);
await manager.push("my-repo");
```

`init` creates a normal local repository and writes the remote URL and branch configuration. No manual `.git/config` setup is required.

## Clone and pull

Use the same master key on another device:

```ts
const manager = createCryptoGitContext();

manager.addProfile({
  name: "second-repo",
  dir: "./second-local-repo",
  url: "https://github.com/user/repo.git",
  ref: "main",
  masterKey,
  runtime: "node",
  transport: {
    type: "https",
    username: "my-username",
    token: process.env.GIT_TOKEN,
  },
});

await manager.clone("second-repo");
await manager.pull("second-repo");
```

Clone fetches encrypted objects into a shadow repository, transforms them into a local plaintext graph, and checks out plaintext files. Pull repeats the fetch and integrates the restored plaintext root into the current branch.

A regular Git client without the library sees a valid repository with encrypted protected fields.

## Repository profile

| Field | Required | Description |
|---|---|---|
| `name` | Yes | Unique profile name within the manager |
| `dir` | Yes | Working-tree directory |
| `url` | Yes | HTTPS repository URL; loopback HTTP is allowed only for local fixtures |
| `ref` | No | Branch name, defaulting to `main` |
| `remote` | No | Remote name, defaulting to `origin` |
| `masterKey` | Yes | One non-extractable encryption key for this repository |
| `runtime` | Yes | `"node"` or `"browser"`; only `"node"` is supported by the verified sync slice |
| `transport` | Yes | Explicit HTTPS or SSH configuration; no protocol fallback |
| `fs` | No | Custom shared `FsClient`; Node uses `node:fs.promises` by default |

HTTPS `username` and `token` must be supplied together. They are passed through `onAuth` and are never written to the URL, `.git/config`, or logs.

## API

### Manager lifecycle

- `addProfile(profile)` — validates and registers a profile.
- `getProfile(name)` — returns a registered profile without initializing adapters.
- `removeProfile(name)` — removes the profile and its cached adapters without deleting repository files.
- `getProfileFs(name)` — advanced access to the exact shared filesystem held by the profile.

### Git operations

| Method | Description |
|---|---|
| `init(name)` | Initialize a plaintext repository and configure its remote |
| `clone(name, options?)` | Fetch and decrypt a complete branch, then check it out |
| `add(name, filepath)` | Stage a file or files relative to the working tree |
| `commit(name, message, author?)` | Create a normal plaintext commit |
| `push(name, remote?)` | Transform and push encrypted history |
| `pull(name)` | Fetch, decrypt, and integrate remote changes |

Operations on the same profile are serialized. Independent profiles have independent queues.

## Data and OID model

The local working tree and primary `.git` directory are plaintext. A shadow object database inside `<dir>/.git/remote-crypto` holds the encrypted graph used for network operations.

Local plaintext OIDs and remote encrypted OIDs normally differ. The mapping is deterministic and reversible: cloning or pulling restores the original plaintext OIDs. The library does not claim that plaintext and encrypted objects have the same hash.

## Security and limitations

- **Back up the master key.** Losing it makes encrypted data unrecoverable.
- Deterministic encryption reveals equality of contents and names under the same key.
- Legacy plaintext objects are supported through identity mapping; existing plaintext history is not automatically rewritten.
- Signed commits, annotated tags, gitlinks/submodules, and shallow clones are not supported by the current workflow.
- Plain Git or protocol fallback is never used after a crypto or transport failure.
- Key rotation and multiple recipients are not currently supported.

## Verification

Standard checks:

```bash
npm run build
npm run test:run
./node_modules/.bin/tsc -p tsconfig.json --noEmit
```

The integration suite uses a real local Git smart-HTTP backend and independently inspects the remote with regular Git and `git fsck`.

An opt-in external E2E uses `https://github.com/ASA-GH/pet-docs` and unique `crypto-e2e/<run-id>` branches:

```bash
GIT_REMOTE_CRYPTO_E2E=1 \
GIT_REMOTE_CRYPTO_TEST_USERNAME=<username> \
GIT_REMOTE_CRYPTO_TEST_TOKEN=<token> \
npm run test:run -- __tests__/petDocs.e2e.test.ts
```

The external scenario requires owner-provided credentials and never writes them to the repository. Setting `GIT_REMOTE_CRYPTO_E2E_CLEANUP=1` additionally deletes the test branch after the run. Without that flag, test branches are retained.

## License

MIT © [ASA-GH](https://github.com)
