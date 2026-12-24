import type { CapabilityResourceColor } from "@k2b/cloud/contracts";
import type { Row } from "../../../engine/base";
import { type Field, scaleOf, type Table } from "../../../engine/model";
import { baseColor } from "../bases/identity";
import { type CalendarEntry, dayOf } from "../calendar/calendar-model";
import { decimalText } from "../exact";
import { fileHref } from "../file-href";
import { v2Paths } from "../paths";
import { choiceTone, fileName } from "../record-values";
import type { TileRecord } from "../tiles/tiles-model";
import type { V2Display } from "./view-model";
import { momentOf } from "./week";

/**
 * Records of a page as a view shows them: tiles and calendar entries with every value already in the page's words.
 * The server renders the first page with it, the island the pages after; both read the same engine rows.
 */

export type RecordsContext = {
  baseId: string;
  table: Table;
  display: V2Display;
  locale: string;
  /** Titles of the records the page's references point to, by field and record id (`Page.titles`). */
  titles: Record<string, Record<string, string>>;
  /** Names of the people the page's records name. */
  people: Record<string, { name: string }>;
};

/** The grey of a calendar entry whose choice has no colour of its own. */
const NO_CHOICE = "#71717a";
/** Quiet tones a picture stands in with until its file shows (the mockup's plain areas "stand for photos"). */
const PICTURE_TONES = ["#64748b", "#78716c", "#334155", "#57534e", "#475569", "#44403c"];

const fieldOf = (t: Table, name: string | null) => (name ? t.fields.find((f) => f.name === name) : undefined);

/** A scaled integer as the exact decimal text it stands for ("2490", 2 → "24.90"). */
const unscaled = (value: number, scale: number) => {
  const digits = String(Math.abs(Math.trunc(value))).padStart(scale + 1, "0");
  const text = scale ? `${digits.slice(0, -scale)}.${digits.slice(-scale)}` : digits;
  return value < 0 ? `-${text}` : text;
};

/** A day ("2026-12-03") or a moment ("2026-12-03T09:15:00Z") as the page writes it. */
const dateText = (value: string, locale: string) =>
  value.length <= 10
    ? new Intl.DateTimeFormat(locale, { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "UTC" }).format(
        new Date(`${value}T00:00:00Z`),
      )
    : new Intl.DateTimeFormat(locale, { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(
        new Date(value),
      );

/** A field's value in the page's words; empty when the record has none. Lists and files have no one-line text. */
export function valueText(f: Field, value: unknown, ctx: RecordsContext): string {
  if (value === null || value === undefined || value === "") return "";
  switch (f.type) {
    case "integer":
      return typeof value === "number" ? value.toLocaleString(ctx.locale) : String(value);
    case "decimal":
    case "money":
    case "sum":
    case "refsum": {
      if (typeof value !== "number") return String(value);
      const currency = f.type === "money" ? f.currency : f.type === "sum" || f.type === "refsum" ? f.currency : undefined;
      const text = decimalText(unscaled(value, scaleOf(f)), ctx.locale, currency);
      return f.type === "decimal" && f.unit ? `${text} ${f.unit}` : text;
    }
    case "date":
      return dateText(String(value), ctx.locale);
    case "boolean":
      return value === true ? "✓" : "";
    case "reference":
      return ctx.titles[f.name]?.[String(value)] ?? `#${String(value)}`;
    case "person":
      return (Array.isArray(value) ? value : [value])
        .map((id) => ctx.people[String(id)]?.name ?? "")
        .filter(Boolean)
        .join(", ");
    case "list":
    case "file":
    case "app":
      return "";
    default:
      return String(value);
  }
}

/**
 * A record's name: its display title in the page's words, a reference as the referenced record's title (`Page.titles`,
 * read with the page). Without one, or with a reference whose title the page could not read, its own `#<id>`.
 */
const titleOf = (row: Row, ctx: RecordsContext) => {
  const f = fieldOf(ctx.table, ctx.display.title);
  const named = f?.type === "reference" ? ctx.titles[f.name]?.[String(row[f.name])] : f && valueText(f, row[f.name], ctx);
  return named || `#${String(row.id)}`;
};

/** A record as a tile: its picture, the chosen choice on it, its title, then up to three fields. */
export function tileOf(row: Row, ctx: RecordsContext): TileRecord {
  const { tiles } = ctx.display;
  const shown = tiles.fields.flatMap((name) => {
    const f = fieldOf(ctx.table, name);
    return f ? [{ f, text: valueText(f, row[f.name], ctx) }] : [];
  });
  const [meta, start, end] = shown;
  const foot = (entry?: { f: Field; text: string }) =>
    // a count at nothing reads red, as "0 Stück" in the mockup
    entry?.text
      ? {
          text: entry.text,
          ...((entry.f.type === "integer" || entry.f.type === "decimal") && Number(row[entry.f.name]) <= 0 ? { tone: "bad" as const } : {}),
        }
      : undefined;
  const picture = fieldOf(ctx.table, tiles.picture);
  const choice = fieldOf(ctx.table, tiles.choice);
  const chosen = choice ? valueText(choice, row[choice.name], ctx) : "";
  return {
    id: String(row.id),
    href: v2Paths.record(ctx.baseId, ctx.table.name, String(row.id)),
    title: titleOf(row, ctx),
    ...(meta?.text ? { meta: { text: meta.text, ...(meta.f.type === "text" || meta.f.type === "sequence" ? { mono: true } : {}) } } : {}),
    foot: [foot(start), foot(end)],
    picture: pictureOf(row, picture, ctx),
    ...(chosen ? { choice: { label: chosen, ...colorOf(choice && choiceTone(choice, row[choice.name])) } } : {}),
  };
}

/** Files a tile shows as its picture: what a browser draws as an image. */
const IMAGE = /\.(?:avif|gif|jpe?g|png|webp)$/i;

/**
 * A tile's picture: an image file through its record and field (`fileHref`, so only who may read the base reads it);
 * another kind of file a quiet tone with its sign; no file the tile's "no picture" sign.
 */
const pictureOf = (row: Row, field: Field | undefined, ctx: RecordsContext): TileRecord["picture"] => {
  const value = field ? row[field.name] : null;
  if (!field || typeof value !== "string" || !value) return null;
  const name = fileName(value);
  if (IMAGE.test(name))
    return { src: fileHref(ctx.baseId, { table: ctx.table.name, record: String(row.id), field: field.name }), alt: name };
  return { color: PICTURE_TONES[Number(row.id) % PICTURE_TONES.length]!, icon: "file" };
};

/** An option's own colour as its palette name, when it has one. */
const colorOf = (tone: CapabilityResourceColor | undefined) => (tone ? { color: tone } : {});

/**
 * The colour a calendar entry of a choice's option stands in: the option's own colour (the field's `colors`, the same
 * as its chip). `color` is the hex of its light tone, because the calendar draws hex and lightens it on a dark page
 * itself; `tone` names it, so the legend and the agenda draw its token, which turns with the theme. Grey without one.
 */
const entryColor = (f: Field | undefined, value: unknown) => {
  const tone = (f && choiceTone(f, value)) || undefined;
  return { color: baseColor(tone ?? "") ?? NO_CHOICE, ...(tone ? { tone } : {}) };
};

/** "Farbe nach": what each colour of the calendar stands for, in the choice's order. */
export const legendOf = (ctx: Pick<RecordsContext, "table" | "display">) => {
  const f = fieldOf(ctx.table, ctx.display.calendar.color);
  return f?.type === "select" ? f.options.map((option) => ({ label: option, ...entryColor(f, option) })) : [];
};

/**
 * A record as a calendar entry, or null when it has no begin. A day without time stands for the whole day; an entry
 * without the table's end is a point in time. The further fields of the tile are its line under the title.
 */
export function entryOf(row: Row, ctx: RecordsContext): CalendarEntry | null {
  const { calendar } = ctx.display;
  const colorField = fieldOf(ctx.table, calendar.color);
  const startField = fieldOf(ctx.table, calendar.start);
  const begin = startField ? row[startField.name] : null;
  if (typeof begin !== "string" || !begin) return null;
  const endField = fieldOf(ctx.table, calendar.end);
  const until = endField ? row[endField.name] : null;
  const allDay = begin.length <= 10;
  const end = typeof until === "string" && until >= begin ? until : undefined;
  const further = ctx.display.tiles.fields
    .flatMap((name) => {
      const f = fieldOf(ctx.table, name);
      const text = f && f.type !== "date" ? valueText(f, row[f.name], ctx) : "";
      return text ? [{ name, text }] : [];
    })
    .slice(0, 2);
  const category =
    colorField && further.every((entry) => entry.name !== colorField.name) ? valueText(colorField, row[colorField.name], ctx) : "";
  return {
    id: String(row.id),
    title: titleOf(row, ctx),
    meta: further.map((entry) => entry.text).join(" · "),
    ...entryColor(colorField, colorField ? row[colorField.name] : null),
    ...(category ? { category } : {}),
    start: begin,
    ...(end ? { end } : {}),
    ...(allDay ? { allDay } : {}),
    ...(typeof row.revision === "number" ? { revision: row.revision } : {}),
    href: v2Paths.record(ctx.baseId, ctx.table.name, String(row.id)),
  };
}

/**
 * What a moved or resized entry writes to its record: each of begin and end in its own field's form, the day in the
 * person's time zone for a day field, the moment to the second for a field with time (the engine stores no fractions).
 */
export function movedValues(table: Table, display: V2Display, next: { start: Date; end: Date }, timeZone: string): Row {
  const write = (name: string | null, date: Date): Row => {
    const f = fieldOf(table, name);
    if (f?.type !== "date") return {};
    return { [f.name]: f.time ? momentOf(date) : dayOf(date.toISOString(), timeZone) };
  };
  return { ...write(display.calendar.start, next.start), ...write(display.calendar.end, next.end) };
}
