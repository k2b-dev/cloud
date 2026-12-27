import type { JSX } from "solid-js";
import type { Locale, Site } from "../site";

export type ToolCategory = "images" | "documents" | "text" | "security" | "network";

/** One tool of the site. Its folder holds this definition, its page, its texts and its tests. */
export type Tool = {
  /** The end of its address: `/de/<id>` and `/en/<id>`. */
  id: string;
  /** The name of a Tabler icon without `ti-`. */
  icon: string;
  category: ToolCategory;
  /** The name is also the title of the page, and the description is what a search engine shows. */
  text: Record<Locale, { name: string; description: string }>;
  /** More words the search finds it by, German and English in one list. */
  keywords: readonly string[];
  /** Stands under "Used often" on the overview. */
  featured?: boolean;
  /** The one other origin its page may contact, as the content security policy of that page names it. */
  connect?: string;
  /**
   * Its page may compile WebAssembly and start a worker from a `blob:` address, which no other page may. For a decoder
   * or a library that the site delivers as text and runs in such a worker; see `config.ts`.
   */
  wasmWorker?: boolean;
  /** Its page, an island. Only the page of this tool loads the code. */
  page: (site: Site) => JSX.Element;
};
