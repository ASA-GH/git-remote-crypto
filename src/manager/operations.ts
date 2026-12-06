import git from "isomorphic-git";
import type { createProfileContextRegistry, ProfileContext } from "./context.js";
import {
  checkoutLocalRef,
  initLocalRepository,
  mergeLocalRef,
  openLocalRepository,
  resolveLocalRef,
  writeLocalRef,
} from "../repository/local.js";
import { fetchPlaintextGraph, pushEncryptedGraph } from "../repository/sync.js";
import { validateAddFilepath } from "../repository/paths.js";

type ProfileRegistry = ReturnType<typeof createProfileContextRegistry>;

/** Optional clone behavior supported by the encrypted graph pipeline. */
export interface CloneOptions {
  /** Remote branch to clone, overriding the profile's branch for this operation. */
  ref?: string;
  /** Unsupported shallow depth, rejected explicitly to preserve graph integrity. */
  depth?: number;
}

/** Creates a derived context for a one-off branch override without mutating the profile. */
function withRef(context: ProfileContext, ref: string): ProfileContext {
  return { ...context, profile: { ...context.profile, ref } };
}

/**
 * Creates public Git operations over a validated profile registry.
 *
 * @param registry - Profile registration and cached-context owner.
 * @returns Local and network Git operations serialized per profile.
 */
export function createGitOperations(registry: ProfileRegistry) {
  async function withContext<T>(
    name: string,
    operation: (context: ProfileContext) => Promise<T>,
  ): Promise<T> {
    const context = await registry.getProfileContext(name);
    return context.runExclusive(() => operation(context));
  }

  return {
    /** Initializes a plaintext repository and its remote configuration. */
    async init(name: string): Promise<void> {
      await withContext(name, async (context) => {
        const { profile } = context;
        await initLocalRepository({
          fs: context.fs,
          paths: context.paths,
          url: profile.url,
          remote: profile.remote ?? "origin",
          ref: profile.ref ?? "main",
        });
      });
    },

    /** Clones and decrypts a complete remote branch into a plaintext working tree. */
    async clone(name: string, options?: CloneOptions): Promise<void> {
      if (options?.depth !== undefined) {
        throw new Error("Shallow clone is not supported by encrypted graph transformation");
      }

      await withContext(name, async (context) => {
        const ref = options?.ref ?? context.profile.ref ?? "main";
        const operationContext = withRef(context, ref);
        const local = await initLocalRepository({
          fs: context.fs,
          paths: context.paths,
          url: context.profile.url,
          remote: context.profile.remote ?? "origin",
          ref,
        });
        const rootOid = await fetchPlaintextGraph(operationContext, local);
        await writeLocalRef(context.fs, context.paths, ref, rootOid);
        await checkoutLocalRef(context.fs, context.paths, ref);
      });
    },

    /** Stages one or more validated working-tree-relative paths. */
    async add(name: string, filepath: string | string[]): Promise<void> {
      await withContext(name, async (context) => {
        const filepaths = Array.isArray(filepath) ? filepath : [filepath];
        for (const file of filepaths) {
          const validated = validateAddFilepath(file);
          await git.add({
            fs: context.fs,
            dir: context.paths.dir,
            gitdir: context.paths.gitdir,
            filepath: validated,
          });
        }
      });
    },

    /** Creates a normal plaintext commit in the primary repository. */
    async commit(
      name: string,
      message: string,
      author?: { name: string; email: string },
    ): Promise<string> {
      return withContext(name, (context) => git.commit({
        fs: context.fs,
        dir: context.paths.dir,
        gitdir: context.paths.gitdir,
        message,
        author,
      }));
    },

    /** Transforms and pushes the current plaintext branch as encrypted history. */
    async push(name: string, remote?: string): Promise<void> {
      await withContext(name, async (context) => {
        const operationContext = remote?.trim()
          ? { ...context, profile: { ...context.profile, remote: remote.trim() } }
          : context;
        const local = openLocalRepository({ fs: context.fs, paths: context.paths });
        await pushEncryptedGraph(operationContext, local);
      });
    },

    /** Fetches, decrypts, and integrates a remote branch into the local plaintext branch. */
    async pull(name: string): Promise<void> {
      await withContext(name, async (context) => {
        const ref = context.profile.ref ?? "main";
        const local = openLocalRepository({ fs: context.fs, paths: context.paths });
        const rootOid = await fetchPlaintextGraph(context, local);
        const currentOid = await resolveLocalRef(context.fs, context.paths, ref);

        if (!currentOid) {
          await writeLocalRef(context.fs, context.paths, ref, rootOid);
          await checkoutLocalRef(context.fs, context.paths, ref);
        } else if (currentOid !== rootOid) {
          await mergeLocalRef(context.fs, context.paths, ref, rootOid);
        }
      });
    },
  };
}
