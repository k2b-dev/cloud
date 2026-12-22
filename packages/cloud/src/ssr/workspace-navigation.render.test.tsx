import { expect, test } from "bun:test";
import { resolve } from "node:path";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../../ui/test/ssr-test-plugin";

registerSsrTestPlugin({ dev: true, rootDir: resolve(import.meta.dir, "../.."), componentRoots: [] });
const { createNavigation } = await import("@k2b/ui");
const { default: WorkspaceNavigationProvider } = await import("./WorkspaceNavigationProvider");

test("the server snapshot carries only the switcher's presentation and escapes the script end tag", () => {
  const presentation = {
    currentId: "team",
    label: "Team </script> notebook",
    description: "Shared notes",
    icon: "ti ti-notebook",
    color: "#123456",
    switchLabel: "Switch notebook",
  };
  const owned = createNavigation({
    items: () => [{ id: "notes", label: "Notes", href: "/notes" }],
    switcher: () => ({
      ...presentation,
      options: [{ id: "team", label: presentation.label, href: "/team" }],
      actions: [{ id: "new", label: "New notebook", icon: "ti-plus", action: () => {} }],
      onLoad: () => {},
      error: "An old error",
      class: "flex-1",
    }),
  });
  const html = renderToString(() => createComponent(WorkspaceNavigationProvider, { navigation: owned, label: "Notes" }));
  const snapshot = /<script[^>]*data-cloud-workspace-navigation[^>]*>(.*?)<\/script>/s.exec(html)?.[1];
  expect(snapshot).toContain("\\u003c/script>");
  expect(JSON.parse(snapshot!)).toEqual({ label: "Notes", items: owned.items(), switcher: presentation });
});

test("a navigation without a switcher sends just the label and entries", () => {
  const navigation = createNavigation({ items: () => [{ id: "notes", label: "Notes", href: "/notes" }] });
  const html = renderToString(() => createComponent(WorkspaceNavigationProvider, { navigation, label: "Notes" }));
  const snapshot = /<script[^>]*data-cloud-workspace-navigation[^>]*>(.*?)<\/script>/s.exec(html)?.[1];
  expect(JSON.parse(snapshot!)).toEqual({ label: "Notes", items: navigation.items() });
});
