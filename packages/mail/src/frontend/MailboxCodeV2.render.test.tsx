import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../../ui/test/ssr-test-plugin";

// The mailbox's Code page on UI v2 (mockup cloud-dev/m-mail-v2 v2, "06-code"), as the server renders it: Mail's
// sidebar with this mailbox's Code open, the Code's head with its facts, the tabs as addresses, and the history.
const root = mkdtempSync(join(tmpdir(), "mail-code-v2-render-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));
const { default: MailboxCodeV2 } = await import("./MailboxCodeV2.island");
const { mailboxCodeV2Props } = await import("./MailboxCodeV2.fixture");
const { LocaleProvider } = await import("@k2b/ui");

const render = (options: Parameters<typeof mailboxCodeV2Props>[0]) =>
  renderToString(() =>
    createComponent(LocaleProvider, {
      locale: options.locale,
      get children() {
        return createComponent(MailboxCodeV2, mailboxCodeV2Props(options));
      },
    }),
  );
const text = (html: string) =>
  html
    .replace(/<!--[^>]*-->/g, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();

test("the head names the mailbox's Code, what it is, and its facts", () => {
  const html = render({ locale: "de", tab: "history" });
  const words = text(html);
  expect(words).toContain("Code · Kontakt");
  expect(words).toContain("Automatisierungen dieses Postfachs");
  expect(words).toContain("zuletzt geändert");
  for (const label of ["Läufe heute", "Fehler 7 Tage", "Zustand"]) expect(words).toContain(label);
  expect(words).toContain("Aktiv");
});

test("the tabs are addresses and the open one is the current page", () => {
  const html = render({ locale: "de", tab: "history" });
  expect(html).toMatch(/<a href="\/app\/mail\/Mb4kd2\/code"[^>]*>Code/);
  expect(html).toContain('href="/app/mail/Mb4kd2/code?catchUp=1"');
  expect(html).toMatch(/<a href="\/app\/mail\/Mb4kd2\/code\?history=1" aria-current="page"[^>]*>Frühere Regeln/);
  // the Code tab opens the shared Code page, the catch-up tab its step without a second title
  expect(render({ locale: "de", tab: "code" })).toMatch(/<a href="\/app\/mail\/Mb4kd2\/code" aria-current="page"/);
  const catchUp = render({ locale: "de", tab: "catchUp" });
  expect(catchUp).toMatch(/aria-current="page"[^>]*>Bestehende Mails verarbeiten/);
  expect(catchUp).not.toContain("mail-code-catchup__back");
});

test("the sidebar shows the mailboxes, the open one's folders and its Code at the foot", () => {
  const words = text(render({ locale: "de", tab: "history" }));
  for (const name of ["Kontakt", "Eingang", "Lieferanten", "Rechnungen", "Mira Solberg", "Code · Kontakt", "Ausgeblendet (1)"])
    expect(words).toContain(name);
});

test("the history shows each line as time, rule, conversation and outcome, and the earlier runs", () => {
  const words = text(render({ locale: "de", tab: "history" }));
  expect(words).toContain("Tage in UTC · nur lesen");
  expect(words).toMatch(/Was die Regeln am .* getan haben/);
  expect(words).toContain("Frühere Läufe");
  expect(words).toContain("Rechnungen an die Buchhaltung");
  expect(words).toContain("Fehlgeschlagen");
});

test("earlier runs stand newest first; a failed run says why in one red line, its steps stay closed", () => {
  const html = render({ locale: "de", tab: "history" });
  const words = text(html);
  const order = ["Rechnungen an die Buchhaltung", "Mails nach Art verteilen Erledigt", "Großkunden an Can Erledigt"].map((name) =>
    words.indexOf(name),
  );
  expect(order.every((at) => at >= 0)).toBe(true);
  expect(order).toEqual([...order].sort((a, b) => a - b));
  expect(html).toMatch(/<p[^>]*class="hsub"[^>]*data-tone="bad"[^>]*>move: Den Ordner „Rechnungen 2025“ gibt es nicht mehr\.<\/p>/);
  // the step list belongs to an opened run only
  expect(words).not.toContain("2 Schritte");
  expect(html).not.toMatch(/data-kind="run"[^>]*aria-expanded="true"/);
});

test("an opened run lists its steps with their errors; an opened entry its reasons", () => {
  const run = text(render({ locale: "de", tab: "history", history: "lauf" }));
  expect(run).toContain("move: Den Ordner „Rechnungen 2025“ gibt es nicht mehr.");
  const entry = render({ locale: "de", tab: "history", history: "eintrag" });
  expect(entry).toContain('aria-expanded="true"');
  expect(text(entry)).toContain("Unterhaltung öffnen");
});

test("the English page has its own words", () => {
  const words = text(render({ locale: "en", tab: "history" }));
  for (const label of ["Automations of this mailbox", "Runs today", "Errors, 7 days", "Retired rules", "Days in UTC · read-only"])
    expect(words).toContain(label);
});
