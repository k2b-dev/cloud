import { expect, test } from "bun:test";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import "./frontend/[id]/_components/detail/ssr-test-plugin";

const { bindView } = await import("@k2b/cloud/blocks");
const { BlockTree } = await import("@k2b/cloud/blocks/ui");
const { LocaleProvider } = await import("@k2b/ui");
const { noteReaderView } = await import("./note-reader-view");

const render = (markdown: string) => {
  const view = bindView(
    noteReaderView({
      title: "Küche Berger – Montage",
      notebook: "Projekte 2026",
      updatedAt: "2026-11-25T10:00:00Z",
      tags: ["berger", "montage"],
      markdown,
      locale: "de",
      timeZone: "Europe/Berlin",
    }),
    {},
  );
  return renderToString(() =>
    createComponent(LocaleProvider, {
      locale: "de",
      get children() {
        return createComponent(BlockTree, { blocks: view.blocks, host: "preview", locale: "de", timeZone: "Europe/Berlin" });
      },
    }),
  );
};
const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();

test("the server draws a note preview as the search shows it: details, outline, then the opening as Markdown", () => {
  const html = render(
    [
      "# Küche Berger – Montage",
      "## Altbau",
      "- Wände bis 12 mm aus dem Lot",
      "## Zugang",
      "Lastenaufzug nur **7:30 bis 9 Uhr**.",
      "![Plan](https://tracker.example.test/pixel.png)",
    ].join("\n"),
  );
  const shown = text(html);
  for (const part of ["Notiz", "Notizbuch", "Projekte 2026", "Geändert", "25.11.2026", "#berger #montage", "Gliederung"])
    expect(shown).toContain(part);
  // The outline names each section once more, before the opening shows them as headings.
  expect(shown.indexOf("Gliederung")).toBeLessThan(shown.lastIndexOf("Altbau"));
  expect(html).toContain("<li>Wände bis 12 mm aus dem Lot</li>");
  expect(html).toContain("<strong>7:30 bis 9 Uhr</strong>");
  // The title heading is the preview's head, never a second time in its body.
  expect(shown).not.toContain("Küche Berger – Montage");
  // A preview loads no picture a note's author points at.
  expect(html).not.toContain("tracker.example.test");
});
