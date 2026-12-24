import { z } from "zod";

/** The engine's bounded filters, shared by record pages and capability callers. */
const field = z
  .string()
  .regex(/^[a-z][a-z0-9_]{0,62}$/)
  .describe("Field name in the table.");
export const RecordFilterSchema = z.union([
  z
    .object({
      field,
      in: z
        .array(z.union([z.string().max(10_000), z.number(), z.boolean(), z.null()]))
        .min(1)
        .max(200)
        .describe("Match one of these values; null matches an empty field."),
    })
    .strict(),
  z.object({ field, contains: z.string().min(1).max(200).describe("Text to find, ignoring case.") }).strict(),
  z
    .object({
      field,
      min: z
        .union([z.number(), z.string().max(40)])
        .optional()
        .describe("Inclusive lower bound."),
      max: z
        .union([z.number(), z.string().max(40)])
        .optional()
        .describe("Inclusive upper bound."),
    })
    .strict(),
]);
