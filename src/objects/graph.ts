import { computeGitOid, oidToBytes } from "./oid.js";
import {
  decryptGitObject,
  encryptGitObject,
  type ObjectTransformMode,
} from "./transform.js";
import type { ObjectStore } from "../repository/objectStore.js";

/** Inputs required to transform one reachable object graph between two stores. */
export interface GraphTransformOptions {
  /** Object store containing the source graph. */
  source: ObjectStore;
  /** Object store receiving transformed objects. */
  destination: ObjectStore;
  /** Master key shared by plaintext and encrypted graphs. */
  masterKey: CryptoKey;
  /** Encryption or decryption direction. */
  mode: ObjectTransformMode;
}

/** Summary of one deterministic graph conversion. */
export interface GraphTransformResult {
  /** Root commit OID in the destination graph. */
  rootOid: string;
  /** Number of source-to-destination OID mappings cached during the operation. */
  mappedOids: number;
  /** Number of objects actually written; existing destination objects are excluded. */
  writtenOids: number;
}

/**
 * Transforms a complete object graph lazily while caching every computed OID mapping.
 *
 * @param rootOid - Root commit OID in the source graph.
 * @param options - Source/destination stores, master key, and direction.
 * @returns The transformed root OID and graph conversion statistics.
 * @throws {Error} For cycles, malformed history, missing objects, or crypto/store failures.
 */
export async function transformObjectGraph(
  rootOid: string,
  options: GraphTransformOptions,
): Promise<GraphTransformResult> {
  oidToBytes(rootOid);
  const { source, destination, masterKey, mode } = options;
  const oidMap = new Map<string, string>();
  const visiting = new Set<string>();
  let writtenOids = 0;

  async function transform(oid: string): Promise<string> {
    const cached = oidMap.get(oid);
    if (cached) return cached;
    if (visiting.has(oid)) {
      throw new Error(`Cycle detected in Git object graph at ${oid}`);
    }

    visiting.add(oid);
    try {
      const sourceObject = await source.read(oid);
      if (mode === "encrypt" && source !== destination && await destination.has(oid)) {
        oidMap.set(oid, oid);
        return oid;
      }

      const transformed = mode === "encrypt"
        ? await encryptGitObject(sourceObject, { masterKey, mapOid: transform })
        : await decryptGitObject(sourceObject, { masterKey, mapOid: transform });
      const transformedOid = transformed.oid ?? await computeGitOid(transformed.type, transformed.object);

      if (!(await destination.has(transformedOid))) {
        await destination.write({ ...transformed, oid: transformedOid });
        writtenOids++;
      }

      oidMap.set(oid, transformedOid);
      return transformedOid;
    } finally {
      visiting.delete(oid);
    }
  }

  const transformedRoot = await transform(rootOid);
  return {
    rootOid: transformedRoot,
    mappedOids: oidMap.size,
    writtenOids,
  };
}

/** Inputs for publishing a fully transformed graph through a shadow ref. */
export interface PublishGraphOptions extends GraphTransformOptions {
  /** Shadow ref updated only after the graph conversion succeeds. */
  ref: string;
  /** Shadow repository with ref operations; its store must be the destination. */
  shadow: {
    store: ObjectStore;
    writeRef(ref: string, oid: string): Promise<void>;
  };
}

/**
 * Builds an entire graph and updates its shadow ref only after successful completion.
 *
 * @param rootOid - Root commit OID in the source graph.
 * @param options - Graph conversion inputs, shadow repository, and target ref.
 * @returns The completed graph conversion summary.
 */
export async function publishObjectGraph(
  rootOid: string,
  options: PublishGraphOptions,
): Promise<GraphTransformResult> {
  if (options.destination !== options.shadow.store) {
    throw new Error("Shadow ref publication requires the shadow store as destination");
  }

  const result = await transformObjectGraph(rootOid, options);
  await options.shadow.writeRef(options.ref, result.rootOid);
  return result;
}

