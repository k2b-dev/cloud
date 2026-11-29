import type { DateContext } from "@k2b/stdlib";
import type { Status } from "@k2b/ui/v2";
import { documentMessages } from "./messages";
import type { PublicDocument } from "./public-document-types";

/**
 * A document's state as a dot and its word. A stored Document never changes; what it has to say is its check (an
 * E-Invoice is valid, has a warning, or was not checked). Without a check it is simply issued.
 */
export const documentStateOf = (document: Pick<PublicDocument, "validationStatus">, locale: string): { status?: Status; label: string } => {
  const t = documentMessages.resolve([locale]).t;
  if (document.validationStatus === "valid") return { status: "ok", label: t.valid };
  if (document.validationStatus === "warning") return { status: "warn", label: t.warning };
  if (document.validationStatus === "unchecked") return { label: t.unchecked };
  return { label: t.issued };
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
