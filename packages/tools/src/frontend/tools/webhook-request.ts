import type { WebhookMessages } from "./webhook-messages";
import type { WebhookLog } from "./webhook-queries";

const reader = (locale: string, timeZone: string, now: string) => {
  const day = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
  const clock = new Intl.DateTimeFormat(locale, { timeZone, hour: "2-digit", minute: "2-digit" });
  const seconds = new Intl.DateTimeFormat(locale, { timeZone, hour: "2-digit", minute: "2-digit", second: "2-digit" });
  const short = new Intl.DateTimeFormat(locale, { timeZone, day: "2-digit", month: "2-digit" });
  const full = new Intl.DateTimeFormat(locale, { timeZone, day: "2-digit", month: "2-digit", year: "numeric" });
  const today = day.format(new Date(now));
  // the calendar day before, whatever the clocks did in between
  const before = new Date(`${today}T12:00:00Z`);
  before.setUTCDate(before.getUTCDate() - 1);
  const yesterday = before.toISOString().slice(0, 10);
  return (value: string) => {
    const at = new Date(value);
    if (Number.isNaN(at.getTime())) return undefined;
    const date = day.format(at);
    return {
      today: date === today,
      yesterday: date === yesterday,
      clock: clock.format(at),
      seconds: seconds.format(at),
      date: (date.slice(0, 4) === today.slice(0, 4) ? short : full).format(at),
    };
  };
};

/** How a time reads on the page, in the person's zone. */
export type WebhookTimes = {
  /** In a row: "11:26" today, else "gestern" or the date alone. */
  row: (value: string) => string;
  /** In a sentence: "heute, 11:26", "gestern, 09:30", "24.11., 09:30". */
  sentence: (value: string) => string;
  /** With its seconds, where one request stands open: "heute, 11:26:04". */
  exact: (value: string) => string;
  /** The last request of an endpoint: "zuletzt 11:26", "gestern, 09:30", "24.11., 09:30". */
  last: (value: string) => string;
  /** The date alone: "24.11.". */
  date: (value: string) => string;
};

export const webhookTimes = (locale: string, timeZone: string, now: string, t: WebhookMessages): WebhookTimes => {
  const read = reader(locale, timeZone, now);
  const sentence = (value: string, clock: "clock" | "seconds") => {
    const at = read(value);
    if (!at) return value;
    const time = at[clock];
    return at.today ? t.today({ time }) : at.yesterday ? t.yesterdayAt({ time }) : `${at.date}, ${time}`;
  };
  return {
    row: (value) => {
      const at = read(value);
      if (!at) return value;
      return at.today ? at.clock : at.yesterday ? t.yesterday : at.date;
    },
    sentence: (value) => sentence(value, "clock"),
    exact: (value) => sentence(value, "seconds"),
    last: (value) => {
      const at = read(value);
      return at?.today ? t.lastRequest({ time: at.clock }) : sentence(value, "clock");
    },
    date: (value) => read(value)?.date ?? value,
  };
};

/** How long the answer took: "96 ms", "2,1 s". */
export const durationOf = (log: WebhookLog, locale: string) => {
  if (log.durationMs === null) return "–";
  if (log.durationMs < 1000) return `${log.durationMs} ms`;
  return `${new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(log.durationMs / 1000)} s`;
};
export const hostOf = (log: WebhookLog) => (URL.canParse(log.url) ? new URL(log.url).host : log.url);
/** The path with its query, as it stands after the host. */
export const pathOf = (log: WebhookLog) => `${log.path || "/"}${log.query}`;
/** Bytes of a body as a person reads them: "38 B", "1,2 KB". */
export const sizeOf = (log: WebhookLog, locale: string) => {
  if (!log.requestBody) return "–";
  const bytes = new TextEncoder().encode(log.requestBody).length;
  if (bytes < 1024) return `${bytes} B`;
  return `${new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(bytes / 1024)} KB`;
};
/** What a request is about in one line: the event a service names (type, topic, event, action), else its body or query. */
export const summaryOf = (log: WebhookLog) => {
  const parsed = parseJsonLike(log.requestBody);
  if (parsed.ok && parsed.value && typeof parsed.value === "object" && !Array.isArray(parsed.value)) {
    const fields = new Map<string, unknown>(Object.entries(parsed.value));
    for (const key of ["type", "topic", "event", "action", "event_type"]) {
      const value = fields.get(key);
      if (typeof value === "string" && value) return value;
    }
  }
  // services that name their event in a header (Shopify, GitHub, GitLab)
  for (const [name, value] of Object.entries(log.requestHeaders ?? {})) if (/^x-[a-z-]*(topic|event)$/i.test(name) && value) return value;
  if (log.requestBody) return shortBody(log.requestBody);
  return log.query || "–";
};
const shortBody = (value: string) => {
  const compact = value.replace(/\s+/g, " ").trim();
  return compact.length > 140 ? `${compact.slice(0, 140)}…` : compact;
};

export const parseJsonLike = (value: unknown): { ok: true; value: unknown } | { ok: false; value: string } => {
  if (value === null || value === undefined) return { ok: false, value: "" };
  if (typeof value !== "string") return { ok: true, value };
  let current: unknown = value.trim();
  // a body may hold JSON as a JSON string; read it at most twice
  for (let round = 0; round < 2; round++) {
    if (typeof current !== "string") return { ok: true, value: current };
    const trimmed = current.trim();
    if (!trimmed || !["{", "[", '"'].includes(trimmed[0] ?? "")) break;
    try {
      current = JSON.parse(trimmed);
    } catch {
      break;
    }
  }
  return typeof current === "string" ? { ok: false, value: current } : { ok: true, value: current };
};
export const rawText = (value: unknown) =>
  value === null || value === undefined ? "" : typeof value === "string" ? value : JSON.stringify(value, null, 2);

/** Nested fields as dot paths ("data.object.id"), three levels deep; deeper values stay JSON. */
export const flatten = (value: unknown, prefix = "", depth = 0): (readonly [string, unknown])[] => {
  const name = (key: string) => (prefix ? `${prefix}.${key}` : key);
  if (Array.isArray(value) && depth < 3) return value.flatMap((item, index) => flatten(item, name(String(index)), depth + 1));
  if (value && typeof value === "object" && depth < 3)
    return Object.entries(value).flatMap(([key, item]) => flatten(item, name(key), depth + 1));
  return [[prefix || "value", value] as const];
};
