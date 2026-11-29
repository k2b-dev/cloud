import type { DateContext } from "@k2b/stdlib";
import type { Status } from "@k2b/ui/v2";
import { documentMessages } from "./messages";
import type { PublicDocument } from "./public-document-types";

/** The calendar day of an instant in a time zone ("2026-11-25"). */
const dayOf = (iso: string, timeZone?: string) =>
  formatter(
    `day|${timeZone}`,
    () => new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", timeZone }),
  ).format(new Date(iso));
const DAY_MS = 86_400_000;

/**
 * A document's state as a dot and its word, only what the data knows. A check that warns comes first ("Prüfen"): a
 * person must act. An e-invoice then says its due date against the page's today ("Fällig seit 9 Tagen" in amber, or
 * "Fällig 11.12."). Everything else is simply issued; a valid check is the normal case and says nothing. Nothing at a
 * Document records a draft, that it was sent or that it was paid, so no state says so.
 */
export const documentStateOf = (
  document: Pick<PublicDocument, "validationStatus" | "invoice">,
  locale: string,
  at: { now: string; timeZone?: string },
): { status?: Status; label: string } => {
  const t = documentMessages.resolve([locale]).t;
  if (document.validationStatus === "warning") return { status: "warn", label: t.checkDocument };
  const due = document.invoice?.dueDate;
  if (due) {
    const days = Math.round((Date.parse(dayOf(at.now, at.timeZone)) - Date.parse(due)) / DAY_MS);
    if (days > 0) return { status: "warn", label: t.overdueSince({ days }) };
    if (days === 0) return { label: t.dueToday };
    return { label: t.dueOn({ date: documentDueDay(due, locale) }) };
  }
  return { label: t.issued };
};

/** A due date as a short day ("11.12."); another year than today's adds the year. */
export const documentDueDay = (date: string, locale: string, weekday = false): string =>
  formatter(
    `due|${locale}|${weekday}`,
    () => new Intl.DateTimeFormat(locale, { ...(weekday ? { weekday: "short" } : {}), day: "2-digit", month: "2-digit", timeZone: "UTC" }),
  ).format(new Date(`${date}T00:00:00Z`));

const amountFormats = new Map<string, Intl.NumberFormat>();
/** An e-invoice's amount in its currency ("412,80 €"); a document without one has none. */
export const documentAmount = (invoice: PublicDocument["invoice"], locale: string): string | undefined => {
  if (!invoice?.amount || !invoice.currency) return undefined;
  const value = Number(invoice.amount);
  if (!Number.isFinite(value)) return undefined;
  const key = `${locale}|${invoice.currency}`;
  const found = amountFormats.get(key) ?? new Intl.NumberFormat(locale, { style: "currency", currency: invoice.currency });
  amountFormats.set(key, found);
  return found.format(value);
};

/**
 * The colour of a document's sign, by its type (mockup p-docs: a PDF in red, a document of data or text in cyan). A
 * kind colour of the platform's sign does not exist for file types, so the mockup's two colours stand.
 */
export const documentTypeColor = (document: Pick<PublicDocument, "artifacts" | "primaryArtifactKey">): string =>
  document.artifacts.find((artifact) => artifact.key === document.primaryArtifactKey)?.mimeType === "application/pdf"
    ? "#dc2626"
    : "#0891b2";

/** One formatter per locale, zone and form: a list of 1,000 documents formats 1,000 dates with them. */
const formatters = new Map<string, Intl.DateTimeFormat>();
const formatter = (key: string, make: () => Intl.DateTimeFormat) => {
  const found = formatters.get(key) ?? make();
  formatters.set(key, found);
  return found;
};

/** When a document was issued, short and with its weekday ("Fr., 27.11."); another year adds the year. */
export const documentWhen = (iso: string, dateConfig?: DateContext): string => {
  const zone = dateConfig?.timeZone;
  const year = formatter(`year|${zone}`, () => new Intl.DateTimeFormat("en", { year: "numeric", timeZone: zone }));
  const date = new Date(iso);
  const sameYear = year.format(date) === year.format(new Date());
  return formatter(
    `${dateConfig?.locale}|${zone}|${sameYear}`,
    () =>
      new Intl.DateTimeFormat(dateConfig?.locale, {
        weekday: "short",
        day: "2-digit",
        month: "2-digit",
        ...(sameYear ? {} : { year: "numeric" }),
        timeZone: zone,
      }),
  ).format(date);
};
