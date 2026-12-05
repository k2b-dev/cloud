import { z } from "zod";
import { CloudResourceRefSchema } from "./capabilities";
import { CODE_LIST_MAX_ITEMS } from "./code-owner-pages";
import { CodePageLinksSchema } from "./code-routes";

const codeId = z.string().regex(/^c_[a-z0-9]{4,16}$/);
export const CodeOverviewIdsSchema = z.array(codeId).max(CODE_LIST_MAX_ITEMS);
export const CodeOverviewDaySchema = z
  .object({
    day: z.iso.date(),
    succeeded: z.number().int().nonnegative(),
    failed: z.number().int().nonnegative(),
  })
  .strict();
/** Top-level reads go only to Core; Core keeps unfiltered candidates private. */
export const codeOverviewContracts = {
  managed: {
    input: z.object({ cursor: z.string().min(1).max(2048).optional() }).strict(),
    data: z
      .object({
        items: z
          .array(
            z
              .object({
                codeId,
                owner: CloudResourceRefSchema,
                title: z.string(),
                ownerTitle: z.string(),
                state: z.enum(["draft", "active", "paused"]),
                pauseReason: z.string().nullable(),
                activeVersionId: z.uuid().nullable(),
                /** Newest undecided, unexpired approval newer than the active version. */
                waitingVersion: z.number().int().positive().nullable(),
                /** Active, non-revoked private pages, selected like owner navigation. Links grant no admission. */
                pages: z.array(CodePageLinksSchema.shape.pages.element.pick({ title: true, href: true })).max(CODE_LIST_MAX_ITEMS),
                lastRunAt: z.iso.datetime().nullable(),
              })
              .strict(),
          )
          .max(CODE_LIST_MAX_ITEMS),
        nextCursor: z.string().nullable(),
        /** The host shows a partial-group notice and retry; never a count of hidden owners. */
        partial: z.boolean(),
      })
      .strict(),
  },
  days: {
    input: z.object({ codeIds: CodeOverviewIdsSchema, timeZone: z.string().min(1).max(64) }).strict(),
    data: z
      .object({
        items: z.array(z.object({ codeId, days: z.array(CodeOverviewDaySchema).length(30) }).strict()).max(CODE_LIST_MAX_ITEMS),
      })
      .strict(),
  },
  failures: {
    input: z.object({ codeIds: CodeOverviewIdsSchema }).strict(),
    data: z
      .object({
        items: z
          .array(
            z
              .object({
                codeId,
                failed: z.number().int().nonnegative(),
                latestFailure: z
                  .object({ runId: z.uuid(), at: z.iso.datetime(), outcome: z.string().nullable(), reason: z.string().nullable() })
                  .strict()
                  .nullable(),
              })
              .strict(),
          )
          .max(CODE_LIST_MAX_ITEMS),
      })
      .strict(),
  },
} as const;
