/**
 * Server-side Markdown renderer using marked.js
 *
 * This module provides markdown rendering that produces HTML matching
 * the visual appearance of the CodeMirror editor extensions.
 */

import { markdownInfoBlocks } from "@k2b/ui";
import { Marked, type MarkedExtension } from "marked";
import sanitizeHtml from "sanitize-html";
import { markdownCalloutSanitizeOptions } from "./callout-sanitizer";
import { markdownClient } from "./client";
import { codeExtension, plainCodeExtension } from "./extensions/code";
import { imagesExtension } from "./extensions/images";
import { katexExtension } from "./extensions/katex";
import { linksExtension } from "./extensions/links";
import { markExtension } from "./extensions/mark";
import { subSupExtension } from "./extensions/sub-sup";
import { tablesExtension } from "./extensions/tables";
import { taskListExtension } from "./extensions/task-list";
import { escapeHtml } from "./shared";

// Create a configured marked instance
type LinkStyle = "widget" | "plain";
type MarkdownOutput = "cloud" | "email";

const createMarked = (links: LinkStyle, infoBlocks: MarkedExtension, locale?: string, output: MarkdownOutput = "cloud") => {
  const marked = new Marked();

  marked.use({
    breaks: true,
    gfm: true,
  });

  // Apply extensions in order
  // Note: katexExtension must come before codeExtension to handle ```math blocks
  marked.use(infoBlocks);
  marked.use(taskListExtension());
  marked.use(tablesExtension(output === "email", (html) => sanitizeRenderedHtml(html, output)));
  // Plain output keeps marked's own link renderer and renders code blocks as a bare `pre`.
  // Cloud links are calm reference pills and quiet web links from `@k2b/ui`.
  if (links === "widget") marked.use(linksExtension({ internalTarget: "_blank", locale }));
  marked.use(imagesExtension());
  marked.use(katexExtension(output === "email"));
  marked.use(links === "widget" ? codeExtension() : plainCodeExtension());
  // Inline-style decorators come last so they run after structural tokenizers.
  marked.use(markExtension());
  marked.use(subSupExtension());

  return marked;
};

// One instance per UI message catalog, not per requested locale: request
// headers choose the locale, and `markdownInfoBlocks()` returns one extension
// for every locale that shares a catalog, so the cache stays bounded.
const instances = new Map<MarkedExtension, Map<string, Marked>>();
const markedFor = (links: LinkStyle = "widget", locale?: string, output: MarkdownOutput = "cloud"): Marked => {
  const infoBlocks = markdownInfoBlocks({ locale });
  const byStyle = instances.get(infoBlocks) ?? new Map<string, Marked>();
  instances.set(infoBlocks, byStyle);
  const key = `${links}:${output}`;
  const instance = byStyle.get(key) ?? createMarked(links, infoBlocks, locale, output);
  byStyle.set(key, instance);
  return instance;
};

const marked = markedFor();

export type MarkdownRenderOptions = {
  /** `"email"` keeps strikethrough and structural table alignment, and renders table formulas and math as literal source. Defaults to Cloud's styled output with formula evaluation. */
  output?: MarkdownOutput;
  /** `"plain"` renders each link as an ordinary anchor around its text, for HTML read outside Cloud such as email. It also renders a code block, fenced or indented and including a Mermaid fence, as its source in a `pre` without the language label. The default renders references to Cloud content as calm pills and web links as quiet text links. */
  links?: LinkStyle;
  /** Request locale for the screen-reader names of untitled info blocks. Defaults to English on the server and the page language in the browser. */
  locale?: string;
};

const sanitizeRenderedHtml = (html: string, output: MarkdownOutput = "cloud"): string => {
  const callouts = markdownCalloutSanitizeOptions();
  return sanitizeHtml(html, {
    ...callouts,
    allowedTags: [
      ...sanitizeHtml.defaults.allowedTags,
      ...(output === "email" ? ["del"] : []),
      "annotation",
      "aside",
      "br",
      "div",
      "figcaption",
      "figure",
      "i",
      "img",
      "input",
      "mark",
      "math",
      "mfrac",
      "mi",
      "mn",
      "mo",
      "mover",
      "mrow",
      "msqrt",
      "msub",
      "msubsup",
      "msup",
      "mtext",
      "semantics",
      "span",
      ...callouts.allowedTags,
      "sub",
      "sup",
      "table",
      "tbody",
      "td",
      "th",
      "thead",
      "tr",
    ],
    allowedAttributes: {
      "*": ["aria-hidden", "aria-label", "class", "data-tone", "id", "title"],
      a: [
        "href",
        "name",
        "rel",
        "target",
        "title",
        { name: "data-link", multiple: false, values: ["web", "mail"] },
        { name: "data-reference", multiple: false, values: ["pdf", "image", "design", "file", "note", "heading", "task", "page"] },
      ],
      annotation: ["encoding"],
      aside: [{ name: "role", multiple: false, values: ["note"] }],
      code: ["class"],
      div: ["class", "data-block-name", "style"],
      img: ["alt", "class", "height", "loading", "src", "title", "width", "style"],
      input: ["checked", "class", "disabled", "type"],
      math: ["xmlns"],
      pre: ["class"],
      ...(output === "email" ? { th: ["align"], td: ["align"] } : {}),
      ...callouts.allowedAttributes,
      span: ["aria-hidden", "class", "style", "title"],
    },
    allowedSchemes: ["http", "https", "mailto", "tel", "note", "attach"],
    allowedSchemesByTag: {
      img: ["http", "https", "attach"],
    },
    allowedStyles: {
      div: {
        height: [/^\d+(?:\.\d+)?px$/],
      },
      img: {
        "max-height": [/^none$/, /^\d+(?:\.\d+)?px$/],
        "max-width": [/^\d+(?:\.\d+)?px$/],
      },
      span: {
        "margin-right": [/^-?\d+(?:\.\d+)?em$/],
        top: [/^-?\d+(?:\.\d+)?em$/],
        width: [/^\d+(?:\.\d+)?%$/],
      },
    },
  });
};

/** Internal to the package: `renderMarkdown` for HTML that is sent. A text that cannot be read as Markdown throws. */
export const renderReadableMarkdown = (content: string, options: MarkdownRenderOptions = {}): string => {
  if (!content || typeof content !== "string") return "";

  const html = markedFor(options.links, options.locale, options.output).parse(content);
  if (typeof html !== "string") return "";

  return sanitizeRenderedHtml(html, options.output);
};

/**
 * Render markdown to HTML for server-side display.
 * The output matches the visual styling of the CodeMirror editor.
 *
 * Supported features:
 * - GFM (GitHub Flavored Markdown)
 * - Info blocks (`> [!recipe] Title` with any word, and the older :::note, :::info,
 *   :::success, :::warning, :::danger), shared with `MarkdownView` from `@k2b/ui`
 * - Task lists with checkboxes
 * - Tables with cell formatting
 * - Styled links and images
 * - Code blocks with language badges
 * - Mermaid diagram containers (requires client-side init)
 *
 * A text that cannot be read as Markdown shows as it was written, with its lines and all of it escaped. With
 * `output: "email"` it throws instead.
 *
 * @example
 * ```tsx
 * // In page.tsx (server-side):
 * import { renderMarkdown } from "@/shared/markdown";
 * const html = renderMarkdown(markdownContent);
 *
 * // Pass to MarkdownView component:
 * import { MarkdownView } from "@k2b/ui";
 * <MarkdownView trustedHtml={html} />
 * ```
 *
 * @see MarkdownView component for displaying the rendered HTML
 * @see initMarkdownEnhancements for client-side Mermaid support
 */
export function renderMarkdown(content: string, options: MarkdownRenderOptions = {}): string {
  try {
    return renderReadableMarkdown(content, options);
  } catch (error) {
    if (options.output === "email") throw error;
    return `<p>${escapeHtml(content).replace(/\r\n?|\n/g, "<br />")}</p>\n`;
  }
}

/**
 * Render markdown to HTML synchronously.
 */
export function renderMarkdownSync(content: string, options: MarkdownRenderOptions = {}): string {
  return renderMarkdown(content, options);
}

export { marked };

export const markdown = {
  render: renderMarkdown,
  renderSync: renderMarkdownSync,
  marked,
  client: markdownClient,
} as const;
