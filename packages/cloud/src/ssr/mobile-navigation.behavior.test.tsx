import { expect, test } from "bun:test";
import { createDomTestHarness } from "../../../ui/test/dom";

const apps = {
  apps: [{ id: "mail", label: "Mail", href: "/app/mail", iconClass: "ti ti-mail" }],
  legalLinks: [],
};

// Wrapped so that awaiting the helper does not adopt the menu promise itself.
const openAndSettle = async (context: typeof apps) => {
  const { openCloudMobileMenu } = await import("./MobileNavigation");
  const menu = openCloudMobileMenu(context);
  await Bun.sleep(20);
  return { menu };
};

const closeAndSettle = async (menu: Promise<void>) => {
  window.dispatchEvent(new Event("pagehide"));
  await menu;
  await Bun.sleep(20);
};

test("an app without its own menu gives the launchpad the whole sheet", async () => {
  const dom = createDomTestHarness();
  const { menu } = await openAndSettle(apps);
  try {
    const dialog = document.querySelector("dialog")!;
    expect(dialog.querySelector(".k2b-panel-dialog__header")).toBeNull();
    expect(dialog.querySelector(".k2b-dialog__close")).toBeNull();
    expect(dialog.querySelector(".k2b-bottom-sheet__handle")).not.toBeNull();
    expect(dialog.querySelector(".cloud-mobile-apps")).not.toBeNull();
    const heading = dialog.querySelector("h2")!;
    expect(heading.textContent).toBe("All apps");
    expect(dialog.getAttribute("aria-labelledby")).toBe(heading.id);
  } finally {
    await closeAndSettle(menu);
    dom.cleanup();
  }
});

test("an app with its own menu keeps the segmented header", async () => {
  const dom = createDomTestHarness();
  const script = document.createElement("script");
  script.setAttribute("type", "application/json");
  script.setAttribute("data-cloud-workspace-navigation", "");
  script.textContent = JSON.stringify({ label: "Mail", items: [{ id: "inbox", label: "Inbox", href: "/app/mail/inbox" }] });
  document.body.append(script);
  const { menu } = await openAndSettle(apps);
  try {
    const dialog = document.querySelector("dialog")!;
    expect(dialog.querySelector(".k2b-panel-dialog__header h2")?.textContent).toBe("Mail");
    expect(dialog.querySelector(".k2b-dialog__close")).not.toBeNull();
    expect(dialog.querySelector(".cloud-mobile-menu__switch")).not.toBeNull();
    expect(dialog.querySelector(".k2b-navigation__list")).not.toBeNull();
    expect(dialog.querySelector(".cloud-mobile-apps")).toBeNull();
  } finally {
    await closeAndSettle(menu);
    script.remove();
    dom.cleanup();
  }
});

test("the portaled workspace menu inherits the shell accent only when supplied", async () => {
  for (const accent of ["#eab308", undefined]) {
    const dom = createDomTestHarness();
    const shell = document.createElement("script");
    shell.id = "cloud-shell-data";
    shell.type = "application/json";
    shell.textContent = JSON.stringify({ accent });
    const workspace = document.createElement("script");
    workspace.type = "application/json";
    workspace.setAttribute("data-cloud-workspace-navigation", "");
    workspace.textContent = JSON.stringify({ label: "Notebooks", items: [{ id: "notes", label: "Notes", href: "#notes" }] });
    document.body.append(shell, workspace);
    const { menu } = await openAndSettle(apps);
    try {
      const navigation = document.querySelector("dialog .k2b-navigation")!;
      const scope = navigation.closest<HTMLElement>(".app-accent-scope");
      expect(scope).not.toBeNull();
      expect(scope?.style.getPropertyValue("--app-accent")).toBe(accent ?? "");
      if (!accent) expect(scope?.getAttribute("style") ?? "").not.toContain("--app-accent");
      expect(scope?.closest(".cloud-app-canvas")).toBeNull();
    } finally {
      await closeAndSettle(menu);
      dom.cleanup();
    }
  }
});

test("the search of a page's navigation stands above the menu's entries and narrows them", async () => {
  const dom = createDomTestHarness();
  const { createSignal } = await import("solid-js");
  const { render } = await import("solid-js/web");
  const { default: V2WorkspaceNavigation } = await import("./V2WorkspaceNavigation");
  const [wanted, setWanted] = createSignal("");
  const all = ["Garden", "Harbour"].map((label) => ({ label, icon: "folder", href: `#${label}` }));
  const host = document.createElement("div");
  dom.root.append(host);
  const dispose = render(
    () => (
      <V2WorkspaceNavigation
        label="Files"
        groups={[{ items: all.filter(({ label }) => label.toLowerCase().includes(wanted())) }]}
        filter={{ label: "Find a storage", value: wanted(), onInput: setWanted }}
      />
    ),
    host,
  );
  const { menu } = await openAndSettle(apps);
  try {
    const dialog = document.querySelector("dialog")!;
    const field = dialog.querySelector<HTMLInputElement>('input[type="search"]')!;
    const entries = () => [...dialog.querySelectorAll(".k2b-navigation__list a")].map((link) => link.textContent?.trim());
    expect(field.getAttribute("aria-label")).toBe("Find a storage");
    expect(entries()).toEqual(["Garden", "Harbour"]);
    field.value = "harb";
    field.dispatchEvent(new Event("input", { bubbles: true }));
    await Bun.sleep(20);
    expect(wanted()).toBe("harb");
    expect(entries()).toEqual(["Harbour"]);
  } finally {
    await closeAndSettle(menu);
    dispose();
    dom.cleanup();
  }
});
