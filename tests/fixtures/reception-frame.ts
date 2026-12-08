import { spyOn } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { createComponent } from "solid-js";
import { Dynamic, renderToString } from "solid-js/web";
import * as watcher from "../../packages/cloud/src/_internal/runtime-watcher";
import { appAccentStyle, appV2InkStyle } from "../../packages/cloud/src/ssr/app-appearance";
import type { MinimalLayoutReception } from "../../packages/cloud/src/ssr/MinimalLayout";
import { registerSsrTestPlugin } from "../../packages/ui/test/ssr-test-plugin";

/** Core's v2.css, the one sheet a `MinimalLayout ui="v2"` page links (the Empfang frame included), to build. */
export const receptionStylesheet = resolve(import.meta.dir, "../../packages/cloud/src/styles/v2-page.css");

// Core serves the operator's logo at /branding/logo, and a picture has no Core: the frame carries Cloud's own logo in
// place of that address, so the plate shows it instead of a broken image.
const logo = `data:image/svg+xml;base64,${readFileSync(resolve(import.meta.dir, "../../packages/cloud/public/logo.svg")).toString("base64")}`;

export type ReceptionFrameOptions = {
  /** The page's address, as the request carries it. */
  url: string;
  /** The installation's name (the `app.name` setting), the plate's name without a place's own. */
  operator: string;
  reception: MinimalLayoutReception;
  /** The legal links the running apps declare, for the footer. */
  legalLinks?: { label: string; href: string }[];
};

/**
 * The real Empfang frame (`MinimalLayout ui="v2" reception`, cloud-dev/core-besucherseiten-v2) around an empty `#root`,
 * rendered by the public `MinimalLayout` on the server beside a Core that serves v2.css, so pictures and tests of a
 * visitor page show it as a visitor sees it: the plate, the column, the wash and the footer. The page's content mounts
 * into `#root` in the browser; the frame stays as the server drew it, without its islands' scripts.
 */
export async function renderReceptionFrame() {
  const root = mkdtempSync(resolve(tmpdir(), "reception-frame-"));
  registerSsrTestPlugin({ dev: true, rootDir: root });
  process.once("exit", () => rmSync(root, { recursive: true, force: true }));
  const { default: MinimalLayout } = await import("../../packages/cloud/src/ssr/MinimalLayout");
  type Context = Parameters<typeof MinimalLayout>[0]["c"];
  const coreRoutes = spyOn(watcher, "registeredCoreRoutes").mockReturnValue(["/public/global.css", "/public/v2.css"]);
  return {
    /** The frame's markup for the page's `<body>`, with `#root` as the column's content. */
    html(options: ReceptionFrameOptions) {
      const page: Record<string, unknown> = {};
      const apps = [{ id: "legal", routes: [], legalLinks: options.legalLinks ?? [] }];
      const context = {
        get: (key: string) =>
          key === "page" ? page : key === "runtime" ? { apps } : key === "settings" ? { app: { name: options.operator } } : undefined,
        req: { raw: { headers: new Headers({ "Accept-Language": "de" }), url: options.url } },
      } as unknown as Context;
      return renderToString(() =>
        createComponent(MinimalLayout, {
          c: context,
          ui: "v2",
          reception: options.reception,
          get children() {
            return createComponent(Dynamic, { component: "div", id: "root" });
          },
        }),
      )
        .replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, "")
        .replaceAll('src="/branding/logo"', `src="${logo}"`);
    },
    /** The `style` of a v2 page's `<body>` in an app's colour, as the page sets it from the app's accent. */
    bodyStyle(accent: string) {
      return [appAccentStyle(accent), appV2InkStyle(accent)].filter(Boolean).join(";");
    },
    restore() {
      coreRoutes.mockRestore();
    },
  };
}
