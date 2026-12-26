import { describe, expect, test } from "bun:test";
import type { RelativeDateContext } from "@k2b/stdlib";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { createDomTestHarness } from "../../../../../../../../../packages/ui/test/dom";
import "./ssr-test-plugin";

const { LocaleProvider } = await import("@k2b/ui");
const { default: NoteDetails } = await import("./NoteDetails");
const base = "2026-10-16T19:30:00.000Z";
const edited = "2026-10-16T19:18:00.000Z";
const dateConfig: RelativeDateContext = { locale: "de", timeZone: "UTC", base };
type Props = Parameters<typeof NoteDetails>[0];
const renderPanel = (overrides: Partial<Props> = {}) =>
  renderToString(() =>
    createComponent(LocaleProvider, {
      locale: "de",
      get children() {
        return createComponent(NoteDetails, {
          mode: "edit",
          initiallyOpen: true,
          attachments: [],
          tags: [],
          namedBlocks: [],
          notebookId: "book01",
          noteId: "note01",
          noteTitle: "Wareneingang",
          contentMd: "# Wareneingang",
          lockedAt: null,
          historyIncomplete: false,
          isLocked: false,
          canWrite: true,
          currentUserId: "me",
          dateConfig,
          ...overrides,
        });
      },
    }),
  );
const inspect = (overrides: Partial<Props>, check: (document: Document) => void) => {
  const dom = createDomTestHarness();
  try {
    dom.root.innerHTML = renderPanel(overrides);
    check(dom.document);
  } finally {
    dom.cleanup();
  }
};
const text = (element: Element | null | undefined) => element?.textContent?.replace(/\s+/g, " ").trim() ?? "";
describe("the note's details, direction B, at the first render", () => {
  test("the tinted head: its sign, its name as the pane's h2, ⋯ and ×, then who is here", () => {
    inspect({}, (document) => {
      const pane = document.querySelector('[data-k2-part="Pane"][data-detail]');
      expect(pane).not.toBeNull();
      const head = pane?.querySelector('[data-slot="head"] > [data-k2-part="Canvas"] > .nb-dhead');
      // the sign slot stays where the note's symbol goes
      expect(head?.querySelector(".nb-hrow > .nb-sign")).not.toBeNull();
      // the note's own title is the page's h1: the pane names it one level below, and never as a second h1
      expect(pane?.querySelector("h1")).toBeNull();
      expect(text(head?.querySelector("h2"))).toBe("Wareneingang");
      // the last change stands under the note's own title
      expect(head?.querySelector(".nb-ometa")).toBeNull();
      const actions = [...(head?.querySelectorAll(".nb-x button") ?? [])].map((button) => button.getAttribute("aria-label"));
      expect(actions).toEqual(["Weitere Aktionen", "Notizdetails schließen"]);
      // who is here is known only after the socket answers; until then the row says so, with the note's link
      expect(text(head?.querySelector(".nb-pres .nb-nm"))).toBe("Gerade hier");
      expect(text(head?.querySelector(".nb-pres"))).toContain("Link kopieren");
    });
  });
  test("locked and read-only say so in the meta line", () => {
    expect(renderPanel({ isLocked: true, lockedAt: edited })).toContain("Gesperrt");
    expect(renderPanel({ mode: "read", canWrite: false })).toContain("Nur lesen");
  });
  test("a closed panel renders nothing", () => {
    inspect({ initiallyOpen: false }, (document) => expect(document.querySelector('[data-k2-part="Pane"]')).toBeNull());
  });
  test("the column keeps the tags and the size; what stands under the note's title is not here a second time", () => {
    for (const canWrite of [true, false])
      inspect({ canWrite, mode: canWrite ? "edit" : "read", tags: ["kühlkette"] }, (document) => {
        expect([...document.querySelectorAll("h3")].map((item) => text(item))).toEqual(["Tags", "Eigenschaften"]);
        expect(document.querySelector('a[href="/app/notebooks/book01/notes?tag=k%C3%BChlkette"]')).not.toBeNull();
        expect(text(document.body)).not.toMatch(/Inhalt|Verlinkt von|Verweist auf|Anhänge|Aktivität|Erstellt|Kommentare|Zugriff/);
        expect(text(document.body).includes("+ Tag")).toBe(canWrite);
      });
  });
});
