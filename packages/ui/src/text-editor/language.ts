/**
 * Markdown language without `@codemirror/lang-markdown`: that package pulls in
 * `@codemirror/lang-html` (and with it CSS and JavaScript) for HTML blocks.
 * The shared editor needs only the GFM tree, so it wraps `@lezer/markdown`.
 */
import { defineLanguageFacet, Language, LanguageSupport } from "@codemirror/language";
import { parser } from "@lezer/markdown";
import { gfm } from "./gfm";

const facet = defineLanguageFacet({ commentTokens: { block: { open: "<!--", close: "-->" } } });
const gfmParser = parser.configure(gfm);

export const markdownLanguage = new Language(facet, gfmParser, [], "markdown");
export const markdown = () => new LanguageSupport(markdownLanguage);
