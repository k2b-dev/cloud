import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../../../../../packages/ui/test/ssr-test-plugin";

// The mailbox's automations on UI v2 (mockup cloud-dev/code-ueberall v4, Mail), as the server renders it: Mail's
// sidebar with "Automationen" open under the mailbox's folders, the shared Code view with its head and tabs, Mail's own
// tab "Frühere Regeln" at `?history=1`, and the step that processes existing mail as a tab at `?catchUp=1`.
const root = mkdtempSync(join(tmpdir(), "mail-code-v2-render-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));
const { default: MailboxCodeV2 } = await import("./MailboxCodeV2.island");
const { mailboxCodeV2Props } = await import("./MailboxCodeV2.fixture");
const { LocaleProvider } = await import("@k2b/ui");

const renderProps = (locale: "de" | "en", props: ReturnType<typeof mailboxCodeV2Props>) =>
  renderToString(() =>
    createComponent(LocaleProvider, {
      locale,
      get children() {
        return createComponent(MailboxCodeV2, props);
      },
    }),
  );
const render = (options: Parameters<typeof mailboxCodeV2Props>[0]) => renderProps(options.locale, mailboxCodeV2Props(options));
const text = (html: string) =>
  html
    .replace(/<!--[^>]*-->/g, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();

const openEvents = (html: string) =>
  html
    .split('data-k2-part="Digest.Entry"')
    .slice(1)
    .filter((entry) => /<button[^>]*aria-expanded="true"[^>]*>/.test(entry))
    .map(text);

test("the shared head names the mailbox's Code and its place", () => {
  const html = render({ locale: "de", tab: "history" });
  expect(html).toMatch(/<h1[^>]*>Code von Kontakt<\/h1>/);
  expect(html).toMatch(/class="cp-place"[^>]*>Postfach Kontakt · kontakt@druckerei\.example</);
  // the old Mail head is gone: one head, the shared one
  expect(html).not.toContain("mail-cp ohead");
  expect(html.match(/class="cp-head"/g)?.length).toBe(1);
  expect(text(html)).toContain("Automationen");
});

const tabWords = (html: string) =>
  [...(html.match(/<nav class="cp-tabs"[^>]*>([\s\S]*?)<\/nav>/)?.[1] ?? "").matchAll(/<a [^>]*>([\s\S]*?)<\/a>/g)].map((tab) =>
    text(tab[1] ?? ""),
  );
const current = (html: string) => html.match(/<nav class="cp-tabs"[\s\S]*?<a href="([^"]*)" aria-current="page"[^>]*>([\s\S]*?)<\/a>/);

test("the platform's five tabs, then Mail's own; ?history=1 opens the retired rules", () => {
  const html = render({ locale: "de", tab: "history" });
  const tabs = tabWords(html);
  expect(tabs.map((tab) => tab.replace(/\s*\d+$/, ""))).toEqual(["Übersicht", "Läufe", "Routen", "Dateien", "Rechte", "Frühere Regeln"]);
  // Routen always with its number
  expect(tabs[2]).toMatch(/^Routen \d+$/);
  const open = current(html);
  expect(open?.[1]).toBe("/app/mail/Mb4kd2/code?history=1");
  expect(text(open?.[2] ?? "")).toBe("Frühere Regeln 5");
  expect(html).toContain('class="mail-cp cbody"');
  // its count is the number of retired rules, only on its direct link
  expect(tabs.at(-1)).toBe("Frühere Regeln 5");
  expect(tabWords(render({ locale: "de", tab: "code" }))).not.toContain("Frühere Regeln 5");
});

test("the retired rules stand above the day's history, each with when it last ran", () => {
  const html = render({ locale: "de", tab: "history" });
  const words = text(html);
  expect(words).toContain("Die Mail-Regeln von vor dem Code. Sie laufen nicht mehr und stehen hier zum Nachlesen.");
  expect(words).toContain("Regel Lief bis");
  // a short date this year, the year for an older one, "nie" for a rule that never ran
  expect(words).toContain("Anfragen in Ordner Anfragen 09.11.");
  expect(words).toContain("Abwesenheitsnotiz Weihnachten 30.12.2025");
  expect(words).toContain("Großkunden markieren (nie eingeschaltet) nie");
  expect(words.indexOf("Lief bis")).toBeLessThan(words.search(/Was die Regeln am/));
  expect(words).not.toContain("weitere");
});

test("more rules than shown are named as a count; none get a quiet sentence; assigned-only readers get neither", () => {
  const rule = { name: "Regel", lastRunAt: null };
  const many = text(render({ locale: "de", tab: "history", rules: { items: [rule], total: 51 } }));
  expect(many).toContain("und 50 weitere");
  const none = render({ locale: "de", tab: "history", rules: { items: [], total: 0 } });
  expect(text(none)).toContain("Keine früheren Regeln Vor dem Code hatte dieses Postfach keine.");
  expect(tabWords(none).at(-1)).toBe("Frühere Regeln 0");
  const hidden = render({ locale: "de", tab: "history", rules: null });
  expect(tabWords(hidden).at(-1)).toBe("Frühere Regeln");
  expect(text(hidden)).not.toContain("Lief bis");
  expect(text(hidden)).toMatch(/Was die Regeln am .* getan haben/);
});

test("the plain address opens the overview; without the retired rules", () => {
  const html = render({ locale: "de", tab: "code" });
  expect(text(current(html)?.[2] ?? "")).toBe("Übersicht");
  expect(tabWords(html)).not.toContain("Bestehende Mails verarbeiten");
  expect(html).not.toContain('href="/app/mail/Mb4kd2/code?history=1"');
  expect(html).not.toContain("mail-cp cbody");
});

test("?catchUp=1 opens the step as a tab while its address is open, without a second title", () => {
  const html = render({ locale: "de", tab: "catchUp" });
  const open = current(html);
  expect(open?.[1]).toBe("/app/mail/Mb4kd2/code?catchUp=1");
  expect(text(open?.[2] ?? "")).toBe("Bestehende Mails verarbeiten");
  expect(tabWords(html).at(-1)).toBe("Bestehende Mails verarbeiten");
  expect(html).not.toContain("mail-code-catchup__back");
});

test("the sidebar shows the mailboxes, the open one's folders and its automations under them", () => {
  const html = render({ locale: "de", tab: "history" });
  const words = text(html);
  for (const name of ["Kontakt", "Eingang", "Lieferanten", "Rechnungen", "Mira Solberg", "Automationen", "Ausgeblendet (1)"])
    expect(words).toContain(name);
  expect(words).not.toContain("Code · Kontakt");
  // "Automationen" stands after the mailbox's own folders and before the next mailbox, as the open place
  const folder = html.indexOf('href="/app/mail/Mb4kd2?folder=Fold06"');
  expect(folder).toBeGreaterThan(-1);
  const after = html.slice(folder);
  const automations = after.indexOf('href="/app/mail/Mb4kd2/code"');
  expect(automations).toBeGreaterThan(-1);
  expect(automations).toBeLessThan(after.indexOf('href="/app/mail/Mb7rch?inbox=1"'));
});

test("the day and the earlier runs use the shared timeline, preserving the entry and run links", () => {
  const html = render({ locale: "de", tab: "history" });
  const words = text(html);
  expect(html).toContain('data-k2-part="Digest.Entry"');
  expect(html).toMatch(/<a [^>]*href="[^"]*[?&](?:amp;)?entry=/);
  expect(html).toMatch(/<a [^>]*href="[^"]*[?&](?:amp;)?run=/);
  expect(html).not.toContain('class="hrow"');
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
  expect(html).toMatch(/<[^>]*data-tone="bad"[^>]*>move: Den Ordner „Rechnungen 2025“ gibt es nicht mehr\.<\//);
  // the step list belongs to an opened run only
  expect(words).not.toContain("2 Schritte");
  expect(openEvents(html)).toEqual([]);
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
  for (const label of [
    "Code of Kontakt",
    "Mailbox Kontakt · kontakt@druckerei.example",
    "Overview",
    "Rights",
    "Retired rules",
    "Automations",
    "Last ran",
    "Days in UTC · read-only",
  ])
    expect(words).toContain(label);
});

// Without a Code to show (none yet, no access to it, Core failed) the retired rules and the catch-up step stay reachable
// at their addresses: the shared frame keeps the app's tabs with the Code's notice in the overview's place.
for (const code of ["empty", "no-access", "error"] as const)
  describe(`without a Code to show (${code})`, () => {
    test("?history=1 still opens the retired rules with their list, day, entry and run", () => {
      const html = render({ locale: "de", tab: "history", code });
      expect(tabWords(html)).toEqual(["Übersicht", "Frühere Regeln 5"]);
      expect(current(html)?.[1]).toBe("/app/mail/Mb4kd2/code?history=1");
      const words = text(html);
      expect(words).toContain("Anfragen in Ordner Anfragen 09.11.");
      expect(words).toMatch(/Was die Regeln am .* getan haben/);
      expect(words).toContain("Postfach Kontakt · kontakt@druckerei.example");
      // an opened entry and an opened run keep their place
      expect(openEvents(render({ locale: "de", tab: "history", code, history: "eintrag" }))).toEqual([
        expect.stringContaining("Unterhaltung öffnen"),
      ]);
      // the opened run: its row says so, and its step list stands only in the details
      const run = render({ locale: "de", tab: "history", code, history: "lauf" });
      expect(openEvents(run)).toEqual([expect.stringContaining("2 Schritte")]);
      expect(text(run)).toContain("2 Schritte");
    });

    test("the plain address shows the Code's notice without the retired rules", () => {
      const html = render({ locale: "de", tab: "code", code });
      expect(tabWords(html)).toEqual([]);
      expect(text(html)).toContain(code === "error" ? "Die Code-Seite konnte nicht geladen werden." : "Code von Kontakt");
      expect(html).not.toContain('href="/app/mail/Mb4kd2/code?history=1"');
      expect(html).not.toContain("mail-cp cbody");
    });

    test("?catchUp=1 still opens the step, which says why nothing can be processed", () => {
      const props = mailboxCodeV2Props({ locale: "de", tab: "catchUp", code, catchUp: "pausiert" });
      // the loader's answer when the Code is not ready
      const html = renderProps("de", { ...props, catchUp: props.catchUp && { ...props.catchUp, blocked: "none" } });
      expect(text(current(html)?.[2] ?? "")).toBe("Bestehende Mails verarbeiten");
      expect(text(html)).toContain("Für dieses Postfach ist keine Automation eingeschaltet.");
    });
  });

// "Zugriff geben" opens the refused mailbox's own access dialog (`mail-code-access.ts`); without it the page could only
// offer who manages the mailbox.
test("a run refused at the mailbox: its right offers Zugriff geben instead of who manages it", () => {
  const props = mailboxCodeV2Props({ locale: "de", tab: "code", code: "refused" });
  const state = props.code.state;
  if (state.kind !== "ready" || state.refusal?.kind !== "target_refused") throw new Error("Expected the refused fixture");
  const own = state.targets?.find((row) => row.target.own)?.target;
  if (!own) throw new Error("Expected the mailbox as a target");
  const code = {
    ...props.code,
    tab: "rights" as const,
    state: {
      ...state,
      account: {
        principal: { type: "service_account" as const, serviceAccountId: "30000000-0000-4000-8000-000000000001" },
        status: "active" as const,
        display: {
          displayName: "Code von Kontakt",
          serviceAccountKind: "code" as const,
          serviceAccountDescription: "Dienstkonto eines Postfachs",
          serviceAccountHandle: "code-7k2q9m4xwt",
        },
      },
      refusal: { ...state.refusal, call: { capability: "mail.conversation.tag", title: "Unterhaltungen markieren", target: own } },
    },
  };
  // the refused right's own row; the head's notice links "Zugriff geben" to this tab on every host
  const refused = renderProps("de", { ...props, code }).match(/<li class="cp-grant" data-refused="">([\s\S]*?)<\/li>/)?.[1] ?? "";
  const row = text(refused);
  expect(row).toContain("Unterhaltungen markieren Mail · info@moebel-beispiel.de");
  expect(row).toContain("Zugriff fehlt");
  expect(refused).toMatch(/<button[^>]*>[\s\S]*Zugriff geben/);
  expect(row).not.toContain("Wer es verwaltet");
});
