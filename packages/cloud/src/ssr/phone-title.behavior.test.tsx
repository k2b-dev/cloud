import { expect, test } from "bun:test";
import { createComponent } from "solid-js";
import { render } from "solid-js/web";
import { createDomTestHarness } from "../../../ui/test/dom";
import type { ShellData } from "./shell-data";

// A page may change in place, without a new document: Files goes from a folder to Activity. The phone's bar names the
// page then, so its title has to follow; a bar that names the app keeps the app's name.
test("the phone's bar follows a page that changes in place, and keeps the name of an app", async () => {
  const dom = createDomTestHarness();
  try {
    const { default: CloudShell } = await import("./CloudShell.island");
    const { layout } = await import("./layout-runtime");
    const data: ShellData = { apps: [], legalLinks: [], profile: { name: "Fixture" }, theme: "system", searchLinks: {} };
    dom.root.innerHTML = `<div class="cloud-app-canvas" data-app-base="/app/files"><script type="application/json" data-k2b-page-trail>{"title":"Personal","ancestors":[]}</script></div><script type="application/json" id="cloud-shell-data">${JSON.stringify(data)}</script>`;
    const [page, app] = [document.createElement("header"), document.createElement("header")];
    page.dataset.namesPage = "";
    dom.root.append(page, app);
    const header = { slot: "header", authenticated: true, pageSearch: true, launchpad: true, up: null } as const;
    const dispose = [
      render(() => createComponent(CloudShell, { ...header, title: "Personal" }), page),
      render(() => createComponent(CloudShell, { ...header, title: "Files" }), app),
    ];
    try {
      const titles = (bar: HTMLElement) =>
        [".layout-header-title", ".layout-header-title-menu"].map((part) => bar.querySelector(part)?.textContent?.trim());
      expect([titles(page), titles(app)]).toEqual([
        ["Personal", "Personal, Menu"],
        ["Files", "Files, Menu"],
      ]);
      layout.update({ breadcrumbs: [{ title: "Files", href: "/app/files" }, { title: "Activity" }] });
      expect([titles(page), titles(app)]).toEqual([
        ["Activity", "Activity, Menu"],
        ["Files", "Files, Menu"],
      ]);
    } finally {
      for (const end of dispose) end();
    }
  } finally {
    dom.cleanup();
  }
});
