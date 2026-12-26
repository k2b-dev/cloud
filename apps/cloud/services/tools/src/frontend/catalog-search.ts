import { fuzzySearch } from "@k2b/stdlib";
import type { LocalizedRegistry, LocalizedTool } from "./tools/registry";

/** The tools a catalog search finds, those with the words in their name first. The tools website uses the same rule. */
export const findTools = (search: string, registry: LocalizedRegistry): LocalizedTool[] =>
  fuzzySearch(search, registry.tools, { name: (tool) => tool.name, text: registry.searchText });
