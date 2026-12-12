import { z } from "zod";
import { codeOwnerRead } from "./code-owner-read";

/** Exact human reference to a managed owner. Incomplete answers never establish uniqueness. */
export const codeOwnerLookup = {
  input: z.object({ reference: z.string().trim().min(1).max(500).describe("Exact public ID, name or application-owned slug.") }).strict(),
  data: codeOwnerRead.data.extend({ hasMore: z.boolean() }).strict(),
} as const;
