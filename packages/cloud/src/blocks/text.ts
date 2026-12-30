import { chartTable } from "@k2b/editor/charts";
import { formatDescriptionChange, formatDescriptionNumber } from "../descriptions/format";
import { filledRows } from "./description";
import { cloudAiExplorerControls, cloudAiExplorerState, cloudAiReferenceUnavailable, cloudAiViewCellFormatter } from "./explorer";
import { blockDataAtPath } from "./path";
import type { Block } from "./schema";

type TextOptions = { locale?: string; timeZone?: string };
const plain = (value: unknown): string => (value == null ? "—" : Array.isArray(value) ? value.join(", ") : String(value));
const quote = (value: string): string => JSON.stringify(value);
/** Hours of the day with a fraction as a clock time: 9.5 is 09:30. */
const hours = (value: number): string => {
  const minutes = Math.round(value * 60);
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
};

/** The zone a time is written in, with its offset at that moment, so a reader elsewhere never takes it for its own. */
export const zoneAt = (at: string, timeZone: string): string => {
  if (timeZone === "UTC") return timeZone;
  const offset = new Intl.DateTimeFormat("en", { timeZone, timeZoneName: "shortOffset" })
    .formatToParts(new Date(at))
    .find((part) => part.type === "timeZoneName")?.value;
  return offset ? `${timeZone}, ${offset}` : timeZone;
};

/** Plain text for terminals and MCP. The caller applies terminal control-character escaping. */
export function blocksText(blocks: readonly Block[], options: TextOptions = {}): string {
  const locale = options.locale ?? "en";
  const format = (
    value: unknown,
    hint?: { style?: "number" | "percent" | "currency"; currency?: string; decimals?: number; compact?: boolean; unit?: string },
    date?: string,
  ): string => {
    if ((date === "date" || date === "datetime") && typeof value === "string") {
      const parsed = new Date(value);
      if (Number.isFinite(parsed.getTime()))
        return new Intl.DateTimeFormat(locale, {
          timeZone: options.timeZone ?? "UTC",
          dateStyle: "medium",
          ...(date === "datetime" ? { timeStyle: "short" as const } : {}),
        }).format(parsed);
    }
    if (typeof value !== "number") return plain(value);
    const number = new Intl.NumberFormat(locale, {
      style: hint?.style === "number" ? "decimal" : hint?.style,
      currency: hint?.currency,
      minimumFractionDigits: hint?.decimals,
      maximumFractionDigits: hint?.decimals,
      notation: hint?.compact ? "compact" : "standard",
    }).format(value);
    return hint?.unit ? `${number} ${hint.unit}` : number;
  };
  /** A reference reads as its title; one without stands as the neutral word, never as its id. */
  const reference = (value: unknown): string => {
    if (value === undefined || value === null) return plain(value);
    const title = blockDataAtPath(value, ["title"]);
    return typeof title === "string" && title.trim() ? title : cloudAiReferenceUnavailable(locale);
  };
  const text = (node: Block): string => {
    switch (node.kind) {
      case "Section":
        return [node.title, node.description, ...node.children.map(text)].filter(Boolean).join("\n");
      case "Heading":
      case "Text":
        return node.text;
      case "Notice":
        return [node.title, node.text].filter(Boolean).join(": ");
      case "Link":
        return `${node.label}: ${node.href}`;
      case "Image":
        return [node.alt, node.caption, node.src].filter(Boolean).join("\n");
      case "Button":
        return `${node.label}: ${node.action}`;
      case "Stats":
        // Key figures read as on screen: one shared formatter for every number.
        return node.items
          .map(
            (item) =>
              `${item.label}: ${typeof item.value === "number" ? formatDescriptionNumber(item.value, item.format, locale) : plain(item.value)}${item.delta ? ` (${format(item.delta.value, item.delta.unit === "points" ? undefined : { style: "percent" })}${item.delta.unit === "points" ? " pp" : ""})` : ""}`,
          )
          .join("\n");
      case "Detail": {
        const rows = filledRows(node.items);
        if (rows.length === 0) return "";
        return [
          node.title,
          ...rows.map((item) => {
            // As on screen: a number with a format reads like a key figure, one without stays as written, and a
            // change whose sides would read alike shows both with more digits.
            const shown = (value: unknown) =>
              item.type === "status"
                ? (item.states?.[plain(value)]?.label ?? plain(value))
                : typeof value === "number" && item.format
                  ? formatDescriptionNumber(value, item.format, locale)
                  : plain(value);
            const [before, value] =
              typeof item.before === "number" && typeof item.value === "number" && item.format && item.type !== "status"
                ? formatDescriptionChange(item.before, item.value, item.format, locale)
                : [shown(item.before), shown(item.value)];
            return `${item.label}: ${item.before === undefined || item.before === null ? "" : `${before} → `}${value}`;
          }),
        ].join("\n");
      }
      case "Table":
        return [
          node.title,
          node.subtitle,
          node.columns.map((column) => column.label).join(" | "),
          ...[...node.rows, ...(node.footer ? [node.footer] : [])].map((row) => {
            const cells = node.columns
              .map((column) => {
                const value = blockDataAtPath(row, column.path ?? [column.key!]);
                return column.type === "status"
                  ? (column.states?.[plain(value)]?.label ?? plain(value))
                  : column.type === "ref"
                    ? reference(value)
                    : format(value, column.format, column.type);
              })
              .join(" | ");
            const href = node.rowHref && row !== node.footer ? blockDataAtPath(row, node.rowHref) : undefined;
            return typeof href === "string" ? `${cells} | ${href}` : cells;
          }),
          node.rows.length === 0 ? (node.empty ?? "No rows.") : undefined,
        ]
          .filter(Boolean)
          .join("\n");
      case "Explorer": {
        // The rows a reader sees first: the last step with every filter value, as the browser starts.
        const shown = cloudAiExplorerState(node, cloudAiExplorerControls(node, locale).initial, locale).rows;
        const cell = cloudAiViewCellFormatter(node.columns, locale);
        return [
          node.title,
          node.subtitle,
          node.columns.map((column) => column.label ?? column.id).join(" | "),
          ...shown.map((index) => node.columns.map((column) => cell(column.id, node.rows[index]!)).join(" | ")),
        ]
          .filter(Boolean)
          .join("\n");
      }
      case "Cards":
        return [
          node.title,
          ...node.items.map((item) => {
            const at = (path: string[] | undefined) => (path ? blockDataAtPath(item, path) : undefined);
            const badges = at(node.card.badges);
            return [
              plain(at(node.card.title)),
              at(node.card.subtitle),
              at(node.card.imageAlt),
              Array.isArray(badges) ? badges.join(", ") : undefined,
              ...(node.card.facts ?? []).map((fact) => `${fact.label}: ${plain(at(fact.value))}`),
              at(node.card.price),
              at(node.card.rating) === undefined ? undefined : `Rating: ${plain(at(node.card.rating))}`,
              at(node.card.href),
            ]
              .filter((value) => value !== undefined && value !== null)
              .join("\n");
          }),
          node.items.length === 0 ? (node.empty ?? "No items.") : undefined,
        ]
          .filter(Boolean)
          .join("\n");
      case "Choice":
        return [
          node.title,
          node.description,
          ...node.options.map(
            (option, i) =>
              `${i + 1}. ${plain(blockDataAtPath(option, node.option.title))} [${plain(blockDataAtPath(option, node.option.id))}]${node.option.subtitle ? ` — ${plain(blockDataAtPath(option, node.option.subtitle))}` : ""}`,
          ),
          node.submit,
        ]
          .filter(Boolean)
          .join("\n");
      case "Form":
        if ("then" in node)
          return [
            node.title,
            node.description,
            ...node.fields.map((field) => {
              const selected = (value: string) =>
                field.kind === "choice" ? (field.options.find((option) => option.value === value)?.label ?? value) : value;
              const value =
                field.value === undefined
                  ? undefined
                  : field.kind === "choice"
                    ? Array.isArray(field.value)
                      ? field.value.map(selected)
                      : selected(field.value)
                    : field.kind === "date"
                      ? // A day is the same in every zone.
                        new Intl.DateTimeFormat(locale, { timeZone: "UTC", dateStyle: "medium" }).format(new Date(field.value))
                      : field.kind === "datetime"
                        ? `${format(field.value, undefined, "datetime")} (${zoneAt(field.value, options.timeZone ?? "UTC")})`
                        : field.value;
              return `${field.label} (${field.kind}): ${plain(value)}`;
            }),
            node.submit,
          ]
            .filter(Boolean)
            .join("\n");
        // Code page forms retain their existing text representation.
        return [
          node.title,
          ...node.fields.map(
            (field) =>
              `${field.label}: ${plain(field.type === "select" ? (field.options?.find((option) => option.value === field.value)?.label ?? field.value) : field.value)}`,
          ),
        ].join("\n");
      case "Draft":
        return [
          ...filledRows(node.context ?? []).map(
            (entry) =>
              `${entry.label}: ${
                typeof entry.value === "string"
                  ? entry.value
                  : entry.value
                      .map((person) =>
                        person.name && person.address ? `${person.name} <${person.address}>` : person.name || person.address || "",
                      )
                      .join(", ")
              }`,
          ),
          ...node.fields.map(
            (field) =>
              `${field.label}: ${plain(field.type === "select" ? (field.options?.find((option) => option.value === field.value)?.label ?? field.value) : field.value)}`,
          ),
        ]
          .filter(Boolean)
          .join("\n");
      case "Timeline":
        // As on screen: a span outside the bar's hours is not there.
        return [
          node.label,
          ...node.spans
            .filter((span) => span.end > node.from && span.start < node.to)
            .map((span) => `${hours(span.start)}–${hours(span.end)} ${span.label}`),
        ].join("\n");
      case "List":
        return [
          node.title,
          ...node.items.map((item) => {
            const at = (path: string[] | undefined) => (path ? blockDataAtPath(item, path) : undefined);
            const people = at(node.row.people);
            const units = at(node.row.units) as { filled?: unknown; total?: unknown } | undefined;
            const action = at(node.row.action?.href);
            return [
              [at(node.row.time), plain(at(node.row.title))].filter((part) => part !== undefined && part !== null).join(" "),
              at(node.row.subtitle),
              at(node.row.meta),
              at(node.row.person),
              Array.isArray(people) ? people.join(", ") : undefined,
              units && typeof units === "object" ? `${plain(units.filled)}/${plain(units.total)}` : undefined,
              at(node.row.href),
              node.row.action && typeof action === "string" ? `${node.row.action.label}: ${action}` : undefined,
            ]
              .filter((value) => value !== undefined && value !== null)
              .join(" · ");
          }),
          node.items.length === 0 ? (node.empty ?? "No items.") : undefined,
        ]
          .filter(Boolean)
          .join("\n");
      case "Figure":
        return [node.value, node.text, node.range?.label, node.foot].filter(Boolean).join("\n");
      case "Ticks":
        return [node.label, node.foot].filter(Boolean).join("\n");
      case "Status":
        return node.items.map((item) => item.text).join("\n");
      case "Links":
        return [node.label, ...node.items.map((item) => `${item.label}: ${item.href}`)].join("\n");
      case "Chart": {
        if (!node.description) return [node.title, node.empty].join("\n");
        const table = chartTable(node.description, locale);
        return [
          node.description.title,
          node.description.subtitle,
          table.columns.map((column) => column.label).join(" | "),
          ...table.rows.map((row) => table.columns.map((column) => row.cells[column.id] ?? "—").join(" | ")),
        ]
          .filter(Boolean)
          .join("\n");
      }
    }
  };
  return blocks.map(text).filter(Boolean).join("\n\n");
}

/** Short English metadata for the model. Labels and IDs remain untrusted quoted provider data. */
export function blocksSummary(blocks: readonly Block[]): string {
  const descriptions: string[] = [];
  const add = (node: Block): void => {
    if (node.kind === "Section") {
      node.children.forEach(add);
      return;
    }
    switch (node.kind) {
      case "Cards":
        descriptions.push(`cards ${quote(node.title)} (${node.items.length})`);
        break;
      case "Explorer":
        descriptions.push(`explorer ${quote(node.title)} (${node.rows.length} rows, ${node.views.length} charts)`);
        break;
      case "Table":
        descriptions.push(`table (${node.rows.length} rows)`);
        break;
      case "Chart":
        descriptions.push(`chart ${quote(node.description?.title ?? node.title ?? "")}`);
        break;
      case "Choice":
        descriptions.push(
          `open choice ${quote(node.title)}: ${node.options.map((option) => quote(plain(blockDataAtPath(option, node.option.id)))).join(", ")}`,
        );
        break;
      case "Detail":
        if (filledRows(node.items).length > 0) descriptions.push(`details ${quote(node.title)}`);
        break;
      case "Stats":
        descriptions.push(`stats (${node.items.length})`);
        break;
      case "Image":
        descriptions.push(`image ${quote(node.alt)}`);
        break;
      case "Draft":
        descriptions.push(`draft (${node.fields.length} fields)`);
        break;
      case "Heading":
        descriptions.push(`heading ${quote(node.text)}`);
        break;
      case "Text":
        descriptions.push("text");
        break;
      case "Notice":
        descriptions.push(`notice ${quote(node.title)}`);
        break;
      case "Link":
        descriptions.push(`link ${quote(node.label)}`);
        break;
      case "Form":
        descriptions.push("then" in node ? `open form ${quote(node.title)} (${node.fields.length} fields)` : `form ${quote(node.title)}`);
        break;
      case "Button":
        descriptions.push(`button ${quote(node.label)}`);
        break;
      case "Timeline":
        descriptions.push(`timeline (${node.spans.length} spans)`);
        break;
      case "List":
        descriptions.push(`list (${node.items.length})`);
        break;
      case "Figure":
        descriptions.push(`figure ${quote(node.value)}`);
        break;
      case "Ticks":
        descriptions.push(`ticks ${quote(node.label)}`);
        break;
      case "Status":
        descriptions.push(`status (${node.items.length})`);
        break;
      case "Links":
        descriptions.push(`links (${node.items.length})`);
        break;
    }
  };
  blocks.forEach(add);
  return descriptions.length ? `Shown: ${descriptions.join(", ")}` : "Shown: no blocks";
}
