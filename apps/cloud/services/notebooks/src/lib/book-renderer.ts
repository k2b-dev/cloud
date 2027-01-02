import { markdownCalloutSanitizeOptions } from "@k2b/cloud/shared";
import { textOfHtml } from "@k2b/editor/formula";
import { parseNotebookChartBlocks, renderNotebookChartFigure } from "@k2b/editor/markdown/lib/chart-blocks";
import { anchorHash, headingAnchor, parseNoteLink } from "@k2b/editor/markdown/lib/heading-anchors";
import { frontMatterLength, LIGATURE_CLASS, ligatureHtml } from "@k2b/editor/markdown/lib/ligatures";
import { literalMarkdownLines, notebookDirectiveLength } from "@k2b/editor/markdown/lib/markdown-context";
import { extractNamedBlocks, type NamedDataValue, parseNamedDataBlockResult } from "@k2b/editor/markdown/lib/named-blocks";
import { hideProperties } from "@k2b/editor/markdown/lib/property-block";
import { renderPrettyTableHtml } from "@k2b/editor/markdown/pretty-table";
import { dates, highlight, text } from "@k2b/stdlib";
import {
  type MarkdownReference,
  markdownLinkReference,
  markStandaloneLinks,
  renderMarkdownInfoBlock,
  renderMarkdownLink,
  scanMarkdownInfoBlock,
} from "@k2b/ui";
import katex from "katex";
import { Marked, Renderer, type Token, type Tokens } from "marked";
import sanitizeHtml from "sanitize-html";
import type { NoteQueryResult } from "../service/note-query";
import { bookRendererMessages, notebookBlockDiagnosticMessage } from "./book-renderer-messages";
import { notebookChartOptions } from "./chart-options";
import { type DrawnDatabase, databaseBlocks, shownColumns } from "./database-block";
import { cellValue, databaseHtml, symbolHtml } from "./database-html";
import { databaseMessages } from "./database-messages";
import { headingText, inlineMarksSyntax, inlineMathSyntax, sizedImageSyntax } from "./heading-text";
import { type NotebookMapImage, type NotebookMapState, parseNotebookMapBlocks, renderNotebookMapFigure } from "./map-blocks";
import { notebookMapMessages } from "./map-messages";
import { isTitled, type NoteParts } from "./note-insights";
import { type NoteProperty, type NotePropertyValue, noteProperties } from "./note-properties";
import { normalizeNoteTitle } from "./note-title";
import { type NotePdfOmission, type NotePdfOmissionKind, notePdfOmissionLabel } from "./pdf-omissions";
import {
  type NotebookBlockDiagnostic,
  parseNotebookQueryBlocks,
  parseNotebookTocBlocks,
  type QueryBlock,
  type QueryField,
} from "./query-blocks";
import { notebookTableOptions } from "./table-options";
import { tagTone } from "./tag-tone";

export type BookImagePlacement = {
  token: string;
  href: string;
  alt: string;
  title: string | null;
  width: number | null;
  height: number | null;
  omissionIndex: number;
};

export type BookHeading = { id: string; depth: number; text: string; line?: number };

/**
 * What the reader may know about the notes and attachments a note links to. A heading link to another note shows
 * that note's title first, and an attachment shows its file type from its name and, alone on its line, its size.
 * Notes and attachments outside the map render from the link text alone.
 */
export type BookReferences = {
  /** Titles of linked notes in this notebook, by short ID. */
  notes?: ReadonlyMap<string, string>;
  /** Attachments of this notebook, by short ID. */
  attachments?: ReadonlyMap<string, { filename: string; sizeBytes: number }>;
};

export type NotebookBookInput = {
  markdown: string;
  notebookId: string;
  locale: string;
  linkMode?: "book" | "write" | "readonly";
  /**
   * Render for PDF export: image slots are resolved to offline assets or visible
   * placeholders by the service; math leaves out MathML the PDF drops.
   */
  print?: boolean;
  /** Browser print/preview keeps authorized image URLs; server PDF exports use offline slots by default. */
  browserImages?: boolean;
  /** Installation origin for links in exported PDFs; ignored by browser rendering. */
  publicOrigin?: string;
  /** Short ID of the rendered note. In print, a link to this note stays inside the document. */
  noteId?: string;
  /** Authorized results from the service, keyed by the query's one-based source line. */
  queryResults?: ReadonlyMap<number, NoteQueryResult>;
  /** The rows of the note's database for this reader, keyed by the block's one-based source line. */
  databases?: ReadonlyMap<number, DrawnDatabase>;
  /** Show each query and database as its definition, as a version preview does: today's results would not be that version's. */
  querySource?: boolean;
  references?: BookReferences;
  mapState?: NotebookMapState;
  mapImages?: ReadonlyMap<number, NotebookMapImage>;
  mapImagesPending?: boolean;
  /**
   * The properties of the notebook, to draw those with a value under the title. Book and the editor draw them with the
   * rest of what stands there (`noteHeadHtml`) and pass none.
   */
  properties?: readonly NoteProperty[];
};

const escape = highlight.escape;

/** Reject scheme smuggling, protocol-relative URLs and browser-normalized backslashes. */
const safeUrl = (raw: string, image = false): string | null => {
  const url = raw.trim();
  if (!url || /[\u0000-\u0020\u007f-\u009f\\]/u.test(url) || url.startsWith("//")) return null;
  if (/^[a-z][a-z\d+.-]*:/i.test(url) && !(image ? /^https?:/i : /^(?:https?|mailto|tel):/i).test(url)) return null;
  return url;
};

const bookHref = (href: string, mode: "book" | "write" | "readonly"): string => {
  if (!/^\/app\/notebooks\/[A-Za-z0-9]+(?:\/|\?|#|$)/.test(href)) return href;
  const url = new URL(href, "https://notebooks.invalid");
  url.searchParams.set("mode", mode);
  return `${url.pathname}${url.search}${url.hash}`;
};

/** The values as a list under the title, or above a text that begins without one. */
const withProperties = (html: string, properties: readonly NotePropertyValue[], titled: boolean): string => {
  if (properties.length === 0) return html;
  const rows = properties.map(
    ({ name, text }) =>
      `<div class="md-data-row"><dt class="md-data-key">${escape(name)}</dt><dd class="md-data-value">${escape(text)}</dd></div>`,
  );
  const at = titled ? (/^\s*<h1\b[^>]*>[\s\S]*?<\/h1>/.exec(html)?.[0].length ?? 0) : 0;
  return `${html.slice(0, at)}<div class="md-data-block"><dl class="md-data-grid">${rows.join("")}</dl></div>${html.slice(at)}`;
};

/**
 * The application-owned Book renderer. No browser state, CodeMirror, database
 * access or executable notebook scripts. Only authorized query snapshots enter
 * here; both SSR and future refresh endpoints can use this same function.
 */
export const renderNotebookBook = (
  input: NotebookBookInput,
): {
  html: string;
  headings: BookHeading[];
  blocks: { line: number; html: string }[];
  diagnostics: NotebookBlockDiagnostic[];
  omissions: NotePdfOmission[];
  images: BookImagePlacement[];
  parts: NoteParts;
} => {
  const stored = input.markdown.replace(/\r\n?/g, "\n");
  // The values are drawn from the definitions of the notebook; their lines keep the numbers of the lines below.
  const markdown = hideProperties(stored);
  const { locale, t } = bookRendererMessages.resolve([input.locale]);
  const notebookId = encodeURIComponent(input.notebookId);
  const headings: BookHeading[] = [];
  const headingLines = new Map<string, number[]>();
  const headingSource = new WeakMap<object, number>();
  const blockHtml = new Map<number, string>();
  const linkMode = input.linkMode ?? "book";
  const usedIds = new Set<string>();
  const queryResult = parseNotebookQueryBlocks(markdown);
  const tocResult = parseNotebookTocBlocks(markdown);
  const queries = new Map(queryResult.blocks.map((block) => [block.line, block]));
  const tocs = new Map(tocResult.blocks.map((block) => [block.line, block]));
  const chartSlots: string[] = [];
  const mapResult = parseNotebookMapBlocks(markdown);
  const maps = new Map(mapResult.blocks.map((block) => [block.line, block.document]));
  const namedBlocks = extractNamedBlocks(markdown);
  const handles = new Map(namedBlocks.map((block) => [block.line, block]));
  const dataNames = new Map(namedBlocks.filter((block) => block.type === "data").map((block) => [block.startLine, block.name]));
  const slots: Array<() => string> = [];
  const mathSlots: string[] = [];
  const mathLabels: string[] = [];
  const imageSlots: Omit<BookImagePlacement, "omissionIndex">[] = [];
  const imageSlot = (image: Omit<BookImagePlacement, "token" | "omissionIndex">) => {
    const token = `${prefix}IMAGE${imageSlots.length}END`;
    imageSlots.push({ ...image, token });
    return token;
  };
  // Markers never reach the output, except print image slots, which the PDF service resolves.
  // Unpredictability also prevents a Markdown entity or escape from reconstructing an authored marker during parsing.
  const prefix = `NOTEBOOKBOOKSLOT${crypto.randomUUID().replaceAll("-", "")}`;
  const anchorId = (base: string): string => {
    let id = base;
    for (let suffix = 2; usedIds.has(id); suffix++) id = `${base}-${suffix}`;
    usedIds.add(id);
    return id;
  };
  const slot = (render: () => string) => `${prefix}${slots.push(render) - 1}`;
  // Collect only markers that survive into the rendered document, in output order.
  // Inline labels discard comments, so math in an image alt cannot report a false omission.
  // The same slot may be parsed again; each surviving marker is reported once.
  const pendingOmissions: NotePdfOmission[] = [];
  const omission = (code: NotePdfOmission["code"], kind: NotePdfOmissionKind, label: string) =>
    `<!--${prefix}OMISSION${pendingOmissions.push({ code, kind, label: notePdfOmissionLabel(label) }) - 1}-->`;
  // What the text draws, marked in the page like an omission: only a mark that is still there at the end counts, and not
  // one of a name or a formula, where the page shows the words alone.
  const drawnParts: ({ kind: "link"; url: string } | { kind: "task"; text: string; done: boolean; heading: number })[] = [];
  const drawn = (part: (typeof drawnParts)[number]) => `<!--${prefix}PART${drawnParts.push(part) - 1}-->`;
  const blockLabel = (line: number) => {
    const name = dataNames.get(line - 1) ?? [...handles.values()].find((block) => block.startLine === line - 1)?.name;
    return name ? `@${name}` : t.lineLabel({ line });
  };
  const diagnostic = (line: number, kind: NotePdfOmissionKind) =>
    omission("invalid_block", kind, blockLabel(line)) +
    `<p class="notebook-book-diagnostic" role="status">${escape(t.invalidBlock({ line }))}</p>`;
  const source = (code: string, language = "") =>
    `<pre><code${language ? ` class="language-${escape(language)}"` : ""}>${escape(code)}</code></pre>`;

  const renderMath = (latex: string, displayMode: boolean): string => {
    try {
      // KaTeX is a trusted HTML generator with all author-controlled HTML and
      // URL commands disabled. Keep its own exact layout styles. The reader also
      // keeps MathML; the PDF renderer removes it, so print leaves it out.
      const html = katex.renderToString(latex, {
        displayMode,
        output: input.print ? "html" : "htmlAndMathml",
        throwOnError: false,
        trust: false,
        strict: "error",
        maxExpand: 1_000,
      });
      mathSlots.push(`<${displayMode ? "div" : "span"} class="notebook-book-math">${html}</${displayMode ? "div" : "span"}>`);
      mathLabels.push(latex);
      return `${html.includes('class="katex-error"') ? omission("invalid_block", "math", latex) : ""}${prefix}MATH${mathSlots.length - 1}END`;
    } catch {
      return omission("invalid_block", "math", latex) + `<code>${escape(latex)}</code>`;
    }
  };

  // In print, a link to the rendered note stays inside the PDF: at its heading, otherwise at the top (`#top`).
  const printAnchors = new Set<string>();
  const resolveUrl = (raw: string, image = false): string | null => {
    const attachmentId = /^attach:\/\/([A-Za-z0-9]{6})$/.exec(raw)?.[1];
    if (attachmentId) return `/api/notebooks/${notebookId}/attachments/${attachmentId}/content?v=1`;
    const note = image ? null : parseNoteLink(raw);
    if (note && input.print && note.noteId === input.noteId) {
      if (!note.anchor) return "#top";
      printAnchors.add(note.anchor);
      return anchorHash(note.anchor);
    }
    if (note) return `/app/notebooks/${notebookId}/notes/${note.noteId}?mode=${linkMode}${anchorHash(note.anchor)}`;
    const url = safeUrl(raw, image);
    return url && !image ? bookHref(url, linkMode) : url;
  };
  const tag = (value: string) =>
    `<a class="notebook-book-tag" data-tone="${tagTone(value)}" href="/app/notebooks/${notebookId}/tags/${encodeURIComponent(value.toLowerCase())}?mode=${linkMode}">#${escape(value)}</a>`;
  const valueHtml = (value: NamedDataValue | null | undefined): string => {
    if (value === null || value === undefined) return "—";
    if (Array.isArray(value)) return value.map((item) => `<span class="md-data-chip">${escape(String(item))}</span>`).join(" ");
    return escape(String(value));
  };
  const columnTitle = (field: QueryField) => {
    if (field === "$title") return t.title;
    if (field === "$created") return t.created;
    if (field === "$updated") return t.updated;
    if (field === "$tags") return t.tags;
    return field;
  };
  const pager = (
    line: number,
    { offset, limit, total, shown }: { offset: number; limit: number; total: number; shown: number },
  ): string => {
    const pages = Math.ceil(total / limit);
    const page = Math.floor(offset / limit) + 1;
    const number = new Intl.NumberFormat(locale);
    const button = (target: number, label: string, icon: string) =>
      `<button type="button" class="notebook-query-pager__button" data-query-line="${line}" data-query-page="${target}" aria-label="${escape(label)}" title="${escape(label)}"${target < 1 || target > pages ? " disabled" : ""}><i class="ti ${icon}" aria-hidden="true"></i></button>`;
    const range = t.queryRange({ from: number.format(offset + 1), to: number.format(offset + shown), total: number.format(total) });
    return `<nav class="notebook-query-pager" aria-label="${escape(t.queryPages)}">${button(page - 1, t.previousPage, "ti-chevron-left")}<span class="notebook-query-pager__range" role="status">${escape(range)}</span>${button(page + 1, t.nextPage, "ti-chevron-right")}</nav>`;
  };
  const renderQuery = (query: QueryBlock): string => {
    const result = input.queryResults?.get(query.line);
    if (!result || result.diagnostics.length)
      return (
        omission("not_rendered", "query", blockLabel(query.line)) +
        `<p class="notebook-book-diagnostic" role="status">${escape(t.unavailableQuery)}</p>`
      );
    if (!result.items.length) return `<p class="notebook-book-empty">${escape(t.emptyQuery)}</p>`;
    const link = (item: NoteQueryResult["items"][number]) => {
      const href = resolveUrl(item.href);
      return href ? renderMarkdownLink({ href, html: escape(item.title), reference: { kind: "note" }, locale }) : escape(item.title);
    };
    // A paged list keeps the height of a full page on its last page, so turning pages moves nothing below it.
    const paged = result.offset !== undefined && result.total > result.limit;
    const fillers = paged ? Math.max(0, result.limit - result.items.length) : 0;
    const body =
      query.columns.length === 0
        ? `<ul>${result.items.map((item) => `<li>${link(item)}</li>`).join("")}${'<li class="notebook-query-filler" aria-hidden="true">&nbsp;</li>'.repeat(fillers)}</ul>`
        : `<div class="md-table-wrap"><table class="md-table"><thead><tr>${query.columns.map((field) => `<th scope="col">${escape(columnTitle(field))}</th>`).join("")}</tr></thead><tbody>${result.items
            .map(
              (item) =>
                `<tr>${query.columns
                  .map((field) => {
                    const value = item.values[field];
                    let html = valueHtml(value);
                    if (field === "$title") html = link(item);
                    else if (field === "$tags" && Array.isArray(value)) html = value.map((entry) => tag(String(entry))).join(" ");
                    else if (
                      (field === "$created" || field === "$updated") &&
                      typeof value === "string" &&
                      Number.isFinite(Date.parse(value))
                    ) {
                      html = `<time datetime="${escape(value)}">${escape(dates.formatDateTime(value, { locale }))}</time>`;
                    }
                    return `<td>${html}</td>`;
                  })
                  .join("")}</tr>`,
            )
            .join(
              "",
            )}${`<tr class="notebook-query-filler" aria-hidden="true"><td colspan="${query.columns.length}">&nbsp;</td></tr>`.repeat(fillers)}</tbody></table></div>`;
    if (paged)
      return `<div class="notebook-book-query" data-query-line="${query.line}">${body}${pager(query.line, { ...result, offset: result.offset!, shown: result.items.length })}</div>`;
    const count = result.truncated
      ? `<p class="notebook-book-empty">${escape(t.queryCount({ shown: result.items.length, total: result.total }))}</p>`
      : "";
    return `<div class="notebook-book-query" data-query-line="${query.line}">${body}${count}</div>`;
  };

  const databases = databaseBlocks(markdown);
  /** The notes below this one as a table: the one people write in while the note is open, a plain one in Book and a PDF. */
  const renderDatabase = (line: number, block: string): string => {
    const words = databaseMessages.resolve([locale]).t;
    const message = (said: string) => `<p class="notebook-book-diagnostic" role="status">${escape(said)}</p>`;
    if (line !== databases[0]?.line) return omission("invalid_block", "database", blockLabel(line)) + message(words.second) + source(block);
    if (input.querySource) return source(block);
    const page = input.databases?.get(line);
    if (!page) return omission("not_rendered", "database", blockLabel(line)) + message(words.unavailable);
    const columns = shownColumns(databases[0].columns, page.properties);
    const { title, total, rows, offset, limit } = page;
    if (linkMode !== "book") {
      const frame = { title, columns, total, locale, writable: linkMode === "write" };
      const html = databaseHtml(frame, rows, (id) => `/app/notebooks/${notebookId}/notes/${id}?mode=${linkMode}`);
      return `${prefix}CHART${chartSlots.push(html) - 1}END`;
    }
    const what = `<p class="notebook-book-empty">${escape(words.what({ title: title || words.untitled }))}</p>`;
    if (total === 0) return `${what}<p class="notebook-book-empty">${escape(words.empty)}</p>`;
    const head = [words.title, ...columns.map(({ name }) => name)].map((name) => `<th scope="col">${escape(name)}</th>`).join("");
    const body = rows.map((row) => {
      const href = resolveUrl(`note://${row.id}`);
      const name = escape(row.title || words.untitled);
      const link = href ? renderMarkdownLink({ href, html: name, reference: { kind: "note" }, locale }) : name;
      const cells = columns.map((column) => `<td>${escape(cellValue(row, column, locale)?.text ?? "")}</td>`).join("");
      return `<tr><td>${row.icon ? `${symbolHtml(row.icon)} ` : ""}${link}</td>${cells}</tr>`;
    });
    const table = `<div class="md-table-wrap"><table class="md-table"><thead><tr>${head}</tr></thead><tbody>${body.join("")}</tbody></table></div>`;
    const rest =
      total <= limit
        ? ""
        : input.print
          ? `<p class="notebook-book-empty">${escape(words.more({ shown: rows.length, total }))}</p>`
          : pager(line, { offset, limit, total, shown: rows.length });
    return `<div class="notebook-book-query" data-query-line="${line}">${what}${table}${rest}</div>`;
  };

  // Links to notes, headings and attachments are references; any other relative URL is a page or file of Cloud.
  const standaloneLinks = new WeakSet<Tokens.Link>();
  // A tag stands at the start of a line or after a space, as in the editor and in the notebook's list of tags. Right after
  // another sign, as in **#bold**, "#" is a sign of the text.
  const plainHashes = new WeakSet<object>();
  const markPlainHashes = (token: Token) => {
    const lines =
      token.type === "table"
        ? [...(token as Tokens.Table).header, ...(token as Tokens.Table).rows.flat()].map((cell) => cell.tokens)
        : [("tokens" in token && token.tokens) || []];
    const insideMarks = ["strong", "em", "del", "bookInline"].includes(token.type);
    for (const line of lines)
      for (const [index, part] of line.entries()) {
        if (part.type !== "bookInline" || !("hash" in part) || !part.hash || part.prefix) continue;
        const before = line[index - 1];
        if (before ? !/\s$/.test(before.raw) : insideMarks) plainHashes.add(part);
      }
  };
  const markTokens = (token: Token) => {
    markStandaloneLinks(token, standaloneLinks);
    markPlainHashes(token);
  };
  let insideHeading = false;
  const reference = (href: string, url: string): MarkdownReference | null => {
    const attachmentId = /^attach:\/\/([A-Za-z0-9]{6})$/.exec(href)?.[1];
    if (attachmentId) {
      const attachment = input.references?.attachments?.get(attachmentId);
      return attachment
        ? { kind: "file", fileName: attachment.filename, size: text.pprintBytes(attachment.sizeBytes, { mode: "si", locale }) }
        : { kind: "file" };
    }
    const note = parseNoteLink(href);
    if (!note) return markdownLinkReference(url);
    if (!note.anchor) return { kind: "note" };
    // A heading in another note names that note first; in the same note the heading alone says where it goes.
    // A heading's own text stays what its author wrote, so its ID and contents entry match in every view.
    if (note.noteId === input.noteId || insideHeading) return { kind: "heading" };
    return { kind: "heading", document: input.references?.notes?.get(note.noteId) };
  };
  let insideLink = false;
  // Display ligatures stay out of front matter; a link label renders like its editor pill, without them.
  const literalText = new WeakSet<object>();
  const plainText = (html: string) =>
    sanitizeHtml(
      html
        .replace(/<img\b[^>]*\balt="([^"]*)"[^>]*>/g, "$1")
        .replace(new RegExp(`<span class="${LIGATURE_CLASS}" title="([^"]*)">[^<]*</span>`, "g"), "$1"),
      { allowedTags: [], allowedAttributes: {} },
    )
      .replace(new RegExp(`${prefix}IMAGE(\\d+)END`, "g"), (_raw, index: string) => escape(imageSlots[Number(index)]?.alt ?? ""))
      .replace(new RegExp(`${prefix}MATH(\\d+)END`, "g"), (_raw, index: string) => mathLabels[Number(index)] ?? "")
      .replace(
        /&(amp|lt|gt|quot|#39);/g,
        (entity) => ({ "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'" })[entity] ?? entity,
      );
  /** What a person reads in finished HTML: a picture counts as its text, a formula as its source. */
  const shownText = (html: string) =>
    textOfHtml(
      html
        .replace(new RegExp(`${prefix}IMAGE(\\d+)END`, "g"), (_raw, index: string) => escape(imageSlots[Number(index)]?.alt ?? ""))
        .replace(new RegExp(`${prefix}MATH(\\d+)END`, "g"), (_raw, index: string) => escape(mathLabels[Number(index)] ?? "")),
    );
  const renderer = new Renderer();
  renderer.html = ({ text: html }) => escape(html);
  renderer.text = function (token) {
    if (token.type === "text" && token.tokens) return this.parser.parseInline(token.tokens);
    // marked flags text that follows an inline <pre>, <code>, <kbd> or <script>
    // tag as already escaped, because it expects that tag to reach the output
    // as HTML. The tag is escaped here, so that text is escaped as well; it
    // stays free of ligatures, like the code it reads as.
    if (token.type === "text" && token.escaped) return Renderer.prototype.text.call(this, { ...token, escaped: false });
    if (token.type === "escape" || insideLink || literalText.has(token)) return Renderer.prototype.text.call(this, token);
    return ligatureHtml(token.text);
  };
  renderer.heading = function (token) {
    const { depth, tokens } = token;
    insideHeading = true;
    const body = this.parser.parseInline(tokens);
    insideHeading = false;
    const id = anchorId(headingAnchor(plainText(body)));
    const line = headingSource.get(token);
    headings.push({ id, depth, text: headingText(tokens), ...(line === undefined ? {} : { line }) });
    return `<h${depth} id="${id}">${body}</h${depth}>\n`;
  };
  renderer.link = function (token) {
    const { href, title, tokens } = token;
    const wasInsideLink = insideLink;
    insideLink = true;
    const body = this.parser.parseInline(tokens);
    insideLink = wasInsideLink;
    if (wasInsideLink) return body;
    const url = resolveUrl(href);
    if (!url) return body;
    const link = renderMarkdownLink({
      href: url,
      html: body,
      // Math in the label is still a placeholder here; its source names the link.
      text: plainText(body),
      title: title ?? undefined,
      rel: /^https?:/i.test(url) ? "noopener noreferrer" : undefined,
      reference: reference(href, url),
      standalone: standaloneLinks.has(token),
      locale,
    });
    return drawn({ kind: "link", url: href }) + link;
  };
  // An attached image links to its file, so a reader can open it from the keyboard too; Book shows it in the lightbox.
  // The image's text names the link; an image without text keeps its empty alt, and the link takes the image label.
  const imageHtml = (href: string, url: string, alt: string, img: string) =>
    drawn({ kind: "link", url: href }) +
    (/^attach:\/\//.test(href) && !insideLink
      ? `<a class="notebook-book-image-link" href="${escape(url)}"${alt ? "" : ` aria-label="${escape(t.image({ alt }))}"`}>${img}</a>`
      : img);
  renderer.image = function ({ href, title, tokens }) {
    const alt = plainText(this.parser.parseInline(tokens));
    if (input.print && !input.browserImages) return imageSlot({ href, alt, title: title ?? null, width: null, height: null });
    const url = resolveUrl(href, true);
    if (!url) return escape(alt);
    return imageHtml(
      href,
      url,
      alt,
      `<img class="notebook-book-image" src="${escape(url)}" alt="${escape(alt)}" loading="lazy"${title ? ` title="${escape(title)}"` : ""}>`,
    );
  };
  renderer.code = ({ text: code, lang }) => {
    const language = lang?.split(/\s+/)[0]?.toLowerCase() ?? "";
    if (language === "math") return renderMath(code, true);
    if (language === "mermaid") {
      const mark = input.print ? omission("not_rendered", "diagram", code.split("\n").find((line) => line.trim()) ?? "") : "";
      return (
        mark +
        `<figure class="notebook-book-mermaid"><figcaption>${escape(t.diagramSource)}</figcaption>${source(code, "mermaid")}</figure>`
      );
    }
    const colored = /^(?:js|jsx|ts|tsx|javascript|typescript|script|json|java|cpp|c|go|rust|python|py)$/.test(language)
      ? highlight.presets.code(code)
      : /^(?:bash|sh|shell|zsh)$/.test(language)
        ? highlight.presets.shell(code)
        : language === "sql"
          ? highlight.presets.sql(code)
          : escape(code);
    return `<pre><code${language ? ` class="language-${escape(language)}"` : ""}>${colored}</code></pre>`;
  };
  // Every line of a quote starts with its mark, as while the note is written: the stylesheet draws it before a paragraph
  // and here after a line break. It is not part of the text.
  let insideQuote = false;
  renderer.blockquote = function ({ tokens }) {
    const wasInsideQuote = insideQuote;
    insideQuote = true;
    const body = this.parser.parse(tokens);
    insideQuote = wasInsideQuote;
    return `<blockquote>\n${body}</blockquote>\n`;
  };
  renderer.br = () => (insideQuote ? '<br><span class="notebook-book-quote-line"></span>' : "<br>");
  // The stylesheet draws a task and a finished one by their class: asking the entry for its box (`:has()`) would cost a
  // pass over the page on every change.
  const listItem = renderer.listitem;
  renderer.listitem = function (item) {
    if (!item.task) return listItem.call(this, item);
    const done = item.checked === true;
    // Before the entries below it, as in the text.
    const mark = drawn({ kind: "task", text: normalizeNoteTitle(item.text.split("\n", 1)[0]!, ""), done, heading: headings.length - 1 });
    return listItem
      .call(this, item)
      .replace("<li>", () => `<li class="notebook-book-task${done ? " notebook-book-task-done" : ""}">${mark}`);
  };
  renderer.table = function ({ header, rows, align }) {
    // Preserve Marked's document-level reference links and the Book inline
    // extensions while the shared table renderer owns formula evaluation.
    const cells = new Map([...header, ...rows.flat()].map((cell) => [cell.text, cell.tokens]));
    const html = renderPrettyTableHtml(
      { headers: header.map((cell) => cell.text), rows: rows.map((row) => row.map((cell) => cell.text)), align },
      {
        ...notebookTableOptions(input.notebookId),
        locale,
        renderInline: (value) => this.parser.parseInline(cells.get(value) ?? []),
        textOf: shownText,
      },
    );
    return html.replace(
      /<span class="md-table-cell md-formula-error[^"]*"[^>]*>⚠ ([^<]*)<\/span>/g,
      (cell, formula: string) => omission("invalid_block", "formula", plainText(formula)) + cell,
    );
  };
  const marked = new Marked({ gfm: true, breaks: true, renderer });
  marked.use({
    extensions: [
      {
        name: "bookSlot",
        level: "block",
        start: (src) => src.indexOf(prefix),
        tokenizer(src) {
          const match = new RegExp(`^${prefix}(\\d+)(?:\\n|$)`).exec(src);
          return match ? { type: "bookSlot", raw: match[0], index: Number(match[1]) } : undefined;
        },
        renderer: (token) => slots[Number(token.index)]?.() ?? "",
      },
      {
        name: "bookBlockMath",
        level: "block",
        start: (src) => src.search(/\n(?:\$\$|\\\[)/),
        tokenizer(src) {
          const match = /^(?:\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\])(?:\n|$)/.exec(src);
          return match ? { type: "bookBlockMath", raw: match[0], latex: match[1] ?? match[2] } : undefined;
        },
        renderer: (token) => renderMath(String(token.latex), true),
      },
      {
        // Marked gives up a link with a single backtick in its name, such as `[Who`s there](address)`.
        name: "bookBacktickLink",
        level: "inline",
        start: (src) => src.search(/!?\[(?:\\[^]|[^[\]\\`])*`(?:\\[^]|[^[\]\\`])*\]\(/),
        tokenizer(src) {
          const name = /^!?\[(?:\\[^]|[^[\]\\`])*`(?!`)(?:\\[^]|[^[\]\\`])*\]\(/.exec(src)?.[0];
          // With a second one below, both stand around code.
          if (!name || /(?<!`)`(?!`)/.test(src.slice(name.length))) return undefined;
          const [link] = this.lexer.inlineTokens(src.replace("`", "\\`"));
          return link?.type === "link" || link?.type === "image" ? { ...link, raw: link.raw.replace("\\`", "`") } : undefined;
        },
      },
      {
        ...inlineMathSyntax,
        renderer: (token) => renderMath(String(token.latex), false),
      },
      {
        ...inlineMarksSyntax,
        renderer(token) {
          if (token.hash)
            return `${String(token.prefix)}${insideLink || plainHashes.has(token) ? escape(`#${token.hash}`) : tag(String(token.hash))}`;
          return `<${token.tag}>${this.parser.parseInline(token.tokens ?? [])}</${token.tag}>`;
        },
      },
      {
        ...sizedImageSyntax,
        renderer(token) {
          const alt = plainText(this.parser.parseInline(token.tokens ?? []));
          if (input.print && !input.browserImages)
            return imageSlot({
              href: String(token.href),
              alt,
              title: typeof token.title === "string" ? token.title : null,
              width: typeof token.width === "number" ? token.width : null,
              height: typeof token.height === "number" ? token.height : null,
            });
          const url = resolveUrl(String(token.href), true);
          return url
            ? imageHtml(
                String(token.href),
                url,
                alt,
                `<img class="notebook-book-image" src="${escape(url)}" alt="${escape(alt)}" loading="lazy"${token.width !== null ? ` width="${token.width}"` : ""}${token.height !== null ? ` height="${token.height}"` : ""}${token.height !== null && token.width === null ? ` style="height: ${token.height}px"` : ""}${token.title !== null ? ` title="${escape(String(token.title))}"` : ""}>`,
              )
            : escape(alt);
        },
      },
    ],
  });

  const lines = markdown.split("\n");
  let offset = 0;
  const lineOffsets = lines.map((line) => {
    const start = offset;
    offset += line.length + 1;
    return start;
  });
  const literalLines = literalMarkdownLines(markdown);
  const prepared: string[] = [];
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!;
    if (literalLines.has(index)) {
      prepared.push(line);
      continue;
    }
    const handle = handles.get(index);
    if (handle && handle.type !== "unknown") {
      if (handle.type !== "data")
        prepared.push(
          "",
          slot(() => `<div class="md-block-handle" id="${anchorId(`block-${handle.name}`)}">${escape(handle.name)}</div>`),
          "",
        );
      continue;
    }
    // A quote is literal, so a ">" here opens a notice.
    const notice = /^ {0,3}(?::::|>)/.test(line) ? scanMarkdownInfoBlock(markdown.slice(lineOffsets[index])) : null;
    const opener = notice ? null : /^ {0,3}:::(query|toc|data|chart|map|database)[ \t]*$/.exec(line);
    if (!notice && !opener) {
      // Source positions are optional for nested Markdown, but never guessed.
      // Canonical heading IDs still cover every heading in the rendered TOC.
      const heading = /^ {0,3}#{1,6}\s+/.test(line)
        ? line.trim()
        : index > 0 && /^ {0,3}(?:=+|-+)\s*$/.test(line) && lines[index - 1]!.trim()
          ? `${lines[index - 1]}\n${line}`.trim()
          : null;
      if (heading) {
        const sourceLine = /^ {0,3}#{1,6}\s+/.test(line) ? index + 1 : index;
        headingLines.set(heading, [...(headingLines.get(heading) ?? []), sourceLine]);
      }
      prepared.push(line);
      continue;
    }
    const kind = notice ? "callout" : (opener?.[1] ?? "");
    const start = index;
    const remaining = markdown.slice(lineOffsets[start]);
    const extent = notice ? notice.length : (notebookDirectiveLength(remaining) ?? remaining.length);
    const blockLines = remaining.slice(0, extent).replace(/\n$/, "").split("\n");
    const closed = notice ? notice.closed : blockLines.length > 1 && /^ {0,3}:::[ \t]*$/.test(blockLines.at(-1)!);
    index = closed ? start + blockLines.length - 1 : lines.length;
    const body = notice?.closed ? notice.body : blockLines.slice(1, closed ? -1 : undefined).join("\n");
    prepared.push(
      "",
      slot(() => {
        const preview = (html: string) => {
          if (kind === "query" || kind === "toc" || kind === "chart" || kind === "map" || kind === "database")
            blockHtml.set(start + 1, html);
          return html;
        };
        if (kind === "map") {
          const document = maps.get(start + 1);
          const figure = document
            ? renderNotebookMapFigure(document, {
                locale,
                notebookId: input.notebookId,
                mode: linkMode,
                state: input.mapState,
                print: input.print,
                image: input.mapImages?.get(start + 1),
                publicOrigin: input.publicOrigin,
                noteId: input.noteId,
              })
            : null;
          if (figure)
            return preview(
              (input.print && !input.mapImagesPending && !input.mapImages?.has(start + 1)
                ? omission("not_rendered", "map", document!.title)
                : "") + `${prefix}CHART${chartSlots.push(figure) - 1}END`,
            );
          return preview(
            omission("invalid_block", "map", blockLabel(start + 1)) +
              `<p class="notebook-book-diagnostic" role="status">${escape(notebookMapMessages.resolve([locale]).t.invalid)}</p>` +
              source(blockLines.join("\n")),
          );
        }
        if (kind === "chart") {
          const chart = charts.get(start + 1);
          const figure = chart ? renderNotebookChartFigure(chart, locale, { print: input.print }) : null;
          if (figure) {
            const marker = `${prefix}CHART${chartSlots.push(figure) - 1}END`;
            return preview(marker);
          }
          const issue = chartResult.diagnostics.find((entry) => entry.line >= start + 1 && entry.line <= start + blockLines.length) ?? {
            code: "chart-unsupported" as const,
            line: start + 1,
            path: "chart",
          };
          // One notice names the line and what is wrong there, above the source it refers to.
          return preview(
            omission("invalid_block", "chart", blockLabel(start + 1)) +
              `<p class="notebook-book-diagnostic" role="status">${escape(`${t.invalidBlock({ line: issue.line })} ${notebookBlockDiagnosticMessage(issue, locale)}`)}</p>` +
              source(blockLines.join("\n")),
          );
        }
        if (!closed)
          return preview(
            diagnostic(start + 1, kind === "query" || kind === "toc" || kind === "data" || kind === "database" ? kind : "callout") +
              source(lines.slice(start, index).join("\n")),
          );
        if (kind === "query") {
          const query = queries.get(start + 1);
          if (query && input.querySource) return preview(source(blockLines.join("\n")));
          return preview(query ? renderQuery(query) : diagnostic(start + 1, kind) + source(body));
        }
        if (kind === "database") return preview(renderDatabase(start + 1, blockLines.join("\n")));
        if (kind === "toc")
          return preview(tocs.has(start + 1) ? `<div data-book-toc="${start + 1}"></div>` : diagnostic(start + 1, kind) + source(body));
        if (kind === "data") {
          const data = parseNamedDataBlockResult(body);
          if (data.diagnostics.length) return diagnostic(start + 1, kind) + source(body);
          const name = dataNames.get(start);
          const title = name ? `<div class="md-block-handle" id="${anchorId(`block-${name}`)}">${escape(name)}</div>` : "";
          return `<div class="md-data-block">${title}${data.entries.length ? `<dl class="md-data-grid">${data.entries.map((entry) => `<div class="md-data-row"><dt class="md-data-key">${escape(text.humanize(entry.key))}</dt><dd class="md-data-value">${valueHtml(entry.value)}</dd></div>`).join("")}</dl>` : `<p class="notebook-book-empty">${escape(t.emptyData)}</p>`}</div>`;
        }
        if (!notice) return "";
        // The body starts on the line after its opener; its own headings keep their source line.
        // A link of the notice may name an address that stands elsewhere in the note; one of the notice itself counts first.
        const lexer = new marked.Lexer(marked.defaults);
        Object.assign(lexer.tokens.links, tokens.links, body.includes("]:") ? marked.lexer(body).links : undefined);
        const bodyTokens = lexer.lex(body);
        marked.walkTokens(bodyTokens, markTokens);
        let bodyLine = start + 2;
        for (const token of bodyTokens) {
          if (token.type === "heading") headingSource.set(token, bodyLine);
          bodyLine += token.raw.split("\n").length - 1;
        }
        // Callouts share the type icon, tone colour, and optional title of every Markdown view.
        return renderMarkdownInfoBlock({
          type: notice.type,
          word: notice.word,
          title: notice.title,
          bodyHtml: marked.parser(bodyTokens),
          locale,
        });
      }),
      "",
    );
  }
  const tokens = marked.lexer(prepared.join("\n"));
  marked.walkTokens(tokens, markTokens);
  // A chart reads the cells of a table as Book draws them, so that both show the same text for a formula.
  const cellTokens = new Map(
    tokens
      .filter((token): token is Tokens.Table => token.type === "table")
      .flatMap(({ header, rows }) => [...header, ...rows.flat()].map((cell) => [cell.text, cell.tokens] as const)),
  );
  const chartResult = parseNotebookChartBlocks(markdown, {
    ...notebookChartOptions,
    locale,
    renderInline: (value) => marked.Parser.parseInline(cellTokens.get(value) ?? [], marked.defaults),
    textOf: shownText,
  });
  const charts = new Map(chartResult.blocks.map((block) => [block.line, block.input]));
  const frontMatter = frontMatterLength(stored);
  for (let index = 0, position = 0; position < frontMatter && index < tokens.length; position += tokens[index]!.raw.length, index++) {
    marked.walkTokens([tokens[index]!], (token) => {
      literalText.add(token);
    });
  }
  for (const token of tokens) {
    if (token.type !== "heading") continue;
    const line = headingLines.get(token.raw.trim())?.shift();
    if (line !== undefined) headingSource.set(token, line);
  }
  let html = marked.parser(tokens);
  html = html.replace(/<div data-book-toc="(\d+)"><\/div>/g, (_raw, line: string) => {
    const toc = tocs.get(Number(line))!;
    const items = headings.filter((heading) => heading.depth >= toc.minDepth && heading.depth <= toc.maxDepth);
    const rendered = `<nav class="notebook-book-toc" aria-label="${escape(t.toc)}">${items.length ? `<ol>${items.map((heading) => `<li data-depth="${heading.depth}"><a class="k2b-text-link" href="#${heading.id}">${escape(heading.text)}</a></li>`).join("")}</ol>` : `<p class="notebook-book-empty">${escape(t.emptyToc)}</p>`}</nav>`;
    blockHtml.set(Number(line), rendered);
    return rendered;
  });
  // Headings are known only now. A PDF links only to an id it has, so a heading the note lacks opens its top, as in Book.
  const headingIds = new Set(headings.map(({ id }) => id));
  for (const anchor of printAnchors) if (!headingIds.has(anchor)) html = html.replaceAll(`href="${anchorHash(anchor)}"`, 'href="#top"');
  const omissions: NotePdfOmission[] = [];
  const images: BookImagePlacement[] = [];
  const links = new Set<string>();
  const files = new Set<string>();
  const tasks: NoteParts["tasks"] = [];
  const addPart = (part: (typeof drawnParts)[number]) => {
    if (part.kind === "link") {
      const note = parseNoteLink(part.url)?.noteId;
      const file = /^attach:\/\/([A-Za-z0-9]{6})$/.exec(part.url)?.[1];
      if (note) links.add(note);
      if (file) files.add(file);
      return;
    }
    // The page knows the lines of headings alone. The line below its heading puts a task into the right section.
    const heading = headings.slice(0, part.heading + 1).findLast(({ line }) => line !== undefined);
    tasks.push({ line: (heading?.line ?? 0) + 1, text: part.text, done: part.done });
  };
  const seenOmissions = new Set<number>();
  const seenImages = new Set<number>();
  html = html.replace(
    new RegExp(`<!--${prefix}OMISSION(\\d+)-->|${prefix}IMAGE(\\d+)END|<!--${prefix}PART(\\d+)-->`, "g"),
    (raw, omissionId: string | undefined, imageId: string | undefined, partId: string | undefined) => {
      if (partId !== undefined) {
        addPart(drawnParts[Number(partId)]!);
        return "";
      }
      if (imageId !== undefined) {
        const key = Number(imageId);
        if (!seenImages.has(key)) {
          images.push({ ...imageSlots[key]!, omissionIndex: omissions.length });
          seenImages.add(key);
        }
        return raw;
      }
      const key = Number(omissionId);
      if (!seenOmissions.has(key)) {
        omissions.push(pendingOmissions[key]!);
        seenOmissions.add(key);
      }
      return "";
    },
  );
  // Resolve navigation only after link presentation is chosen. Gotenberg opens a
  // local file; relative Cloud links would otherwise become file:/// URIs.
  const resolveLink = (raw: string): string | null => {
    const url = resolveUrl(raw);
    return input.print && input.publicOrigin && url && !url.startsWith("#") && !/^[a-z][a-z\d+.-]*:/i.test(url)
      ? new URL(url, input.publicOrigin).href
      : url;
  };
  html = sanitizeNotebookBookHtml(html, resolveLink);
  html = html.replace(new RegExp(`${prefix}MATH(\\d+)END`, "g"), (_raw, index: string) => mathSlots[Number(index)] ?? "");
  const restoreCharts = (html: string) => {
    const restored = html.replace(new RegExp(`${prefix}CHART(\\d+)END`, "g"), (_raw, index: string) => chartSlots[Number(index)] ?? "");
    if (!input.print) return restored;
    // Trusted map links are restored after sanitization, once all document headings are known.
    return restored.replace(/href="#(heading-[^" ]+)"/g, (raw, hash: string) => {
      try {
        return hash === "top" || headingIds.has(decodeURIComponent(hash)) ? raw : 'href="#top"';
      } catch {
        return 'href="#top"';
      }
    });
  };
  return {
    html: withProperties(restoreCharts(html), noteProperties(stored, input.properties ?? [], locale), isTitled(stored)),
    omissions,
    images,
    parts: { links: [...links], files: [...files], tasks },
    diagnostics: [
      ...queryResult.diagnostics,
      ...tocResult.diagnostics,
      ...chartResult.diagnostics,
      ...mapResult.invalid.map((line) => ({ code: "invalid-type" as const, line, path: "map" })),
    ],
    headings,
    blocks: [...blockHtml].map(([line, html]) => ({ line, html: restoreCharts(sanitizeNotebookBookHtml(html, resolveLink)) })),
  };
};

export const sanitizeNotebookBookHtml = (value: string, resolveUrl: (href: string) => string | null): string => {
  const callouts = markdownCalloutSanitizeOptions();
  return sanitizeHtml(value, {
    ...callouts,
    allowedTags: [...sanitizeHtml.defaults.allowedTags, "img", "input", "time", "mark", "del", "button", ...callouts.allowedTags],
    allowedAttributes: {
      "*": ["class", "id", "title", "role", "aria-hidden", "aria-label", "data-tone", "data-depth", "data-block-name"],
      a: [
        "href",
        "rel",
        { name: "data-link", multiple: false, values: ["web", "mail"] },
        { name: "data-reference", multiple: false, values: ["pdf", "image", "design", "file", "note", "heading", "task", "page"] },
      ],
      img: ["src", "alt", "loading", "width", "height", "style"],
      input: ["type", "disabled", "checked"],
      // A query's page buttons; the browser checks the numbers before it asks for a page.
      button: ["type", "disabled", "data-query-line", "data-query-page"],
      div: ["data-query-line"],
      td: ["colspan"],
      span: ["style"],
      th: ["scope"],
      time: ["datetime"],
      ol: ["start"],
      ...callouts.allowedAttributes,
    },
    allowedSchemes: ["http", "https", "mailto", "tel"],
    allowedSchemesByTag: { img: ["http", "https"] },
    allowProtocolRelative: false,
    // A height-only size suffix sets the image's height; the shared `height: auto` would otherwise ignore it.
    allowedStyles: { span: { width: [/^\d+(?:\.\d+)?%$/] }, img: { height: [/^\d+px$/] } },
    transformTags: {
      ...callouts.transformTags,
      a: (_tag, attrs) => {
        const href = attrs.href ? resolveUrl(attrs.href) : null;
        const { href: _href, ...other } = attrs;
        return { tagName: "a", attribs: { ...other, ...(href ? { href } : {}) } };
      },
      input: (_tag, attrs) => ({
        tagName: "input",
        attribs: { type: "checkbox", disabled: "", ...(Object.hasOwn(attrs, "checked") ? { checked: "" } : {}) },
      }),
    },
  });
};
