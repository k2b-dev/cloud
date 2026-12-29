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
          taskProgress: { done: 3, total: 4 },
          attachments: [],
          backlinks: [],
          backlinksTotal: 0,
          relations: { outgoing: [], tags: [] },
          currentNotebookId: "book01",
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
/** The rows of the index, by their names. */
const indexNames = (root: ParentNode) =>
  [...root.querySelectorAll(".nb-ix .nb-rw:not(.nb-tags)")].map((row) => text(row.querySelector(".nb-nm") ?? row));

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
  test("the column keeps the tasks, the connections, the tags and the size; what stands under the title is not here a second time", () => {
    for (const canWrite of [true, false])
      inspect({ canWrite, mode: canWrite ? "edit" : "read" }, (document) => {
        expect(indexNames(document)).toEqual(["Verlinkt von", "Verweist auf", "Anhänge"]);
        expect([...document.querySelectorAll("h3")].map((item) => text(item))).toEqual(["Aufgaben3 von 4 Aufgaben", "Eigenschaften"]);
        expect(text(document.body)).not.toMatch(/Inhalt|Aktivität|Erstellt|Kommentare|Zugriff/);
      });
    inspect({ taskProgress: { done: 0, total: 0 } }, (document) => expect(text(document.body)).not.toContain("Aufgaben"));
  });
  test("the index counts what it opens; a row with nothing to open has no arrow and no button", () => {
    inspect(
      {
        relations: {
          tags: ["kühlkette"],
          outgoing: [{ noteId: "n5", title: "Lagerplätze", notebookId: "book01", notebookName: "Handbuch", updatedAt: edited }],
        },
        backlinks: [{ noteId: "n2", title: "Onboarding", notebookId: "book02", notebookName: "Handbuch Versand", updatedAt: edited }],
        backlinksTotal: 1250,
      },
      (document) => {
        const linkedBy = document.querySelector('.nb-ix button[data-view="linkedBy"]');
        expect(text(linkedBy?.querySelector(".nb-ct"))).toBe("1.250");
        expect(text(document.querySelector('.nb-ix button[data-view="linksTo"] .nb-ct'))).toBe("1");
        // tags lead to the notes list
        expect(document.querySelector('.nb-tags a[href="/app/notebooks/book01/notes?tag=k%C3%BChlkette"]')).not.toBeNull();
      },
    );
    inspect({}, (document) => {
      expect(document.querySelector('.nb-ix [data-view="linkedBy"]')).toBeNull();
      const rows = [...document.querySelectorAll(".nb-ix div.nb-rw")].filter((row) => !row.classList.contains("nb-tags"));
      expect(rows.map((row) => text(row))).toEqual(["Verlinkt von0", "Verweist auf0", "Anhänge0"]);
      expect(rows.every((row) => (row.querySelector(".nb-chev") as HTMLElement | null)?.style.visibility === "hidden")).toBe(true);
      // a writer learns how to add a tag
      expect(text(document.querySelector(".nb-tags"))).toBe("+ Tag");
    });
  });
});
