import { z } from "zod";
import { CloudResourceRefSchema } from "./capabilities";
import { CAPABILITY_MAX_RESULT_BYTES } from "./capability-limits";
import { CODE_LIST_MAX_ITEMS } from "./code-owner-pages";
import { CodePageLinksSchema } from "./code-routes";
import { CodeAutomationTitleSchema } from "./code-version";

/** Five 200-character UTF-8 titles and 224-byte links per row leave room for metadata; byte-heavy rows use the cursor. */
export const CODE_OVERVIEW_MAX_PAGES = 5;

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
                title: z.string().max(200),
                ownerTitle: z.string().max(500),
                state: z.enum(["draft", "active", "paused"]),
                pauseReason: z.string().nullable(),
                activeVersionId: z.uuid().nullable(),
                /** Newest undecided, unexpired approval newer than the active version. */
                waitingVersion: z.number().int().positive().nullable(),
                /** Active, non-revoked private pages, selected like owner navigation. Links grant no admission. */
                pages: z
                  .array(
                    CodePageLinksSchema.shape.pages.element.pick({ title: true, href: true }).extend({
                      title: CodeAutomationTitleSchema.nullable(),
                      // /code/ + the longest Code ID + the checked route's 200 characters.
                      href: z.string().max(224),
                    }),
                  )
                  .max(CODE_OVERVIEW_MAX_PAGES),
                pageCount: z.number().int().nonnegative(),
                lastRunAt: z.iso.datetime().nullable(),
              })
              .strict(),
          )
          .max(CODE_LIST_MAX_ITEMS),
        nextCursor: z.string().max(2048).nullable(),
        /** The host shows a partial-group notice and retry; never a count of hidden owners. */
        partial: z.boolean(),
      })
      .strict()
      .refine((value) => new TextEncoder().encode(JSON.stringify(value)).byteLength <= CAPABILITY_MAX_RESULT_BYTES, {
        message: "Managed Code overview exceeds its response byte budget",
      }),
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
