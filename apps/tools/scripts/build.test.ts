import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { workspaceManifests, workspaceRoot } from "../../../scripts/workspace";
import "../src/test-ssr";
import { escapeHtml } from "../src/config";
import { cloudInputs } from "./build";
import { isPageAddress, staticFile } from "./static-files";

const { tools } = await import("../src/tools");

let site: string;

beforeAll(async () => {
  site = await mkdtemp(join(tmpdir(), "tools-site-test-"));
  const build = Bun.spawn([process.execPath, join(import.meta.dir, "build.ts"), "--outdir", site], {
    stdio: ["ignore", "ignore", "pipe"],
  });
  const [code, error] = await Promise.all([build.exited, new Response(build.stderr).text()]);
  if (code !== 0) throw new Error(error);
}, 60_000);
afterAll(() => rm(site, { recursive: true, force: true }));

const files = () => [...new Bun.Glob("**/*").scanSync(site)].toSorted();
const page = (path: string) => Bun.file(join(site, path)).text();

test("neither the manifest nor a library it uses names Cloud", async () => {
  const names = new Map<string, string>();
  for (const dir of workspaceManifests()) {
    const path = join(workspaceRoot, dir, "package.json");
    names.set((await Bun.file(path).json()).name, path);
  }
  const seen = new Set(["@k2b/tools-site"]);
  for (const name of seen) {
    const { dependencies, devDependencies, peerDependencies } = await Bun.file(names.get(name)!).json();
    const used = { ...dependencies, ...peerDependencies, ...(name === "@k2b/tools-site" ? devDependencies : {}) };
    for (const other of Object.keys(used)) if (names.has(other)) seen.add(other);
  }
  expect([...seen]).toEqual(expect.arrayContaining(["@k2b/ssr", "@k2b/stdlib", "@k2b/ui"]));
  expect([...seen].filter((name) => name.startsWith("@k2b/cloud"))).toEqual([]);
});

test("the build refuses every file of Cloud, and no file of the site names it", async () => {
  expect(
    cloudInputs(["packages/cloud/src/index.ts", "../node_modules/@k2b/cloud/a.js", "apps/cloud/services/tools/src/a.ts"]),
  ).toHaveLength(3);
  expect(cloudInputs(["packages/ui/dist/ssr/index.js", "apps/tools/src/site.ts", "node_modules/cloud/a.js"])).toEqual([]);
  const written = files().filter((file) => /\.(?:html|js|css)$/.test(file));
  expect(written.length).toBeGreaterThan(8);
  for (const file of written) expect((await page(file)).includes("@k2b/cloud"), file).toBe(false);
});

test("every tool has a page of its own for each language, with its title, its language and the other language", async () => {
  const pages: Record<string, [string, string, string]> = {
    "de/index.html": ["de", "Werkzeuge", "/en/"],
    "en/index.html": ["en", "Tools", "/de/"],
  };
  for (const { id, text } of tools) {
    pages[`de/${id}/index.html`] = ["de", `${escapeHtml(text.de.name)} · Werkzeuge`, `/en/${id}/`];
    pages[`en/${id}/index.html`] = ["en", `${escapeHtml(text.en.name)} · Tools`, `/de/${id}/`];
  }
  expect(files().filter((file) => file.endsWith(".html"))).toEqual(["404.html", ...Object.keys(pages), "index.html"].toSorted());
  for (const [file, [locale, title, other]] of Object.entries(pages)) {
    const text = await page(file);
    expect(text).toContain(`<html lang="${locale}">`);
    expect(text).toContain(`<title>${title}</title>`);
    expect(text).toContain(`href="${other}"`);
  }
});

test("every page loads only files that the folder has, and only the code of its own tool", async () => {
  for (const file of files().filter((name) => name.endsWith(".html"))) {
    const text = await page(file);
    const addresses = [...text.matchAll(/<(?:link rel="stylesheet"|script)[^>]*(?:href|src)="([^"]+)"/g)].map((match) => match[1]!);
    expect(
      addresses.some((address) => address.startsWith("/assets/")),
      file,
    ).toBe(true);
    for (const address of addresses) expect(await Bun.file(join(site, address)).exists(), address).toBe(true);
    expect([...text.matchAll(/<solid-island/g)].length, file).toBe(/^(?:de|en)\//.test(file) ? 1 : 0);
  }
  const styles = await page(files().find((file) => /^assets\/styles-.*\.css$/.test(file))!);
  const icons = [...styles.matchAll(/url\(\.\/(tabler-icons-[^)]+\.woff2)\)/g)].map((match) => match[1]!);
  // Each part of the icon font is a file that loads with the first icon it draws, not text in the stylesheet.
  expect(icons.length).toBeGreaterThan(40);
  for (const file of icons) expect(await Bun.file(join(site, "assets", file)).exists(), file).toBe(true);
  const island = async (file: string) => /data-id="([^"]+)"/.exec(await page(file))?.[1];
  expect(await island("de/qr/index.html")).toBe(await island("en/qr/index.html"));
  expect(await island("de/qr/index.html")).not.toBe(await island("de/color/index.html"));
});

test("the folder has every file that its code loads by name, such as a font", async () => {
  for (const file of files().filter((name) => /^_ssr\/.*\.js$/.test(name))) {
    // A build gives such a file a name with its content behind a dash, and puts it beside the code.
    const named = [...(await page(file)).matchAll(/["'`]\.\/([\w.-]+-[a-z0-9]{8}\.\w+)["'`]/g)].map((match) => match[1]!);
    for (const name of named) expect(files(), `${file} loads ${name}`).toContain(join(dirname(file), name));
  }
});

test("the README names every file that keeps its address when its content changes", async () => {
  // A server may let browsers keep `_ssr/` and `assets/` for a year, so any other name there needs the exception.
  // The icon font has its own longer hash: "complete" would pass for one of Bun's, which have eight characters.
  const hashed = /^_ssr\/[a-z0-9]{8,}\/|\/tabler-icons-.*-[0-9a-f]{16}\.woff2$|\/(?!tabler-icons-)[^/]*-[a-z0-9]{8}\.\w+$/;
  const fixed = files().filter((file) => /^(?:_ssr|assets)\//.test(file) && !hashed.test(file));
  expect(fixed).toEqual(["assets/tabler-icons-complete.woff2"]);
  const readme = await Bun.file(join(import.meta.dir, "../README.md")).text();
  for (const file of fixed) expect(readme).toContain(`\`${file}\` keeps its address`);
});

test("only a tool with a decoder may compile WebAssembly and start a worker, and no page may send anything", async () => {
  const allowed = new Set(tools.filter((tool) => tool.wasmWorker).map((tool) => tool.id));
  expect([...allowed]).toContain("image-converter");
  for (const file of files().filter((name) => name.endsWith(".html"))) {
    const text = await page(file);
    const policy = /http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(text)?.[1];
    const tool = /^(?:de|en)\/([^/]+)\//.exec(file)?.[1];
    expect(policy, file).toContain("connect-src 'none'");
    expect(policy, file).not.toContain("'unsafe-eval'");
    expect(policy?.includes("'wasm-unsafe-eval'"), file).toBe(allowed.has(tool ?? ""));
    expect(policy?.includes("worker-src blob:"), file).toBe(allowed.has(tool ?? ""));
  }
});

test("the licenses stand on the site", async () => {
  const text = await page("licenses.txt");
  expect(text).toContain("GNU AFFERO GENERAL PUBLIC LICENSE");
  expect(text).toContain("Onest");
  for (const delivered of ["libheif-js", "libde265", "LGPL-3.0", "https://github.com/strukturag/libheif"])
    expect(text).toContain(delivered);
});

test("the folder works on a plain static server under any host name", async () => {
  const get = (path: string) => staticFile(site, new Request(`https://tools.example.org${path}`));
  expect((await get("/de/qr/")).status).toBe(200);
  const redirect = await get("/de/qr");
  expect([redirect.status, redirect.headers.get("location")]).toEqual([301, "qr/"]);
  const missing = await get("/de/nothing");
  expect(missing.status).toBe(404);
  expect(await missing.text()).toContain("Diese Seite gibt es nicht");
  expect((await get("/..%2f..%2fpackage.json")).status).toBe(404);
});

test("the development server looks for a change whenever a page is opened, and not for the files a page loads", () => {
  for (const page of ["/", "/de", "/de/", "/de/qr", "/en/qr/", "/index.html", "/nothing"]) expect(isPageAddress(page), page).toBe(true);
  for (const file of ["/assets/styles-a1.css", "/_ssr/a1/chunk-b2.js", "/licenses.txt", "/favicon.ico"])
    expect(isPageAddress(file), file).toBe(false);
});
