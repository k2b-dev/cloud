import type { z } from "zod";
import { CAPABILITY_DISCOVERY_TIMEOUT_MS } from "../_internal/capability-timeout";
import type { CloudResourceReferenceSchema } from "../contracts/capabilities";
import type { RequestAuthority } from "../server";
import { type CloudAiPresentedResource, CloudAiPresentedResourceSchema } from "./presented-resource";
import {
  AI_RESOURCE_NAME_LIMIT,
  AI_RESOURCE_READER_CONCURRENCY,
  type AiResourceReaderDependencies,
  aiResourceKey,
  readAiResource,
  readableApps,
} from "./resource-readers";

export { type CloudAiPresentedResource, CloudAiPresentedResourceSchema } from "./presented-resource";
/** Shared with the reader-name budget of one view. */
export const AI_RESOURCE_PRESENTATION_LIMIT = AI_RESOURCE_NAME_LIMIT;
export const AI_RESOURCE_PRESENTATION_TIMEOUT_MS = CAPABILITY_DISCOVERY_TIMEOUT_MS;

/** The same bounded reader batch as resource names in a view. Unreadable, missing and stale references are omitted. */
export const readAiResourcePresentations = async (input: {
  refs: readonly z.infer<typeof CloudResourceReferenceSchema>[];
  authority: RequestAuthority;
  locale: string;
  signal: AbortSignal;
  dependencies?: AiResourceReaderDependencies;
}): Promise<Map<string, CloudAiPresentedResource>> => {
  const signal = AbortSignal.any([input.signal, AbortSignal.timeout(AI_RESOURCE_PRESENTATION_TIMEOUT_MS)]);
  const refs = new Map(input.refs.slice(0, AI_RESOURCE_NAME_LIMIT).map((ref) => [aiResourceKey(ref), ref]));
  const results = new Map<string, CloudAiPresentedResource>();
  if (!refs.size) return results;
  const apps = await readableApps({ ...input, signal });
  const entries = [...refs];
  for (let offset = 0; offset < entries.length; offset += AI_RESOURCE_READER_CONCURRENCY) {
    await Promise.all(
      entries.slice(offset, offset + AI_RESOURCE_READER_CONCURRENCY).map(async ([key, ref]) => {
        const reading = await readAiResource({ ...input, ref, apps, signal, path: "/api/ai/resources/present" });
        if (!reading?.openHref || (ref.revision !== undefined && ref.revision !== reading.ref.revision)) return;
        const resource = CloudAiPresentedResourceSchema.safeParse({ ...reading.ref, href: reading.openHref, frameHref: reading.frameHref });
        if (resource.success) results.set(key, resource.data);
      }),
    );
  }
  return results;
};
