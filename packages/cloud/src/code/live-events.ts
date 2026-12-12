import { z } from "zod";

/**
 * Payload-free hints on Core's `code` live channel, keyed by Code ID. Besides its state a run names its automation
 * (`entrypoint`, as readers see it in the automation list) and when it was created, so an open page can place a run it
 * did not load. Both are optional while events written before they existed are still delivered.
 */
export const CodeRunEventSchema = z
  .object({
    type: z.literal("code.run"),
    runId: z.uuid(),
    state: z.enum(["queued", "running", "succeeded", "failed", "cancelled", "skipped"]),
    at: z.string().datetime(),
    entrypoint: z.string().min(1).max(512).optional(),
    createdAt: z.string().datetime().optional(),
  })
  .strict();

export type CodeRunEvent = z.infer<typeof CodeRunEventSchema>;

/** Editor-only observations. Never publish these under the reader-visible Code ID. */
export const CodeCallEventSchema = z
  .object({
    type: z.literal("code.call"),
    runId: z.uuid(),
    ordinal: z.number().int().positive(),
    operation: z.string().min(1).max(256),
    state: z.enum(["running", "succeeded", "failed", "uncertain"]),
  })
  .strict();
export type CodeCallEvent = z.infer<typeof CodeCallEventSchema>;
export const codeDetailsKey = (codeId: string) => `code.details:${codeId}`;
