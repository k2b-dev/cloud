import { err, i18n, type ServiceError } from "@k2b/stdlib";

const mib = (bytes: number) => bytes / (1024 * 1024);
const kib = (bytes: number) => bytes / 1024;

/**
 * Rejections that name a limit: each has a stable reason and its limit, so every locale names the limit in its own
 * words. The English text is the sentence API clients have always read.
 */
export const mailLimitMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      assignees: ({ limit }: { limit: number }) => `A conversation can have at most ${limit} assignees`,
      conversations: ({ limit }: { limit: number }) => `Pass 1 to ${limit} conversations`,
      resultSize: (_: { limit: number }) => "Result exceeds the response limit; narrow the query",
      attachmentSize: ({ limit }: { limit: number }) => `Attachment exceeds the ${mib(limit)} MiB file limit`,
      draftAttachmentSize: ({ limit }: { limit: number }) => `Draft attachments cannot exceed ${mib(limit)} MiB`,
      draftAttachmentsTotal: ({ limit }: { limit: number }) => `Draft attachments cannot exceed ${mib(limit)} MiB in total`,
      draftAttachmentCount: ({ limit }: { limit: number }) => `A draft can hold at most ${limit} attachments`,
      inlineAttachmentSize: ({ limit }: { limit: number }) => `Inline attachment exceeds the ${kib(limit)} KiB capability limit`,
      inlineAttachmentsSize: ({ limit }: { limit: number }) => `Inline attachments exceed the ${kib(limit)} KiB capability limit`,
      keepReasonLength: ({ limit }: { limit: number }) => `Reason must be at most ${limit} characters`,
      requestBody: ({ limit }: { limit: number }) => `Request body cannot exceed ${limit} bytes`,
    },
    de: {
      assignees: ({ limit }) => `Eine Unterhaltung kann höchstens ${limit} Zuständige haben.`,
      conversations: ({ limit }) => `Wähle 1 bis ${limit} Unterhaltungen.`,
      resultSize: () => "Das Ergebnis ist zu groß für eine Antwort. Grenze die Abfrage weiter ein.",
      attachmentSize: ({ limit }) => `Ein Anhang darf höchstens ${mib(limit).toLocaleString("de")} MiB groß sein.`,
      draftAttachmentSize: ({ limit }) => `Ein Anhang eines Entwurfs darf höchstens ${mib(limit).toLocaleString("de")} MiB groß sein.`,
      draftAttachmentsTotal: ({ limit }) =>
        `Die Anhänge eines Entwurfs dürfen zusammen höchstens ${mib(limit).toLocaleString("de")} MiB groß sein.`,
      draftAttachmentCount: ({ limit }) => `Ein Entwurf kann höchstens ${limit} Anhänge haben.`,
      inlineAttachmentSize: ({ limit }) => `Ein eingebetteter Anhang darf höchstens ${kib(limit).toLocaleString("de")} KiB groß sein.`,
      inlineAttachmentsSize: ({ limit }) =>
        `Eingebettete Anhänge dürfen zusammen höchstens ${kib(limit).toLocaleString("de")} KiB groß sein.`,
      keepReasonLength: ({ limit }) => `Die Begründung darf höchstens ${limit.toLocaleString("de")} Zeichen lang sein.`,
      requestBody: ({ limit }) => `Die Anfrage darf höchstens ${limit.toLocaleString("de")} Bytes groß sein.`,
    },
  },
});

export type MailLimitReason = keyof ReturnType<typeof mailLimitMessages.resolve>["t"];
type MailLimitFailure = ServiceError & { mailLimit: { reason: MailLimitReason; limit: number } };

/** An input that exceeds a limit, with its reason and limit as data; the code stays `BAD_INPUT`. */
export const mailLimitFailure = (reason: MailLimitReason, limit: number): MailLimitFailure =>
  Object.assign(err.badInput(mailLimitMessages.resolve(["en"]).t[reason]({ limit })), { mailLimit: { reason, limit } });

const isReason = (value: unknown): value is MailLimitReason =>
  typeof value === "string" && Object.hasOwn(mailLimitMessages.resolve(["en"]).t, value);

/** The localized message of a limit failure, or null for any other error. */
export const localizedMailLimitMessage = (error: object, locale: string): string | null => {
  const detail = "mailLimit" in error ? error.mailLimit : null;
  if (!detail || typeof detail !== "object" || !("reason" in detail) || !isReason(detail.reason)) return null;
  if (!("limit" in detail) || typeof detail.limit !== "number") return null;
  return mailLimitMessages.resolve([locale]).t[detail.reason]({ limit: detail.limit });
};
