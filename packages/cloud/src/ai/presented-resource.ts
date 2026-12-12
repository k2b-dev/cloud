import type { z } from "zod";
import { CloudResourceHrefSchema } from "../contracts/capability-calls";
import { CloudResourceReferenceSchema } from "../contracts/resource-reference";

/** One discovery/read budget for a presented resource, shared by server tools and browser hosts. */
export const AI_RESOURCE_PRESENTATION_TIMEOUT_MS = 15_000;

/** A provider reader's current presentation; neither this snapshot nor its routes grant access. */
export const CloudAiPresentedResourceSchema = CloudResourceReferenceSchema.extend({
  title: CloudResourceReferenceSchema.shape.title.unwrap(),
  href: CloudResourceHrefSchema,
  /** Optional provider route rendered with PanelLayout, never a full application shell. */
  frameHref: CloudResourceHrefSchema.optional(),
}).strict();
export type CloudAiPresentedResource = z.infer<typeof CloudAiPresentedResourceSchema>;
