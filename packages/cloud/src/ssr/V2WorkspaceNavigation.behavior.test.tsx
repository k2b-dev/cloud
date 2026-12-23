import { expect, test } from "bun:test";
import type { NavGroup, NavItem } from "@k2b/ui/v2";
import { delegateEvents, render } from "solid-js/web";
import { createDomTestHarness } from "../../../ui/test/dom";

// A v2 page's sidebar in the shell's phone menu: the entries of its `Nav` as the menu's tree, and a tap that opens an
// entry the way the sidebar does. The menu is the real `Navigation` of @k2b/ui, fed by what the page registered.

const fixture = (opened: string[], clicked: string[]) => {
  const groups: NavGroup[] = [
    {
      label: "Postfächer",
      // the group's "…": its deeds follow the group's entries in the menu
      action: {
        label: "Postfächer verwalten",
        items: [{ label: "Neues Postfach", icon: "mail-plus", onClick: () => void clicked.push("new") }],
      },
      items: [
        {
          label: "Kontakt",
          icon: "mail",
          href: "/app/demo/box",
          onNavigate: (nav) => void opened.push(`box ${nav.href}`),
          // the entry's "…": its row's menu
          menu: [{ label: "Ausblenden", icon: "eye-off", onClick: () => void clicked.push("hide") }, "separator"],
        },
        // a link relative to the page, as a view or a folder of the open mailbox can be
        {
          label: "Gesendet",
          icon: "send",
          href: "?folder=sent",
          onNavigate: (nav) => void opened.push(`folder ${nav.href}`),
          nested: true,
          current: true,
          count: 3,
        },
        // a link without a way to open in place: the menu loads it as a page
        { label: "Archiv", icon: "archive", href: "/app/demo/archive", nested: true, dot: "ok" },
        // a fold: closed while none of its entries is the open one
        { label: "Mehr", nested: true, items: [{ label: "Spam", icon: "alert-octagon", href: "/app/demo/spam" }] },
        // work that runs here: the old menu has no running state, and running is no unread mail
        { label: "Entwurf", icon: "pencil", href: "/app/demo/drafts", nested: true, dot: "running" },
      ],
    },
    {
      // no name, and its first entry is nested: it has no entry to stand under, so it stands on its own
      items: [{ label: "Planen", icon: "calendar", nested: true, onClick: () => void clicked.push("planen") }],
    },
  ];
  const foot: NavItem[] = [{ label: "Ausgeblendet (2)", icon: "eye-off" }];
  return { groups, foot };
};

const mount = async () => {
  const dom = createDomTestHarness();
  // the page stands below the root, so a link relative to it leads elsewhere than the same link read against "/"
  dom.window.history.replaceState(null, "", "/app/demo/box");
  delegateEvents(["click"], dom.document);
  const { default: V2WorkspaceNavigation } = await import("./V2WorkspaceNavigation");
  const { readWorkspaceNavigation } = await import("./workspace-navigation");
  const { Navigation } = await import("@k2b/ui");
  const opened: string[] = [];
  const clicked: string[] = [];
  const { groups, foot } = fixture(opened, clicked);
  const page = render(() => <V2WorkspaceNavigation label="Kontakt" groups={groups} foot={foot} />, dom.root);
  const registered = readWorkspaceNavigation();
  if (!registered) throw new Error("the page registered no navigation");
  const host = dom.document.createElement("div");
  dom.document.body.append(host);
  const menu = render(() => <Navigation navigation={registered.navigation} label={registered.label} />, host);
  return {
    dom,
    host,
    opened,
    clicked,
    registered,
    cleanup: () => {
      menu();
      page();
      dom.cleanup();
    },
  };
};

test("the menu's tree: named groups are sections, nested entries stand under the entry before, the foot follows", async () => {
  const view = await mount();
  try {
    expect(view.registered.label).toBe("Kontakt");
    expect(view.registered.navigation.items()).toEqual([
      {
        id: "group:0",
        label: "Postfächer",
        section: true,
        children: [
          {
            id: "/app/demo/box",
            label: "Kontakt",
            icon: "ti ti-mail",
            href: "/app/demo/box",
            navigation: "enhanced",
            actions: [{ id: "/app/demo/box:menu:0", label: "Ausblenden", icon: "ti ti-eye-off", action: "/app/demo/box:menu:0" }],
            // nested entries stay open, without a toggle, also while none of them is the open one
            disclosure: false,
            children: [
              {
                id: "?folder=sent",
                label: "Gesendet",
                icon: "ti ti-send",
                badge: 3,
                active: true,
                href: "?folder=sent",
                navigation: "enhanced",
              },
              { id: "/app/demo/archive", label: "Archiv", icon: "ti ti-archive", unread: true, href: "/app/demo/archive" },
              {
                id: "0:3",
                label: "Mehr",
                defaultExpanded: false,
                children: [{ id: "/app/demo/spam", label: "Spam", icon: "ti ti-alert-octagon", href: "/app/demo/spam" }],
              },
              { id: "/app/demo/drafts", label: "Entwurf", icon: "ti ti-pencil", href: "/app/demo/drafts" },
            ],
          },
          { id: "group:0:menu:0", label: "Neues Postfach", icon: "ti ti-mail-plus", action: "group:0:menu:0" },
        ],
      },
      { id: "1:0", label: "Planen", icon: "ti ti-calendar", action: "1:0" },
      { id: "foot:0", label: "Ausgeblendet (2)", icon: "ti ti-eye-off", action: "foot:0", disabled: true },
    ]);
    // the server's page carries the tree for the menu before the island loads (V2WorkspaceNavigation.render.test);
    // the live island answers the menu itself and makes no snapshot of every entry in the browser
    expect(view.dom.root.querySelector("script[data-cloud-workspace-navigation]")?.textContent ?? "").toBe("");
  } finally {
    view.cleanup();
  }
});

test("a tap opens an entry in place through its own onNavigate, a relative link too; an entry without a link runs its onClick", async () => {
  const view = await mount();
  try {
    const link = (name: string) =>
      [...view.host.querySelectorAll<HTMLAnchorElement>("a")].find((anchor) => anchor.textContent?.includes(name))!;
    link("Gesendet").click();
    await Bun.sleep(0);
    link("Kontakt").click();
    await Bun.sleep(0);
    expect(view.opened).toEqual(["folder ?folder=sent", "box /app/demo/box"]);
    const planen = [...view.host.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent?.includes("Planen"))!;
    planen.click();
    await Bun.sleep(0);
    expect(view.clicked).toEqual(["planen"]);
  } finally {
    view.cleanup();
  }
});

test("in the sheet the mailbox row keeps its whole link, a fold opens and closes, the deeds of a row and a group run", async () => {
  const view = await mount();
  try {
    const rowOf = (name: string) =>
      [...view.host.querySelectorAll(".k2b-navigation__row")].find((row) => row.textContent?.startsWith(name))!;
    // the mailbox and its folders never fold: no toggle beside its link
    expect(rowOf("Kontakt").querySelector(".k2b-navigation__disclosure")).toBeNull();
    // the fold is a toggle, closed while none of its entries is open
    const more = rowOf("Mehr").querySelector<HTMLButtonElement>("button")!;
    expect(more.getAttribute("aria-expanded")).toBe("false");
    more.click();
    await Bun.sleep(0);
    expect(more.getAttribute("aria-expanded")).toBe("true");
    // the group's deed runs from its entry
    const create = [...view.host.querySelectorAll<HTMLButtonElement>("button")].find((button) =>
      button.textContent?.includes("Neues Postfach"),
    )!;
    create.click();
    await Bun.sleep(0);
    expect(view.clicked).toEqual(["new"]);
    // the row's deed runs through the navigation's activation, as its menu does
    await view.registered.navigation.activate("/app/demo/box:menu:0");
    expect(view.clicked).toEqual(["new", "hide"]);
    expect(rowOf("Kontakt").querySelector(".k2b-dropdown__trigger, [aria-haspopup='menu']")).not.toBeNull();
  } finally {
    view.cleanup();
  }
});

test("the phone sheet shows the page's 40 entries before the island runs, and every entry once it runs", async () => {
  const dom = createDomTestHarness();
  delegateEvents(["click"], dom.document);
  const { default: V2WorkspaceNavigation } = await import("./V2WorkspaceNavigation");
  const { openCloudMobileMenu } = await import("./MobileNavigation");
  const items = Array.from({ length: 100 }, (_, index) => ({
    label: `Tabelle ${index + 1}`,
    icon: "table",
    href: `/app/demo/t${index + 1}`,
    ...(index === 0 ? { current: true } : {}),
  }));
  // the server's page: the section and its first 39 entries, 40 rows (V2WorkspaceNavigation.render.test checks them)
  const script = dom.document.createElement("script");
  script.type = "application/json";
  script.setAttribute("data-cloud-workspace-navigation", "");
  script.textContent = JSON.stringify({
    label: "Tabellen",
    items: [
      {
        id: "group:0",
        label: "Tabellen",
        section: true,
        children: items.slice(0, 39).map((item) => ({
          id: item.href,
          label: item.label,
          icon: "ti ti-table",
          href: item.href,
          ...(item.current ? { active: true } : {}),
        })),
      },
    ],
  });
  dom.document.body.append(script);
  const menu = openCloudMobileMenu({ apps: [{ id: "mail", label: "Mail", href: "/app/mail", iconClass: "ti ti-mail" }], legalLinks: [] });
  let page: (() => void) | undefined;
  try {
    await Bun.sleep(20);
    const shown = () => [...dom.document.querySelectorAll("dialog .k2b-navigation a[href]")].map((link) => link.textContent?.trim());
    expect(shown()).toEqual(items.slice(0, 39).map((item) => item.label));
    // the island runs while the sheet is open: the sheet reads the live navigation with every entry
    page = render(() => <V2WorkspaceNavigation label="Tabellen" groups={[{ label: "Tabellen", items }]} />, dom.root);
    await Bun.sleep(20);
    expect(shown()).toEqual(items.map((item) => item.label));
  } finally {
    window.dispatchEvent(new Event("pagehide"));
    await menu;
    page?.();
    script.remove();
    dom.cleanup();
  }
});

test("two entries with the same words have different names in the phone menu, before and after the island runs", async () => {
  const dom = createDomTestHarness();
  delegateEvents(["click"], dom.document);
  const { default: V2WorkspaceNavigation } = await import("./V2WorkspaceNavigation");
  const { openCloudMobileMenu } = await import("./MobileNavigation");
  const groups: NavGroup[] = [
    {
      label: "Betrieb",
      items: [
        { label: "Apps", icon: "apps", href: "/admin/apps" },
        { label: "Ausgehende Mail", icon: "mail", href: "/admin/outgoing-mail" },
        {
          label: "Apps",
          spokenLabel: "Apps, Ausgehende Mail 2",
          icon: "apps",
          href: "/admin/outgoing-mail?sec=apps",
          nested: true,
          count: 2,
        },
      ],
    },
  ];
  // the server's snapshot as V2WorkspaceNavigation.render.test reads it
  const script = dom.document.createElement("script");
  script.type = "application/json";
  script.setAttribute("data-cloud-workspace-navigation", "");
  script.textContent = JSON.stringify({
    label: "Administration",
    items: [
      {
        id: "group:0",
        label: "Betrieb",
        section: true,
        children: [
          { id: "/admin/apps", label: "Apps", icon: "ti ti-apps", href: "/admin/apps" },
          {
            id: "/admin/outgoing-mail",
            label: "Ausgehende Mail",
            icon: "ti ti-mail",
            href: "/admin/outgoing-mail",
            disclosure: false,
            children: [
              {
                id: "/admin/outgoing-mail?sec=apps",
                label: "Apps",
                spokenLabel: "Apps, Ausgehende Mail 2",
                icon: "ti ti-apps",
                badge: 2,
                href: "/admin/outgoing-mail?sec=apps",
              },
            ],
          },
        ],
      },
    ],
  });
  dom.document.body.append(script);
  const menu = openCloudMobileMenu({ apps: [], legalLinks: [] });
  let page: (() => void) | undefined;
  // what a screen reader calls each link: its spoken name, or its words with the count
  const names = () =>
    [...dom.document.querySelectorAll("dialog .k2b-navigation a[href]")].map(
      (link) => link.getAttribute("aria-label") ?? link.textContent?.replace(/\s+/g, " ").trim(),
    );
  try {
    await Bun.sleep(20);
    expect(names()).toEqual(["Apps", "Ausgehende Mail", "Apps, Ausgehende Mail 2"]);
    page = render(() => <V2WorkspaceNavigation label="Administration" groups={groups} />, dom.root);
    await Bun.sleep(20);
    expect(names()).toEqual(["Apps", "Ausgehende Mail", "Apps, Ausgehende Mail 2"]);
  } finally {
    window.dispatchEvent(new Event("pagehide"));
    await menu;
    page?.();
    script.remove();
    dom.cleanup();
  }
});

test("a tree group keeps its loaded places: a place with children folds them behind its own link, open on the way to the open one", async () => {
  const dom = createDomTestHarness();
  const { default: V2WorkspaceNavigation } = await import("./V2WorkspaceNavigation");
  const { readWorkspaceNavigation } = await import("./workspace-navigation");
  const { navTree } = await import("@k2b/ui/v2");
  const groups: NavGroup[] = [
    {
      label: "Ordner",
      tree: navTree({
        label: "Ordner",
        current: "texte",
        items: [
          {
            key: "projekte",
            label: "Projekte",
            icon: "folder",
            href: "/files/projekte",
            children: [{ key: "texte", label: "Texte", icon: "folder", href: "/files/texte", count: 4 }],
          },
          // children not loaded yet: a plain link, the folder opens as a page
          { key: "archiv", label: "Archiv", icon: "archive", href: "/files/archiv", branch: true },
        ],
      }),
    },
  ];
  const page = render(() => <V2WorkspaceNavigation label="Dateien" groups={groups} />, dom.root);
  try {
    expect(readWorkspaceNavigation()?.navigation.items()).toEqual([
      {
        id: "group:0",
        label: "Ordner",
        section: true,
        children: [
          {
            id: "/files/projekte",
            label: "Projekte",
            icon: "ti ti-folder",
            defaultExpanded: true,
            children: [
              { id: "/files/projekte:self", label: "Projekte", icon: "ti ti-folder", href: "/files/projekte" },
              { id: "/files/texte", label: "Texte", icon: "ti ti-folder", badge: 4, active: true, href: "/files/texte" },
            ],
          },
          { id: "/files/archiv", label: "Archiv", icon: "ti ti-archive", href: "/files/archiv" },
        ],
      },
    ]);
  } finally {
    page();
    dom.cleanup();
  }
});

test("the page's switcher heads the phone menu: its container with its sign, the others as it loads them", async () => {
  const dom = createDomTestHarness();
  const { default: V2WorkspaceNavigation } = await import("./V2WorkspaceNavigation");
  const { readWorkspaceNavigation } = await import("./workspace-navigation");
  const { Navigation } = await import("@k2b/ui");
  const loads: string[] = [];
  const page = render(
    () => (
      <V2WorkspaceNavigation
        label="Werkstatt"
        groups={[{ label: "Werkstatt", items: [{ label: "Übersicht", icon: "layout-dashboard", href: "/app/demo/b1" }] }]}
        switcher={() => ({
          currentId: "b1",
          label: "Werkstatt",
          icon: "ti ti-tool",
          color: "#c2410c",
          switchLabel: "Base wechseln",
          onLoad: () => void loads.push("bases"),
        })}
      />
    ),
    dom.root,
  );
  const host = dom.document.createElement("div");
  dom.document.body.append(host);
  try {
    const registered = readWorkspaceNavigation();
    if (!registered) throw new Error("the page registered no navigation");
    expect(registered.navigation.switcher?.()).toMatchObject({ currentId: "b1", label: "Werkstatt", icon: "ti ti-tool", color: "#c2410c" });
    const menu = render(() => <Navigation navigation={registered.navigation} label={registered.label} />, host);
    try {
      // the menu shows the switcher above the entries, named by its purpose
      const trigger = host.querySelector<HTMLButtonElement>("button[aria-haspopup]");
      expect(trigger?.textContent).toContain("Werkstatt");
      expect(trigger?.textContent).toContain("Base wechseln");
      // the others are asked for once the switcher is reached, not before
      expect(loads).toEqual([]);
      trigger?.focus();
      expect(loads).toEqual(["bases"]);
    } finally {
      menu();
    }
  } finally {
    page();
    dom.cleanup();
  }
});

// #5191: a public page's search (a symbol among its `Nav` actions) reaches a signed-out visitor's phone through the menu,
// whose bar has no search; a signed-in person's bar has the shell's one search, so the menu leaves it out there.
test("the page's search heads the phone menu for a signed-out visitor only", async () => {
  const dom = createDomTestHarness();
  const { default: V2WorkspaceNavigation } = await import("./V2WorkspaceNavigation");
  const { readWorkspaceNavigation } = await import("./workspace-navigation");
  const searched: string[] = [];
  const groups: NavGroup[] = [{ items: [{ label: "Übersicht", icon: "layout-grid", href: "/tools" }] }];
  const search: NavItem = { label: "Werkzeuge suchen", icon: "search", onClick: () => void searched.push("tools") };
  const labels = () =>
    (readWorkspaceNavigation()?.navigation.items() ?? []).flatMap((item) =>
      item.children ? item.children.map((child) => child.label) : [item.label],
    );
  try {
    // signed out: the shell's data names no person
    let page = render(() => <V2WorkspaceNavigation label="Werkzeuge" groups={groups} search={search} />, dom.root);
    expect(labels()).toEqual(["Werkzeuge suchen", "Übersicht"]);
    const navigation = readWorkspaceNavigation()?.navigation;
    const entry = navigation?.items()[0];
    if (entry) await navigation?.activate(entry.id);
    expect(searched).toEqual(["tools"]);
    page();
    // signed in: the shell's data names the person, and the bar holds the search
    const data = dom.document.createElement("script");
    data.id = "cloud-shell-data";
    data.type = "application/json";
    data.textContent = JSON.stringify({ apps: [], legalLinks: [], searchLinks: {}, profile: { userId: "u1", name: "Ada" } });
    dom.document.body.append(data);
    page = render(() => <V2WorkspaceNavigation label="Werkzeuge" groups={groups} search={search} />, dom.root);
    expect(labels()).toEqual(["Übersicht"]);
    delegateEvents(["click"], dom.document);
    const { default: GlobalSearchTrigger } = await import("./GlobalSearchTrigger");
    const bar = dom.document.body.appendChild(dom.document.createElement("header"));
    const dispose = render(() => <GlobalSearchTrigger variant="header" page />, bar);
    try {
      bar.querySelector("button")?.click();
      expect(searched).toEqual(["tools", "tools"]);
    } finally {
      dispose();
      page();
    }
    expect(readWorkspaceNavigation()?.openSearch).toBeUndefined();
  } finally {
    dom.cleanup();
  }
});
