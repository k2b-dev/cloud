import { describe, expect, test } from "bun:test";
import { err } from "@k2b/stdlib";
import { localizeMailError } from "./error-messages";
import { mailLimitFailure, mailLimitMessages } from "./limit-errors";

describe("Mail limit rejections", () => {
  test("has complete English and German catalogs", () => {
    expect(mailLimitMessages.check()).toEqual([]);
  });

  // The English sentences are the ones API clients read before the reasons existed; they must not change.
  test.each([
    ["assignees", 20, "A conversation can have at most 20 assignees", "Eine Unterhaltung kann höchstens 20 Zuständige haben."],
    ["conversations", 50, "Pass 1 to 50 conversations", "Wähle 1 bis 50 Unterhaltungen."],
    [
      "resultSize",
      255 * 1024,
      "Result exceeds the response limit; narrow the query",
      "Das Ergebnis ist zu groß für eine Antwort. Grenze die Abfrage weiter ein.",
    ],
    ["attachmentSize", 100 * 1024 * 1024, "Attachment exceeds the 100 MiB file limit", "Ein Anhang darf höchstens 100 MiB groß sein."],
    [
      "draftAttachmentSize",
      100 * 1024 * 1024,
      "Draft attachments cannot exceed 100 MiB",
      "Ein Anhang eines Entwurfs darf höchstens 100 MiB groß sein.",
    ],
    [
      "draftAttachmentsTotal",
      100 * 1024 * 1024,
      "Draft attachments cannot exceed 100 MiB in total",
      "Die Anhänge eines Entwurfs dürfen zusammen höchstens 100 MiB groß sein.",
    ],
    ["draftAttachmentCount", 200, "A draft can hold at most 200 attachments", "Ein Entwurf kann höchstens 200 Anhänge haben."],
    [
      "inlineAttachmentSize",
      105 * 1024,
      "Inline attachment exceeds the 105 KiB capability limit",
      "Ein eingebetteter Anhang darf höchstens 105 KiB groß sein.",
    ],
    [
      "inlineAttachmentsSize",
      105 * 1024,
      "Inline attachments exceed the 105 KiB capability limit",
      "Eingebettete Anhänge dürfen zusammen höchstens 105 KiB groß sein.",
    ],
    ["keepReasonLength", 500, "Reason must be at most 500 characters", "Die Begründung darf höchstens 500 Zeichen lang sein."],
    ["requestBody", 1048576, "Request body cannot exceed 1048576 bytes", "Die Anfrage darf höchstens 1.048.576 Bytes groß sein."],
  ] as const)("localizes %s with its limit without changing the English message or the code", (reason, limit, english, german) => {
    const failure = mailLimitFailure(reason, limit);
    expect(failure).toMatchObject({ code: "BAD_INPUT", status: 400, message: english, mailLimit: { reason, limit } });
    for (const locale of ["en", "en-GB", "fr", undefined]) {
      expect(localizeMailError(failure, locale)).toEqual(failure);
    }
    for (const locale of ["de", "de-CH"]) {
      expect(localizeMailError(failure, locale)).toEqual({ ...failure, message: german });
    }
  });

  test("leaves unrelated or malformed limit details to the generic localizer", () => {
    for (const mailLimit of [
      null,
      "assignees",
      {},
      { reason: "unknown", limit: 1 },
      { reason: "assignees" },
      { reason: "assignees", limit: "20" },
    ]) {
      const error = { ...err.badInput("Other input"), mailLimit };
      expect(localizeMailError(error, "en")).toEqual(error);
      expect(localizeMailError(error, "de").message).toBe("Die Angaben sind ungültig. Prüfe sie und versuche es erneut.");
    }
  });
});
