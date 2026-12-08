import { describe, expect, test } from "bun:test";
import { renderComposeContent, renderDraftBodyHtml } from "./compose-renderer";

// A draft's page shows the lines its message will have: the same renderer as the send, compared element by element.
const sent = (body: string) => {
  const rendered = renderComposeContent({
    body,
    format: "markdown",
    customCss: "",
    renderLiquid: false,
    context: {
      actor: { display_name: "Jan Kroll", email: "jan@solberg-kramer.example" },
      mailbox: { name: "Kontakt", description: "" },
      sender: { display_name: "Kontakt", email: "kontakt@solberg-kramer.example", reply_to: "" },
      message: { subject: "Treppe", to: [], cc: [] },
    },
  });
  if (!rendered.ok || !rendered.data.html) throw new Error("the send renderer refused the fixture");
  return rendered.data.html;
};
// what a reader sees: the elements and their text, without the inlined design (style, class) the send adds
const shape = (html: string) =>
  html
    .replace(/\s(?:style|class)="[^"]*"/g, "")
    .replace(/<\/?(?:html|head|body|meta|title|style)[^>]*>/g, "")
    .replaceAll("&nbsp;", " ")
    .replace(/>\s+</g, "><")
    .replace(/^<div>([\s\S]*)<\/div>$/, "$1")
    .trim();

describe("a draft's text on its page", () => {
  const cases: [string, string][] = [
    ["a single line break", "Viele Grüße\nJan Kroll"],
    ["a list and a closing", "Hallo Herr Winter,\n\n- Lauflänge 3,40 m\n- Handlauf beidseitig\n\nViele Grüße\nJan Kroll"],
    ["a code block", "Bitte so eintragen:\n\n```\nStufe 1\nStufe 2\n```\n\nDanke"],
    ["a backslash break", "Erste Zeile\\\nzweite Zeile"],
    ["Windows line ends", "Hallo,\r\n\r\nerste Zeile\r\nzweite Zeile\r\n"],
    ["empty paragraphs kept as blank lines", "Hallo\n\n\n\nnach zwei Leerzeilen"],
  ];
  for (const [name, body] of cases) {
    test(`${name} reads as the sent message shows it`, () => {
      const page = renderDraftBodyHtml(body);
      expect(page).not.toBeNull();
      expect(shape(page ?? "")).toBe(shape(sent(body)));
    });
  }

  test("no backslash or doubled paragraph appears where the source had none", () => {
    const page = renderDraftBodyHtml("Erste Zeile\\\nzweite Zeile") ?? "";
    expect(page).not.toContain("\\");
    expect(renderDraftBodyHtml("a\r\nb")).toBe(renderDraftBodyHtml("a\nb"));
  });
});
