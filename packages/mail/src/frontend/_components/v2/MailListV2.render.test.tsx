import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../../../../ui/test/ssr-test-plugin";
import type { MailListError } from "../../../service/workspace";
import type { MailListEmpty } from "./MailListV2";

// Mail's empty list as the server renders it: the whole column holds one spot illustration of the place, a title, a
// sentence and at most one way out (approved set "Spot-Illustrationen v3").
const root = mkdtempSync(join(tmpdir(), "mail-list-v2-render-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));
const { default: MailListV2 } = await import("./MailListV2");
const { mailV2Messages } = await import("./mail-v2-messages");
const { LocaleProvider } = await import("@k2b/ui");

const render = (empty: MailListEmpty, options: { locale?: "de" | "en"; path?: string; error?: MailListError } = {}) => {
  const locale = options.locale ?? "de";
  return renderToString(() =>
    createComponent(LocaleProvider, {
      locale,
      get children() {
        return createComponent(MailListV2, {
          items: [],
          requestPath: options.path ?? "/app/mail/box1",
          selectedConversationId: null,
          selectedMessageId: null,
          dateConfig: { locale, timeZone: "Europe/Berlin" },
          error: options.error ?? null,
          empty,
          nextCursor: null,
          assigneeNames: () => [],
          text: mailV2Messages.resolve([locale]).t,
          label: "Unterhaltungen",
          onOpen: () => undefined,
          onRetry: () => undefined,
          onLoadMore: () => undefined,
        });
      },
    }),
  );
};
const motif = (html: string) => html.match(/data-k2-part="Illustration" data-name="([a-z]+)"/)?.[1] ?? null;
const title = (html: string) => html.match(/<h2[^>]*class="k2-state-title[^>]*>([^<]*)</)?.[1] ?? null;
const sentence = (html: string) => html.match(/class="k2-state-text">([^<]*)</)?.[1] ?? null;
const buttons = (html: string) => [...html.matchAll(/<span class="k2-btn-label">([^<]*)</g)].map((match) => match[1]);

describe("Mail's empty list", () => {
  test("an empty inbox shows the inbox, says new mail comes here, and offers the new message the floating button repeats", () => {
    const html = render({ kind: "inbox", compose: { label: "Neue Nachricht", icon: "pencil", href: "/app/mail/compose", floats: true } });
    expect(motif(html)).toBe("inbox");
    expect(title(html)).toBe("Dein Posteingang ist leer");
    expect(sentence(html)).toBe("Neue Nachrichten erscheinen hier, sobald sie ankommen.");
    expect(buttons(html)).toEqual(["Neue Nachricht"]);
    // on the phone the floating button stands for it: one main action per screen
    expect(html).toMatch(/<a[^>]*data-floats[^>]*href="\/app\/mail\/compose"|<a[^>]*href="\/app\/mail\/compose"[^>]*data-floats/);
  });

  test("all mail without a folder is not the inbox: it says the mailbox holds nothing and offers the new message", () => {
    const html = render({ kind: "all", compose: { label: "Neue Nachricht", icon: "pencil", href: "/app/mail/compose", floats: true } });
    expect(motif(html)).toBe("inbox");
    expect(title(html)).toBe("Keine Nachrichten");
    expect(sentence(html)).toBe("Nachrichten dieses Postfachs erscheinen hier, sobald sie ankommen.");
    expect(buttons(html)).toEqual(["Neue Nachricht"]);
    expect(html).not.toContain("Posteingang");
    expect(title(render({ kind: "all" }, { locale: "en" }))).toBe("No messages");
  });

  // Mail v3, V7: once something was done today, the empty inbox says so once, as its success
  test("an inbox emptied today says all is done and how much, also of all mail, and still offers the new message", () => {
    const compose = { label: "Neue Nachricht", icon: "pencil", href: "/app/mail/compose", floats: true };
    const html = render({ kind: "inbox", compose, done: { today: 12, automated: 5 } });
    expect(motif(html)).toBe("inbox");
    expect(title(html)).toBe("Alles erledigt");
    expect(sentence(html)).toBe("Heute 12 erledigt, 5 davon automatisch.");
    expect(buttons(html)).toEqual(["Neue Nachricht"]);
    expect(sentence(render({ kind: "all", done: { today: 1, automated: 0 } }))).toBe("Heute 1 erledigt.");
    const english = render({ kind: "inbox", done: { today: 12, automated: 5 } }, { locale: "en" });
    expect([title(english), sentence(english)]).toEqual(["All done", "12 done today, 5 of them automatically."]);
    // nothing done today: only that it is empty
    expect(title(render({ kind: "inbox", done: { today: 0, automated: 0 } }))).toBe("Dein Posteingang ist leer");
  });

  test("an inbox the person may only read has no way out", () => {
    const html = render({ kind: "inbox" });
    expect(motif(html)).toBe("inbox");
    expect(buttons(html)).toEqual([]);
  });

  test("an empty folder shows a folder and says what comes into it", () => {
    expect(sentence(render({ kind: "folder", role: "sent" }))).toBe("Nachrichten, die du sendest, erscheinen hier.");
    expect(sentence(render({ kind: "folder", role: "trash" }, { locale: "en" }))).toBe("Messages you delete appear here.");
    const html = render({ kind: "folder", role: null });
    expect(motif(html)).toBe("folder");
    expect(title(html)).toBe("Dieser Ordner ist leer");
    expect(sentence(html)).toBe("Nachrichten, die du hierher verschiebst, erscheinen hier.");
    expect(buttons(html)).toEqual([]);
  });

  test("an empty view shows the inbox as all done", () => {
    const html = render({ kind: "view" }, { locale: "en" });
    expect(motif(html)).toBe("inbox");
    expect(title(html)).toBe("No messages here");
    expect(sentence(html)).toBe("Conversations that fit this view appear here.");
  });

  test("a search without a match names it, and clears the search only where no head row does", () => {
    const html = render({ kind: "search", query: "Angebot 2027", reset: true }, { path: "/app/mail/box1?q=Angebot+2027" });
    expect(motif(html)).toBe("search");
    expect(title(html)).toBe("Nichts gefunden für „Angebot 2027“");
    expect(sentence(html)).toBe("Prüf die Schreibweise oder such mit anderen Wörtern.");
    expect(buttons(html)).toEqual(["Suche zurücksetzen"]);
    expect(html).toContain('href="/app/mail/box1"');
    // a list of conversations clears the search in its head row: the empty place keeps its picture and words, no button
    const headed = render({ kind: "search", query: "Angebot 2027", reset: false }, { path: "/app/mail/box1?q=Angebot+2027" });
    expect(title(headed)).toBe("Nichts gefunden für „Angebot 2027“");
    expect(buttons(headed)).toEqual([]);
    const filtered = render({ kind: "search", query: "", reset: true }, { locale: "en" });
    expect(title(filtered)).toBe("Nothing found");
    expect(sentence(filtered)).toBe("No message matches these filters.");
  });

  test("a list that could not load shows the error picture and tries again", () => {
    const html = render({ kind: "inbox" }, { error: "load_failed" });
    expect(motif(html)).toBe("error");
    expect(title(html)).toBe("Konnte nicht geladen werden");
    const retry = [...html.matchAll(/<button\b[^>]*class="k2-state-inline"[^>]*>([\s\S]*?)<\/button>/g)];
    expect(retry.map((match) => match[1]!.replace(/<[^>]*>/g, ""))).toEqual(["Erneut versuchen"]);
    expect(buttons(html)).toEqual([]);
  });
});
