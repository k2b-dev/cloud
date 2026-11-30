import { describe, expect, test } from "bun:test";
import { type MailCopyTextMessage, mailConversationCopyText, mailMessageBodyText, mailMessageCopyText } from "./mail-copy-text";

// Invented messages only.
const labels = { from: "Von", to: "An", cc: "Cc", date: "Datum", subject: "Betreff", linkRemoved: "[Link entfernt]" };
const formatDate = (value: string) => `am ${value.slice(0, 10)}`;
const message = (overrides: Partial<MailCopyTextMessage> = {}): MailCopyTextMessage => ({
  from: [{ name: "Henrik Brandt", address: "henrik@holzwerk.example" }],
  to: [{ name: null, address: "kontakt@tischlerei.example" }],
  cc: [],
  sentAt: "2026-11-26T09:12:00.000Z",
  internalDate: "2026-11-26T09:12:05.000Z",
  subject: "Angebot Eichenplatten",
  plainText: null,
  sanitizedHtml: null,
  security: null,
  ...overrides,
});

describe("mail copy as text", () => {
  test("a text part is the body as it stands, with the header lines above it", () => {
    const text = mailMessageCopyText(
      message({
        plainText: "Guten Tag,\r\n\r\ndie Platten kommen in KW 49.\r\n\r\n\r\n\r\nGruß\r\nHenrik",
        cc: [{ name: "Mira Solberg", address: "mira@tischlerei.example" }],
      }),
      labels,
      formatDate,
    );
    expect(text).toBe(
      [
        "Von: Henrik Brandt <henrik@holzwerk.example>",
        "An: kontakt@tischlerei.example",
        "Cc: Mira Solberg <mira@tischlerei.example>",
        "Datum: am 2026-11-26",
        "Betreff: Angebot Eichenplatten",
        "",
        "Guten Tag,",
        "",
        "die Platten kommen in KW 49.",
        "",
        "Gruß",
        "Henrik",
      ].join("\n"),
    );
  });

  test("no Cc line without one", () => {
    expect(mailMessageCopyText(message({ plainText: "Hallo" }), labels, formatDate)).not.toContain("Cc:");
  });

  test("HTML becomes readable text: links as text (url), lists, no images or hidden parts", () => {
    const body = mailMessageBodyText(
      message({
        sanitizedHtml: [
          '<div style="display:none">Vorschauzeile, die niemand sieht</div>',
          "<p>Die <b>Liste</b>:</p>",
          "<ul><li>14 Platten</li><li>2 Paletten</li></ul>",
          '<p>Siehe <a href="https://holzwerk.example/angebot/4471">das Angebot</a> und https://holzwerk.example.</p>',
          '<p><img src="https://tracker.example/pixel.gif" alt="Logo"> Danke</p>',
          "<p hidden>versteckt</p>",
        ].join(""),
      }),
      labels,
    );
    expect(body).toBe(
      [
        "Die Liste:",
        "",
        "- 14 Platten",
        "- 2 Paletten",
        "",
        "Siehe das Angebot (https://holzwerk.example/angebot/4471) und https://holzwerk.example.",
        "",
        "Danke",
      ].join("\n"),
    );
    expect(body).not.toContain("tracker.example");
    expect(body).not.toContain("Vorschauzeile");
  });

  test("a quoted reply keeps its quote marks", () => {
    const body = mailMessageBodyText(
      message({
        sanitizedHtml:
          "<p>Passt, danke.</p><p>Am Mo schrieb Mira:</p><blockquote><p>Können Sie bis Freitag liefern?</p><p>Gruß Mira</p></blockquote>",
      }),
      labels,
    );
    expect(body).toBe("Passt, danke.\n\nAm Mo schrieb Mira:\n\n> Können Sie bis Freitag liefern?\n>\n> Gruß Mira");
  });

  test("with links disabled by a security policy no address is copied, neither from links nor from the words", () => {
    const quarantined = { security: { linksDisabled: true } };
    const html = mailMessageBodyText(
      message({
        ...quarantined,
        sanitizedHtml: '<p>Bitte <a href="https://login.bank.invalid/reset">hier bestätigen</a> oder https://login.bank.invalid.</p>',
      }),
      labels,
    );
    expect(html).toBe("Bitte hier bestätigen oder [Link entfernt]");
    const plain = mailMessageBodyText(message({ ...quarantined, plainText: "Konto prüfen: www.bank.invalid/verify jetzt" }), labels);
    expect(plain).toBe("Konto prüfen: [Link entfernt] jetzt");
  });

  test("a conversation is copied oldest first, each message with its header lines", () => {
    const newer = message({ subject: "Re: Angebot", plainText: "Antwort", internalDate: "2026-11-27T08:00:00.000Z", sentAt: null });
    const older = message({ plainText: "Frage" });
    const text = mailConversationCopyText([newer, older], labels, formatDate);
    const [first, second] = text.split("\n\n----------------------------------------\n\n");
    expect(first).toEndWith("Frage");
    expect(second).toContain("Datum: am 2026-11-27");
    expect(second).toEndWith("Antwort");
  });

  test("a message without loaded text still gives its header lines", () => {
    expect(mailMessageCopyText(message(), labels, formatDate)).toEndWith("Betreff: Angebot Eichenplatten");
  });
});
