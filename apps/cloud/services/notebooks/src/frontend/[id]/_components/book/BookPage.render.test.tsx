import { describe, expect, test } from "bun:test";
import { LocaleProvider } from "@k2b/ui";
import { WorkspaceLayout } from "@k2b/ui/v2";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { selectHtml } from "../../../../../../../../../tests/fixtures/select-html";
import type { NoteAuthors } from "../../../../lib/activity-actions";
import { bookLookHtml } from "../../../../service/book";
import { noteHeadOf } from "../head/note-head.fixture";
import { bookNavigationState } from "../sidebar/sidebar-tree.test-fixture";
import { bookMessages } from "./messages";
import "../detail/ssr-test-plugin";

const { default: BookPage } = await import("./BookPage");

const render = (
  canWrite = false,
  locked = false,
  locale = "en",
  html: string | null = '<h1 id="welcome">Welcome</h1><p>Our handbook.</p>',
  historyIncomplete = false,
  selectedNoteId: string | null = html === null ? null : "note02",
  sidebarCollapsed = false,
  authors: NoteAuthors = {
    createdBy: { kind: "user", id: "u-ada", displayName: "Ada Renz", avatarHash: null },
    lastEditedBy: { kind: "user", id: "u-lena", displayName: "Lena Hartwig", avatarHash: null },
  },
  navigation?: Parameters<typeof BookPage>[0]["navigation"],
  openComments = 0,
  text = "",
) =>
  renderToString(() =>
    createComponent(LocaleProvider, {
      locale,
      get children() {
        return createComponent(WorkspaceLayout, {
          sidebarCollapsed,
          get children() {
            return createComponent(BookPage, {
              notebookId: "book01",
              notebookName: "Company handbook",
              notebookIcon: null,
              selectedNoteId,
              currentHref: html === null ? "/app/notebooks/book01" : "/app/notebooks/book01/notes/note02",
              canWrite,
              locked,
              historyIncomplete,
              html,
              noteTitle: "Welcome",
              cursor: null,
              history: null,
              now: "2026-10-16T17:30:00.000Z",
              dateConfig: { locale, timeZone: "Europe/Berlin" },
              userId: "reader",
              head:
                html === null
                  ? null
                  : noteHeadOf(text, {
                      noteAuthors: authors,
                      updatedAt: "2026-10-16T17:26:00.000Z",
                      titled: /^(?:<div class="nb-look".*<\/div>)?<h1\b/.test(html),
                    }),
              openComments,
              navigationHidden: false,
              tags: [{ tag: "handbook", count: 2 }],
              navigation:
                navigation ??
                bookNavigationState(
                  [{ id: "note01", title: "Getting started", children: [{ id: "note02", title: "Welcome", children: [] }] }],
                  selectedNoteId,
                ),
            });
          },
        });
      },
    }),
  );

describe("Book on v2", () => {
  test("before scripts run, Back reaches the last sub-page of a folded chapter and Next is beside it", async () => {
    const all = bookNavigationState(
      [
        { id: "note01", title: "Guide", children: [{ id: "note03", title: "Setup" }] },
        { id: "note02", title: "Welcome" },
        { id: "note04", title: "Glossary" },
      ],
      "note02",
    );
    const html = render(false, false, "en", undefined, false, "note02", false, undefined, {
      ...all,
      levels: all.levels.slice(0, 1),
      previousLevels: all.levels.slice(1),
    });
    const [previous] = await selectHtml(html, '.nb-book-pn a[rel="prev"]');
    const [next] = await selectHtml(html, '.nb-book-pn a[rel="next"]');
    expect([previous?.attributes.href, previous?.text.replace(/\s+/g, " ").trim()]).toEqual([
      "/app/notebooks/book01/notes/note03?mode=book",
      "‹ Previous Setup",
    ]);
    expect([next?.attributes.href, next?.text.replace(/\s+/g, " ").trim()]).toEqual([
      "/app/notebooks/book01/notes/note04?mode=book",
      "Next › Glossary",
    ]);
  });
  test("only a rendered note becomes a print region", async () => {
    expect(await selectHtml(render(), "article#notebook-book-content[data-print-region]")).toHaveLength(1);
    expect(await selectHtml(render(false, false, "en", null), "[data-print-region]")).toHaveLength(0);
    // The incomplete-history warning prints with the note it qualifies.
    expect(await selectHtml(render(false, false, "en", undefined, true), "#notebook-book-history-warning[data-print-region]")).toHaveLength(
      1,
    );
    expect(await selectHtml(render(false, false, "en", null, true), "[data-print-region]")).toHaveLength(0);
  });
  test.each([
    ["en", "Switch notebook"],
    ["de", "Notizbuch wechseln"],
  ])("names the container and leads nowhere to an overview (%s)", async (locale, purpose) => {
    const html = render(false, false, locale);
    const trigger = await selectHtml(html, ".k2b-sidebar-switcher__trigger");
    expect(trigger).toHaveLength(1);
    expect(trigger[0]?.attributes["aria-label"]).toBe("Company handbook");
    expect((await selectHtml(html, ".k2b-sidebar-switcher .k2b-sr-only"))[0]?.text).toContain(purpose);
    const snapshot = (await selectHtml(html, "script[data-cloud-workspace-navigation]"))[0]?.text;
    expect(snapshot).toContain('"switchLabel":"' + purpose + '"');
    expect(snapshot).not.toContain('"id":"all"');
    // Notebooks has no overview: /app/notebooks opens the notebook used last, so nothing here leads there
    expect(await selectHtml(html, '[href="/app/notebooks"]')).toHaveLength(0);
  });

  test("keeps the incomplete-history warning visible to readers", () => {
    const recovered = render(false, false, "en", "<p>Recovered content</p>", true);
    expect(recovered).toContain("Some note changes could not be recovered");
    expect(recovered).toContain('id="notebook-book-history-warning" role="status"');
    expect(render()).toMatch(/id="notebook-book-history-warning" hidden/);
  });
  test("renders a complete article and reading navigation without the editor or inspector", async () => {
    const html = render();
    expect(html).toContain("Our handbook.");
    // one v2 workspace whose Canvas holds the reading surface
    expect((await selectHtml(html, "[data-k2-workspace]")).length).toBe(1);
    expect((await selectHtml(html, '[data-k2-part="Canvas"] .notebook-book-main article.notebook-book-content')).length).toBe(1);
    expect(html).toContain("Getting started");
    expect(html).toContain("/app/notebooks/book01/notes/note02?mode=book");
    expect(html).toContain("/app/notebooks/book01/notes?tag=handbook&amp;mode=book");
    expect(html).not.toMatch(/CodeMirror|NoteEditor|NotebookDetailPanel|EditorToolbar|mode=write/);
    expect(html).toContain("data-cloud-workspace-navigation");
  });
  test("the frame and the article are server markup; only the navigation, the bar and the live parts are islands", async () => {
    const html = render(true);
    expect(await selectHtml(html, "solid-island #notebook-book-content")).toHaveLength(0);
    // the page stands in the ported column, its title first and its way on below it
    expect(await selectHtml(html, ".nb-book .nb-book-col > #notebook-book-content")).toHaveLength(1);
    expect(await selectHtml(html, "solid-island [data-k2-workspace]")).toHaveLength(0);
    const islands = (await selectHtml(html, "solid-island")).map((island) => island.attributes["data-file"]);
    expect(islands.filter((file) => file?.startsWith("Book"))).toEqual([
      "BookSidebar.island.tsx",
      "BookController.island.tsx",
      "BookPager.island.tsx",
      "BookMermaid.island.tsx",
      "BookCharts.island.tsx",
      "BookBar.island.tsx",
      "BookHistory.island.tsx",
    ]);
    // the pane keeps one name while the reader moves from note to note
    expect((await selectHtml(html, '[data-k2-part="Pane"]'))[0]?.attributes["aria-label"]).toBe("Company handbook");
  });
  test("Book has no head row: the title is the article's first line and the last change stands under it", async () => {
    for (const page of [render(), render(true)]) {
      // only the drawer button's own slot, which holds nothing while the sidebar stands
      expect(await selectHtml(page, '[data-slot="head"]:not([data-toggle-only])')).toEqual([]);
      const [title, meta] = await selectHtml(page, "#notebook-book-content > *");
      expect(title?.attributes.id).toBe("welcome");
      expect(meta?.attributes.class).toBe("nb-head");
      expect(meta?.text).toContain("Lena Hartwig · last changed Oct 16, 19:26");
      expect(await selectHtml(page, "#notebook-book-content .nb-title-meta .nb-title-face")).toHaveLength(1);
    }
    // a page whose first line is no title has the line above its text, below the note's symbol and cover
    const look = bookLookHtml({ icon: "emoji:🎒", cover: { kind: "image", value: "Att001" } }, "book01");
    for (const [html, order] of [
      ["<p>Our <b>handbook</b>.</p><h1>Later</h1>", ["nb-head", undefined, undefined]],
      [`${look}<p>Our handbook.</p>`, ["nb-look", "nb-head", undefined]],
      [`${look}<h1>Welcome</h1><p>Our handbook.</p>`, ["nb-look", undefined, "nb-head", undefined]],
    ] as const)
      expect(
        (await selectHtml(render(false, false, "en", html), "#notebook-book-content > *")).map((block) => block.attributes.class),
      ).toEqual([...order]);
    // without a known person only the time; without a note no line at all
    const [anonymous] = await selectHtml(
      render(false, false, "de", undefined, false, undefined, false, { createdBy: null, lastEditedBy: null }),
      "#notebook-book-content .nb-title-meta",
    );
    expect(anonymous?.text.trim()).toBe("zuletzt 16. Okt., 19:26");
    expect(await selectHtml(render(false, false, "en", null), ".nb-title-meta")).toEqual([]);
  });
  test("the bar carries the open comments and opens ⋯ from the first frame; a writer's leads back to the note", async () => {
    const html = render(true, false, "de", undefined, false, undefined, false, undefined, undefined, 3);
    const [bar] = await selectHtml(html, '.nb-book .nb-pillrow .nb-pill[data-mode="book"]');
    expect(bar).toBeDefined();
    const [back] = await selectHtml(html, ".nb-pill a.nb-back");
    expect(back?.text.trim()).toBe("Zur Notiz");
    expect(back?.attributes.href).toBe("/app/notebooks/book01/notes/note02?mode=write");
    const [comments] = await selectHtml(html, ".nb-pill a.nb-comments");
    expect(comments?.text.trim()).toBe("3");
    expect(comments?.attributes["aria-label"]).toBe("3 offene Kommentare");
    const english = render(true, false, "en", undefined, false, undefined, false, undefined, undefined, 3);
    expect((await selectHtml(english, ".nb-pill a.nb-comments"))[0]?.attributes["aria-label"]).toBe("3 open comments");
    expect(await selectHtml(html, '.nb-pill button[data-slot="menu-trigger"]')).toHaveLength(1);
    // without open comments the bar has no empty count; the views are no tabs
    expect(await selectHtml(render(), ".nb-pill .nb-comments")).toEqual([]);
    expect(await selectHtml(render(true), '[data-k2-part="Tabs"]')).toEqual([]);
  });
  test("the sidebar stands, also when the person hid it in an earlier Book", async () => {
    for (const sidebarCollapsed of [false, true]) {
      const [workspace] = await selectHtml(
        render(false, false, "en", undefined, false, undefined, sidebarCollapsed),
        "[data-k2-workspace]",
      );
      expect(workspace?.attributes["data-collapsible"]).toBeUndefined();
      expect(workspace?.attributes["data-collapsed"]).toBeUndefined();
    }
  });
  test("a page load shows the open page's sub-pages, so they stay reachable before or without JavaScript", () => {
    const html = render(false, false, "en", "<h1>Getting started</h1>", false, "note01");
    expect(html).toMatch(/role="treeitem"[^>]*aria-expanded="true"[^>]*data-k2b-nav-tree-id="note01"/);
    expect(html).toContain('<a href="/app/notebooks/book01/notes/note02?mode=book"');
  });
  test("a writer goes back to where the note is written, from a locked note or without one to the workspace; a reader stays", async () => {
    const back = async (html: string) => (await selectHtml(html, ".nb-pill a.nb-back")).map((link) => link.attributes.href);
    expect(await back(render(true))).toEqual(["/app/notebooks/book01/notes/note02?mode=write"]);
    expect(await back(render(true, true))).toEqual(["/app/notebooks/book01/notes/note02?mode=readonly"]);
    // an empty Book leads into the notebook; the navigation offers no second way
    const empty = render(true, false, "en", null);
    expect(await back(empty)).toEqual(["/app/notebooks/book01?mode=readonly"]);
    expect(empty).not.toContain("mode=write");
    // readers read here: no way to writing, and none back to where they already are
    for (const reader of [render(), render(false, false, "en", null)]) {
      expect(await back(reader)).toEqual([]);
      expect(reader).not.toMatch(/mode=write|mode=readonly/);
    }
  });
  test("localizes controls and empty states without leaking editor data", async () => {
    expect(bookMessages.check()).toEqual([]);
    expect(render(true, false, "de-CH")).toContain("Zur Notiz");
    const none = render(false, false, "de", null);
    expect(await selectHtml(none, ".k2b-placeholder__title")).toEqual([]);
    expect((await selectHtml(none, ".k2b-placeholder__description")).map((sentence) => sentence.text)).toEqual([
      "Wähle eine Seite aus, um sie zu lesen.",
    ]);
    expect(render(false, false, "de")).not.toContain("yjsSnapshot");
  });
});
