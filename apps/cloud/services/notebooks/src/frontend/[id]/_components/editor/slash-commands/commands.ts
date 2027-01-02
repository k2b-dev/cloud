import { startCompletion } from "@codemirror/autocomplete";
import type { EditorView } from "@codemirror/view";
import { serializeGeoDocument } from "@k2b/cloud/geo/document";
import { setListKind } from "@k2b/editor/markdown";
import { crypto as stdCrypto } from "@k2b/stdlib";
import { notebookMapMessages } from "../../../../../lib/map-messages";
import { openNoteSearchPrompt } from "../../search/openNoteSearchPrompt";
import { openAttachmentPicker } from "../AttachmentPicker";
import {
  insertAtCursor,
  insertBlock,
  insertCallout,
  insertCodeBlock,
  insertDataBlock,
  insertLink,
  insertTable,
  setHeadingLevel,
  toggleQuote,
} from "../editor-actions";
import { applyPageTemplateById, pickPageTemplate } from "../page-templates";
import { slashCommandMessages } from "./messages";
import type { SlashCommand, SlashCommandContext, SlashCommandStep } from "./types";

// =============================================================================
// Lorem-ipsum paragraphs — used by /lorem<N>
// =============================================================================

/**
 * Hand-picked variety of latin-style filler paragraphs. We cycle
 * through them when the user requests N paragraphs so the output
 * has natural variation instead of N copies of the same string.
 *
 * Each paragraph is one line — markdown renders successive
 * paragraphs as separate blocks when separated by a blank line,
 * which is what the /lorem<N> emitter outputs.
 */
const LOREM_PARAGRAPHS: string[] = [
  "Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore et dolore magna aliqua.",
  "Ut enim ad minim veniam, quis nostrud exercitation ullamco laboris nisi ut aliquip ex ea commodo consequat.",
  "Duis aute irure dolor in reprehenderit in voluptate velit esse cillum dolore eu fugiat nulla pariatur.",
  "Excepteur sint occaecat cupidatat non proident, sunt in culpa qui officia deserunt mollit anim id est laborum.",
  "Sed ut perspiciatis unde omnis iste natus error sit voluptatem accusantium doloremque laudantium, totam rem aperiam.",
  "Eaque ipsa quae ab illo inventore veritatis et quasi architecto beatae vitae dicta sunt explicabo.",
  "Nemo enim ipsam voluptatem quia voluptas sit aspernatur aut odit aut fugit, sed quia consequuntur magni dolores.",
  "Neque porro quisquam est, qui dolorem ipsum quia dolor sit amet, consectetur, adipisci velit, sed quia non numquam.",
];

/** Build a lorem block. N paragraphs, joined by blank lines so
 *  markdown renders them as separate `<p>` elements. Cycles through
 *  the registry so 12 paragraphs reuse the same 8 with a wrap. */
const buildLorem = (n: number): string => {
  const clamped = Math.max(1, Math.min(20, Math.floor(n)));
  return Array.from({ length: clamped }, (_, i) => LOREM_PARAGRAPHS[i % LOREM_PARAGRAPHS.length]).join("\n\n");
};

// =============================================================================
// Date / time formatters — used by /now, /date, /time, /tomorrow, /yesterday
// =============================================================================

/** Two-digit pad. */
const pad = (n: number): string => n.toString().padStart(2, "0");

/** `YYYY-MM-DD` in the user's local timezone — same format as the
 *  rest of the app's plain-text date displays, ISO-friendly. */
const formatDate = (d: Date): string => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** `HH:MM` in the user's local timezone — 24-hour. */
const formatTime = (d: Date): string => `${pad(d.getHours())}:${pad(d.getMinutes())}`;

/** Combined: `YYYY-MM-DD HH:MM`. */
const formatDateTime = (d: Date): string => `${formatDate(d)} ${formatTime(d)}`;

/** How many items `/list5` asks for; one for the bare name. */
const count = (params: RegExpMatchArray | undefined, most: number) =>
  params ? Math.max(1, Math.min(most, Number.parseInt(params[1]!, 10))) : 1;

const dayFromToday = (days: number) => {
  const day = new Date();
  day.setDate(day.getDate() + days);
  return formatDate(day);
};

/** Puts `start` at the caret and opens the list that belongs to it, after the insertion has settled. */
const openList = (view: EditorView, start: string) => {
  insertAtCursor(view, start);
  queueMicrotask(() => startCompletion(view));
};

/** A chart that works at once. Its title says that the numbers are examples. */
const exampleChart = (ctx: SlashCommandContext) => {
  const { t } = slashCommandMessages.resolve(ctx.locale ? [ctx.locale] : []);
  const rows = t.chartMonths.split(", ").map((month, index) => `  - [${month}, ${[12, 18, 9, 24][index]}]`);
  return [
    ":::chart",
    "type: bar",
    // Quoted, because the words hold a colon.
    `title: "${t.chartTitle}"`,
    `columns: [${t.chartLabel}, ${t.chartValue}]`,
    "rows:",
    ...rows,
    `x: ${t.chartLabel}`,
    `y: ${t.chartValue}`,
    ":::",
  ].join("\n");
};

const heading = (level: 1 | 2 | 3 | 4 | 5 | 6, group: SlashCommand["group"], aliases: string[] = []): SlashCommand => ({
  name: `h${level}`,
  icon: `ti-h-${level}`,
  group,
  aliases: [`heading${level}`, `überschrift${level}`, ...aliases],
  shortcut: level <= 3 ? `Mod-Shift-${level}` : undefined,
  run: (view) => setHeadingLevel(view, level),
});

/**
 * The entries of the menu after "/" and of the plus in the bar, in their order: the most used group first, and in each
 * group the most used entry. A new entry also needs its words in `messages.ts`.
 *
 * A word that finds an entry is a promise: people type it without looking. Never take one away.
 */
export const slashCommands: (SlashCommand | SlashCommandStep)[] = [
  // ── Basics ──────────────────────────────────────────────
  {
    name: "table",
    icon: "ti-table",
    group: "basics",
    aliases: ["tabelle"],
    // `/table<R>x<C>` inserts the table at once; the bare name opens the shared size picker.
    params: /^(\d+)x(\d+)$/,
    run: (view, ctx, params) => {
      if (params) return insertTable(view, { rows: Number.parseInt(params[1]!, 10), cols: Number.parseInt(params[2]!, 10) }, ctx.locale);
      // After the menu that ran this has closed and handed back the focus.
      if (!view.state.readOnly) queueMicrotask(() => ctx.openTablePicker());
    },
  },
  {
    name: "todo",
    icon: "ti-checklist",
    group: "basics",
    aliases: ["checkbox", "task", "tasks", "checklist", "aufgabe", "aufgaben", "aufgabenliste"],
    params: /^(\d+)$/,
    shortcut: "Mod-Shift-9",
    run: (view, _ctx, params) => void setListKind("task", count(params, 50))(view),
  },
  {
    name: "list",
    icon: "ti-list",
    group: "basics",
    aliases: ["bullet", "ul", "unordered", "liste", "aufzählung"],
    params: /^(\d+)$/,
    shortcut: "Mod-Shift-8",
    run: (view, _ctx, params) => void setListKind("bullet", count(params, 50))(view),
  },
  {
    name: "numbered",
    icon: "ti-list-numbers",
    group: "basics",
    aliases: ["ol", "ordered", "enumerate", "nummeriert", "nummerierte"],
    params: /^(\d+)$/,
    shortcut: "Mod-Shift-7",
    run: (view, _ctx, params) => void setListKind("ordered", count(params, 50))(view),
  },
  heading(1, "basics", ["title", "titel"]),
  heading(2, "basics", ["subtitle", "untertitel"]),
  heading(3, "basics"),
  {
    name: "quote",
    icon: "ti-quote",
    group: "basics",
    aliases: ["blockquote", "citation", "zitat"],
    run: (view) => toggleQuote(view),
  },
  {
    name: "divider",
    icon: "ti-minus",
    group: "basics",
    aliases: ["hr", "separator", "rule", "horizontal", "trennlinie"],
    run: (view) => insertBlock(view, "---"),
  },

  // ── Files and links ─────────────────────────────────────
  {
    name: "upload",
    icon: "ti-upload",
    group: "links",
    aliases: ["new-file", "new-attachment", "hochladen"],
    inline: true,
    run: (_view, ctx) => openAttachmentPicker(ctx.notebookId, ctx.locale),
  },
  {
    name: "file",
    icon: "ti-paperclip",
    group: "links",
    aliases: [
      "image",
      "photo",
      "picture",
      "img",
      "pic",
      "attach",
      "attachment",
      "media",
      "ref-file",
      "reference",
      "referencefile",
      "referenzieren",
      "datei",
      "bild",
      "foto",
      "anhang",
    ],
    inline: true,
    run: (view) => openList(view, "![["),
  },
  {
    name: "note",
    icon: "ti-connection",
    group: "links",
    aliases: ["wikilink", "crosslink", "wiki", "ref", "link2note", "notiz", "verlinken"],
    shortcut: "Mod-Alt-k",
    inline: true,
    run: (view) => openList(view, "[["),
  },
  {
    name: "link",
    icon: "ti-world",
    group: "links",
    aliases: ["url", "href", "hyperlink", "weblink"],
    shortcut: "Mod-k",
    inline: true,
    run: (view, ctx) => {
      if (!ctx.linkInCell?.()) return insertLink(view, ctx.locale);
    },
  },
  {
    name: "tag",
    icon: "ti-hash",
    group: "links",
    aliases: ["tags", "label", "category", "hashtag", "schlagwort"],
    inline: true,
    run: (view) => openList(view, "#"),
  },

  // ── Overviews and numbers ───────────────────────────────
  {
    name: "contents",
    icon: "ti-list-tree",
    group: "overviews",
    aliases: ["toc", "outline", "inhalt", "inhaltsverzeichnis", "gliederung"],
    run: (view) => insertBlock(view, ":::toc\n:::"),
  },
  {
    name: "subnotes",
    icon: "ti-list-details",
    group: "overviews",
    aliases: ["notes", "notelist", "children", "unternotizen", "notizen", "notizliste"],
    run: (view) => insertBlock(view, ":::query\nsource: notes\nscope: children\nsort:\n  field: $title\n  direction: asc\n:::"),
  },
  {
    name: "chart",
    icon: "ti-chart-bar",
    group: "overviews",
    aliases: ["bars", "statistics", "diagramm", "balkendiagramm", "statistik"],
    run: (view, ctx) => insertBlock(view, exampleChart(ctx)),
  },
  {
    name: "map",
    icon: "ti-map-2",
    group: "overviews",
    aliases: ["karte"],
    run: (view, ctx) => {
      const title = notebookMapMessages.resolve(ctx.locale ? [ctx.locale] : []).t.map;
      insertBlock(view, serializeGeoDocument({ version: 1, title, pins: [] }));
    },
  },
  {
    name: "data",
    icon: "ti-database",
    group: "overviews",
    aliases: ["dataset", "properties", "kv", "attrs", "datablock", "daten", "datenblock", "eigenschaften"],
    run: (view) => insertDataBlock(view),
  },

  // ── Callouts ────────────────────────────────────────────
  {
    name: "callout",
    icon: "ti-chevron-right",
    group: "callouts",
    aliases: ["notice", "box", "hinweis"],
    run: (view) => insertCallout(view, "note"),
  },
  {
    name: "info",
    icon: "ti-info-circle",
    group: "callouts",
    aliases: ["tip", "hint", "information", "tipp"],
    run: (view) => insertCallout(view, "info"),
  },
  {
    name: "success",
    icon: "ti-check",
    group: "callouts",
    aliases: ["ok", "done", "erfolg"],
    run: (view) => insertCallout(view, "success"),
  },
  {
    name: "warning",
    icon: "ti-alert-circle",
    group: "callouts",
    aliases: ["warn", "caution", "alert", "warnung"],
    run: (view) => insertCallout(view, "warning"),
  },
  {
    name: "danger",
    icon: "ti-alert-hexagon",
    group: "callouts",
    aliases: ["error", "critical", "fail", "gefahr"],
    run: (view) => insertCallout(view, "danger"),
  },

  // ── Code and formulas ───────────────────────────────────
  { name: "code", icon: "ti-code-plus", group: "technical", aliases: ["codeblock", "pre", "snippet"], languages: true },
  {
    name: "math",
    icon: "ti-math-integral",
    group: "technical",
    aliases: ["katex", "tex", "latex", "formula", "equation", "mathblock", "formel", "mathematikblock"],
    run: (view) => insertCodeBlock(view, { language: "math", body: "E = mc^2" }),
  },
  {
    name: "mermaid",
    icon: "ti-binary-tree",
    group: "technical",
    aliases: ["diagram", "graph", "flowchart", "mermaiddiagramm", "ablaufdiagramm"],
    run: (view) => insertCodeBlock(view, { language: "mermaid", body: "graph TD\n  A[Start] --> B[End]" }),
  },

  // ── Date and time ───────────────────────────────────────
  // Plain `YYYY-MM-DD` and `HH:MM` read the same in every viewer, search and export, in the person's own time zone.
  {
    name: "date",
    icon: "ti-calendar",
    group: "dates",
    aliases: ["today", "heute", "heutiges", "datum"],
    inline: true,
    run: (view) => insertAtCursor(view, dayFromToday(0)),
  },
  {
    name: "time",
    icon: "ti-clock-hour-4",
    group: "dates",
    aliases: ["current", "aktuelle", "uhrzeit"],
    inline: true,
    run: (view) => insertAtCursor(view, formatTime(new Date())),
  },
  {
    name: "now",
    icon: "ti-clock",
    group: "dates",
    aliases: ["timestamp", "datetime", "jetzt", "zeitstempel"],
    inline: true,
    run: (view) => insertAtCursor(view, formatDateTime(new Date())),
  },
  {
    name: "tomorrow",
    icon: "ti-calendar-plus",
    group: "dates",
    aliases: ["nextday", "morgen", "morgiges"],
    inline: true,
    run: (view) => insertAtCursor(view, dayFromToday(1)),
  },
  {
    name: "yesterday",
    icon: "ti-calendar-minus",
    group: "dates",
    aliases: ["prevday", "gestern", "gestriges"],
    inline: true,
    run: (view) => insertAtCursor(view, dayFromToday(-1)),
  },

  // ── More ────────────────────────────────────────────────
  {
    name: "template",
    icon: "ti-template",
    group: "more",
    aliases: ["vorlage", "templates", "vorlagen"],
    run: async (view, ctx) => {
      const template = await pickPageTemplate(ctx.notebookId, ctx.locale);
      if (template) await applyPageTemplateById(view, ctx.notebookId, template, ctx.locale);
    },
  },
  {
    name: "switch",
    icon: "ti-arrows-right-left",
    group: "more",
    aliases: ["goto", "jump", "open", "nav", "wechseln"],
    inline: true,
    run: (_view, ctx) => void openNoteSearchPrompt(ctx.notebookId, ctx.notebookName),
  },
  heading(4, "more"),
  heading(5, "more"),
  heading(6, "more"),
  {
    name: "id",
    icon: "ti-id-badge-2",
    group: "more",
    aliases: ["shortid", "readableid", "lesbare"],
    inline: true,
    run: (view) => insertAtCursor(view, stdCrypto.common.readableId()),
  },
  {
    name: "uuid",
    icon: "ti-fingerprint",
    group: "more",
    aliases: ["guid"],
    inline: true,
    run: (view) => insertAtCursor(view, crypto.randomUUID()),
  },
  {
    name: "lorem",
    icon: "ti-blockquote",
    group: "more",
    aliases: ["placeholder", "ipsum", "filler", "blindtext", "platzhalter"],
    params: /^(\d+)$/,
    run: (view, _ctx, params) => insertAtCursor(view, buildLorem(count(params, 20))),
  },
];
