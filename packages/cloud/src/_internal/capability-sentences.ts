import { dates, i18n } from "@k2b/stdlib";
import type {
  CapabilityActionCallReview,
  CapabilityActionOutcome,
  CapabilityActionReceipt,
  CapabilityActionResultForm,
  CapabilityActionSentences,
  CapabilityAskReason,
  CapabilityPerson,
  CapabilityPresentationCatalog,
  CapabilitySlot,
} from "../contracts/capabilities";
import { canonicalLocale, localeFallbackChain, normalizeLocale } from "../shared/locale";
import { normalizeTimeZone } from "../shared/time";

/**
 * Action sentences: what an Action will do or did, in the words of its app. One pure renderer serves the
 * server (approval text for the CLI and notifications) and the chat in the browser, so both read the same.
 * It never knows an app: everything comes from the Action's presentation catalog and its schemas.
 */

export const CAPABILITY_SENTENCE_KEYS = ["approval", "done", "rejected", "notRun"] as const;
export type CapabilitySentenceKey = (typeof CAPABILITY_SENTENCE_KEYS)[number];

export const CAPABILITY_SENTENCE_MAX_CHARS = 200;
const MAX_PLACEHOLDERS = 6;
const MAX_VALUE_CHARS = 60;
const MAX_LIST_ITEMS = 3;
const MAX_RENDERED_CHARS = 240;
const MAX_FALLBACK_FIELDS = 2;
const MAX_LABELLED_FIELDS = 8;
const MAX_LABEL_CHARS = 40;
const MAX_DEPTH = 2;

export type CapabilitySentencePlaceholder = { source: "input" | "data"; path: string };
type Part = string | CapabilitySentencePlaceholder;

const PLACEHOLDER = /\{(input|data)\.([A-Za-z_][\w-]*(?:\[\])?(?:\.[A-Za-z_][\w-]*(?:\[\])?)*)\}/g;
/** Controls, invisible format characters except emoji joiners, and line breaks. */
const UNSAFE_CHARACTER = /(?!\u200d)[\p{Cc}\p{Cf}\u2028\u2029]/u;
const UNSAFE_CHARACTERS = new RegExp(UNSAFE_CHARACTER.source, "gu");

/** Splits a template into text and placeholders, or names what makes it invalid. */
export const parseCapabilitySentence = (template: string): { parts: Part[] } | { error: string } => {
  const parts: Part[] = [];
  let index = 0;
  for (const match of template.matchAll(PLACEHOLDER)) {
    parts.push(template.slice(index, match.index));
    parts.push({ source: match[1] as "input" | "data", path: match[2]! });
    index = match.index + match[0].length;
  }
  parts.push(template.slice(index));
  const text = parts.filter((part): part is string => typeof part === "string");
  if (text.some((part) => part.includes("{") || part.includes("}"))) {
    return { error: "uses a placeholder other than {input.path} or {data.path}" };
  }
  if (text.some((part) => UNSAFE_CHARACTER.test(part))) return { error: "contains control or direction characters" };
  if (parts.length - text.length > MAX_PLACEHOLDERS) return { error: `uses more than ${MAX_PLACEHOLDERS} placeholders` };
  return { parts: parts.filter((part) => part !== "") };
};

/** Placeholders of one valid template; empty for an invalid one. */
export const capabilitySentencePlaceholders = (template: string): CapabilitySentencePlaceholder[] => {
  const parsed = parseCapabilitySentence(template);
  return "parts" in parsed ? parsed.parts.filter((part): part is CapabilitySentencePlaceholder => typeof part !== "string") : [];
};

/** How the renderer reads one schema field: its label for the generic sentence and its date semantics. */
export type CapabilitySentenceField = {
  /** `input.<path>` or `data.<path>`. */
  path: string;
  /** Short field title in the reader's locale; only labelled input fields appear in the generic sentence. */
  label?: string;
  format?: "date" | "date-time";
};

/** Everything a reader needs to word one Action call, resolved for one locale. */
export type CapabilityActionWording = {
  result?: CapabilityActionResultForm;
  title: string;
  sentences?: CapabilityActionSentences;
  fields?: readonly CapabilitySentenceField[];
};

/** The reader: locale for words and numbers, IANA time zone for instants (UTC when unknown or invalid). */
export type CapabilitySentenceContext = { locale: string; timeZone?: string };

const words = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      question: ({ sentence }: { sentence: string }) => `${sentence}?`,
      rejected: ({ action }: { action: string }) => `Not done: ${action}`,
      unknown: ({ action }: { action: string }) => `Not known yet whether this happened: ${action}`,
      unknownStill: ({ action }: { action: string }) => `Still not known whether this happened: ${action}`,
      people: ({ count }: { count: number }) => `${count} ${new Intl.PluralRules("en").select(count) === "one" ? "person" : "people"}`,
      sends: "I'm asking because this leaves Cloud.",
      deletes: "I'm asking because you can't bring it back afterwards.",
      cannot_undo: "I'm asking because you can't set this back.",
      involves_people: "I'm asking because this involves or notifies other people.",
      changes_access: "I'm asking because this changes who can see it.",
      keeps_working: "I'm asking because this keeps acting without you.",
      sensitive: "I'm asking because this concerns payments, invoices, addresses, or sign-in data.",
      app_asks: ({ app }: { app: string }) => `I'm asking because ${app} always asks for this.`,
      chat_asks: "I'm asking because every action asks first in the chat of a team.",
      yes: "yes",
      no: "no",
      more: ({ count }: { count: number }) => `${count} more`,
      why: "Why",
    },
    de: {
      question: ({ sentence }) => `${sentence}?`,
      rejected: ({ action }) => `Nicht ausgeführt: ${action}`,
      unknown: ({ action }) => `Ob ${action} passiert ist, weiß ich noch nicht.`,
      unknownStill: ({ action }) => `Ob ${action} passiert ist, weiß ich weiterhin nicht.`,
      people: ({ count }) => `${count} ${new Intl.PluralRules("de").select(count) === "one" ? "Person" : "Personen"}`,
      sends: "Ich frage, weil das Cloud verlässt.",
      deletes: "Ich frage, weil du das danach nicht zurückholen kannst.",
      cannot_undo: "Ich frage, weil du das nicht zurückstellen kannst.",
      involves_people: "Ich frage, weil das andere Personen einbindet oder benachrichtigt.",
      changes_access: "Ich frage, weil sich ändert, wer das sehen kann.",
      keeps_working: "Ich frage, weil das ohne dich weiterwirkt.",
      sensitive: "Ich frage, weil das Zahlungen, Rechnungen, Adressen oder Zugangsdaten betrifft.",
      app_asks: ({ app }) => `Ich frage, weil ${app} hier jedes Mal fragt.`,
      chat_asks: "Ich frage, weil im Chat eines Teams jede Aktion vorher fragt.",
      yes: "ja",
      no: "nein",
      more: ({ count }) => `${count} weitere`,
      why: "Warum",
    },
  },
});

export const checkCapabilitySentenceMessages = () => words.check();

/** The input field a model may add to an Action call that waits for approval: its own reason, never app input. */
export const CAPABILITY_APPROVAL_REASON_FIELD = "approvalReason";
export const CAPABILITY_APPROVAL_REASON_MAX_CHARS = 300;

/** The model's reason for one call as one bounded line, or `null` when it gave none. */
export const capabilityApprovalReason = (args: unknown): string | null => {
  const value =
    isRecord(args) && Object.hasOwn(args, CAPABILITY_APPROVAL_REASON_FIELD) ? args[CAPABILITY_APPROVAL_REASON_FIELD] : undefined;
  return typeof value === "string" ? plain(value, CAPABILITY_APPROVAL_REASON_MAX_CHARS) || null : null;
};

/** The label of the model's reason, so a reader never takes it for the app's own words. */
export const capabilityApprovalReasonLabel = (locale: string): string => words.resolve([locale]).t.why;

/** The reason of a question that the chat asks, and not the app. The approval carries it as a line of its own. */
export const capabilityChatAsksText = (locale: string): string => words.resolve([locale]).t.chat_asks;

/** The text of an approval without that line, and whether it had one. */
export const splitCapabilityChatAsks = (text: string): { text: string; chatAsks: boolean } => {
  const reasons = ["en", "de"].map(capabilityChatAsksText);
  const lines = text.split("\n");
  const rest = lines.filter((line) => !reasons.includes(line));
  return { text: rest.join("\n"), chatAsks: rest.length < lines.length };
};

/**
 * The approval as text, for readers without the card such as the CLI: the app and what the call does, the app's live
 * review of this call, which may say what the input cannot, such as a scheduled send, then the model's labelled reason.
 * `chatAsks`: the app lets the Action run without a question, and the chat asks.
 */
export const capabilityApprovalText = (input: {
  appName: string;
  subject: string;
  review?: string | null;
  reason?: string | null;
  chatAsks?: boolean;
  locale: string;
}): string =>
  [
    `${input.appName}: ${input.subject}`,
    ...(input.review?.trim() ? [input.review.trim()] : []),
    ...(input.reason ? [`${capabilityApprovalReasonLabel(input.locale)}: ${input.reason}`] : []),
    ...(input.chatAsks ? [capabilityChatAsksText(input.locale)] : []),
  ].join("\n");

const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === "object" && !Array.isArray(value));

const own = (value: unknown, key: string): unknown => (isRecord(value) && Object.hasOwn(value, key) ? value[key] : undefined);
/** The target of a local `$ref` such as `#/$defs/Format`; manifest schemas never reference other documents. */
export const localSchemaRef = (root: unknown, ref: unknown): Record<string, unknown> | undefined => {
  if (typeof ref !== "string" || (ref !== "#" && !ref.startsWith("#/"))) return undefined;
  let target: unknown = root;
  for (const part of ref === "#" ? [] : ref.slice(2).split("/")) {
    if (!target || typeof target !== "object" || Array.isArray(target)) return undefined;
    target = (target as Record<string, unknown>)[part.replaceAll("~1", "/").replaceAll("~0", "~")];
  }
  return target && typeof target === "object" && !Array.isArray(target) ? (target as Record<string, unknown>) : undefined;
};

/** A node with its local `$ref` resolved: the target's keywords, overridden by the node's own (its description). */
const resolved = (root: unknown, node: unknown, refs: ReadonlySet<string> = new Set()): unknown => {
  if (!isRecord(node) || typeof node.$ref !== "string" || refs.has(node.$ref)) return node;
  const target = localSchemaRef(root, node.$ref);
  if (!target) return node;
  const { $ref, ...siblings } = node;
  return resolved(root, { ...target, ...siblings }, new Set([...refs, $ref as string]));
};

/**
 * Plain one-line text without control or invisible format characters, cut at a code point boundary. A value keeps
 * its start and its end, so a long path keeps its file name and an address its domain; prose keeps its start.
 */
const plain = (value: string, max: number, cut: "end" | "middle" = "end"): string => {
  const text = value.replace(UNSAFE_CHARACTERS, " ").replace(/\s+/g, " ").trim();
  const points = Array.from(text);
  if (points.length <= max) return text;
  if (cut === "end")
    return `${points
      .slice(0, max - 1)
      .join("")
      .trimEnd()}…`;
  const tail = Math.floor((max - 1) / 2);
  return `${points
    .slice(0, max - 1 - tail)
    .join("")
    .trimEnd()}…${points.slice(-tail).join("").trimStart()}`;
};

/** One inserted value: bounded, and cut in the middle so both of its ends stay readable. */
const valueText = (value: string): string => plain(value, MAX_VALUE_CHARS, "middle");

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DATE_TIME = /^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-]([01]\d|2[0-3]):[0-5]\d)$/;

/** A real calendar day: JavaScript rolls "2026-02-30" over to March, and year 0 would read as year 1. */
const isCalendarDate = (value: string): boolean => {
  const date = new Date(`${value}T12:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.getUTCFullYear() >= 1 && date.toISOString().slice(0, 10) === value;
};

/**
 * A value of a field whose schema declares `format: "date"` or `"date-time"`: a calendar date stays that date
 * everywhere, an instant shows in the reader's time zone, like review details. Anything that is not a real date
 * or instant stays the text the call carries, so a sentence never names a different value than the one that runs.
 */
const formatDate = (value: string, format: "date" | "date-time", context: CapabilitySentenceContext): string | null => {
  if (!isCalendarDate(value.slice(0, 10))) return null;
  if (DATE.test(value)) return dates.formatDate(`${value}T12:00:00.000Z`, { locale: context.locale, timeZone: "UTC" });
  if (!DATE_TIME.test(value) || Number.isNaN(new Date(value).getTime())) return null;
  const options = { locale: context.locale, timeZone: normalizeTimeZone(context.timeZone) };
  return format === "date-time" ? dates.formatDateTime(value, options) : dates.formatDate(value, options);
};

/**
 * Keys that name a person or resource. The value an Action acts on comes first: a name from the model's input is
 * not verified, so "Jana Berger" must never stand in for the address a draft actually goes to.
 */
const DISPLAY_KEYS = ["email", "address", "path", "displayName", "name", "title", "label"] as const;

const formatValue = (
  value: unknown,
  format: CapabilitySentenceField["format"],
  context: CapabilitySentenceContext,
  depth = 0,
): string | null => {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") {
    const text = value.trim();
    if (!text) return null;
    return (format ? formatDate(text, format, context) : null) ?? (valueText(text) || null);
  }
  if (typeof value === "number") return Number.isFinite(value) ? valueText(new Intl.NumberFormat(context.locale).format(value)) : null;
  if (typeof value === "boolean") {
    const t = words.resolve([context.locale]).t;
    return value ? t.yes : t.no;
  }
  if (depth >= MAX_DEPTH) return null;
  if (Array.isArray(value)) {
    // An entry without a value to show still counts, so a list never reads shorter than the call it describes.
    const items = value.flatMap((item) => {
      const text = formatValue(item, format, context, depth + 1);
      return text ? [text] : [];
    });
    if (items.length === 0) return null;
    const shown = items.slice(0, value.length > MAX_LIST_ITEMS ? MAX_LIST_ITEMS - 1 : MAX_LIST_ITEMS);
    const rest = value.length - shown.length;
    const list = rest > 0 ? [...shown, words.resolve([context.locale]).t.more({ count: rest })] : shown;
    return new Intl.ListFormat(context.locale, { type: "conjunction" }).format(list);
  }
  if (isRecord(value)) {
    for (const key of DISPLAY_KEYS) {
      const text = formatValue(own(value, key), undefined, context, MAX_DEPTH);
      if (text) return text;
    }
  }
  return null;
};

/**
 * Reads a dotted schema path such as `to[].name` from a value without touching inherited properties. Inside a list
 * an entry without the field stays as `undefined`, so `{input.to[].name}` still counts a recipient without a name.
 */
const valueAt = (root: unknown, path: string): unknown => {
  let current: unknown[] = [root];
  let list = false;
  for (const segment of path.split(".")) {
    const many = segment.endsWith("[]");
    const key = many ? segment.slice(0, -2) : segment;
    current = current.flatMap((entry) => {
      const next = own(entry, key);
      if (many && Array.isArray(next)) return next;
      return list || (!many && next !== undefined) ? [many ? undefined : next] : [];
    });
    list ||= many;
  }
  return list ? current : current[0];
};

/**
 * Renders one template, or `null` when a placeholder has no value to show or the sentence would not fit: the
 * caller then words the call generically instead of showing a sentence with a gap or without its last words,
 * which in German often carry the verb or a "nicht".
 */
export const renderCapabilitySentence = (
  template: string,
  values: { input?: unknown; data?: unknown },
  fields: readonly CapabilitySentenceField[] | undefined,
  context: CapabilitySentenceContext,
): string | null => {
  const parsed = parseCapabilitySentence(template);
  if ("error" in parsed) return null;
  let text = "";
  for (const part of parsed.parts) {
    if (typeof part === "string") {
      text += part;
      continue;
    }
    const path = `${part.source}.${part.path}`;
    const format = fields?.find((field) => field.path === path)?.format;
    const value = formatValue(valueAt(part.source === "input" ? values.input : values.data, part.path), format, context);
    if (value === null) return null;
    text += value;
  }
  const rendered = plain(text, Number.MAX_SAFE_INTEGER);
  return rendered && Array.from(rendered).length <= MAX_RENDERED_CHARS ? rendered : null;
};

/** The generic sentence: the title with up to two labelled input fields, in schema order. */
export const capabilitySentenceFallback = (
  wording: CapabilityActionWording,
  input: unknown,
  context: CapabilitySentenceContext,
): string => {
  const details: string[] = [];
  for (const field of wording.fields ?? []) {
    if (details.length >= MAX_FALLBACK_FIELDS) break;
    if (!field.label || !field.path.startsWith("input.")) continue;
    const value = formatValue(valueAt(input, field.path.slice("input.".length)), field.format, context);
    if (value) details.push(`${field.label}: ${value}`);
  }
  return plain([plain(wording.title, MAX_VALUE_CHARS * 2), ...details].join(" · "), MAX_RENDERED_CHARS);
};

/** What the call does, as one sentence: the app's approval sentence, else the generic sentence. */
export const capabilityActionSubject = (wording: CapabilityActionWording, input: unknown, context: CapabilitySentenceContext): string =>
  (wording.sentences?.approval ? renderCapabilitySentence(wording.sentences.approval, { input }, wording.fields, context) : null) ??
  capabilitySentenceFallback(wording, input, context);

/** The app's own sentence for one outcome, or `null` when it has none that renders for this call. */
export const capabilityActionOutcome = (
  wording: CapabilityActionWording,
  key: Exclude<CapabilitySentenceKey, "approval">,
  values: { input?: unknown; data?: unknown },
  context: CapabilitySentenceContext,
): string | null => {
  const template = wording.sentences?.[key];
  return template ? renderCapabilitySentence(template, values, wording.fields, context) : null;
};

/**
 * The sentences of one Action in the requested locale: the most specific locale that words the Action
 * provides the whole set, so one receipt never mixes two languages.
 */
export const resolveCapabilityActionSentences = (
  localId: string,
  catalog: Pick<CapabilityPresentationCatalog, "baseLocale" | "sentences" | "translations"> | undefined,
  requestedLocale: string,
): CapabilityActionSentences | undefined => {
  if (!catalog) return undefined;
  const base = normalizeLocale(catalog.baseLocale);
  const byLocale = new Map(
    Object.entries(catalog.translations).flatMap(([locale, translation]) => {
      const canonical = canonicalLocale(locale);
      return canonical ? [[canonical, translation] as const] : [];
    }),
  );
  for (const locale of localeFallbackChain(requestedLocale, base)) {
    const sentences = locale === base ? catalog.sentences?.[localId] : byLocale.get(locale)?.actions?.[localId]?.sentences;
    if (sentences) return sentences;
  }
  return undefined;
};

type JsonSchema = Record<string, unknown>;

/** The schema of one field path, following properties, array items, and union members. */
const schemaAt = (schema: unknown, path: string): JsonSchema | undefined => {
  let nodes: unknown[] = [schema];
  const expand = (raw: unknown): JsonSchema[] => {
    const node = resolved(schema, raw);
    if (!isRecord(node)) return [];
    const members = (["anyOf", "oneOf", "allOf"] as const).flatMap((keyword) => (Array.isArray(node[keyword]) ? node[keyword] : []));
    return [node, ...members.flatMap(expand)];
  };
  for (const segment of path.split(".")) {
    const many = segment.endsWith("[]");
    const key = many ? segment.slice(0, -2) : segment;
    nodes = nodes.flatMap(expand).flatMap((node) => {
      const property = own(node.properties, key);
      if (!many) return property === undefined ? [] : [property];
      return expand(property).flatMap((candidate) => (candidate.items === undefined ? [] : [candidate.items]));
    });
  }
  return nodes.flatMap(expand)[0];
};

const schemaFormat = (schema: JsonSchema | undefined): CapabilitySentenceField["format"] => {
  const nodes = [schema, ...(["anyOf", "oneOf"] as const).flatMap((keyword) => (Array.isArray(schema?.[keyword]) ? schema[keyword] : []))];
  const format = nodes.map((node) => own(node, "format")).find((value) => value === "date" || value === "date-time");
  return format as CapabilitySentenceField["format"];
};

const schemaTypes = (schema: JsonSchema): string[] => {
  const nodes = [schema, ...(["anyOf", "oneOf"] as const).flatMap((keyword) => (Array.isArray(schema[keyword]) ? schema[keyword] : []))];
  return nodes.flatMap((node) => {
    const type = own(node, "type");
    return Array.isArray(type)
      ? type.filter((entry): entry is string => typeof entry === "string")
      : typeof type === "string"
        ? [type]
        : [];
  });
};

/** Identifiers and concurrency tokens say nothing to a person. */
const OPAQUE_FIELD = /(^id$|Ids?$|Revision$|Hash$|Token$|Cursor$|^idempotencyKey$)/;
/** Long text such as a message body is not a detail of a one-line sentence. */
const MAX_DETAIL_TEXT_LENGTH = 1000;

/** A field description as a short title: its first clause, if that is short enough to label a value. */
const shortLabel = (description: unknown): string | undefined => {
  if (typeof description !== "string") return undefined;
  const clause = plain(description, 200)
    .split(/[.;:(]\s|[;:(]|\.$/)[0]!
    .trim();
  return clause && Array.from(clause).length <= MAX_LABEL_CHARS ? clause : undefined;
};

/**
 * The fields a reader needs to word one Action: the formats of the placeholders its sentences use and
 * the labelled top-level input fields that the generic sentence may show, in schema order and bounded.
 * `inputDescriptions` are the reader's localized field descriptions keyed by dotted path.
 */
export const capabilitySentenceFields = (input: {
  inputSchema: JsonSchema;
  dataSchema?: JsonSchema;
  sentences?: CapabilityActionSentences;
  inputDescriptions?: Readonly<Record<string, string>>;
}): CapabilitySentenceField[] => {
  const fields = new Map<string, CapabilitySentenceField>();
  const properties = isRecord(input.inputSchema.properties) ? input.inputSchema.properties : {};
  for (const [key, raw] of Object.entries(properties)) {
    if (fields.size >= MAX_LABELLED_FIELDS) break;
    const value = resolved(input.inputSchema, raw);
    if (!isRecord(value) || OPAQUE_FIELD.test(key) || value.format === "uuid") continue;
    const types = schemaTypes(value);
    if (types.length > 0 && types.every((type) => type === "boolean" || type === "null")) continue;
    if (typeof value.maxLength === "number" && value.maxLength > MAX_DETAIL_TEXT_LENGTH) continue;
    const label = shortLabel(input.inputDescriptions?.[key] ?? value.description);
    if (!label) continue;
    const format = schemaFormat(value);
    fields.set(`input.${key}`, { path: `input.${key}`, label, ...(format ? { format } : {}) });
  }
  const templates = CAPABILITY_SENTENCE_KEYS.flatMap((key) => (input.sentences?.[key] ? [input.sentences[key]] : []));
  for (const placeholder of templates.flatMap(capabilitySentencePlaceholders)) {
    const path = `${placeholder.source}.${placeholder.path}`;
    if (fields.has(path)) continue;
    const format = schemaFormat(schemaAt(placeholder.source === "input" ? input.inputSchema : input.dataSchema, placeholder.path));
    fields.set(path, { path, ...(format ? { format } : {}) });
  }
  return [...fields.values()];
};

export type CapabilitySlotSentenceContext = { locale: string; timeZone: string };
export type CapabilitySentencePart =
  | { kind: "text"; text: string }
  | { kind: "chip"; name: string; slot: CapabilitySlot; label: string; full: string };
export const capabilityPersonText = (person: CapabilityPerson): string =>
  person.name && person.address ? `${person.name} <${person.address}>` : (person.name ?? person.address ?? "");

const slotText = (slot: CapabilitySlot, context: CapabilitySlotSentenceContext, mode: "chip" | "plain" | "button" | "full"): string => {
  const t = words.resolve([context.locale]).t;
  switch (slot.kind) {
    case "text":
      return slot.value;
    case "count": {
      const plural = new Intl.PluralRules(context.locale).select(slot.value);
      return `${new Intl.NumberFormat(context.locale).format(slot.value)} ${slot.noun[plural] ?? slot.noun.other}`;
    }
    case "person": {
      const total = slot.total ?? slot.people.length;
      if (mode === "button")
        return total === 1 ? plain(slot.people[0]!.name ?? slot.people[0]!.address ?? "", 24, "middle") : t.people({ count: total });
      const shown = mode === "full" ? slot.people : slot.people.slice(0, 3);
      const list = shown.map((person) =>
        mode === "chip" ? plain(person.name ?? person.address ?? "", 40, "middle") : capabilityPersonText(person),
      );
      const rest = total - shown.length;
      if (rest > 0) list.push(t.more({ count: rest }));
      return new Intl.ListFormat(context.locale, { type: "conjunction" }).format(list);
    }
    case "object":
    case "place": {
      if (mode === "button") return plain(slot.title, 24, "middle");
      if (mode === "chip" || mode === "full") return slot.title;
      return context.locale.toLowerCase().startsWith("de") ? `„${slot.title}“` : `“${slot.title}”`;
    }
    case "time": {
      const date = (value: string) => {
        const options = { locale: context.locale, timeZone: slot.format === "date" ? "UTC" : normalizeTimeZone(context.timeZone) };
        return slot.format === "date" ? dates.formatDate(`${value}T12:00:00.000Z`, options) : dates.formatDateTime(value, options);
      };
      return slot.end ? `${date(slot.start)} – ${date(slot.end)}` : date(slot.start);
    }
  }
};

/** Typed slots are data, never expressions. All formatting is explicit and independent of the process zone. */
export const capabilitySentenceParts = (
  text: string,
  slots: Readonly<Record<string, CapabilitySlot>>,
  context: CapabilitySlotSentenceContext,
): CapabilitySentencePart[] => {
  const parts: CapabilitySentencePart[] = [];
  let index = 0;
  for (const match of text.matchAll(/\{([a-z][A-Za-z0-9]{0,31})\}/g)) {
    if (match.index > index) parts.push({ kind: "text", text: text.slice(index, match.index) });
    const name = match[1]!;
    const slot = Object.hasOwn(slots, name) ? slots[name] : undefined;
    if (!slot) throw new Error(`Unknown sentence slot ${name}`);
    const label = slotText(slot, context, "chip");
    const full = slotText(slot, context, "full");
    parts.push(
      slot.kind === "text" || slot.kind === "count"
        ? { kind: "text", text: label }
        : { kind: "chip", name, slot, label: slot.kind === "person" ? label : plain(label, 40, "middle"), full },
    );
    index = match.index + match[0].length;
  }
  if (index < text.length) parts.push({ kind: "text", text: text.slice(index) });
  return parts;
};
const sentenceText = (
  text: string,
  slots: Readonly<Record<string, CapabilitySlot>>,
  context: CapabilitySlotSentenceContext,
  mode: "plain" | "button",
  max = 400,
): string => {
  const render = (slotMax: number) =>
    text.replace(/\{([a-z][A-Za-z0-9]{0,31})\}/g, (_, name: string) => {
      const slot = Object.hasOwn(slots, name) ? slots[name] : undefined;
      if (!slot) throw new Error(`Unknown sentence slot ${name}`);
      return plain(slotText(slot, context, mode), slotMax, "middle");
    });
  let result = render(Number.MAX_SAFE_INTEGER);
  if (Array.from(result).length > max) result = render(40);
  return plain(result, max);
};
export const capabilitySentenceText = (
  text: string,
  slots: Readonly<Record<string, CapabilitySlot>>,
  context: CapabilitySlotSentenceContext,
): string => sentenceText(text, slots, context, "plain");
export type CapabilityReviewSentenceForm =
  | "question"
  | "unknownStill"
  | "running"
  | "done"
  | "rejected"
  | "notRun"
  | "unknown"
  | "short"
  | "confirm"
  | "decline";
export const capabilityReviewSentence = (
  review: CapabilityActionCallReview,
  form: CapabilityReviewSentenceForm,
  context: { timeZone: string },
): string => {
  const rendering = { locale: review.locale, timeZone: context.timeZone };
  const t = words.resolve([review.locale]).t;
  const action = () => capabilitySentenceText(review.sentence.action, review.slots, rendering);
  if (form === "question") return plain(t.question({ sentence: action() }), 400);
  if (form === "unknown") return plain(t.unknown({ action: action() }), 400);
  if (form === "unknownStill") return plain(t.unknownStill({ action: action() }), 400);
  if (form === "confirm" || form === "decline")
    return sentenceText(review.sentence[form], review.slots, rendering, "button", Number.MAX_SAFE_INTEGER);
  const template = form === "notRun" ? (review.sentence.notRun ?? review.sentence.rejected) : review.sentence[form];
  if (template) return capabilitySentenceText(template, review.slots, rendering);
  if (form === "short") return action();
  return plain(t.rejected({ action: action() }), 400);
};
export const capabilityOutcomeSentence = (
  review: CapabilityActionCallReview,
  outcome: CapabilityActionOutcome,
  receipt: CapabilityActionReceipt | undefined,
  context: { timeZone: string },
): string =>
  outcome === "done" && receipt
    ? capabilitySentenceText(receipt.text, receipt.slots ?? {}, { locale: review.locale, timeZone: context.timeZone })
    : capabilityReviewSentence(review, outcome === "not_run" ? "notRun" : outcome, context);
export const capabilityAskReasonText = (reason: CapabilityAskReason, context: { locale: string; appName: string }): string => {
  const t = words.resolve([context.locale]).t;
  return reason === "app_asks" ? t.app_asks({ app: context.appName }) : t[reason];
};

/** Splits a Cloud frame such as "Ob {action} passiert ist, weiß ich noch nicht." around the inserted sentence. */
const framed = (frame: (input: { action: string }) => string, inner: CapabilitySentencePart[]): CapabilitySentencePart[] => {
  const marker = "\u0000";
  const [before = "", after = ""] = frame({ action: marker }).split(marker);
  return [
    ...(before ? [{ kind: "text" as const, text: before }] : []),
    ...inner,
    ...(after ? [{ kind: "text" as const, text: after }] : []),
  ];
};

/**
 * One form of a review as parts for chips: the same words as `capabilityReviewSentence`, with Cloud's frames (the
 * question mark, "not known yet", the default rejection) around the app's sentence. Buttons and `short` stay text.
 */
export const capabilityReviewSentenceParts = (
  review: CapabilityActionCallReview,
  form: Exclude<CapabilityReviewSentenceForm, "short" | "confirm" | "decline">,
  context: { timeZone: string },
): CapabilitySentencePart[] => {
  const rendering = { locale: review.locale, timeZone: context.timeZone };
  const t = words.resolve([review.locale]).t;
  const action = () => capabilitySentenceParts(review.sentence.action, review.slots, rendering);
  if (form === "question") return framed(({ action: sentence }) => t.question({ sentence }), action());
  if (form === "unknown") return framed(t.unknown, action());
  if (form === "unknownStill") return framed(t.unknownStill, action());
  const template = form === "notRun" ? (review.sentence.notRun ?? review.sentence.rejected) : review.sentence[form];
  if (template) return capabilitySentenceParts(template, review.slots, rendering);
  return framed(t.rejected, action());
};

/** The parts of a receipt the app returned, in the review's language. */
export const capabilityReceiptParts = (
  receipt: CapabilityActionReceipt,
  context: { locale: string; timeZone: string },
): CapabilitySentencePart[] => capabilitySentenceParts(receipt.text, receipt.slots ?? {}, context);

/** Cloud's frame for an outcome it could not see, around any plain sentence. */
export const capabilityUnknownText = (action: string, locale: string, still = false): string => {
  const t = words.resolve([locale]).t;
  return plain(still ? t.unknownStill({ action }) : t.unknown({ action }), 400);
};

/** Cloud's question frame around a plain sentence, such as Cloud's own sentence for a call without a review. */
export const capabilityQuestionText = (sentence: string, locale: string): string =>
  plain(words.resolve([locale]).t.question({ sentence }), 400);
