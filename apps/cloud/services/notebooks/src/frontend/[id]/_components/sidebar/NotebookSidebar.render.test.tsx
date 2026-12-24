import { describe, expect, test } from "bun:test";
import { LocaleProvider, type NavigationItem } from "@k2b/ui";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { selectHtml } from "../../../../../../../../../tests/fixtures/select-html";
import { sidebarNote } from "./sidebar-tree.test-fixture";
import type { NotebookContext } from "./types";
import "../detail/ssr-test-plugin";

const { default: NotebookSidebar } = await import("./NotebookSidebar.island");

describe("Notebook workspace container head", () => {
  const ctx = (): NotebookContext => ({
    notebook: {
      id: "Book01",
      name: "Journal",
      description: null,
      icon: null,
      homepageNoteId: null,
      defaultPresentationMode: "write",
      defaultNoteTitleTemplate: "",
      noteDeletePermission: "write",
      createdBy: null,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    },
    sidebarTree: { total: 0, levels: [{ parentId: null, total: 0, offset: 0, items: [] }], expandedIds: [] },
    sidebarList: null,
    selectedNoteId: null,
    userId: "user01",
    settings: { lastNoteId: null, richMode: "rich", treeSort: "title" },
    navigationHidden: false,
    fullWidth: false,
    permission: "read",
    attachmentCount: 0,
    favoriteNoteIds: [],
    tags: [{ tag: "garden", count: 2 }],
    pageTemplates: [],
    workspaceCursor: null,
    dateConfig: { locale: "en", timeZone: "UTC" },
    sidebarFilter: {},
  });

  const renderSidebar = (value = ctx(), current?: "attachments" | "graph", locale = "en", graphBack?: string) =>
    renderToString(() =>
      createComponent(LocaleProvider, {
        locale,
        get children() {
          return createComponent(NotebookSidebar, { ctx: value, current, graphBack });
        },
      }),
    );

  test.each([
    ["en", ["All notes", "Tags", "Links", "Attachments"], "Settings"],
    ["de", ["Alle Notizen", "Tags", "Verknüpfungen", "Anhänge"], "Einstellungen"],
  ] as const)("the views lead the nav as labelled rows, and Settings stands alone at the foot (%s)", async (locale, views, settings) => {
    for (const presentationMode of [undefined, "write", "readonly"] as const) {
      const html = renderSidebar({ ...ctx(), presentationMode }, undefined, locale);
      const labels = await selectHtml(html, ".notebook-sidebar-views .k2b-app-workspace__sidebar-item-label-text");
      expect(labels.map((label) => label.text.trim())).toEqual([...views]);
      // All notes, Links and Attachments are places; Favorites, Recent and Tags switch the list in place.
      const links = await selectHtml(html, ".notebook-sidebar-views a");
      expect(links.map((link) => link.attributes.href)).toEqual([
        `/app/notebooks/Book01/notes${presentationMode ? `?mode=${presentationMode}` : ""}`,
        `/app/notebooks/Book01?mode=graph${presentationMode ? `&amp;from=${presentationMode}` : ""}`,
        `/app/notebooks/Book01/attachments${presentationMode ? `?mode=${presentationMode}` : ""}`,
      ]);
      expect(await selectHtml(html, ".notebook-sidebar-views button.k2b-app-workspace__sidebar-item")).toHaveLength(1);
      expect(await selectHtml(html, ".notebook-sidebar-views .k2b-app-workspace__sidebar-item-icon i")).toHaveLength(4);
      const toggles = await selectHtml(html, ".notebook-sidebar-frame button[aria-pressed]");
      expect(toggles.map((toggle) => toggle.attributes["aria-label"])).toEqual(
        locale === "de" ? ["Zuletzt", "Favoriten"] : ["Recent", "Favorites"],
      );
      const foot = await selectHtml(html, ".notebook-sidebar-foot .k2b-app-workspace__sidebar-item");
      expect(foot.map((row) => row.text.trim())).toEqual([settings]);
      expect(await selectHtml(html, ".notebook-sidebar-foot button")).toHaveLength(1);
    }
  });

  test("the closed Tags menu sends its trigger without a row for each tag", async () => {
    const html = renderSidebar();
    expect(await selectHtml(html, ".notebook-sidebar-views .notebook-sidebar-tag-menu")).toHaveLength(1);
    expect(await selectHtml(html, '.notebook-sidebar-views [role="menuitemradio"]')).toHaveLength(0);
  });

  test("the phone snapshot keeps the current tag and all destinations without copying inactive tag actions", async () => {
    const tags = Array.from({ length: 100 }, (_, i) => ({ tag: `topic${i}`, count: 1 }));
    for (const active of [false, true]) {
      const html = renderSidebar({ ...ctx(), tags, sidebarFilter: active ? { view: "tag", tag: "topic99" } : {} });
      const snapshot = (await selectHtml(html, "script[data-cloud-workspace-navigation]"))[0]!.text;
      const { items }: { items: NavigationItem[] } = JSON.parse(snapshot);
      const group = items.find((item) => item.id === "filter:tags");
      expect(group?.children?.map((row) => row.id)).toEqual(active ? ["filter:tag:topic99"] : []);
      if (active) expect(group?.children?.[0]?.active).toBe(true);
      else expect(group?.disabled).toBe(true);
      for (const id of ["all-notes", "attachments", "graph"]) expect(items.find((row) => row.id === id)?.href).toBeTruthy();
    }
  });

  test("Tags shows only while the notebook has tags or one is chosen, and names the chosen tag", async () => {
    const labels = async (value: NotebookContext) =>
      (await selectHtml(renderSidebar(value), ".notebook-sidebar-views .k2b-app-workspace__sidebar-item-label-text")).map((label) =>
        label.text.trim(),
      );
    expect(await labels({ ...ctx(), tags: [] })).not.toContain("Tags");
    expect(await labels({ ...ctx(), tags: [], sidebarFilter: { view: "tag", tag: "garden" } })).toContain("Tags: garden");
  });

  test.each([undefined, "attachments", "graph"] as const)(
    "only the current page marks its desktop and mobile destination current (%s)",
    async (current) => {
      const html = renderSidebar(ctx(), current);
      const active = await selectHtml(html, '.notebook-sidebar-views [aria-current="page"]');
      expect(active.map((row) => row.text.trim())).toEqual(
        current === "graph" ? ["Links"] : current === "attachments" ? ["Attachments"] : [],
      );
      const snapshot = (await selectHtml(html, "script[data-cloud-workspace-navigation]"))[0]!.text;
      const navigation: { items: NavigationItem[] } = JSON.parse(snapshot);
      expect(navigation.items.find((item) => item.id === "attachments")?.active).toBe(current === "attachments");
      expect(navigation.items.find((item) => item.id === "graph")?.active).toBe(current === "graph");
      expect(navigation.items.find((item) => item.id === "settings")?.active).toBeUndefined();
    },
  );

  test.each([0, 7, 1234])("All notes and Attachments show positive counts only, as metadata (%s)", async (count) => {
    const html = renderSidebar({
      ...ctx(),
      sidebarTree: { ...ctx().sidebarTree, total: count },
      favoriteNoteIds: Array.from({ length: count }, (_, index) => `Note${index}`),
      attachmentCount: count,
    });
    const meta = await selectHtml(html, ".notebook-sidebar-views .k2b-app-workspace__sidebar-item-meta");
    const counts = meta.map((item) => item.text.trim());
    const shown = new Intl.NumberFormat("en").format(count);
    expect(counts).toEqual(count > 0 ? [shown, shown] : []);
  });

  test.each([
    ["en", "Switch notebook"],
    ["de", "Notizbuch wechseln"],
  ])("names the container and puts its overview only in switcher actions (%s)", async (locale, purpose) => {
    const html = renderToString(() =>
      createComponent(LocaleProvider, {
        locale,
        get children() {
          return createComponent(NotebookSidebar, { ctx: ctx() });
        },
      }),
    );
    const trigger = await selectHtml(html, ".k2b-sidebar-switcher__trigger");
    expect(trigger).toHaveLength(1);
    expect(trigger[0]?.attributes["aria-label"]).toBe("Journal");
    expect((await selectHtml(html, ".k2b-sidebar-switcher .k2b-sr-only"))[0]?.text).toContain(purpose);
    const snapshot = (await selectHtml(html, "script[data-cloud-workspace-navigation]"))[0]?.text;
    expect(snapshot).toContain('"switchLabel":"' + purpose + '"');
    // Notebooks has no overview: /app/notebooks opens the notebook used last, so nothing here leads there
    expect(snapshot).not.toContain('"id":"all"');
    expect(await selectHtml(html, '[href="/app/notebooks"]')).toHaveLength(0);
  });

  test.each([
    // A page without a note (attachments, tag results) hands its own address.
    [null, undefined, {}, "/app/notebooks/Book01/attachments?search=x&page=2", "/app/notebooks/Book01/attachments?search=x&page=2", ""],
    // A note returns to itself with its view and filter, and the graph keeps the filter for its own sidebar.
    [
      "note01",
      "write",
      { view: "favorites" },
      undefined,
      "/app/notebooks/Book01/notes/note01?mode=write&view=favorites",
      "&view=favorites",
    ],
    [
      "note01",
      undefined,
      { view: "tag", tag: "garden" },
      undefined,
      "/app/notebooks/Book01/notes/note01?view=tag&tag=garden",
      "&view=tag&tag=garden",
    ],
  ] as const)(
    "Links returns to the page and filter it opened from (%s, %s)",
    async (selectedNoteId, presentationMode, sidebarFilter, graphBack, back, filterQuery) => {
      const html = renderSidebar({ ...ctx(), selectedNoteId, presentationMode, sidebarFilter }, undefined, "en", graphBack);
      const links = await selectHtml(html, '.notebook-sidebar-views a[href*="mode=graph"]');
      const note = selectedNoteId ? `&note=${selectedNoteId}` : "";
      const from = presentationMode ? `&from=${presentationMode}` : "";
      const href = `/app/notebooks/Book01?mode=graph${note}${from}&back=${encodeURIComponent(back)}${filterQuery}`;
      expect(links[0]?.attributes.href).toBe(href.replaceAll("&", "&amp;"));
      const navigation: { items: NavigationItem[] } = JSON.parse(
        (await selectHtml(html, "script[data-cloud-workspace-navigation]"))[0]!.text,
      );
      expect(navigation.items.find((item) => item.id === "graph")?.href).toBe(href);
    },
  );
  test("a level of 5,000 notes renders one page of rows and says how many more there are, on the desktop and the phone", async () => {
    const items = Array.from({ length: 100 }, (_, index) =>
      sidebarNote({ id: `N${String(index).padStart(5, "0")}`, title: `Note ${index}` }),
    );
    const html = renderSidebar({
      ...ctx(),
      sidebarTree: { total: 5000, levels: [{ parentId: null, total: 5000, offset: 0, items }], expandedIds: [] },
    });
    expect(await selectHtml(html, '[role="tree"] [role="treeitem"]')).toHaveLength(101);
    expect((await selectHtml(html, '[data-k2b-nav-tree-id="more:"]'))[0]?.text).toContain("4,900 more notes");
    const snapshot = (await selectHtml(html, "script[data-cloud-workspace-navigation]"))[0]!.text;
    const navigation: { items: NavigationItem[] } = JSON.parse(snapshot);
    const links = navigation.items.find((item) => item.id === "notes")?.children?.filter((item) => item.href);
    expect(links?.map((link) => link.href)).toEqual(items.map((note) => `/app/notebooks/Book01/notes/${note.id}`));
    expect(links?.every((link) => link.actions === undefined)).toBe(true);
    // A page with a huge notebook stays the size of a page with a small one.
    expect(html.length).toBeLessThan(400_000);
  });
});
