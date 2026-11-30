import { z } from "zod";
import { CloudResourceHrefSchema } from "../../contracts/capabilities";
import { CloudResourceRefSchema } from "../../contracts/resource-reference";

/** Entries the empty search lists; each one costs one reader call when the search opens. */
export const SEARCH_RECENT_SHOWN = 8;

export const SearchRecentItemSchema = z.object({
  ref: CloudResourceRefSchema,
  title: z.string().min(1).max(500),
  icon: z.string().min(1).max(120).optional(),
  context: z.string().min(1).max(200).optional(),
  href: CloudResourceHrefSchema,
  openedAt: z.iso.datetime({ offset: true }),
});
export const SearchRecentResponseSchema = z.object({ items: z.array(SearchRecentItemSchema).max(SEARCH_RECENT_SHOWN) });
export const SearchRecentOpenSchema = z.object({ ref: CloudResourceRefSchema }).strict();
export type SearchRecentItem = z.infer<typeof SearchRecentItemSchema>;
