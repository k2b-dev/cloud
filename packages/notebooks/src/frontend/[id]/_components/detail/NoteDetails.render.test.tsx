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
            { id: "title", level: 1, text: "Wareneingang" },
            { id: "intro", level: 2, text: "Überblick" },
            { id: "next", level: 3, text: "Anlieferung" },
          ],
          taskProgress: { done: 2, total: 4 },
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
/** A section of the details by its title. */
const titled = (root: ParentNode, title: string) =>
  [...root.querySelectorAll('[data-k2-part="Section"], .nb-dsec')].find(
    (section) => text(section.querySelector("h3")).replace(/ \d.*$/, "") === title,
  ) ?? null;
/** The sections' titles in order, the ported ones (from the mockup) and the v2 ones, without their counts. */
const sectionTitles = (root: ParentNode) =>
  [...root.querySelectorAll('[data-k2-part="Section"] h3, .nb-dsec h3')].map((title) => (title.firstChild?.textContent ?? "").trim());

describe("the note's details on v2", () => {
  test("the open note's head: its mark and name, one meta line, and three key facts", () => {
    inspect({ initialCommentsPage: { items: [], page: 1, perPage: 30, total: 3, hasNext: false } }, (document) => {
      const pane = document.querySelector('[data-k2-part="Pane"][data-detail]');
      expect(pane).not.toBeNull();
      const head = pane?.querySelector('[data-slot="head"]');
      expect(head?.querySelector('[data-k2-part="Mark"]')).not.toBeNull();
      expect(text(head?.querySelector(".k2-t-lead"))).toBe("Wareneingang");
      expect(text(pane?.querySelector('[data-k2-part="Band"] .k2-t-meta'))).toMatch(/^Bearbeitet vor 12 .* von Jana Berger$/);
      const facts = pane?.querySelector('[data-k2-part="Band"]');
      expect([...(facts?.querySelectorAll("dt") ?? [])].map((term) => text(term))).toEqual(["Erstellt", "Umfang", "Kommentare"]);
      const values = [...(facts?.querySelectorAll("dd") ?? [])].map((value) => text(value));
      expect(values[0]).toBe("Paul Wagner · 13. Okt. 2026");
      expect(values[1]).toMatch(/^1 Wort · /);
      expect(values[2]).toBe("3");
    });
    inspect({}, (document) => expect(text(document.querySelectorAll('[data-k2-part="Band"] dd')[2])).toBe("Noch keine"));
  });
  test("calls the current editor and creator Du", () => {
    inspect({ currentUserId: jana.id }, (document) =>
      expect(text(document.querySelector('[data-k2-part="Band"] .k2-t-meta'))).toMatch(/von dir$/),
    );
    inspect({ currentUserId: creator.id }, (document) =>
      expect(text(document.querySelector('[data-k2-part="Band"] dd'))).toMatch(/^Du · /),
    );
  });
  test("AI only for writers in Write on an unlocked note; locked and read-only say so in the state line", () => {
    expect(renderPanel({})).toContain("Mit KI bearbeiten");
    const locked = renderPanel({ isLocked: true, lockedAt: edited });
    expect(locked).toContain("Gesperrt");
    expect(locked).not.toContain("Mit KI bearbeiten");
    const viewer = renderPanel({ mode: "read", canWrite: false });
    expect(viewer).toContain("Nur lesen");
    expect(viewer).not.toContain("Mit KI bearbeiten");
    expect(renderPanel({ mode: "read" })).not.toContain("Mit KI bearbeiten");
  });
  test("a closed panel renders nothing", () => {
    inspect({ initiallyOpen: false }, (document) => expect(document.querySelector('[data-k2-part="Pane"]')).toBeNull());
  });
  test("sections in the mockup's order: what the note holds and links first, then who talks and is here, then the rest", () => {
    inspect({ accessVisible: true }, (document) => {
      expect(sectionTitles(document)).toEqual([
        "Inhalt",
        "Aufgaben",
        "Verknüpfungen",
        "Tags",
        "Kommentare",
        "Gerade hier",
        "Zugriff",
        "Eigenschaften",
        "Aktivität",
      ]);
    });
  });
  test("tasks show their progress; the outline leaves out the title heading", () => {
    inspect({}, (document) => {
      expect(text(titled(document, "Aufgaben"))).toContain("2 von 4");
      const rows = [...(titled(document, "Inhalt")?.querySelectorAll(".nb-lrow") ?? [])].map((row) => text(row));
      expect(rows).toEqual(["Überblick", "Anlieferung"]);
      // a sub-heading stands one level in
      expect([...(titled(document, "Inhalt")?.querySelectorAll(".nb-lrow") ?? [])].map((row) => row.getAttribute("data-level"))).toEqual([
        "1",
        "2",
      ]);
    });
    for (const tocItems of [[], [{ id: "title", level: 1, text: "Wareneingang" }], [{ id: "one", level: 2, text: "Only one" }]])
      inspect({ tocItems }, (document) => expect(titled(document, "Inhalt")).toBeNull());
  });
  test("tags lead to the notes list and links show both directions", () => {
    inspect(
      {
        relations: {
          tags: ["kühlkette"],
          outgoing: [{ noteId: "n5", title: "Lagerplätze", notebookId: "book01", notebookName: "Handbuch", updatedAt: created }],
        },
        backlinks: [{ noteId: "n2", title: "Onboarding", notebookId: "book02", notebookName: "Handbuch Versand", updatedAt: created }],
        backlinksTotal: 1,
      },
      (document) => {
        expect(document.querySelector('a[href="/app/notebooks/book01/notes?tag=k%C3%BChlkette"]')).not.toBeNull();
        // each direction names itself once, in its head; its rows carry no direction of their own
        const linkedBy = titled(document, "Verlinkt von");
        expect(text(linkedBy)).toContain("Onboarding");
        expect(text(linkedBy)).toContain("Handbuch Versand");
        expect(text(linkedBy?.querySelector(".nb-lrow") ?? null)).not.toContain("Verlinkt von");
        expect(titled(document, "Verweist auf")?.querySelector('a[href="/app/notebooks/book01/notes/n5"]')).not.toBeNull();
        expect(titled(document, "Verknüpfungen")).toBeNull();
      },
    );
    inspect({}, (document) => expect(text(titled(document, "Verknüpfungen"))).toContain("Noch keine"));
  });
  test("attachments: kind and size, files before images", () => {
    const attachment = (id: string, filename: string, mimeType: string) => ({
      id,
      kind: mimeType.startsWith("image/") ? ("image" as const) : ("file" as const),
      filename,
      mimeType,
      sizeBytes: 4_400_000,
      notebookId: "book01",
      createdBy: null,
      createdAt: created,
    });
    inspect(
      {
        attachments: [
          attachment("img001", "Rampe.png", "image/png"),
          attachment("pdf001", "Lieferschein.pdf", "application/pdf"),
          attachment("xls001", "Bestand.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"),
        ],
      },
      (document) => {
        const rows = [...(titled(document, "Anhänge")?.querySelectorAll('[data-k2-part="Row"]') ?? [])];
        expect(rows.map((row) => text(row.querySelector(".k2-row-title")))).toEqual(["Lieferschein.pdf", "Bestand.xlsx", "Rampe.png"]);
        expect(text(rows[0]?.querySelector(".k2-row-l2"))).toBe("PDF · 4,2 MB");
      },
    );
  });
  test("access is read-only for members, manageable for admins, absent for public-link readers", () => {
    inspect({ accessVisible: true, canManageAccess: false }, (document) => {
      expect(titled(document, "Zugriff")).not.toBeNull();
      expect(text(document.body)).not.toContain("Zugriff verwalten");
    });
    inspect({ accessVisible: true, canManageAccess: true }, (document) => expect(text(document.body)).toContain("Zugriff verwalten"));
    inspect({ accessVisible: false }, (document) => expect(titled(document, "Zugriff")).toBeNull());
  });
  test("properties say only what the head does not, with the way to the version history", () => {
    inspect({}, (document) => {
      const properties = titled(document, "Eigenschaften");
      expect([...(properties?.querySelectorAll("dt") ?? [])].map((term) => text(term))).toEqual(["Größe"]);
      expect(properties?.querySelector('a[href="/app/notebooks/book01/notes/note01?mode=versions"]')).not.toBeNull();
    });
  });
  test("activity loads after the first picture, in one loading state of its rows, without raw keys", () => {
    inspect({}, (document) => {
      const activity = titled(document, "Aktivität");
      expect(activity?.querySelector('[data-k2-part="Loading"]')).not.toBeNull();
      expect(text(activity)).not.toMatch(/note[. ]created/);
    });
  });
});
