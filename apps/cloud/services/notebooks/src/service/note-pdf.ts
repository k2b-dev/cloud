import { geoMapSnapshotFingerprint } from "@k2b/cloud/contracts/geo-snapshot";
import {
  buildPresetPdfHtml,
  type GotenbergConfig,
  GotenbergRenderError,
  MarkdownPdfError,
  type MarkdownPdfTemplateId,
  prepareGeoMapSnapshotAssets,
  type RenderHtmlToPdfResult,
  renderHtmlToPdfWithConfig,
} from "@k2b/cloud/services/pdf";
import { LIGATURE_CLASS, LIGATURES } from "@k2b/editor/markdown/lib/ligatures";
import katexCss from "katex/dist/katex.min.css" with { type: "text" };
import type { PrintedValues } from "../frontend/[id]/_components/head/note-head";
import { type BookImagePlacement, type BookReferences, renderNotebookBook } from "../lib/book-renderer";
import { type NotebookMapImage, notebookMapRevision, parseNotebookMapBlocks } from "../lib/map-blocks";
import type { NoteProperty } from "../lib/note-properties";
import type { NotePdfOmission } from "../lib/pdf-omissions";
import * as attachments from "./attachments";
import { resolveBookQueries, resolveBookReferences } from "./book";
import { NOTE_PDF_PAGE_BOX_MM, type NotePdfImageDependencies, prepareNotePdfImages } from "./note-pdf-images";
import type { NoteQueryResult } from "./note-query";

/**
 * Display ligatures that become arrows or relations (`->` →, `!=` ≠), the
 * Unicode blocks Arrows and Mathematical Operators. The presets' fonts in
 * Gotenberg lack these glyphs: Chromium mixes fallback fonts of different
 * sizes and composes `≠` as `=` plus a slash that runs into the next letter.
 * DejaVu Sans, which Gotenberg ships, draws them all alike. The other
 * ligature symbols (`©`, `…`, `–`) exist in every text font and keep the
 * preset's typeface. `:where()` keeps the rule at zero specificity, so any
 * custom CSS rule that styles these spans still wins.
 */
const SYMBOL_LIGATURE_CSS = `:where(${LIGATURES.filter(({ symbol }) => /[←-⋿]/u.test(symbol))
  .map(({ source }) => `.${LIGATURE_CLASS}[title="${source}"]`)
  .join(", ")}) { font-family: "DejaVu Sans", sans-serif; }`;

/** The text, the line and the room in a cell that each preset gives its own tables (`TEMPLATE_CSS` in @k2b/cloud). */
const PRESET_TABLES: Record<MarkdownPdfTemplateId, { text: string; line: number; pad: string; side: string }> = {
  document: { text: ".94em", line: 1.55, pad: ".5em", side: ".65em" },
  // This preset draws no lines between its columns, so a line takes its place from the room beside the text.
  report: { text: ".9em", line: 1.58, pad: ".55em", side: ".7em - 1px" },
  compact: { text: ".88em", line: 1.38, pad: ".3em", side: ".42em" },
};
/**
 * A table has the lines and the sizes of the editor's grid (text-editor.css in @k2b/ui), in proportion to the preset's text:
 * the grid stands in text of 16px. Where the preset is smaller, its size counts, so that no table takes more of the page than
 * the preset gives it. Tests hold both. Custom CSS for "table", "th" and "td" still wins.
 */
const tablePrintCss = ({ text, line, pad, side }: (typeof PRESET_TABLES)[MarkdownPdfTemplateId]) => `
table:where(.md-table) { width: 100%; font-size: min(15em / 16, ${text}); line-height: min(22 / 15, ${line}); }
:is(th, td):where(.md-table *) { border: 1px solid #e4e4e7; padding: min(7em / 15, ${pad}) min(10em / 15, ${side}); }
th:where(.md-table *) { background: #fcfcfc; font-weight: 600; }
`;

/**
 * Print styles for the Book renderer's note blocks. They use `em` and plain
 * colours so they sit on top of every preset without Cloud's theme tokens.
 * Notices are Markdown info blocks; the shared PDF presets style them.
 */
const NOTE_PRINT_CSS = `
.notebook-map__image { display: block; width: 100%; height: auto; }
.notebook-map { margin: 0 0 1em; break-inside: avoid; }
.notebook-map__header { display: flex; align-items: baseline; flex-wrap: wrap; gap: .75em; font-weight: 600; }
.notebook-map__pins { margin: .4em 0; padding-left: 1.5em; }
.notebook-map__pin { margin: .3em 0; }
.notebook-map__number { display: none; }
.notebook-map__name { margin-right: .5em; }
.notebook-map__source, .notebook-map__summary { font-size: .85em; color: #475569; }

.md-block-handle { display: block; margin: .5em 0 .25em; color: #45454e; font-size: .8125em; font-weight: 600; line-height: 1.4; }
.md-data-block { margin: 0 0 1em; break-inside: avoid; }
.md-data-grid { display: grid; grid-template-columns: minmax(7em, max-content) minmax(0, 1fr); margin: 0; border: 1px solid #cbd5e1; border-radius: 4px; }
.md-data-row { display: contents; }
.md-data-key, .md-data-value { margin: 0; padding: .35em .6em; }
.md-data-row:not(:last-child) > * { border-bottom: 1px solid #e2e8f0; }
.md-data-key { background: #f8fafc; font-weight: 600; }
.md-data-chip { display: inline-block; padding: 0 .35em; border-radius: 3px; background: #eff6ff; color: #1d4ed8; }
/* The editor and Book use the same ordered-list label cycle. */
ol ol { list-style-type: lower-alpha; }
ol ol ol { list-style-type: lower-roman; }
ol ol ol ol { list-style-type: decimal; }
ol ol ol ol ol { list-style-type: lower-alpha; }
ol ol ol ol ol ol { list-style-type: lower-roman; }
.notebook-book-toc ol { padding-left: 0; list-style: none; }
.notebook-book-toc li[data-depth="2"] { padding-left: 1.2em; }
.notebook-book-toc li[data-depth="3"] { padding-left: 2.4em; }
.notebook-book-toc li[data-depth="4"], .notebook-book-toc li[data-depth="5"], .notebook-book-toc li[data-depth="6"] { padding-left: 3.6em; }
/* A tag as on the screen (styles/tag.port.css), with the light colours of the theme. */
.nb-tag { --nb-tag-ink: #047857; display: inline-block; padding: 0 .5em 0 .43em; border-radius: 3px; background: color-mix(in srgb, var(--nb-tag-ink) 10%, white); color: var(--nb-tag-ink); font-size: .875em; font-weight: 500; line-height: 1.6; text-decoration: none; }
.nb-tag[data-tone="1"] { --nb-tag-ink: #1d4ed8; }
.nb-tag[data-tone="2"] { --nb-tag-ink: #8e1b6f; }
.nb-tag[data-tone="3"] { --nb-tag-ink: #92400e; }
.nb-tag > i { margin-right: 1px; font-style: normal; opacity: .6; }
i.ti { display: none; }
.notebook-book-diagnostic { padding: .5em .8em; border-radius: 4px; background: #f1f5f9; color: #475569; }
.notebook-book-empty, .notebook-book-mermaid figcaption { color: #64748b; }
.notebook-book-mermaid { margin: 0 0 1em; }
.notebook-book-mermaid figcaption { margin-bottom: .3em; font-size: .85em; }
.notebook-book-chart { margin: 0 0 1em; color: #0f172a; break-inside: avoid; }
.notebook-book-chart__title { display: block; font-weight: 600; }
.notebook-book-chart__subtitle { display: block; color: #475569; }
.notebook-book-chart, .notebook-book-chart .stdlib-chart { --stdlib-chart-c1:#3b82f6; --stdlib-chart-c2:#10b981; --stdlib-chart-c3:#f59e0b; --stdlib-chart-c4:#8b5cf6; --stdlib-chart-c5:#ec4899; --stdlib-chart-c6:#06b6d4; --stdlib-chart-c7:#84cc16; --stdlib-chart-c8:#f97316; }
.notebook-book-chart .k2b-chart__svg { width:100%; aspect-ratio: 480 / 280; }
/* A single number or a round chart needs no page width; a smaller box keeps the drawing's proportions. */
.notebook-book-chart[data-kind="stat"] .k2b-chart__svg { max-width: 20em; }
.notebook-book-chart:is([data-kind="pie"], [data-kind="donut"]) .k2b-chart__svg { max-width: 30em; }
.notebook-book-chart svg { display: block; width: 100%; height: 100%; }
.notebook-book-chart .k2b-chart-legend { display: flex; flex-wrap: wrap; gap: .4em 1em; padding: 0; list-style: none; color: #334155; }
.notebook-book-chart .k2b-chart-legend__swatch { display: inline-block; width: .8em; height: .8em; margin-right: .3em; background: var(--k2b-chart-legend-color); }
.md-align-right { display: block; text-align: right; font-variant-numeric: tabular-nums; }
.md-align-center { display: block; text-align: center; }
.md-table-total-row td { font-weight: 600; }
.md-table-progress-track { display: inline-block; width: 4em; height: .45em; margin-right: .4em; overflow: hidden; border-radius: 999px; background: #e2e8f0; vertical-align: middle; }
.md-table-progress-fill { display: block; height: 100%; background: #2563eb; }
.md-formula-error { color: #b91c1c; }
.hl-comment { color: #64748b; font-style: italic; }
.hl-keyword { color: #7c3aed; font-weight: 600; }
.hl-string { color: #047857; }
.hl-number { color: #b45309; }
.hl-variable { color: #0369a1; }
.hl-operator { color: #52525b; }
${SYMBOL_LIGATURE_CSS}
`;

// Note PDFs ship no KaTeX font files, so KaTeX's layout rules apply with the fallback serif.
const KATEX_PRINT_CSS = katexCss.replace(/@font-face\s*\{[^}]*\}/g, "");

export type NotePdfHtmlInput = {
  markdown: string;
  notebookShortId: string;
  /** Canonical public Cloud origin from app.url, never the upstream request URL. */
  publicOrigin: string;
  /** The exported note; links to it jump within the PDF. */
  noteShortId?: string;
  locale: string;
  templateId?: MarkdownPdfTemplateId;
  customCss?: string;
  queryResults?: ReadonlyMap<number, NoteQueryResult>;
  references?: BookReferences;
  mapImages?: ReadonlyMap<number, NotebookMapImage>;
  /** The notebook's properties; those with a value are printed under the title. */
  properties?: readonly NoteProperty[];
} & Partial<PrintedValues>;

/** The reader's Book rendering of a note inside the chosen print preset. */
export const buildNotePdfHtml = (
  input: NotePdfHtmlInput,
): { html: string; omissions: NotePdfOmission[]; images: BookImagePlacement[]; preset: MarkdownPdfTemplateId } => {
  if (!input.markdown.trim()) throw new MarkdownPdfError("bad_input", "Markdown must not be empty.", "markdown_empty");
  // Custom CSS without a preset prints on the document page box, like buildPresetPdfHtml.
  const preset = input.templateId ?? "document";
  const { html, omissions, images } = renderNotebookBook({
    markdown: input.markdown,
    notebookId: input.notebookShortId,
    noteId: input.noteShortId,
    locale: input.locale,
    queryResults: input.queryResults,
    references: input.references,
    print: true,
    mapImages: input.mapImages,
    publicOrigin: input.publicOrigin,
    properties: input.properties,
    nameOf: input.nameOf,
    facts: input.facts,
  });
  const noteCss = tablePrintCss(PRESET_TABLES[preset]) + NOTE_PRINT_CSS;
  const css = html.includes("notebook-book-math") ? `${noteCss}\n${KATEX_PRINT_CSS}` : noteCss;
  const imageCss = `.notebook-book-image { max-width: 100%; height: auto; max-height: ${NOTE_PDF_PAGE_BOX_MM[preset].height}mm; object-fit: contain; }
.notebook-book-image-missing { display: inline-block; box-sizing: border-box; max-width: 100%; padding: .5em .75em; border: 1px dashed #94a3b8; border-radius: 4px; color: #475569; font-style: italic; font-size: .9em; line-height: 1.4; vertical-align: middle; }`;
  // Table wrapping inserts <wbr> into long runs in cells. Each image slot is
  // isolated first, so neither the slot nor the text beside it counts as one
  // run, and rejoined afterwards, so preparation finds every token intact.
  const prefix = images[0]?.token.replace(/\d+END$/, "");
  const isolated = prefix ? html.replace(new RegExp(`${prefix}\\d+END`, "g"), "<wbr>$&<wbr>") : html;
  let document = buildPresetPdfHtml({
    html: isolated,
    templateId: input.templateId,
    customCss: input.customCss,
    css: `${css}\n${imageCss}`,
  });
  if (prefix) {
    const loose = Array.from(prefix, (character) => character.replace(/\W/gu, "\\$&")).join("(?:<wbr>)?");
    const slots = new RegExp(`<wbr>${loose}(?:(?:<wbr>)?\\d)+(?:<wbr>)?E(?:<wbr>)?N(?:<wbr>)?D<wbr>`, "g");
    document = document.replace(slots, (slot) => slot.replaceAll("<wbr>", ""));
  }
  return {
    html: document,
    omissions,
    images,
    preset,
  };
};

/** Each preparation/render phase fits under the request's 240 s idle ceiling, with 10 s headroom. */
export const notePdfPhaseMs = (config: GotenbergConfig) => Math.min(config.timeoutMs, 115_000);

/** Render the caller's note snapshot as PDF, with query blocks resolved for the caller's access subject. */
export const renderNotePdf = async (
  params: Omit<NotePdfHtmlInput, "queryResults" | "references"> & {
    notebookId: string;
    noteId: string;
    userId: string | null;
    serviceAccountId: string | null;
    boundNotebookId: string | null;
    bypassAccess?: boolean;
    title: string;
  },
  options: {
    signal?: AbortSignal;
    config: GotenbergConfig;
    /** `notebooks.max_attachment_size_mb` in bytes: larger attachments are not loaded. */
    maxAttachmentBytes: number;
    imageDependencies?: Partial<NotePdfImageDependencies>;
    mapSnapshots?: FormData;
  },
): Promise<RenderHtmlToPdfResult & { omissions: NotePdfOmission[] }> => {
  const { config, maxAttachmentBytes } = options;
  // Without a renderer, loading attachments and running image workers would only hold their slots.
  if (!config.url.trim()) throw new GotenbergRenderError("not_configured", "Gotenberg URL is not configured.");
  const phaseMs = notePdfPhaseMs(config);
  const deadline = Date.now() + phaseMs;
  const preparation = new AbortController();
  const timer = setTimeout(() => preparation.abort(), phaseMs);
  const signal = options.signal ? AbortSignal.any([options.signal, preparation.signal]) : preparation.signal;
  const list = options.imageDependencies?.list ?? attachments.listByShortIds;
  // Started work finishes before the route releases its conversion slot; the signal only stops the next step.
  const closed = () => {
    if (options.signal?.aborted) throw new GotenbergRenderError("timeout", "Note PDF preparation aborted.");
  };
  try {
    closed();
    const requestedAttachmentIds = new Set(attachments.extractIds(params.markdown));
    const [queryResults, attachmentMetadata] = await Promise.all([
      resolveBookQueries({ ...params, signal }),
      list({
        shortIds: [...requestedAttachmentIds],
        notebookId: params.notebookId,
      }),
    ]);
    closed();
    const references = await resolveBookReferences(params, attachmentMetadata);
    closed();
    const mapBlocks = parseNotebookMapBlocks(params.markdown).blocks;
    // Like the existing PDF route, this exports an authorized caller's current, potentially unsaved text.
    // Bind uploads to that exact export snapshot; never store client pixels or reuse them for another actor.
    const mapAssets = options.mapSnapshots
      ? await prepareGeoMapSnapshotAssets(
          options.mapSnapshots,
          {
            revision: await notebookMapRevision(params.markdown),
            maps: await Promise.all(
              mapBlocks.map(async (block) => ({ id: `line-${block.line}`, fingerprint: await geoMapSnapshotFingerprint(block.document) })),
            ),
            maxBytes: config.maxHtmlBytes,
          },
          { signal, timeoutMs: Math.max(1, deadline - Date.now()) },
        )
      : [];
    const mapImages = new Map<number, NotebookMapImage>(
      mapAssets.map((asset) => [Number(asset.id.slice(5)), { src: asset.name, width: asset.width, height: asset.height }]),
    );
    const built = buildNotePdfHtml({ ...params, queryResults, references, mapImages });
    const mapBytes = mapAssets.reduce((sum, asset) => sum + asset.data.size, 0);
    const prepared = await prepareNotePdfImages(
      {
        ...built,
        notebookId: params.notebookId,
        maxHtmlBytes: config.maxHtmlBytes - mapBytes,
        maxAttachmentBytes,
        deadline,
        signal,
        locale: params.locale,
      },
      {
        ...options.imageDependencies,
        // The raw-text scan misses escaped forms such as `attach\://…` that Markdown still parses; load only those.
        list: async ({ shortIds, notebookId }) => {
          const unrequested = shortIds.filter((id) => !requestedAttachmentIds.has(id));
          return unrequested.length ? [...attachmentMetadata, ...(await list({ shortIds: unrequested, notebookId }))] : attachmentMetadata;
        },
      },
    );
    closed();
    clearTimeout(timer);
    return {
      ...(await renderHtmlToPdfWithConfig(
        { html: prepared.html, title: params.title, assets: [...prepared.assets, ...mapAssets.map(({ name, data }) => ({ name, data }))] },
        { ...config, timeoutMs: phaseMs },
        { signal: options.signal },
      )),
      omissions: prepared.omissions,
    };
  } finally {
    clearTimeout(timer);
  }
};
