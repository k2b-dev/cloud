import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { createDomTestHarness, type DomTestHarness } from "../../../ui/test/dom";

// The phone bar's "…" reads the page's menu: from the server's snapshot before the page's island runs (its links
// work, its actions wait), then from the island, whose actions run in the page.

let dom: DomTestHarness;
beforeEach(() => {
  dom = createDomTestHarness();
});
/** The modules load once the document exists: the library binds to it when it loads. */
const load = async () => {
  const [{ createNavigation }, { pageMenuEntries, pageMenuItems }, { readPageMenu }] = await Promise.all([
    import("@k2b/ui"),
    import("./PageMenuButton"),
    import("./workspace-navigation"),
  ]);
  return { createNavigation, pageMenuEntries, pageMenuItems, readPageMenu };
};
afterEach(() => {
  delete window.__cloudWorkspaceNavigation;
  dom.cleanup();
});

const snapshot = (value: unknown) => {
  const script = document.createElement("script");
  script.type = "application/json";
  script.setAttribute("data-cloud-workspace-navigation", "");
  script.textContent = JSON.stringify(value);
  document.body.append(script);
  return script;
};

test("before the page's island runs, the snapshot's links work and its actions wait", async () => {
  const { pageMenuEntries, readPageMenu } = await load();
  snapshot({
    label: "Projekt Nord",
    items: [],
    menu: {
      label: "Weitere Aktionen",
      items: [
        { id: "page:0", label: "Space bearbeiten", icon: "ti ti-pencil", href: "/app/space/edit" },
        { id: "page:1", label: "Archivieren", icon: "ti ti-archive", action: "page:1" },
      ],
    },
  });
  const menu = readPageMenu();
  expect(menu?.label).toBe("Weitere Aktionen");
  expect(pageMenuEntries(menu).map(({ label, href, disabled }) => ({ label, href, disabled }))).toEqual([
    { label: "Space bearbeiten", href: "/app/space/edit", disabled: undefined },
    { label: "Archivieren", href: undefined, disabled: true },
  ]);
});

test("a page without a menu offers none", async () => {
  const { pageMenuEntries, readPageMenu } = await load();
  snapshot({ label: "Projekt Nord", items: [] });
  expect(readPageMenu()).toBeUndefined();
  expect(pageMenuEntries(undefined)).toEqual([]);
});

test("once the island runs, an action of the menu runs in the page", async () => {
  const { createNavigation, pageMenuEntries, readPageMenu } = await load();
  const owner = snapshot({ label: "Projekt Nord", items: [] });
  const run = mock((_action: string) => undefined);
  window.__cloudWorkspaceNavigation = {
    owner,
    label: "Projekt Nord",
    navigation: createNavigation({ items: () => [] }),
    menu: { label: "Weitere Aktionen", items: [{ id: "page:1", label: "Archivieren", action: "page:1" }], run },
  };
  const [archive] = pageMenuEntries(readPageMenu());
  expect(archive?.disabled).toBeUndefined();
  if (archive && "action" in archive && archive.action) archive.action();
  expect(run).toHaveBeenCalledWith("page:1");
});

// A head whose deeds fold into its hosted "…" hands them to the bar: there they stand first, then a line, then the
// page's own entries, in the order of the head's "…" on a wide screen.
test("the deeds the head folded stand first, then a line, then the page's own entries", async () => {
  const { createNavigation, pageMenuItems, readPageMenu } = await load();
  const owner = snapshot({ label: "Rechnungen", items: [] });
  const run = mock((_action: string) => undefined);
  window.__cloudWorkspaceNavigation = {
    owner,
    label: "Rechnungen",
    navigation: createNavigation({ items: () => [] }),
    menu: {
      label: "Weitere Aktionen",
      items: [{ id: "page:0", label: "Zu Rechnungen", href: "/app/grids/v2/werkstatt/rechnungen" }],
      folded: [
        { id: "fold:0", label: "Löschen", action: "fold:0" },
        { id: "fold:1", label: "Finalisieren", action: "fold:1" },
      ],
      run,
    },
  };
  const items = pageMenuItems(readPageMenu());
  expect(items.map((item) => ("items" in item ? item.items.map((entry) => entry.label) : item.label))).toEqual([
    "Löschen",
    "Finalisieren",
    ["Zu Rechnungen"],
  ]);
  const [remove] = items;
  if (remove && "action" in remove && remove.action) remove.action();
  expect(run).toHaveBeenCalledWith("fold:0");
  // nothing folded: the page's own entries alone, without a line
  window.__cloudWorkspaceNavigation.menu = {
    label: "Weitere Aktionen",
    items: [{ id: "page:0", label: "Zu Rechnungen", href: "/app/grids/v2/werkstatt/rechnungen" }],
    run,
  };
  expect(pageMenuItems(readPageMenu()).map((item) => ("items" in item ? "section" : item.label))).toEqual(["Zu Rechnungen"]);
});
