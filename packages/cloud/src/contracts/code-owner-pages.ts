import { z } from "zod";
import { CloudResourceRefSchema } from "./capabilities";
import { CodePageLinksSchema } from "./code-routes";

/** Existing Code list-page budget, shared by run lists and owner navigation. */
export const CODE_LIST_MAX_ITEMS = 50;

/** One bounded navigation snapshot, not a version or source read. */
export const codeOwnerPages = {
  input: z.object({ owner: CloudResourceRefSchema.describe("Exact resource that owns the Code.") }).strict(),
  data: z
    .object({
      pages: CodePageLinksSchema.shape.pages.max(CODE_LIST_MAX_ITEMS),
      hasMore: z.boolean().describe("More pages are available on the owner's Code page."),
    })
    .strict(),
} as const;

export type CodeOwnerPages = z.infer<typeof codeOwnerPages.data>;
