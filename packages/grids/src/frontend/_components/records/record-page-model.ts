import type { PublicRecordHistoryEntry as RecordHistoryEntry } from "../../../api/public-audit";
import type { PublicField as Field, PublicGridRecord as GridRecord } from "../../../api/public-dto";
import { normalizeSelectColor } from "../../../field-types/select-colors";

/**
 * What the open record says about itself in its head, decided from the data it already has (mockup w4-grids-rest v3,
 * section 4 "Datensatz"): up to four key facts, the one filled follow-up deed, and the one problem.
 *
 * The four facts, each field once and never the title, in this order:
 * 1. its state: the first single choice with options;
 * 2. when it is due: the first date field people write (never created or updated);
 * 3. its amount: the first number whose unit is a currency code (`EUR`), as the table shows it in that currency;
 * 4. who works on it: the first person field (`principal`), else who created it.
 * A kind the table lacks leaves its place to the next field that reads in one line, in table order, until there are
 * four. A fact without a value keeps its place and says "—", so every record of a table has the same head.
 *
 * The follow-up deed: the state's next option ("Wartet auf Teile" → "Abholbereit"), while the record can be changed
 * and the state is not its last option. Without such a state the record has no filled deed; "Bearbeiten" stays.
 */

export type RecordFactKind = "status" | "due" | "amount" | "person" | "value";
export type RecordFact = { field: Field; kind: RecordFactKind };
export type ChoiceOption = { id: string; label: string; color?: string };

/** Values that read in one line beside a label; the rest stand in sections of their own. */
const BLOCK_TYPES = new Set(["longtext", "json", "object_list", "file", "relation", "html_template"]);
const SYSTEM_TYPES = new Set(["created_at", "updated_at", "updated_by"]);
const CURRENCY = /^[A-Z]{3}$/;

export const choiceOptions = (field: Field): ChoiceOption[] => {
  const options = (field.config as { options?: unknown }).options;
  if (!Array.isArray(options)) return [];
  return options.flatMap((option): ChoiceOption[] => {
    if (!option || typeof option !== "object") return [];
    const { id, label, color } = option as { id?: unknown; label?: unknown; color?: unknown };
    return typeof id === "string" && typeof label === "string" ? [{ id, label, color: normalizeSelectColor(color) }] : [];
  });
};

const isState = (field: Field) =>
  field.type === "select" && (field.config as { multiple?: unknown }).multiple !== true && choiceOptions(field).length > 0;
const isAmount = (field: Field) => {
  if (field.type !== "number") return false;
  const unit = (field.config as { unit?: unknown }).unit;
  return typeof unit === "string" && CURRENCY.test(unit.trim());
};

/** Fields whose value reads in one line beside its label. */
export const readsInLine = (field: Field) => !BLOCK_TYPES.has(field.type);

export const recordFacts = (fields: readonly Field[], titleFieldId: string | undefined): RecordFact[] => {
  const candidates = fields.filter((field) => !field.deletedAt && field.id !== titleFieldId && readsInLine(field));
  const facts: RecordFact[] = [];
  const taken = new Set<string>();
  const take = (kind: RecordFactKind, test: (field: Field) => boolean) => {
    const field = candidates.find((each) => !taken.has(each.id) && test(each));
    if (!field) return false;
    taken.add(field.id);
    facts.push({ field, kind });
    return true;
  };
  take("status", isState);
  take("due", (field) => field.type === "date");
  take("amount", isAmount);
  if (!take("person", (field) => field.type === "principal")) take("person", (field) => field.type === "created_by");
  for (const field of candidates) {
    if (facts.length >= 4) break;
    if (taken.has(field.id) || SYSTEM_TYPES.has(field.type)) continue;
    taken.add(field.id);
    facts.push({ field, kind: "value" });
  }
  const rank: Record<RecordFactKind, number> = { status: 0, due: 1, amount: 2, person: 3, value: 4 };
  return facts.slice(0, 4).sort((a, b) => rank[a.kind] - rank[b.kind]);
};

/** The option a single choice holds now. */
export const currentOption = (field: Field, value: unknown): ChoiceOption | undefined => {
  const id = Array.isArray(value) ? value[0] : value;
  return typeof id === "string" ? choiceOptions(field).find((option) => option.id === id) : undefined;
};

/** The option after the current one: the record's next step. None after the last option; the first while none is set. */
export const nextOption = (field: Field, value: unknown): ChoiceOption | undefined => {
  const options = choiceOptions(field);
  const current = currentOption(field, value);
  if (!current) return options[0];
  const index = options.findIndex((option) => option.id === current.id);
  return index >= 0 && index < options.length - 1 ? options[index + 1] : undefined;
};

/** The written value that sets a single choice to an option, in the shape the record stores it. */
export const optionValue = (stored: unknown, option: ChoiceOption): unknown =>
  Array.isArray(stored) || stored === null || stored === undefined ? [option.id] : option.id;

/** Whole days from today to a day (`YYYY-MM-DD…`) in the page's time zone; negative when it is past. */
export const daysUntil = (day: unknown, now: Date, timeZone?: string): number | undefined => {
  if (typeof day !== "string") return undefined;
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(day);
  if (!match) return undefined;
  const today = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  const [y, m, d] = today.split("-").map(Number) as [number, number, number];
  return Math.round((Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])) - Date.UTC(y, m - 1, d)) / 86_400_000);
};

/** The record's number: the first ID field with a value. */
export const recordNumber = (fields: readonly Field[], record: GridRecord): string | undefined => {
  for (const field of fields) {
    if (field.deletedAt || field.type !== "id") continue;
    const value = record.data[field.id];
    if (typeof value === "string" && value) return value;
    if (typeof value === "number") return String(value);
  }
  return undefined;
};

/** Codes people read sign by sign and copy: ID fields and values shown as barcodes. */
export const isCode = (field: Field) => field.type === "id" || (field.config as { format?: { kind?: unknown } }).format?.kind === "barcode";

/** A short plain text a person wrote (a customer's wish) stands among the facts; a long one gets a section. */
export const QUOTE_LIMIT = 280;
export const isShortText = (field: Field, value: unknown) =>
  field.type === "longtext" &&
  (field.config as { markdown?: unknown }).markdown !== true &&
  typeof value === "string" &&
  value.length <= QUOTE_LIMIT &&
  !value.includes("\n");

/** The one problem of the record, most urgent first; the screen draws it under the head with its way out. */
export type RecordProblem =
  | { kind: "finalizationUnavailable"; message: string }
  | { kind: "deleted" }
  | { kind: "reviewPending"; by: string; at: string; canResolve: boolean; reason?: string }
  | { kind: "reviewRejected"; by: string | null; at: string | null; comment: string | null }
  | { kind: "overdue"; days: number; field: Field }
  | { kind: "missing"; fields: string[] };

export const recordProblem = (input: {
  finalizationError?: string | null;
  deleted: boolean;
  review?: {
    status: string;
    requestedByDisplayName: string;
    requestedAt: string;
    resolvedByDisplayName?: string | null;
    resolvedAt?: string | null;
    resolutionComment?: string | null;
  } | null;
  canResolveReview: boolean;
  resolutionDisabledReason?: string | null;
  due?: { field: Field; value: unknown };
  /** The state is at its last option (done): a past due day is no problem then. */
  done: boolean;
  /** Fields the record still lacks before it can be finalized (finalization on, not finalized yet). */
  missing?: readonly string[];
  now: Date;
  timeZone?: string;
}): RecordProblem | undefined => {
  if (input.finalizationError) return { kind: "finalizationUnavailable", message: input.finalizationError };
  if (input.deleted) return { kind: "deleted" };
  if (input.review?.status === "pending")
    return {
      kind: "reviewPending",
      by: input.review.requestedByDisplayName,
      at: input.review.requestedAt,
      canResolve: input.canResolveReview,
      reason: input.resolutionDisabledReason ?? undefined,
    };
  if (input.review?.status === "rejected")
    return {
      kind: "reviewRejected",
      by: input.review.resolvedByDisplayName ?? null,
      at: input.review.resolvedAt ?? null,
      comment: input.review.resolutionComment ?? null,
    };
  if (input.due && !input.done) {
    const days = daysUntil(input.due.value, input.now, input.timeZone);
    if (days !== undefined && days < 0) return { kind: "overdue", days: -days, field: input.due.field };
  }
  if (input.missing && input.missing.length > 0) return { kind: "missing", fields: [...input.missing] };
  return undefined;
};

/** What one entry of the history says, without the person who stands before it. */
export type HistorySentence =
  | { kind: "created" }
  | { kind: "set"; field: string; value: string; option?: ChoiceOption }
  | { kind: "changed"; fields: string[] }
  | { kind: "action"; action: string };

const plain = (value: unknown, options: ReadonlyMap<string, string>): string => {
  if (value === null || value === undefined || value === "") return "—";
  if (Array.isArray(value)) return value.map((item) => plain(item, options)).join(", ");
  if (typeof value === "string") return options.get(value) ?? value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return "…";
};

export const historySentence = (entry: RecordHistoryEntry, fields: readonly Field[]): HistorySentence => {
  if (entry.action === "created" || entry.action === "workflow.record.created") return { kind: "created" };
  const changed = Object.keys(entry.diff ?? {});
  if ((entry.action === "updated" || entry.action === "workflow.record.updated") && changed.length > 0) {
    const byId = new Map(fields.map((field) => [field.id, field]));
    const only = changed.length === 1 ? byId.get(changed[0] as string) : undefined;
    if (only && readsInLine(only)) {
      const after = entry.diff?.[only.id]?.new;
      const option = isState(only) ? currentOption(only, after) : undefined;
      const options = new Map(choiceOptions(only).map((each) => [each.id, each.label]));
      return { kind: "set", field: only.name, value: plain(after, options), option };
    }
    return { kind: "changed", fields: changed.map((id) => byId.get(id)?.name ?? id) };
  }
  return { kind: "action", action: entry.action };
};

/** Notes and history as one stream, newest first. */
export type TimelineItem<C> = { kind: "note"; at: string; note: C } | { kind: "history"; at: string; entry: RecordHistoryEntry };

export const timeline = <C extends { createdAt: string; deletedAt: string | null }>(
  notes: readonly C[],
  entries: readonly RecordHistoryEntry[],
): TimelineItem<C>[] =>
  [
    ...notes.filter((note) => !note.deletedAt).map((note) => ({ kind: "note" as const, at: note.createdAt, note })),
    ...entries.map((entry) => ({ kind: "history" as const, at: entry.createdAt, entry })),
  ].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));

/** The records before and after the open one in the list as it stands, for "previous" and "next". */
export const neighbours = <T extends { id: string }>(items: readonly T[], id: string | null): { previous?: T; next?: T } => {
  const index = id ? items.findIndex((item) => item.id === id) : -1;
  if (index < 0) return {};
  return { previous: items[index - 1], next: items[index + 1] };
};

/** The sum of a number column of an object list, `undefined` when no row holds a number. */
export const columnSum = (rows: readonly Record<string, unknown>[], columnId: string): number | undefined => {
  let sum: number | undefined;
  for (const row of rows) {
    const raw = row[columnId];
    const value = typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() !== "" ? Number(raw) : Number.NaN;
    if (Number.isFinite(value)) sum = (sum ?? 0) + value;
  }
  return sum;
};
