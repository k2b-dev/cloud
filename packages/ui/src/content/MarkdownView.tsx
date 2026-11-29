import { Marked, Renderer, type Tokens } from "marked";
import { useLocale } from "../intl/locale";
import { markdownInfoBlocks } from "./markdown-info-blocks";
import { markdownLinkReference, renderMarkdownLink } from "./markdown-links";

type CommonProps = MarkdownRenderOptions & {
  /** Optional additional CSS classes */
  class?: string;
  /**
   * Visual heading scale. Markdown heading levels and document structure stay
   * unchanged.
   */
  headingScale?: "compact" | "normal" | "large";
};

export type MarkdownViewProps = CommonProps &
  (
    | {
        /** Untrusted Markdown. Raw HTML and unsafe link protocols are escaped. */
        markdown: string;
        /** Exact standalone text tokens to emphasize without changing Markdown parsing or trusted-HTML boundaries. */
        inlineTokens?: readonly string[];
        trustedHtml?: never;
      }
    | {
        /** Explicitly trusted, already-rendered HTML. The caller owns sanitization. */
        trustedHtml: string;
        markdown?: never;
        inlineTokens?: never;
      }
  );

/** An image's size in pixels, as its file has it. */
export type ImageSize = { width: number; height: number };

const isPixelSize = (value: number) => Number.isFinite(value) && value >= 1 && value <= 100_000;

export type MarkdownRenderOptions = {
  inlineTokens?: readonly string[];
  /** Whether to render images. False renders alt text without resource requests. Defaults to true. */
  allowImages?: boolean;
  /**
   * Which rendered images load. `"same-origin"` loads only a path on this site (`/api/…`); any other source, such as
   * another site or a protocol-relative URL, renders its alt text, so no other server learns who read the text.
   * Defaults to every safe source.
   */
  imageSources?: "same-origin";
  /**
   * Reserves each rendered image's box before it loads, so nothing below it moves. The size it returns for a source
   * becomes the image's `width` and `height` (the browser keeps their ratio); a source without a known size is marked
   * `data-unsized` for a box of the caller's stylesheet. Without the option images keep no box.
   */
  imageSize?: (src: string) => ImageSize | undefined;
  /** Whether to render tables. False renders each row as a line of text, its cells joined by " · ". Defaults to true. */
  allowTables?: boolean;
  /** Optional protocol allowlist, including trailing colons. Relative URLs resolve as HTTPS. */
  linkProtocols?: readonly string[];
  linkTarget?: "_blank";
  /** Locale for the screen-reader names of untitled info blocks. `MarkdownView` passes the inherited render locale. */
  locale?: string;
};

export const escapeHtml = (value: string): string =>
  value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");

/** The URL as a browser reads it: it drops control characters and white space inside a URL. */
const urlAsRead = (value: string): string => value.trim().replace(/[\u0000-\u001f\u007f-\u009f\s]+/g, "");

const safeUrl = (value: string): string | null => {
  if (/^(?:javascript|vbscript|data):/i.test(urlAsRead(value))) return null;
  return value;
};

/** A path on this site: one leading "/", never "//" or "/\" (which a browser reads as another host). */
const sameOriginPath = (value: string): boolean => /^\/(?![/\\])/.test(urlAsRead(value));

const normalizeInlineTokens = (tokens: readonly string[] | undefined): string[] =>
  [...new Set(tokens?.filter(Boolean) ?? [])].sort((left, right) => right.length - left.length);

const isStandaloneInlineToken = (text: string, start: number, value: string): boolean => {
  const before = text[start - 1];
  if (before && /[a-zA-Z0-9_.%+\-]/.test(before)) return false;
  const end = start + value.length;
  const after = text[end];
  if (after && /[a-zA-Z0-9_@]/.test(after)) return false;
  return !(after === "." && /[a-zA-Z0-9_]/.test(text[end + 1] ?? ""));
};

export const createSafeRenderer = (options: MarkdownRenderOptions = {}): Renderer => {
  const renderer = new Renderer();
  const inlineTokens = normalizeInlineTokens(options.inlineTokens);
  const baseText = renderer.text.bind(renderer);
  // marked flags text that follows an inline <pre>, <code>, <kbd> or <script>
  // tag as already escaped, because it expects that tag to reach the output as
  // HTML. The tag is escaped here, so the text after it is escaped as well.
  const renderText: Renderer["text"] = (token) => baseText(token.type === "text" && token.escaped ? { ...token, escaped: false } : token);
  const renderTable = renderer.table.bind(renderer);
  renderer.table = function (token: Tokens.Table) {
    if (options.allowTables === false)
      return [token.header, ...token.rows]
        .map((row) => row.map((cell) => this.parser.parseInline(cell.tokens)).filter((cell) => cell.trim()))
        .filter((cells) => cells.length)
        .map(
          (cells) => `<p>${cells.join(" · ")}</p>
`,
        )
        .join("");
    const table = renderTable(token);
    const content = token.header.every((cell) => !cell.text.trim()) ? table.replace(/<thead>[\s\S]*?<\/thead>\n?/, "") : table;
    return `<div class="k2b-content-markdown__table" tabindex="0">${content}</div>`;
  };
  renderer.html = ({ text }: Tokens.HTML | Tokens.Tag) => escapeHtml(text);
  renderer.link = function ({ href, title, tokens }: Tokens.Link) {
    const body = this.parser.parseInline(tokens);
    const url = safeUrl(href);
    if (!url) return body;
    if (options.linkProtocols) {
      try {
        if (!options.linkProtocols.includes(new URL(url, "https://markdown.invalid/").protocol)) return body;
      } catch {
        return body;
      }
    }
    return renderMarkdownLink({
      href: url,
      html: body,
      title: title ?? undefined,
      target: options.linkTarget,
      reference: markdownLinkReference(url),
      locale: options.locale,
    });
  };
  renderer.image = ({ href, title, text }: Tokens.Image) => {
    const url = safeUrl(href);
    if (!url || options.allowImages === false) return escapeHtml(text);
    if (options.imageSources === "same-origin" && !sameOriginPath(url)) return escapeHtml(text);
    const titleAttribute = title ? ` title="${escapeHtml(title)}"` : "";
    let box = "";
    if (options.imageSize) {
      const size = options.imageSize(url);
      box =
        size && isPixelSize(size.width) && isPixelSize(size.height)
          ? ` width="${Math.round(size.width)}" height="${Math.round(size.height)}"`
          : " data-unsized";
    }
    return `<img src="${escapeHtml(url)}" alt="${escapeHtml(text)}"${titleAttribute}${box}>`;
  };
  renderer.text = (token) => {
    if (inlineTokens.length === 0 || token.type === "escape" || ("tokens" in token && token.tokens)) return renderText(token);
    const parts: string[] = [];
    let plainStart = 0;
    let cursor = 0;
    while (cursor < token.text.length) {
      const inlineToken = inlineTokens.find(
        (candidate) => token.text.startsWith(candidate, cursor) && isStandaloneInlineToken(token.text, cursor, candidate),
      );
      if (!inlineToken) {
        cursor += 1;
        continue;
      }
      if (plainStart < cursor) {
        const text = token.text.slice(plainStart, cursor);
        parts.push(renderText({ ...token, raw: text, text }));
      }
      parts.push(
        `<span class="k2b-content-markdown__inline-token">${renderText({ ...token, raw: inlineToken, text: inlineToken })}</span>`,
      );
      cursor += inlineToken.length;
      plainStart = cursor;
    }
    if (plainStart === 0) return renderText(token);
    if (plainStart < token.text.length) {
      const text = token.text.slice(plainStart);
      parts.push(renderText({ ...token, raw: text, text }));
    }
    return parts.join("");
  };
  return renderer;
};

export const renderSafeMarkdown = (markdown: string, options: MarkdownRenderOptions = {}): string =>
  createSafeMarked(options.locale).parse(markdown, { async: false, renderer: createSafeRenderer(options) }) as string;

/**
 * Internal to the package: the Markdown grammar of `renderSafeMarkdown`, for a component that renders with an adjusted
 * safe renderer or reads the tokens, as `MessageRow` does.
 */
export const createSafeMarked = (locale?: string): Marked => new Marked(markdownInfoBlocks({ locale }));

/**
 * Markdown View Component (SSR)
 *
 * Renders untrusted Markdown safely by default. Raw HTML and unsafe link
 * protocols are escaped. Info blocks (`:::note`, `:::info`, `:::success`,
 * `:::warning`, `:::danger`) render on a tinted surface without a border.
 * The icon and title use the tone colour; body text stays neutral. Rendered
 * HTML requires the deliberately named `trustedHtml` boundary; the caller owns
 * sanitization in that mode.
 *
 * @example
 * ```tsx
 * import { MarkdownView } from "@k2b/ui";
 *
 * <MarkdownView markdown={source} />;
 * ```
 *
 * @example Compact headings, e.g. inside comments or file previews:
 * ```tsx
 * <MarkdownView markdown={source} headingScale="compact" />;
 * ```
 */
export default function MarkdownView(props: MarkdownViewProps) {
  const locale = useLocale();
  const html = () =>
    props.markdown !== undefined
      ? renderSafeMarkdown(props.markdown, {
          inlineTokens: props.inlineTokens,
          allowImages: props.allowImages,
          linkProtocols: props.linkProtocols,
          linkTarget: props.linkTarget,
          locale: locale(),
        })
      : props.trustedHtml;
  return (
    <div
      class={`k2b-content-markdown ${props.class ?? ""}`}
      data-heading-scale={props.headingScale && props.headingScale !== "normal" ? props.headingScale : undefined}
      innerHTML={html()}
    />
  );
}
