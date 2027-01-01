import { afterAll, expect, setSystemTime, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { createComponent, Dynamic } from "solid-js/web";
import { registerSsrTestPlugin } from "../../../ui/test/ssr-test-plugin";
import { catalogSheet } from "../../scripts/first-styles";

const root = mkdtempSync(join(tmpdir(), "cloud-first-visit-"));
registerSsrTestPlugin({ dev: false, rootDir: root });

const watcher = await import("./runtime-watcher");
const { FIRST_STYLES_PATH } = await import("./first-styles");
const { loadOwnFirstStyles } = await import("./first-styles-catalogs");
const { defineApp } = await import("./define-app");

const RELEASE = "sha-0123456789ab";
const now = new Date("2026-03-01T12:00:00Z");
setSystemTime(now);

let catalog: (() => Response) | undefined;
let asked = 0;
const core = Bun.serve({
  port: 0,
  fetch: (request) => {
    if (new URL(request.url).pathname !== FIRST_STYLES_PATH) return new Response("", { status: 500 });
    asked++;
    return catalog?.() ?? new Response("", { status: 404 });
  },
});
const release = spyOn(watcher, "registeredCoreRelease").mockReturnValue(RELEASE);
const url = spyOn(watcher, "registeredCoreUrl").mockReturnValue(core.url.origin);
afterAll(() => {
  setSystemTime();
  release.mockRestore();
  url.mockRestore();
  core.stop(true);
  rmSync(root, { recursive: true, force: true });
});

const app = defineApp({
  id: "visit-probe",
  name: "Visit Probe",
  icon: "ti ti-stack",
  description: "First visit probe",
  baseUrl: "http://visit-probe:3000",
  routes: ["/app/visit-probe"],
});
const paragraph = (classes: string) => createComponent(Dynamic, { component: "div", innerHTML: `<p class="${classes}">text</p>` });
const pages = new Hono()
  .get("/plain", ...app.ssr(() => () => paragraph("a")))
  .get("/unreadable", ...app.ssr(() => () => paragraph("a&nbsp;b")))
  .get(
    "/v2",
    ...app.ssr((c) => {
      Object.assign(c.get("page"), { stylesheets: "v2" });
      return () => paragraph("a");
    }),
  );
const visit = async (path = "/plain", headers: Record<string, string> = {}) => {
  const html = await (await pages.request(path, { headers: { "Sec-Fetch-Dest": "document", ...headers } })).text();
  const small = html.includes("data-cloud-first-styles");
  const beforeScripts = html.replace(/<noscript>.*?<\/noscript>/gs, "");
  const sheets = [...beforeScripts.matchAll(/<link rel="stylesheet" href="([^"]+)"/g)].map(([, href]) => href!.split("?")[0]!);
  expect(html.includes('type="text/plain" data-ssr-assets')).toBe(small);
  return { small, sheets };
};
const complete = {
  small: false,
  sheets: ["/public/fonts.css", "/public/tabler-icons.css", "/public/visit-probe/app.css", "/public/global.css"],
};
const small = { small: true, sheets: ["/public/fonts.css"] };
const sheetOf = (file: string) => [`/public/${file}`, catalogSheet(".a{color:red}.b{color:blue}", `/public/${file}`)];
const sharedCatalog = (name: string) => () =>
  Response.json({ release: name, sheets: Object.fromEntries([sheetOf("tabler-icons.css"), sheetOf("global.css")]) });
/** A minute later, after Core answered the question of the page before. */
const later = async (minutes: number) => {
  await Bun.sleep(20);
  setSystemTime(new Date(now.getTime() + minutes * 60_001));
};

/** What the page looks like once it has its small styles. Core's answer is read after the page that asked, so this looks again. */
const visitOnceSmall = async (headers?: Record<string, string>) => {
  let page = await visit("/plain", headers);
  for (let tries = 0; !page.small && tries < 400; tries++) {
    await Bun.sleep(10);
    page = await visit("/plain", headers);
  }
  return page;
};

// One test, because an app keeps what Core told it: each step starts where the one before it ended.
test("a page waits for its complete styles until the app knows every rule of them", async () => {
  // A Core from before this existed. It is asked once a minute, not for every page.
  expect(await visit()).toEqual(complete);
  await later(0);
  expect(await visit()).toEqual(complete);
  expect(asked).toBe(1);

  // During an update, Core's processes can be of another release than the one whose sheets the page links.
  catalog = sharedCatalog("sha-older");
  await later(1);
  await visit();
  await later(1);
  expect(await visit()).toEqual(complete);
  expect(asked).toBe(2);

  // Core answers, but this app was built without a catalog of its own sheet.
  catalog = sharedCatalog(RELEASE);
  await later(2);
  await visit();
  await later(2);
  expect(await visit()).toEqual(complete);
  expect(asked).toBe(3);

  const file = join(root, "first-styles.json");
  writeFileSync(file, JSON.stringify({ release: "1", sheets: Object.fromEntries([sheetOf("visit-probe/app.css")]) }));
  await loadOwnFirstStyles(file);
  expect(await visitOnceSmall()).toEqual(small);

  // A class that the server cannot read, and a page with a sheet that no catalog describes.
  expect(await visit("/unreadable")).toEqual(complete);
  expect(await visit("/v2")).toEqual({ ...complete, sheets: complete.sheets.with(3, "/public/v2.css") });

  // Only a browser that opens the page, and only until it holds the complete styles of this release.
  expect(await visit("/plain", { "Sec-Fetch-Dest": "empty" })).toEqual(complete);
  expect(await visit("/plain", { Cookie: `cloud.styles=${RELEASE}` })).toEqual(complete);
  expect(await visit("/plain", { Cookie: "cloud.styles=sha-older" })).toEqual(small);

  // After an update of Core, its new catalog is asked for.
  release.mockReturnValue("sha-next");
  catalog = sharedCatalog("sha-next");
  expect(await visitOnceSmall({ Cookie: `cloud.styles=${RELEASE}` })).toEqual(small);
  release.mockReturnValue(RELEASE);
});
