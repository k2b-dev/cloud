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
import { type BookImagePlacement, type BookReferences, renderNotebookBook } from "../lib/book-renderer";
import { type NotebookMapImage, notebookMapRevision, parseNotebookMapBlocks } from "../lib/map-blocks";
import { type NoteLook, parseNoteIcon } from "../lib/note-appearance";
import { noteLookHtml } from "../lib/note-look-html";
import type { NoteProperty } from "../lib/note-properties";
import type { NotePdfOmission } from "../lib/pdf-omissions";
import * as attachments from "./attachments";
import { resolveBookQueries, resolveBookReferences } from "./book";
import { NOTE_PDF_PAGE_BOX_MM, type NotePdfImageDependencies, prepareNotePdfImages } from "./note-pdf-images";
import type { NoteQueryResult } from "./note-query";
import { printSign } from "./print-sign";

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
a.notebook-book-tag { color: #047857; text-decoration: none; }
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
.md-align-right { display: block; text-align: right; }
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
/* What stands above the title, as the note's page shows it (note-look.port.css). */
.nb-look { display: flow-root; margin-bottom: 18px; }
.nb-look .nb-cover { height: 196px; overflow: hidden; print-color-adjust: exact; }
.nb-look .nb-cover .notebook-book-image { display: block; width: 100%; height: 100%; max-height: none; object-fit: cover; }
.nb-look .nb-pageicon { position: relative; display: block; width: fit-content; margin-left: -4px; padding: 4px; font-size: 44px; line-height: 1; }
.nb-look[data-cover] .nb-pageicon { margin-top: -38px; font-size: 68px; }
.nb-look .nb-pageicon svg { display: block; box-sizing: border-box; width: 44px; height: 44px; padding: 9px; border-radius: 22%; background: #faf3e6; color: #854d0e; print-color-adjust: exact; }
.nb-look[data-cover] .nb-pageicon svg { width: 68px; height: 68px; padding: 14px; box-shadow: 0 0 0 3px #fff; }
.nb-look + h1 { margin-top: 0; }
.nb-cover[data-value="app"] { background: linear-gradient(120deg, #f1e1be, #faf3e6); }
.nb-cover[data-value="sky"] { background: linear-gradient(120deg, #bae6fd, #e0f2fe); }
.nb-cover[data-value="green"] { background: linear-gradient(120deg, #bbf7d0, #ecfdf5); }
.nb-cover[data-value="rose"] { background: linear-gradient(120deg, #fecdd3, #fff1f2); }
.nb-cover[data-value="gray"] { background: #e4e4e7; }
.nb-cover[data-value="violet"] { background: linear-gradient(120deg, #c4b5fd, #f5f3ff); }
.nb-cover[data-value="amber"] { background: linear-gradient(120deg, #fde68a, #fb923c); }
.nb-cover[data-value="night"] { background: linear-gradient(120deg, #0f172a, #334155); }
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
  /** The symbol and the cover of the note, printed above its title. */
  look?: NoteLook;
  /** The drawing of its sign (`printSign`); without one, a sign is left out. */
  sign?: string | null;
};

/** The reader's Book rendering of a note inside the chosen print preset. */
export const buildNotePdfHtml = (
  input: NotePdfHtmlInput,
): { html: string; omissions: NotePdfOmission[]; images: BookImagePlacement[]; preset: MarkdownPdfTemplateId } => {
  if (!input.markdown.trim()) throw new MarkdownPdfError("bad_input", "Markdown must not be empty.", "markdown_empty");
  // Custom CSS without a preset prints on the document page box, like buildPresetPdfHtml.
  const preset = input.templateId ?? "document";
  const book = renderNotebookBook({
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
  });
  const { omissions } = book;
  const { look } = input;
  const cover: BookImagePlacement | null =
    look?.cover?.kind === "image"
      ? {
          // a slot like those of the text, which count from 0
          token: `${book.images[0]?.token.replace(/\d+END$/, "") ?? `NOTEBOOKCOVERSLOT${crypto.randomUUID().replaceAll("-", "")}IMAGE`}${book.images.length + 1_000_000}END`,
          href: `attach://${look.cover.value}`,
          alt: "",
          title: null,
          width: null,
          height: null,
          omissionIndex: 0,
        }
      : null;
  const images = cover ? [cover, ...book.images] : book.images;
  const prints = look && (parseNoteIcon(look.icon)?.kind !== "sign" || input.sign) ? look : look && { ...look, icon: null };
  const html = (prints ? noteLookHtml(prints, { image: () => cover?.token ?? "", sign: () => input.sign ?? "" }) : "") + book.html;
  const css = html.includes("notebook-book-math") ? `${NOTE_PRINT_CSS}\n${KATEX_PRINT_CSS}` : NOTE_PRINT_CSS;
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
    const symbol = parseNoteIcon(params.look?.icon);
    const sign = symbol?.kind === "sign" ? await printSign(symbol.name) : null;
    const built = buildNotePdfHtml({ ...params, queryResults, references, mapImages, sign });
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
