import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, BrowserContextOptions } from "playwright";
import { buildChunked } from "../../editor/test/field-chunks";
import { pageErrors } from "../../ui/test/browser";
import { iconFontFile, iconSheet } from "../../ui/test/icon-font";
import { logo, photo } from "./files";

const here = (path: string) => resolve(import.meta.dir, path);
const css = [here("../../ui/src/v2/v2.css"), here("../src/editor/editor.css")].map((path) => readFileSync(path, "utf8")).join("\n");
const entry = "editor.browser-fixture";

/** What the server of a page says about a file: its bytes, or nothing for a failure. It may answer late. */
export type Serve = (name: string) => Uint8Array | undefined | Promise<Uint8Array | undefined>;

/** The page of a caller with the editor in it, built the way an application is: code that is loaded later is a file of its own. */
export const buildEditorPage = async () => {
  const built = await buildChunked([here(`${entry}.tsx`)]);

  /** `query` says which file the page opens and in which place, see the fixture. More files can be added to `files`, or come from `serve`. */
  const open = async (
    browser: Browser,
    query: Record<string, string> = { file: "photo" },
    {
      files = {},
      serve,
      policy,
      lang = "en",
      dark = false,
      ...options
    }: BrowserContextOptions & { files?: Record<string, Uint8Array>; serve?: Serve; policy?: string; lang?: string; dark?: boolean } = {},
  ) => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce", ...options });
    page.setDefaultTimeout(10_000);
    const errors = pageErrors(page);
    const served: Record<string, Uint8Array> = { photo, logo, ...files };
    const requests: string[] = [];
    await page.route("**/*", async (route) => {
      const address = new URL(route.request().url());
      if (address.protocol === "blob:") return route.fallback();
      const path = decodeURIComponent(address.pathname.slice(1));
      requests.push(path);
      const code = built.files.get(path);
      if (code !== undefined) return route.fulfill({ contentType: "text/javascript", body: code });
      const asset = built.assets.get(path);
      if (asset) return route.fulfill({ body: Buffer.from(asset) });
      const name = path.startsWith("files/") && path.slice("files/".length);
      const file = name && (served[name] ?? (await serve?.(name)));
      if (file) return route.fulfill({ body: Buffer.from(file) });
      if (path === "tabler-icons.css") return route.fulfill({ contentType: "text/css", body: iconSheet() });
      if (path.startsWith("icon-font/")) return route.fulfill({ path: iconFontFile(path) });
      if (path && path !== "elsewhere") return route.fulfill({ status: 404 });
      return route.fulfill({
        contentType: "text/html",
        ...(policy ? { headers: { "content-security-policy": policy } } : {}),
        body: `<!doctype html><html lang="${lang}"${dark ? ' class="dark" style="color-scheme: dark"' : ""}><head><meta charset="utf-8">
          <meta name="viewport" content="width=device-width"><title>Luma</title><link rel="stylesheet" href="/tabler-icons.css"><style>${css}
          html, body, main, [data-nav-shell], #root { height: 100%; margin: 0; } .host-page { height: 100%; } .host-dialog { height: 100%; }</style></head>
          <body class="k2-ui"><div data-nav-shell="luma" data-nav-scope="/">${"nav" in query ? '<a href="/elsewhere">Elsewhere</a>' : ""}<main data-nav-root><div id="root"></div></main></div><script type="module" src="/${entry}.js"></script></body></html>`,
      });
    });
    await page.goto(`http://luma.test/?${new URLSearchParams(query)}`);
    return { page, errors, requests };
  };
  return { ...built, entry: `${entry}.js`, open };
};
export type EditorPage = Awaited<ReturnType<typeof buildEditorPage>>;
