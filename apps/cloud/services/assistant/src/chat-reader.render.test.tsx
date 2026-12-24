import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../../../../packages/ui/test/ssr-test-plugin";

const root = mkdtempSync(resolve(tmpdir(), "assistant-chat-reader-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
afterAll(() => rmSync(root, { recursive: true, force: true }));

const { bindView } = await import("@k2b/cloud/blocks");
const { BlockTree } = await import("@k2b/cloud/blocks/ui");
const { LocaleProvider } = await import("@k2b/ui");
const { chatReaderView } = await import("./chat-reader");

test("the server draws a chat preview as the search shows it: details, Gustav's latest answer, then the chat's results", () => {
  const view = bindView(
    chatReaderView(
      {
        id: "Chat01",
        title: "Zahlungserinnerung für Rechnung 2026-118",
        project: { id: "Proj01", name: "Buchhaltung" },
        place: null,
        lastUsedAt: "2026-11-27T15:40:00Z",
        latestAnswer: "Offen sind **8.493,20 €**, fällig war der 26.11.2026.",
        results: [{ title: "Zahlungserinnerung.pdf", kind: "file", lastSeenAt: "2026-11-27T15:20:00Z" }],
      },
      { locale: "de", timeZone: "Europe/Berlin" },
    ),
    {},
  );
  const html = renderToString(() =>
    createComponent(LocaleProvider, {
      locale: "de",
      get children() {
        return createComponent(BlockTree, { blocks: view.blocks, host: "preview", locale: "de", timeZone: "Europe/Berlin" });
      },
    }),
  );
  const shown = html
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ");
  for (const part of [
    "Projekt",
    "Buchhaltung",
    "Zuletzt",
    "16:40",
    "Letzte Antwort",
    "Ergebnisse im Chat",
    "Zahlungserinnerung.pdf",
    "Datei",
  ])
    expect(shown).toContain(part);
  expect(html).toContain("<strong>8.493,20 €</strong>");
  expect(shown.indexOf("Letzte Antwort")).toBeLessThan(shown.indexOf("Ergebnisse im Chat"));
});
