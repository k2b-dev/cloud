import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { workspaceManifests, workspaceRoot } from "../../../scripts/workspace";
import { cloudInputs } from "./build";
import { staticFile } from "./static-files";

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
  expect([...seen].toSorted()).toEqual(["@k2b/ssr", "@k2b/stdlib", "@k2b/tools-site", "@k2b/ui"]);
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
  const pages = {
    "de/index.html": ["de", "Werkzeuge", "/en/"],
    "en/index.html": ["en", "Tools", "/de/"],
    "de/qr/index.html": ["de", "QR-Code · Werkzeuge", "/en/qr/"],
    "en/qr/index.html": ["en", "QR Code · Tools", "/de/qr/"],
    "de/color/index.html": ["de", "Farben · Werkzeuge", "/en/color/"],
    "en/color/index.html": ["en", "Colors · Tools", "/de/color/"],
  };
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
  const island = async (file: string) => /data-id="([^"]+)"/.exec(await page(file))?.[1];
  expect(await island("de/qr/index.html")).toBe(await island("en/qr/index.html"));
  expect(await island("de/qr/index.html")).not.toBe(await island("de/color/index.html"));
});

test("the licenses stand on the site", async () => {
  const text = await page("licenses.txt");
  expect(text).toContain("GNU AFFERO GENERAL PUBLIC LICENSE");
  expect(text).toContain("Onest");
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
