import { describe, expect, test } from "bun:test";
import type { RelativeDateContext } from "@k2b/stdlib";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { createDomTestHarness } from "../../../../../../ui/test/dom";
import "./ssr-test-plugin";

const { LocaleProvider } = await import("@k2b/ui");
const { default: NoteDetails } = await import("./NoteDetails");
const base = "2026-10-16T19:30:00.000Z";
const created = "2026-10-13T19:30:00.000Z";
const edited = "2026-10-16T19:18:00.000Z";
const dateConfig: RelativeDateContext = { locale: "de", timeZone: "UTC", base };
const jana = { kind: "user" as const, id: "jana", displayName: "Jana Berger", avatarHash: null };
const creator = { kind: "user" as const, id: "paul", displayName: "Paul Wagner", avatarHash: null };
type Props = Parameters<typeof NoteDetails>[0];
const comment = (id: string, minutes: number, name: string, content: string) => ({
  id,
  notebookId: "book01",
  noteId: "note01",
  authorUserId: id,
  authorDisplayName: name,
  authorAvatarHash: null,
  content,
  createdAt: new Date(Date.parse(base) - minutes * 60_000).toISOString(),
  updatedAt: new Date(Date.parse(base) - minutes * 60_000).toISOString(),
  canEdit: false,
  canDelete: false,
});

const renderPanel = (overrides: Partial<Props> = {}) =>
  renderToString(() =>
    createComponent(LocaleProvider, {
      locale: "de",
      get children() {
        return createComponent(NoteDetails, {
          mode: "edit",
          fullWidth: false,
          initiallyOpen: true,
          tocItems: [
            { id: "title", level: 1, text: "Wareneingang", tasks: { done: 0, total: 0 }, digest: "t" },
            { id: "intro", level: 2, text: "Überblick", tasks: { done: 2, total: 3 }, digest: "a" },
            { id: "next", level: 3, text: "Anlieferung", tasks: { done: 0, total: 0 }, digest: "b" },
            { id: "last", level: 2, text: "Rückfragen", tasks: { done: 1, total: 1 }, digest: "c" },
          ],
          taskProgress: { done: 3, total: 4 },
          attachments: [],
          backlinks: [],
          backlinksTotal: 0,
          relations: { outgoing: [], tags: [] },
          accessVisible: false,
          canManageAccess: false,
          namedBlocks: [],
          currentNotebookId: "book01",
          notebookId: "book01",
          noteId: "note01",
          noteTitle: "Wareneingang",
          contentMd: "# Wareneingang",
          createdAt: created,
          updatedAt: edited,
          lockedAt: null,
          historyIncomplete: false,
          isLocked: false,
          canWrite: true,
          currentUserId: "me",
          noteAuthors: { createdBy: creator, lastEditedBy: jana },
          initialActivity: { data: [], nextCursor: null },
          initialCommentsPage: { items: [], page: 1, perPage: 30, total: 0, hasNext: false },
          dateConfig,
          now: base,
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
/** A drawn section of the details by its title (its count and end follow the title in its h3). */
const titled = (root: ParentNode, title: string) =>
  [...root.querySelectorAll(".nb-dsec")].find((section) => (section.querySelector("h3")?.firstChild?.textContent ?? "").trim() === title) ??
  null;
/** The rows of the index, by their names. */
const indexNames = (root: ParentNode) =>
  [...root.querySelectorAll(".nb-ix .nb-rw:not(.nb-tags)")].map((row) => text(row.querySelector(".nb-nm") ?? row));

// cloud-dev/notebooks-details-v2 v1, direction B: the outline carries the panel, the comments follow, then the index.
describe("the note's details, direction B, at the first render", () => {
  test("the tinted head: its sign, its name as the pane's h2, one meta line, ⋯ and ×, then who is here", () => {
    inspect({}, (document) => {
      const pane = document.querySelector('[data-k2-part="Pane"][data-detail]');
      expect(pane).not.toBeNull();
      const head = pane?.querySelector('[data-slot="head"] > [data-k2-part="Canvas"] > .nb-dhead');
      // the sign slot stays where the note's symbol goes
      expect(head?.querySelector(".nb-hrow > .nb-sign")).not.toBeNull();
      // the note's own title is the page's h1: the pane names it one level below, and never as a second h1
      expect(pane?.querySelector("h1")).toBeNull();
      expect(text(head?.querySelector("h2"))).toBe("Wareneingang");
      expect(text(head?.querySelector(".nb-ometa"))).toMatch(/^Jana Berger · zuletzt vor 12 /);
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
  test("the outline first, then the comments, then the index; the rest waits under 'Mehr zu dieser Notiz'", () => {
    inspect({ accessVisible: true }, (document) => {
      expect(
        [...document.querySelectorAll(".nb-dsec")].map(
          (section) => section.querySelector("h3")?.firstChild?.textContent?.trim() ?? section.getAttribute("aria-label"),
        ),
      ).toEqual(["Inhalt", "Kommentare", "Verknüpfungen"]);
      expect(indexNames(document)).toEqual(["Kommentare", "Verlinkt von", "Verweist auf", "Anhänge", "Mehr zu dieser Notiz"]);
      // the comments' row of the index is the phone's; on a wide screen the short list stands instead
      expect(document.querySelector('.nb-ix .nb-rw[data-view="comments"]')?.classList.contains("nb-phone")).toBe(true);
      expect(text(document.querySelector('.nb-ix [data-view="more"] .nb-ct'))).toBe("Zugriff, Verlauf");
      // nothing of the old long panel stands on the map
      expect(document.querySelector('[data-k2-part="Section"]')).toBeNull();
    });
  });
  test("the outline is a tree of the headings below the title, each with its tasks; the head counts all of them", () => {
    inspect({}, (document) => {
      const contents = titled(document, "Inhalt");
      expect(text(contents?.querySelector("h3"))).toBe("Inhalt 33 von 4 Aufgaben");
      const rows = [...(contents?.querySelectorAll(".nb-tn") ?? [])];
      expect(rows.map((row) => text(row.querySelector(".nb-nm")))).toEqual(["Überblick", "Anlieferung", "Rückfragen"]);
      // a sub-heading stands in the list of the heading above it
      expect(rows[1]?.closest("ul")?.closest("li")?.querySelector(".nb-tn")).toBe(rows[0]);
      // tasks directly under a heading: a ring and "done/total"; a full ring is green
      expect(text(rows[0]?.querySelector(".nb-tk"))).toBe("2/3");
      expect(rows[0]?.querySelector(".nb-ring.nb-full")).toBeNull();
      expect(rows[2]?.querySelector(".nb-ring.nb-full")).not.toBeNull();
      expect(rows[1]?.querySelector(".nb-slot")).toBeNull();
      // no dots before the version of yesterday is read, and the legend's line already stands, its words hidden
      expect(contents?.querySelector(".nb-tn .nb-chg")).toBeNull();
      expect(contents?.querySelector(".nb-tleg-key")?.hasAttribute("data-shown")).toBe(false);
      expect(contents?.querySelector('.nb-tleg a[href="/app/notebooks/book01/notes/note01?mode=versions"]')).not.toBeNull();
    });
  });
  test("a long outline shows twelve headings and 'n weitere Überschriften', three levels deep at most", () => {
    const tocItems = [
      { id: "title", level: 1, text: "Wareneingang" },
      ...Array.from({ length: 15 }, (_, index) => ({ id: `h${index}`, level: 2, text: `Abschnitt ${index + 1}` })),
      { id: "deep", level: 5, text: "Zu tief" },
    ];
    inspect({ tocItems }, (document) => {
      const contents = titled(document, "Inhalt");
      expect(contents?.querySelectorAll(".nb-tn")).toHaveLength(12);
      expect(text(contents?.querySelector(".nb-more"))).toBe("3 weitere Überschriften");
      expect(text(contents)).not.toContain("Zu tief");
    });
  });
  test("a note without an outline shows its tasks alone; one without either shows neither", () => {
    inspect({ tocItems: [{ id: "title", level: 1, text: "Wareneingang" }] }, (document) => {
      expect(titled(document, "Inhalt")).toBeNull();
      expect(text(titled(document, "Aufgaben"))).toBe("Aufgaben3 von 4 Aufgaben");
    });
    inspect({ tocItems: [], taskProgress: { done: 0, total: 0 } }, (document) => {
      expect(titled(document, "Inhalt")).toBeNull();
      expect(titled(document, "Aufgaben")).toBeNull();
    });
  });
  test("the newest comment with the way to all of them and a field to add one", () => {
    const items = [
      comment("c1", 300, "Jana Berger", "Bitte gegenlesen."),
      comment("c2", 180, "Mara Lind", "Rampe 1 ist ab **Montag** gesperrt, bitte alle Lieferungen über [Rampe 2](note://r2) planen."),
    ].reverse();
    inspect({ initialCommentsPage: { items, page: 1, perPage: 30, total: 12, hasNext: true } }, (document) => {
      const comments = titled(document, "Kommentare");
      expect(text(comments?.querySelector("h3"))).toBe("Kommentare 12Alle anzeigen");
      expect([...(comments?.querySelectorAll(".nb-cm") ?? [])].map((item) => text(item))).toEqual([
        "Mara Lindvor 3 StundenRampe 1 ist ab Montag gesperrt, bitte alle Lieferungen über Rampe 2 planen.",
      ]);
      expect(comments?.querySelector('.nb-cfield input[placeholder="Kommentieren …"]')).not.toBeNull();
    });
    // a reader sees the comments without a field; without comments a reader sees no section at all
    inspect({ canWrite: false, initialCommentsPage: { items, page: 1, perPage: 30, total: 2, hasNext: false } }, (document) =>
      expect(titled(document, "Kommentare")?.querySelector("input")).toBeNull(),
    );
    inspect({ canWrite: false }, (document) => expect(titled(document, "Kommentare")).toBeNull());
  });
  test("the index counts what it opens; a row with nothing to open has no arrow and no button", () => {
    inspect(
      {
        relations: {
          tags: ["kühlkette"],
          outgoing: [{ noteId: "n5", title: "Lagerplätze", notebookId: "book01", notebookName: "Handbuch", updatedAt: created }],
        },
        backlinks: [{ noteId: "n2", title: "Onboarding", notebookId: "book02", notebookName: "Handbuch Versand", updatedAt: created }],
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
      expect(text(document.querySelector(".nb-tags"))).toBe("Mit #name im Text vergeben.");
    });
  });
});
