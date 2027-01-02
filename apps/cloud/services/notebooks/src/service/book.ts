import type { CapabilityCaller } from "@k2b/cloud/capabilities/server";
import { type Authorized, authorizedId } from "@k2b/cloud/server";
import { extractNotebookDirectiveRanges } from "@k2b/editor/markdown/lib/query-blocks";
import { highlight } from "@k2b/stdlib";
import { type BookReferences, renderNotebookBook } from "../lib/book-renderer";
import { bookRendererMessages, notebookBlockDiagnosticMessage } from "../lib/book-renderer-messages";
import { DATABASE_PAGE_ROWS, DATABASE_PRINT_ROWS, DATABASE_ROWS_MAX, type DrawnDatabase, databaseBlocks } from "../lib/database-block";
import { DATABASE_FIRST_ROWS } from "../lib/database-html";
import { parseNoteIcon } from "../lib/note-appearance";
import { parseNotebookQueryBlocks, queryPageSize } from "../lib/query-blocks";
import type { NotebookPermissions } from "../permissions";
import * as attachments from "./attachments";
import { notebookMapState } from "./maps";
import { readUnchecked as readDatabase } from "./note-database";
import { type NoteQueryResult, resolveNoteQuery } from "./note-query";
import * as notes from "./notes";

/** The same authorized server document is used for direct Book loads and future previews. */
type BookRequest = {
  permissions: NotebookPermissions;
  notebookId: string;
  notebookShortId: string;
  noteShortId: string;
  userId: string;
  locale: string;
  bypassAccess?: boolean;
  geoCaller?: CapabilityCaller;
  /** The page each query shows, by its source line; queries without one show their first page. */
  pages?: ReadonlyMap<number, number>;
};
export const loadBookNote = async ({ notebookId, permissions, ...params }: BookRequest) => {
  const { context, rule } = permissions;
  const allowed = await context.require(rule, notebookId, "read");
  return allowed.ok ? readBookNote(allowed.data, rule, params) : null;
};
export const readBookNote = async (
  proof: Authorized<NotebookPermissions["rule"], "read">,
  rule: NotebookPermissions["rule"],
  params: Omit<BookRequest, "permissions" | "notebookId">,
) => {
  const notebookId = authorizedId(proof, rule, "read");
  const note = await notes.getWithContentByShortId({ shortId: params.noteShortId });
  if (!note || note.notebookId !== notebookId) return null;
  const { document } = await renderBookDocument({
    ...params,
    notebookId,
    noteId: note.id,
    markdown: note.contentMd ?? "",
    pages: params.pages ?? new Map(),
  });
  // Do not return a collaboration snapshot or raw notebook data to the Book surface.
  return { note, document: { ...document, html: bookLookHtml(note, params.notebookShortId) + document.html } };
};

/**
 * The page's symbol and cover above its title, as the note shows them for readers (note-look.port.css), in the server's
 * HTML so Book needs no script for them. The symbol is decoration next to the title; the cover image too.
 */
export const bookLookHtml = (note: Pick<notes.Note, "icon" | "cover">, notebookShortId: string): string => {
  const symbol = parseNoteIcon(note.icon);
  const cover = note.cover;
  if (!symbol && !cover) return "";
  const attr = highlight.escape;
  const coverHtml = !cover
    ? ""
    : `<div class="nb-cover-wrap"><div class="nb-cover" data-kind="${attr(cover.kind)}"${
        cover.kind === "image" ? "" : ` data-value="${attr(cover.value)}"`
      }>${
        cover.kind === "image"
          ? `<img class="nb-cover-img" alt="" src="/api/notebooks/${encodeURIComponent(notebookShortId)}/attachments/${encodeURIComponent(cover.value)}/content?v=1">`
          : ""
      }</div></div>`;
  const symbolHtml = !symbol
    ? ""
    : `<div class="nb-look-col"><span class="nb-pageicon" data-kind="${symbol.kind}" aria-hidden="true">${
        symbol.kind === "emoji" ? `<span class="nb-emoji">${attr(symbol.emoji)}</span>` : `<i class="ti ti-${attr(symbol.name)}"></i>`
      }</span></div>`;
  return `<div class="nb-look" data-book=""${cover ? ' data-cover=""' : ""}${symbol ? ' data-symbol=""' : ""}>${coverHtml}${symbolHtml}</div>`;
};

/** Query results for the reading subject, keyed by the query's one-based source line. */
export const resolveBookQueries = async (params: {
  notebookId: string;
  noteId: string;
  userId: string | null;
  serviceAccountId?: string | null;
  boundNotebookId?: string | null;
  markdown: string;
  bypassAccess?: boolean;
  /** Stops before the next query; a query without a result prints as unavailable. */
  signal?: AbortSignal;
  /**
   * Pages each query on screen, by its source line, a page at most `QUERY_PAGE_SIZE` rows. Without it, as for a PDF,
   * each query returns its first `limit` rows.
   */
  pages?: ReadonlyMap<number, number>;
}): Promise<Map<number, NoteQueryResult>> => {
  const queryResults = new Map<number, NoteQueryResult>();
  // The parser bounds blocks and each resolver bounds rows. Avoid database fan-out.
  for (const query of parseNotebookQueryBlocks(params.markdown).blocks) {
    if (params.signal?.aborted) break;
    queryResults.set(
      query.line,
      await resolveNoteQuery({
        notebookId: params.notebookId,
        noteId: params.noteId,
        userId: params.userId,
        serviceAccountId: params.serviceAccountId,
        boundNotebookId: params.boundNotebookId,
        bypassAccess: params.bypassAccess,
        query,
        ...(params.pages
          ? { page: { offset: ((params.pages.get(query.line) ?? 1) - 1) * queryPageSize(query), size: queryPageSize(query) } }
          : {}),
      }),
    );
  }
  return queryResults;
};

/**
 * The rows of the note's database, keyed by its one-based source line. Whoever calls this has checked that the reader may
 * read the notebook, and with it every note in it. `use` is where they are drawn: a page of Book, the first rows of the
 * open note, or as many as a PDF prints.
 */
export const resolveBookDatabase = async (params: {
  notebookId: string;
  noteId: string;
  markdown: string;
  use: "book" | "editor" | "print";
  pages?: ReadonlyMap<number, number>;
}): Promise<Map<number, DrawnDatabase>> => {
  const [block] = databaseBlocks(params.markdown);
  if (!block) return new Map();
  const limit = { book: DATABASE_PAGE_ROWS, editor: DATABASE_FIRST_ROWS, print: DATABASE_PRINT_ROWS }[params.use];
  const offset = params.use === "book" ? ((params.pages?.get(block.line) ?? 1) - 1) * limit : 0;
  const part = (from: number) =>
    readDatabase(params.notebookId, { notes: { below: params.noteId }, offset: from, limit: Math.min(DATABASE_ROWS_MAX, limit) });
  const page = await part(offset);
  while (page.rows.length < limit && offset + page.rows.length < page.total) {
    const next = await part(offset + page.rows.length);
    if (next.rows.length === 0) break;
    page.rows.push(...next.rows);
  }
  return new Map([[block.line, { ...page, limit }]]);
};

/**
 * Titles of the notes whose headings this note links to, and the attachments it links to, both in the same
 * notebook. One query each, bounded by the distinct links in the note; the reader can already read the notebook.
 */
export const resolveBookReferences = async (
  params: { notebookId: string; markdown: string },
  attachmentMetadata?: readonly attachments.Attachment[],
): Promise<BookReferences> => {
  const headingNoteIds = [...params.markdown.matchAll(/note:\/\/([0-9a-zA-Z]{6})#/g)].map((match) => match[1]!);
  const attachmentIds = attachments.extractIds(params.markdown);
  const [titles, files] = await Promise.all([
    notes.titlesByShortIds({ notebookId: params.notebookId, shortIds: headingNoteIds }),
    attachmentMetadata ?? attachments.listByShortIds({ shortIds: attachmentIds, notebookId: params.notebookId }),
  ]);
  return {
    notes: titles,
    attachments: new Map(files.map((file) => [file.shortId, { filename: file.filename, sizeBytes: file.sizeBytes }])),
  };
};

const renderBookDocument = async (params: {
  notebookId: string;
  notebookShortId: string;
  noteId: string;
  noteShortId: string;
  userId: string;
  locale: string;
  markdown: string;
  linkMode?: "write" | "readonly";
  bypassAccess?: boolean;
  geoCaller?: CapabilityCaller;
  pages?: ReadonlyMap<number, number>;
  /** The beginning of `markdown` whose queries are asked; it ends between two blocks. Without it, all are. */
  queriesIn?: string;
}) => {
  const { markdown } = params;
  const [queryResults, databases, references, mapState] = await Promise.all([
    resolveBookQueries({ ...params, markdown: params.queriesIn ?? markdown }),
    resolveBookDatabase({ ...params, markdown: params.queriesIn ?? markdown, use: params.linkMode ? "editor" : "book" }),
    resolveBookReferences(params),
    notebookMapState(params.markdown, params.geoCaller, params.bypassAccess),
  ]);
  const document = renderNotebookBook({
    markdown,
    notebookId: params.notebookShortId,
    noteId: params.noteShortId,
    locale: params.locale,
    queryResults,
    databases,
    references,
    mapState,
    linkMode: params.linkMode,
  });
  const t = bookRendererMessages.resolve([params.locale]).t;
  const diagnostics = [...queryResults].flatMap(([line, result]) =>
    result.diagnostics.map(({ code }) => ({ line, message: code === "unavailable" ? t.unavailableQuery : t.invalidBlock({ line }) })),
  );
  return { document, diagnostics };
};

/** Drafts are never persisted. Read-only callers can preview only the saved document. */
export const loadBookBlockPreview = async ({
  notebookId: requested,
  permissions,
  ...params
}: {
  permissions: NotebookPermissions;
  notebookId: string;
  notebookShortId: string;
  noteShortId: string;
  userId: string;
  locale: string;
  markdown?: string;
  bypassAccess?: boolean;
  geoCaller?: CapabilityCaller;
  /** Pages the queries as Book and the editor show them; without it, as for an agent, each query returns its `limit`. */
  pages?: ReadonlyMap<number, number>;
}) => {
  const requiredLevel = params.markdown === undefined ? "read" : "write";
  const { context, rule } = permissions;
  const allowed = await context.require(rule, requested, requiredLevel);
  if (!allowed.ok) return { kind: "denied" as const };
  const notebookId = authorizedId(allowed.data, rule, requiredLevel);
  const note = await notes.getWithContentByShortId({ shortId: params.noteShortId });
  if (!note || note.notebookId !== notebookId) return { kind: "not_found" as const };
  if (params.markdown !== undefined && note.lockedAt) return { kind: "denied" as const };
  const markdown = (params.markdown ?? note.contentMd ?? "").replace(/\r\n?/g, "\n");
  const linkMode = params.markdown === undefined ? "readonly" : "write";
  return { kind: "ok" as const, preview: await renderBlockPreview({ ...params, notebookId, noteId: note.id, markdown, linkMode }) };
};

/** A note's blocks as Book draws them for this reader, who may read the note: the caller has checked it. */
const renderBlockPreview = async (params: Parameters<typeof renderBookDocument>[0]) => {
  const { document, diagnostics: queryDiagnostics } = await renderBookDocument(params);
  const t = bookRendererMessages.resolve([params.locale]).t;
  const diagnostics = document.diagnostics.map((diagnostic) => ({
    line: diagnostic.line,
    message: `${t.invalidBlock({ line: diagnostic.line })} ${diagnostic.path}: ${notebookBlockDiagnosticMessage(diagnostic, params.locale)}`,
  }));
  return {
    markdown: params.markdown,
    blocks: document.blocks,
    headings: document.headings.flatMap(({ id, line }) => (line === undefined ? [] : [{ id, line }])),
    diagnostics: [...diagnostics, ...queryDiagnostics],
  };
};

/**
 * The blocks a note opens with (`early-view.ts`), from the note the page has read: the same drawing as
 * `loadBookBlockPreview`, for the same reader. Blocks after `early` stay out, and the editor asks for the rest.
 */
export const loadEarlyBlocks = async (
  proof: Authorized<NotebookPermissions["rule"], "read">,
  rule: NotebookPermissions["rule"],
  { early, ...params }: Omit<Parameters<typeof renderBookDocument>[0], "notebookId" | "queriesIn"> & { early: string },
) => {
  const preview = await renderBlockPreview({ ...params, notebookId: authorizedId(proof, rule, "read"), queriesIn: early });
  const lines = early.split("\n").length;
  const here = <Entry extends { line: number }>(entries: Entry[]) => entries.filter(({ line }) => line <= lines);
  const blocks = here(preview.blocks);
  return {
    preview: { ...preview, blocks, diagnostics: here(preview.diagnostics) },
    complete: extractNotebookDirectiveRanges(params.markdown).every(({ line }) => line <= lines),
  };
};
