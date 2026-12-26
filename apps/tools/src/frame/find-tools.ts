import { fuzzySearch } from "@k2b/stdlib";
import type { SiteTool } from "../site";

/** The tools a search finds, those with the words in their name first; the overview and the search window share it. */
export const findTools = (search: string, tools: readonly SiteTool[]): SiteTool[] =>
  fuzzySearch(search, tools, { name: (tool) => tool.name, text: (tool) => tool.words });
