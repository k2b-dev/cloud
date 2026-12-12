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
  const [{ createNavigation }, { pageMenuEntries }, { readPageMenu }] = await Promise.all([
    import("@k2b/ui"),
    import("./PageMenuButton"),
    import("./workspace-navigation"),
  ]);
  return { createNavigation, pageMenuEntries, readPageMenu };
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

// A page whose head's "…" is `Menu hosted` opens that very menu from the bar's "…" (`PageMenu.open`), so every entry
// keeps what it is (a submenu, a panel, an entry that cannot be chosen); only without one does the bar's own list open.
test("the bar's button opens the page's hosted menu against itself, and its own list only where the page has none", async () => {
  const [{ createNavigation }, { createComponent }, { render }, { default: PageMenuButton }] = await Promise.all([
    import("@k2b/ui"),
    import("solid-js"),
    import("solid-js/web"),
    import("./PageMenuButton"),
  ]);
  const owner = snapshot({ label: "Projekt Nord", items: [] });
  let close = () => {};
  const closed = new Promise<void>((resolve) => {
    close = resolve;
  });
  type Opened = { menu: string; closed: Promise<void> } | undefined;
  const open = mock((_anchor: HTMLElement): Opened => ({ menu: "hosted-menu", closed }));
  window.__cloudWorkspaceNavigation = {
    owner,
    label: "Projekt Nord",
    navigation: createNavigation({ items: () => [] }),
    menu: { label: "Weitere Aktionen", items: [{ id: "page:1", label: "Archivieren", action: "page:1" }], open, run: () => {} },
  };
  const dispose = render(() => createComponent(PageMenuButton, { hostsMenu: true }), dom.root);
  try {
    const button = dom.root.querySelector<HTMLButtonElement>("[data-k2-host-menu-button]");
    expect(button).not.toBeNull();
    const own = button?.getAttribute("aria-controls");
    expect(own).toBeTruthy();
    button?.click();
    await dom.settlePopupTimers();
    expect(open).toHaveBeenCalledTimes(1);
    // against the bar's own button
    expect(open.mock.calls[0]?.[0]?.outerHTML).toBe(button?.outerHTML);
    // while the hosted menu is open, the button says so and names it; its own list stays closed
    expect(button?.getAttribute("aria-expanded")).toBe("true");
    expect(button?.getAttribute("aria-controls")).toBe("hosted-menu");
    // the hosted menu closes (Escape, a choice): the button is closed again and names its own list
    close();
    await dom.settlePopupTimers();
    expect(button?.getAttribute("aria-expanded")).toBe("false");
    expect(button?.getAttribute("aria-controls")).toBe(own ?? "");
    // the page has no hosted "…" (`open` says so): the bar's own list opens
    open.mockImplementation(() => undefined);
    button?.click();
    await dom.settlePopupTimers();
    expect(open).toHaveBeenCalledTimes(2);
    expect(button?.getAttribute("aria-expanded")).toBe("true");
    expect(button?.getAttribute("aria-controls")).toBe(own ?? "");
    expect(document.querySelector('[role="menu"]')?.textContent).toContain("Archivieren");
  } finally {
    dispose();
  }
});

// The bar opens the hosted "…" of the page's own island. An island inside it (a widget) is a page of its own: its
// hosted "…" is not the page's, also when it stands first.
test("the page's hosted menu is the one of its own island, not of an island nested in it", async () => {
  const { islandMenu } = await import("./V2WorkspaceNavigation");
  const page = document.createElement("solid-island");
  const nested = document.createElement("solid-island");
  const inNested = document.createElement("button");
  const inPage = document.createElement("button");
  nested.append(inNested);
  page.append(nested, inPage);
  document.body.append(page);
  const loose = document.createElement("button");
  document.body.append(loose);
  const menus = [inNested, inPage, loose].map((trigger) => ({ trigger, open: () => ({ menu: "", closed: Promise.resolve() }) }));
  expect(islandMenu(menus, page)?.trigger).toBe(inPage);
  expect(islandMenu(menus, nested)?.trigger).toBe(inNested);
  expect(islandMenu(menus, document.body)?.trigger).toBe(loose);
  expect(islandMenu(menus.slice(0, 1), page)).toBeUndefined();
  expect(islandMenu(menus, undefined)).toBeUndefined();
});
