import { z } from "zod";
import { SHORT_ID_REGEX } from "./lib/short-id";

const id = z.string().regex(SHORT_ID_REGEX);
export const DirectoryOptions = z.object({
  book: id.optional(),
  tag: id.optional(),
  favorites: z.literal("true").optional(),
  companies: z.literal("true").optional(),
  sort: z.enum(["name", "company", "updated", "created"]).optional(),
  email: z.enum(["yes", "no", "all"]).optional(),
  phone: z.enum(["yes", "no", "all"]).optional(),
  search: z.string().max(500).optional(),
  page: z
    .string()
    .regex(/^[1-9]\d{0,8}$/)
    .optional(),
  after: id.optional(),
});
export type DirectoryOptions = z.infer<typeof DirectoryOptions>;
export const DirectoryPage = z.object({
  items: z.array(
    z.object({
      id,
      bookId: id,
      firstName: z.string().nullable(),
      lastName: z.string().nullable(),
      companyName: z.string().nullable(),
      jobTitle: z.string().nullable(),
      label: z.string().nullable(),
      email: z.string().nullable(),
      phone: z.string().nullable(),
      hasPhoto: z.boolean(),
      favorite: z.boolean(),
      letter: z.string(),
      version: z.string(),
    }),
  ),
  next: id.nullable(),
});
export type DirectoryPage = z.infer<typeof DirectoryPage>;
export type DirectoryItem = DirectoryPage["items"][number];
export const DirectoryCounts = z.object({
  total: z.number(),
  companies: z.number(),
  favorites: z.number(),
  books: z.record(z.string(), z.number()),
  tags: z.record(z.string(), z.number()),
});
export type DirectoryCounts = z.infer<typeof DirectoryCounts>;
