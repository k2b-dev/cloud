import type { Tool, ToolCategory } from "./tools/tool";

export const locales = ["de", "en"] as const;
export type Locale = (typeof locales)[number];

/** One tool as every page knows it: its entry in the navigation, the overview and the search, never its code. */
export type SiteTool = {
  id: string;
  icon: string;
  category: ToolCategory;
  name: string;
  description: string;
  featured: boolean;
  /** What the search reads: the names, descriptions and keywords in both languages, in lower case. */
  words: string;
};

/** What a page knows about the site. The build puts it into the page, so it holds only plain data. */
export type Site = {
  locale: Locale;
  /** The tool this page shows; none on the overview. */
  open?: string;
  tools: SiteTool[];
};

/** The address of a tool, or of the overview. It ends with a slash, so a static server answers without a redirect. */
export const pageHref = (locale: Locale, tool?: string) => (tool ? `/${locale}/${tool}/` : `/${locale}/`);

export const siteFor = (tools: readonly Tool[], locale: Locale, open?: string): Site => ({
  locale,
  open,
  tools: tools.map(({ id, icon, category, text, keywords, featured = false }) => ({
    id,
    icon,
    category,
    featured,
    ...text[locale],
    words: [id, ...locales.flatMap((each) => [text[each].name, text[each].description]), ...keywords].join(" ").toLowerCase(),
  })),
});
