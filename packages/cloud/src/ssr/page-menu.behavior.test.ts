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
// Every kind of entry keeps its behaviour there: a deed, a tick, a link that opens in place, a submenu ("Später →
// Morgen") and a choice.
test("the deeds the head folded stand first, then a line, then the page's own entries", async () => {
  const { createNavigation, pageMenuItems, readPageMenu } = await load();
  const owner = snapshot({ label: "Rechnungen", items: [] });
  const run = mock((_action: string) => undefined);
  const remove = mock(() => undefined);
  const pin = mock(() => undefined);
  const later = mock(() => undefined);
  const reply = mock((_value: string) => undefined);
  const opened: string[] = [];
  const state: NonNullable<Window["__cloudWorkspaceNavigation"]> = {
    owner,
    label: "Rechnungen",
    navigation: createNavigation({ items: () => [] }),
    menu: {
      label: "Weitere Aktionen",
      items: [{ id: "page:0", label: "Zu Rechnungen", href: "/app/grids/v2/werkstatt/rechnungen" }],
      folded: [
        { label: "Löschen", icon: "trash", danger: true, onClick: remove },
        { label: "Angeheftet", checked: true, onClick: pin },
        { label: "Kunde", href: "/app/grids/v2/werkstatt/kunden/7", onNavigate: (event) => void opened.push(event.href) },
        { label: "Später", items: [{ label: "Morgen", onClick: later }] },
        {
          label: "Antwort an",
          items: [
            {
              title: "",
              choice: "all",
              onChoose: reply,
              items: [
                { label: "Alle", value: "all" },
                { label: "Absender", value: "one" },
              ],
            },
          ],
        },
      ],
      run,
    },
  };
  window.__cloudWorkspaceNavigation = state;
  const items = pageMenuItems(readPageMenu());
  expect(
    items.map((item) =>
      "items" in item
        ? {
            section: item.sectionLabel,
            rows: item.items.map((row) => [row.label, "choice" in row ? `${row.choice}:${row.checked}` : (row.href ?? row.variant ?? "")]),
          }
        : item.label,
    ),
  ).toEqual([
    {
      section: undefined,
      rows: [
        ["Löschen", "danger"],
        ["Angeheftet", "checkbox:true"],
        ["Kunde", "/app/grids/v2/werkstatt/kunden/7"],
      ],
    },
    { section: "Später", rows: [["Morgen", ""]] },
    {
      section: "Antwort an",
      rows: [
        ["Alle", "radio:true"],
        ["Absender", "radio:false"],
      ],
    },
    { section: undefined, rows: [["Zu Rechnungen", "/app/grids/v2/werkstatt/rechnungen"]] },
  ]);
  const press = (section: number, row: number) => {
    const part = items[section];
    const entry = part && "items" in part ? part.items[row] : undefined;
    if (entry && "action" in entry && entry.action) entry.action();
  };
  press(0, 0);
  press(0, 1);
  press(0, 2);
  press(1, 0);
  press(2, 1);
  await Promise.resolve();
  expect([remove.mock.calls.length, pin.mock.calls.length, later.mock.calls.length]).toEqual([1, 1, 1]);
  // the link opened in place through its own onNavigate, not as a new page
  expect(opened).toEqual(["/app/grids/v2/werkstatt/kunden/7"]);
  expect(reply).toHaveBeenCalledWith("one");
  expect(run).not.toHaveBeenCalled();
  // nothing folded: the page's own entries alone, without a line
  state.menu = {
    label: "Weitere Aktionen",
    items: [{ id: "page:0", label: "Zu Rechnungen", href: "/app/grids/v2/werkstatt/rechnungen" }],
    run,
  };
  expect(pageMenuItems(readPageMenu()).map((item) => ("items" in item ? "section" : item.label))).toEqual(["Zu Rechnungen"]);
});
