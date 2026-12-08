import { z } from "zod";
import { CloudResourceRefSchema } from "../../contracts/resource-reference";
import { SearchItemSchema } from "./schemas";

/** Entries the empty search lists; each app among them answers with one lookup when the search opens. */
export const SEARCH_RECENT_SHOWN = 8;

/** A recently opened resource as the search shows it now, and when the person opened it. */
export const SearchRecentItemSchema = SearchItemSchema.extend({ openedAt: z.iso.datetime({ offset: true }) });
export const SearchRecentResponseSchema = z.object({ items: z.array(SearchRecentItemSchema).max(SEARCH_RECENT_SHOWN) });
export const SearchRecentOpenSchema = z.object({ ref: CloudResourceRefSchema }).strict();
export type SearchRecentItem = z.infer<typeof SearchRecentItemSchema>;
