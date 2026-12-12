import { z } from "zod";
import { CloudResourceRefSchema } from "./capabilities";
import { CODE_LIST_MAX_ITEMS } from "./code-owner-pages";

/** One application's bounded live management projection. Missing and refused owners are omitted alike. */
export const codeOwnerRead = {
  input: z
    .object({
      owners: z.array(CloudResourceRefSchema).min(1).max(CODE_LIST_MAX_ITEMS).describe("Exact candidate owners in this application."),
    })
    .strict(),
  data: z
    .object({
      items: z.array(z.object({ ref: CloudResourceRefSchema, title: z.string().min(1).max(500) }).strict()).max(CODE_LIST_MAX_ITEMS),
    })
    .strict(),
} as const;
