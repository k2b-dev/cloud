import { convert } from "html-to-text";

export const MAX_HYDRATION_HTML_LENGTH = 10 * 1024 * 1024;
export const MESSAGE_TEXT_REPAIR_FAILED = "MIME_TEXT_REPAIR_FAILED";

/** MailParser skips HTML-to-text within multipart/alternative. Every text consumer
 * needs the same projection, including a durable empty string for whitespace-only HTML. */
export const deriveMessageText = (plain: string, html: string | null): string => {
  let text = plain.replaceAll("\u0000", "").toWellFormed();
  if (!text.trim() && html !== null) {
    try {
      if (html.length > MAX_HYDRATION_HTML_LENGTH) throw new Error("Message HTML is too large to convert to text");
      text = convert(html, {
        wordwrap: false,
        limits: { maxInputLength: MAX_HYDRATION_HTML_LENGTH, maxDepth: 1000 },
      });
    } catch (cause) {
      throw Object.assign(new Error("Message HTML could not be converted to text", { cause }), {
        code: "MIME_TEXT_CONVERSION_FAILED",
      });
    }
  }
  text = text.replaceAll("\u0000", "").toWellFormed();
  return text.trim() ? text : "";
};
