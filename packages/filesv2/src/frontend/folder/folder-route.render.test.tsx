import { afterAll, afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { resolve } from "node:path";
import { defineApp } from "@k2b/cloud";
import type { CloudRuntime } from "@k2b/cloud/contracts";
import type { AuthContext } from "@k2b/cloud/server";
import { Hono } from "hono";
import { stubRailSnapshot } from "../../../../../tests/fixtures/rail-snapshot";
import { registerSsrTestPlugin } from "../../../../ui/test/ssr-test-plugin";
import { testActor, testCall } from "../../../test/files-call";
import type { DirectoryResult } from "../../contracts";
import { FilesError } from "../../service/errors";

// The folder's address through the real page handler: the v2 list reads its own contract (kind, search, order,
// layout) before the old page's options, which know none of it; what it cannot read falls back to its defaults, and
// what the old page cannot serve falls back to it with only the storage and the path.

registerSsrTestPlugin({ dev: true, rootDir: resolve(import.meta.dir, "../../.."), componentRoots: [] });
const config = await import("../../config");
const fixture = defineApp({
  id: "filesv2",
  name: "Dateien",
  icon: "ti ti-folders",
  description: "Folder route fixture",
  baseUrl: "http://filesv2:3000",
  routes: ["/app/filesv2"],
});
const renderer = spyOn(config, "ssr").mockImplementation(fixture.ssr);
Object.assign(renderer, { error: fixture.ssr.error });
const settings = await import("@k2b/cloud/server/middleware/settings");
const consent = await import("@k2b/cloud/ssr/panel-consent");
const { filesService } = await import("../../service");
const { bases } = await import("../start/files-start.fixture");
const folders = await import("./files-folder.fixture");
const { folderQuery, folderSearchQuery } = await import("./folder-query");
const { default: page } = await import("../page");

const werkstatt = bases.find((base) => base.id === "werkstatt")!;
const listed: Parameters<typeof filesService.list>[1][] = [];
const searched: Parameters<typeof filesService.search>[1][] = [];
const directory: DirectoryResult = { base: werkstatt, path: folders.folderPath, items: folders.folderEntries, next: null, readme: null };
const spies = [
  stubRailSnapshot(),
  spyOn(settings, "preloadLayoutAnnouncements").mockResolvedValue(undefined),
  spyOn(consent, "preloadPanelConsent").mockResolvedValue(undefined),
  spyOn(filesService, "bases").mockResolvedValue({ items: bases, issues: [], editor: null }),
  spyOn(filesService, "list").mockImplementation(async (_call, input) => {
    listed.push(input);
    // a level of the tree, open in the address, has its own things
    if (input.path === `${folders.folderPath}/Aufmaß`) return { ...directory, path: input.path, items: folders.levelFirst };
    if (input.path === `${folders.folderPath}/Aufmaß/Pläne`) return { ...directory, path: input.path, items: folders.plans };
    return directory;
  }),
  // the page reads its listings together; here each goes to the stub above
  spyOn(filesService, "listMany").mockImplementation(async (call, inputs) =>
    Promise.allSettled(inputs.map((input) => filesService.list(call, input))),
  ),
  spyOn(filesService, "search").mockImplementation(async (_call, input) => {
    searched.push(input);
    return { ...directory, items: folders.searchHits, query: input.q ?? "", scope: "tree", total: 3, truncated: false };
  }),
  spyOn(filesService, "activity").mockResolvedValue({
    items: [],
    next: null,
    visibleCount: 0,
    batches: [],
    exhausted: true,
    scanLimitReached: false,
    searchLimitReached: false,
  }),
  spyOn(filesService, "activeShareCount").mockResolvedValue(0),
];
afterAll(() => {
  renderer.mockRestore();
  for (const spy of spies) spy.mockRestore();
});
beforeEach(() => {
  listed.length = 0;
  searched.length = 0;
});
afterEach(() => {
  for (const spy of spies.slice(3)) spy.mockClear();
});

const call = testCall(testActor);
const server = new Hono<AuthContext & { Variables: { runtime: CloudRuntime } }>()
  .use(async (c, next) => {
    c.set("runtime", { apps: [{ ...fixture.meta, nav: { href: "/app/filesv2", section: "primary" } }] });
    if (testActor.kind === "user") c.set("user", testActor.user);
    c.set("actor", testActor);
    c.set("accessSubject", call.accessSubject);
    await next();
  })
  .get("/app/filesv2", ...page);
const request = (search: URLSearchParams | string) => server.request(`/app/filesv2?${search}`, { headers: { "accept-language": "de" } });
/** The folder's own parameters of its address, as the island writes them. */
const own = (layout?: string) => new URLSearchParams({ base: "werkstatt", path: folders.folderPath, ...(layout ? { layout } : {}) });

test("an order, a kind and a layout of the v2 address reach the folder's listing and come back the same", async () => {
  const state = {
    ...folderQuery("de").reset(),
    sort: { field: "modified" as const, direction: "desc" as const },
    filters: { type: "files" as const },
  };
  const search = folderQuery("de").serialize(state, own("grid"));
  const response = await request(search);
  expect(response.status).toBe(200);
  const html = await response.text();
  expect(html).toContain("Ansicht Front Eiche.jpg");
  // the folder's own listing; the sidebar's levels list their folders beside it
  expect(listed.filter((input) => input.path === folders.folderPath)).toEqual([
    expect.objectContaining({ sort: "modified", order: "desc", type: "files", facts: true }),
  ]);
  // the address the page was read from is the one it writes again
  expect(folderQuery("de").parse(new URLSearchParams(search)).state).toMatchObject({ sort: state.sort, filters: state.filters });
});

test("a search of the v2 address reads its hits in their best order, with the kind, and lists nothing else", async () => {
  const state = { ...folderSearchQuery("de").reset(), search: "Angebot", filters: { type: "files" as const } };
  const response = await request(folderSearchQuery("de").serialize(state, own()));
  expect(response.status).toBe(200);
  expect(await response.text()).toContain("Angebot Elektro Nachtrag.pdf");
  expect(listed.filter((input) => input.path === folders.folderPath)).toEqual([]);
  expect(searched).toEqual([expect.objectContaining({ q: "Angebot", sort: "relevance", order: "desc", type: "files", scope: "tree" })]);
});

test("values the v2 list does not know fall back to its defaults; a path beyond the contract is refused", async () => {
  const response = await request(
    new URLSearchParams({ base: "werkstatt", path: folders.folderPath, sort: "bogus.sideways", type: "nope", layout: "spiral" }),
  );
  expect(response.status).toBe(200);
  expect(listed.filter((input) => input.path === folders.folderPath)).toEqual([
    expect.objectContaining({ sort: "name", order: "asc", type: "all" }),
  ]);
  expect((await request(new URLSearchParams({ base: "werkstatt", path: "x".repeat(4097) }))).status).toBe(400);
});

test("a storage the page cannot serve falls back to the old page with only its storage and path, never a 400", async () => {
  const state = { ...folderQuery("de").reset(), sort: { field: "modified" as const, direction: "desc" as const } };
  const params = new URLSearchParams(folderQuery("de").serialize(state, own()));
  params.set("base", "gone");
  const response = await request(params);
  expect(response.status).not.toBe(400);
  // the old page read no v2 option
  expect(listed.every((input) => input.sort !== "modified")).toBe(true);
});

test("a folder that is not there, or may not be read, says so on the v2 page in its place, with a way on", async () => {
  for (const [status, code, heading] of [
    [404, "not_found", "Diesen Ordner gibt es hier nicht"],
    [403, "forbidden", "Kein Zugriff auf diesen Ordner"],
  ] as const) {
    const list = spies[4]!;
    list.mockImplementationOnce(async () => {
      throw new FilesError(code, status);
    });
    const response = await request(own());
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain(heading);
    expect(html).toContain("Zu Werkstatt");
    // its things are not asked again in the browser: the page's first picture is its last
    expect(html).not.toContain("Ansicht Front Eiche.jpg");
  }
  // a storage the person cannot use at all is no folder of the v2 page: the old page says why
  spies[4]!.mockImplementationOnce(async () => {
    throw new FilesError("area_disabled", 403);
  });
  const html = await (await request(own())).text();
  expect(html).not.toContain("Kein Zugriff auf diesen Ordner");
});

test("a search Files does not take shows the whole folder in its own order and says why, never a 400", async () => {
  for (const q of ["eins zwei drei vier fünf sechs sieben acht neun", "x".repeat(2_100)]) {
    listed.length = 0;
    searched.length = 0;
    const params = own();
    params.set("q", q);
    params.set("sort", "relevance.desc");
    const response = await request(params);
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain("Diese Suche ist zu lang");
    expect(html).toContain("Ansicht Front Eiche.jpg");
    expect(searched).toEqual([]);
    expect(listed.filter((input) => input.path === folders.folderPath)).toEqual([expect.objectContaining({ sort: "name", order: "asc" })]);
  }
});

test("levels open in the address are read again with the list's own order, so a reload shows them open", async () => {
  const params = own("tree");
  params.set("sort", "modified.desc");
  params.append("open", "Aufmaß");
  // a level outside the folder, or below no open level, is not read
  params.append("open", "../Bad Oswald");
  params.append("open", "Fotos Baustelle/Tag 1");
  const response = await request(params);
  expect(response.status).toBe(200);
  expect(await response.text()).toContain("Skizze Ecke.png");
  expect(listed.filter((input) => input.path !== folders.folderPath && input.type !== "directories")).toEqual([
    expect.objectContaining({ path: `${folders.folderPath}/Aufmaß`, sort: "modified", order: "desc", facts: true }),
  ]);
});

test("a level below an open level opens again on a reload; of more than six, six are read, whatever their order", async () => {
  const params = own("tree");
  params.append("open", "Aufmaß/Pläne");
  params.append("open", "Aufmaß");
  const response = await request(params);
  expect(response.status).toBe(200);
  expect(await response.text()).toContain("Plan A.pdf");
  listed.length = 0;
  const seven = own("tree");
  for (const name of ["Raum 7", "Raum 1", "Raum 6", "Raum 2", "Raum 5", "Raum 3", "Raum 4"]) seven.append("open", name);
  expect((await request(seven)).status).toBe(200);
  const read = listed.filter((input) => input.path !== folders.folderPath && input.type !== "directories").map((input) => input.path);
  expect(read).toEqual(["Raum 1", "Raum 2", "Raum 3", "Raum 4", "Raum 5", "Raum 6"].map((name) => `${folders.folderPath}/${name}`));
});

test("a file of the address opens beside its folder on the v2 page; one that is not there says so, with its history", async () => {
  const file = folders.folderEntries.find((entry) => entry.name === "Ansicht Front Eiche.jpg")!;
  const entry = spyOn(filesService, "entry").mockImplementation(async (_call, input) => {
    if (input.path !== file.path) throw new FilesError("not_found", 404);
    return { base: werkstatt, entry: file, favorite: true };
  });
  const versions = spyOn(filesService, "versions").mockResolvedValue([]);
  try {
    const params = own();
    params.set("file", file.path);
    const response = await request(params);
    expect(response.status).toBe(200);
    const html = await response.text();
    // the v2 page, its list and the file beside it: its deeds and its sections, never the old workspace
    expect(html).toContain("Zurück zum Ordner");
    expect(html).toContain("Herunterladen");
    expect(html).toContain("Verlauf");
    expect(html).toContain("Skizze Hochschrank.png");
    expect(entry).toHaveBeenCalledWith(expect.anything(), { baseId: "werkstatt", path: file.path });
    const gone = own();
    gone.set("file", `${folders.folderPath}/Weg.pdf`);
    const missing = await (await request(gone)).text();
    expect(missing).toContain("Diese Datei liegt nicht mehr hier");
    expect(missing).toContain("Im Verlauf suchen");
    // a path beyond the contract is refused, as the folder's own
    const long = own();
    long.set("file", "x".repeat(4097));
    expect((await request(long)).status).toBe(400);
  } finally {
    entry.mockRestore();
    versions.mockRestore();
  }
});
