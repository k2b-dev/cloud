import type { DateContext } from "@k2b/stdlib";
import { text } from "@k2b/stdlib";
import type { Document } from "../../../../contracts";
import { resolvePublicMessages } from "../../messages";
import type { SharedDocument } from "./PublicDocumentShare";

const KINDS: Record<string, string> = { "application/pdf": "PDF", "text/csv": "CSV", "application/xml": "XML", "application/zip": "ZIP" };

/** The calendar day of an instant in a zone, as `YYYY-MM-DD`, to count whole days between two instants. */
const dayKey = (instant: Date, timeZone: string) =>
  new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(instant);
const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

/**
 * What the visitor's page says about a shared file, in the visitor's locale and zone: one sentence of what it is and
 * who shared it, its size, the day it was issued, and until when the link lasts with the time left ("noch 4 Tage";
 * on its last day the hour, "noch bis 18:00").
 */
export const sharedDocumentFacts = (input: {
  document: Pick<Document, "filename" | "artifacts" | "primaryArtifactKey" | "templateSnapshot" | "createdAt">;
  expiresAt: string;
  sharedBy?: string;
  downloadHref: string;
  dateConfig: DateContext;
  now: Date;
}): SharedDocument => {
  const locale = input.dateConfig.locale ?? "en";
  const timeZone = input.dateConfig.timeZone ?? "UTC";
  const { t } = resolvePublicMessages(locale);
  const primary =
    input.document.artifacts.find((artifact) => artifact.key === input.document.primaryArtifactKey) ?? input.document.artifacts[0];
  const template = input.document.templateSnapshot.name;
  const what = typeof template === "string" && template.trim() ? template.trim() : undefined;
  const sentence = input.sharedBy
    ? what
      ? `${what} · ${t.sharedBy({ name: input.sharedBy })}`
      : t.sharedByAlone({ name: input.sharedBy })
    : what;
  const expires = new Date(input.expiresAt);
  const days = daysBetween(dayKey(input.now, timeZone), dayKey(expires, timeZone));
  const time = new Intl.DateTimeFormat(locale, { timeZone, hour: "2-digit", minute: "2-digit" }).format(expires);
  return {
    filename: input.document.filename,
    kind: KINDS[primary?.mimeType ?? ""],
    sentence,
    size: primary ? text.pprintBytes(primary.sizeBytes, { mode: "si", locale }) : "",
    issued: new Intl.DateTimeFormat(locale, { timeZone, weekday: "short", day: "2-digit", month: "2-digit", year: "numeric" }).format(
      new Date(input.document.createdAt),
    ),
    validUntil: new Intl.DateTimeFormat(locale, { timeZone, weekday: "short", day: "2-digit", month: "2-digit" }).format(expires),
    left: days <= 0 ? t.untilToday({ time }) : t.daysLeft({ count: days }),
    endsToday: days <= 0,
    downloadHref: input.downloadHref,
  };
};
