import git from "isomorphic-git";
import type { ProfileContext } from "../manager/context.js";
import type { LocalRepository } from "./local.js";
import { resolveLocalRef } from "./local.js";
import { createShadowRepository } from "./shadow.js";
import { publishObjectGraph, transformObjectGraph, type GraphTransformResult } from "../objects/graph.js";

/** Returns HTTPS authentication options without persisting credentials in Git configuration. */
function getNetworkOptions(profile: ProfileContext["profile"]) {
  if (profile.transport.type !== "https") {
    throw new Error("Only HTTPS synchronization is currently supported");
  }

  const { username, token, corsProxy } = profile.transport;
  const hasCredentials = Boolean(username?.trim() && token?.trim());
  return {
    onAuth: hasCredentials
      ? () => ({ username: username!.trim(), password: token!.trim() })
      : undefined,
    corsProxy,
  };
}

/**
 * Validates that a profile belongs to the currently implemented Node HTTPS slice.
 *
 * @param context - Profile context to validate.
 */
function assertNodeHttps(context: ProfileContext): void {
  if (context.profile.runtime !== "node") {
    throw new Error("This synchronization slice currently supports only Node.js and Electron");
  }
  getNetworkOptions(context.profile);
}

/**
 * Transforms and pushes the current plaintext branch as an encrypted shadow graph.
 *
 * @param context - Validated Node HTTPS profile context.
 * @param local - Primary plaintext repository.
 * @returns The graph conversion summary after the remote push succeeds.
 */
export async function pushEncryptedGraph(
  context: ProfileContext,
  local: LocalRepository,
): Promise<GraphTransformResult> {
  assertNodeHttps(context);
  const { profile, fs, paths, transport } = context;
  const ref = profile.ref ?? "main";
  const rootOid = await resolveLocalRef(fs, paths, ref);
  if (!rootOid) {
    throw new Error(`Cannot push profile "${profile.name}" before its first commit`);
  }

  const shadow = await createShadowRepository({
    fs,
    paths,
    remote: profile.remote ?? "origin",
    url: profile.url,
  });
  const result = await publishObjectGraph(rootOid, {
    source: local.store,
    destination: shadow.store,
    shadow,
    masterKey: profile.masterKey,
    mode: "encrypt",
    ref: `refs/heads/${ref}`,
  });

  await git.push({
    fs,
    dir: paths.dir,
    gitdir: shadow.gitdir,
    http: transport.client,
    url: profile.url,
    ref,
    remoteRef: ref,
    remote: profile.remote ?? "origin",
    ...getNetworkOptions(profile),
  });
  return result;
}

/**
 * Fetches an encrypted branch into shadow and restores its plaintext graph locally.
 *
 * @param context - Validated Node HTTPS profile context.
 * @param local - Primary plaintext repository.
 * @returns The restored plaintext root commit OID.
 */
export async function fetchPlaintextGraph(
  context: ProfileContext,
  local: LocalRepository,
): Promise<string> {
  assertNodeHttps(context);
  const { profile, fs, paths, transport } = context;
  const ref = profile.ref ?? "main";
  const shadow = await createShadowRepository({
    fs,
    paths,
    remote: profile.remote ?? "origin",
    url: profile.url,
  });

  const result = await git.fetch({
    fs,
    dir: paths.dir,
    gitdir: shadow.gitdir,
    http: transport.client,
    url: profile.url,
    ref,
    remoteRef: ref,
    remote: profile.remote ?? "origin",
    singleBranch: true,
    ...getNetworkOptions(profile),
  });
  const encryptedRoot = result.fetchHead ?? await git.resolveRef({
    fs,
    dir: paths.dir,
    gitdir: shadow.gitdir,
    ref: "FETCH_HEAD",
  });
  if (!encryptedRoot) {
    throw new Error(`Remote branch "${ref}" was not found for profile "${profile.name}"`);
  }

  const restored = await transformObjectGraph(encryptedRoot, {
    source: shadow.store,
    destination: local.store,
    masterKey: profile.masterKey,
    mode: "decrypt",
  });
  return restored.rootOid;
}
