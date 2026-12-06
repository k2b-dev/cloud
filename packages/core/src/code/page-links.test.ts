import { expect, test } from "bun:test";
import { type CodeCheckedVersionManifest, CodePageLinksSchema } from "@k2b/cloud/contracts";
import { chatPageManifest } from "./chat-pages.test-fixture";
import {
  CODE_PAGE_DERIVATION_VERSION,
  deriveStoredCodePages,
  describeCodePages as describeForViewer,
  describeStoredCodePages,
} from "./page-links";

const viewer = (codeId: string) => ({ codeId, person: { id: "member", profile: "user" as const }, permission: "editor" as const });
// Routing-only cases still name the authenticated member whose version read supplied the manifest.
const describeCodePages = (codeId: string, version: Parameters<typeof describeForViewer>[1]) =>
  describeForViewer(codeId, version, viewer(codeId));

const route = (
  path: string,
  options: { method?: "GET" | "ALL" | "POST"; public?: boolean; page?: boolean; title?: string } = {},
): CodeCheckedVersionManifest["entrypoints"][number] => ({
  kind: "route",
  entrypoint: `route:${options.method ?? "GET"}:${path}`,
  file: "code.ts",
  line: 1,
  cron: null,
  ...(options.title ? { title: options.title } : {}),
  route: {
    method: options.method ?? "GET",
    path,
    public: options.public ?? false,
    ...(options.page === undefined ? {} : { page: options.page }),
  },
});
const version = (entrypoints: CodeCheckedVersionManifest["entrypoints"]) => ({ id: "version-7", manifest: { entrypoints } });

test("stored page discovery validates the whole manifest before selecting links", () => {
  const describe = (manifest: unknown) =>
    describeStoredCodePages("c_demo", { id: "version-7", pages: deriveStoredCodePages("c_demo", manifest) }, viewer("c_demo"));
  expect(describe(chatPageManifest)?.pages).toHaveLength(2);
  for (const manifest of [
    { ...chatPageManifest, policyRows: undefined },
    { ...chatPageManifest, version: 2 },
    { ...chatPageManifest, unknown: true },
    { ...chatPageManifest, entrypoints: [...chatPageManifest.entrypoints, route("/public", { public: true })] },
  ])
    expect(describe(manifest)).toBeNull();
});

test("stored page derivation v1 snapshot; bump the derivation version before changing its output", () => {
  expect(CODE_PAGE_DERIVATION_VERSION).toBe(1);
  expect(deriveStoredCodePages("c_demo", chatPageManifest)).toMatchInlineSnapshot(`
    {
      "pages": [
        {
          "entrypoint": "GET:/",
          "href": "/code/c_demo/",
          "isRoot": true,
          "path": "/",
          "title": "Lieferscheine",
        },
        {
          "entrypoint": "GET:/archive",
          "href": "/code/c_demo/archive",
          "isRoot": false,
          "path": "/archive",
          "title": "Archiv",
        },
      ],
      "v": 1,
    }
  `);
});

test("outdated derivations stay pending for discovery", () => {
  const derivation = deriveStoredCodePages("c_demo", chatPageManifest);
  expect(describeStoredCodePages("c_demo", { id: "version-7", pages: { ...derivation, v: 0 } }, viewer("c_demo"))).toBeNull();
});

test("stored derivation keeps the AI permission-operation refinement", () => {
  const manifest: CodeCheckedVersionManifest = {
    ...chatPageManifest,
    ai: true,
    policyRows: ["ai_chat_you"],
    permissions: [{ operation: "core.ai.chat.send", target: null, file: "code.ts", line: 1 }],
  };
  expect(deriveStoredCodePages("c_demo", manifest).pages).toHaveLength(2);
  expect(deriveStoredCodePages("c_demo", { ...manifest, permissions: [] }).pages).toBeNull();
  expect(
    deriveStoredCodePages("c_demo", {
      ...manifest,
      permissions: [...manifest.permissions, { operation: "core.ai.generate", target: null, file: "code.ts", line: 2 }],
    }).pages,
  ).toBeNull();
});

test("only private literal GET/ALL pages open; legacy manifests retain their links", () => {
  const result = describeCodePages(
    "c_demo",
    version([
      route("/archive", { page: true, title: "Archiv" }),
      route("/", { page: true }),
      route("/all", { method: "ALL", page: true }),
      route("/legacy"),
      route("/data", { page: false }),
      route("/input", { method: "POST", page: true }),
      route("/public", { public: true, page: true }),
      route("/items/:name", { page: true }),
      { kind: "manual", entrypoint: "manual", file: "code.ts", line: 1, cron: null },
    ]),
  );
  expect(CodePageLinksSchema.parse(result)).toEqual(result);
  expect(result).toEqual({
    versionId: "version-7",
    homeUrl: "/code/c_demo/",
    pages: [
      { entrypoint: "route:GET:/", title: null, path: "/", isRoot: true, href: "/code/c_demo/" },
      { entrypoint: "route:GET:/archive", title: "Archiv", path: "/archive", isRoot: false, href: "/code/c_demo/archive" },
      { entrypoint: "route:ALL:/all", title: null, path: "/all", isRoot: false, href: "/code/c_demo/all" },
      { entrypoint: "route:GET:/legacy", title: null, path: "/legacy", isRoot: false, href: "/code/c_demo/legacy" },
    ],
  });
});
test("home falls back to declaration order; empty versions have no home", () => {
  const fallback = describeCodePages("c_other", version([route("/second"), route("/first")]));
  expect(fallback.homeUrl).toBe("/code/c_other/second");
  expect(describeCodePages("c_demo", version([route("/", { page: false })]))).toEqual({
    versionId: "version-7",
    homeUrl: null,
    pages: [],
  });
});
test("the projection preserves declared titles and neutral paths, without presentation or locale", () => {
  const v = version([route("/")]);
  expect(describeCodePages("c_demo", v).pages[0]).toMatchObject({ title: null, path: "/", isRoot: true });
  const named = describeCodePages("c_demo", version([route("/", { title: "Übersicht" })]));
  expect(named.pages[0]!.title).toBe("Übersicht");
  expect(v.manifest.entrypoints[0]!.title).toBeUndefined();
});

test("only the entry hosting would select for GET can open, including ALL, parameters and trailing slashes", () => {
  for (const entries of [
    [route("/", { method: "ALL", public: true }), route("/", { page: true })],
    [route("/:name", { public: true }), route("/archive", { page: true })],
    [route("/:name", { page: false }), route("/archive", { page: true })],
    [route("/archive/", { page: false }), route("/archive", { page: true })],
  ])
    expect(describeCodePages("c_demo", version(entries)).pages).toEqual([]);
  const entries = [route("/archive", { page: true }), route("/:name", { public: true }), route("/", { page: true })];
  const visible = describeCodePages("c_demo", version(entries));
  expect(visible.pages.map((page) => page.path)).toEqual(["/", "/archive"]);
  const withPost = describeCodePages("c_demo", version([route("/", { method: "POST", public: true }), route("/", { page: true })]));
  expect(withPost.pages).toHaveLength(1);
});

test("a page path under /code/ is a page of this Code, and a page whose URL cannot be built is left out without throwing", () => {
  const result = describeCodePages(
    "c_demo",
    version([route("/code/import", { page: true }), route("/code/c_demo/archive", { page: true }), route("/../x", { page: true })]),
  );
  expect(CodePageLinksSchema.parse(result)).toEqual(result);
  expect(result.pages.map(({ path, href }) => ({ path, href }))).toEqual([
    { path: "/code/import", href: "/code/c_demo/code/import" },
    { path: "/code/c_demo/archive", href: "/code/c_demo/code/c_demo/archive" },
  ]);
  expect(result.homeUrl).toBe("/code/c_demo/code/import");
  // A Code ID that needs encoding stays one segment.
  expect(describeCodePages("c demo", version([route("/code/import")])).homeUrl).toBe("/code/c%20demo/code/import");
});

test("every projection requires a current member, a matching Code and the surface's read permission", () => {
  const v = version([route("/", { title: "Member page" })]);
  const member = viewer("c_demo");
  for (const denied of [
    null,
    { ...member, person: null },
    { ...member, person: { id: "guest", profile: "guest" as const } },
    { ...member, permission: null },
    { ...member, codeId: "c_other" },
  ]) {
    expect(describeForViewer("c_demo", v, denied)).toEqual({ versionId: v.id, homeUrl: null, pages: [] });
  }
  expect(Reflect.apply(describeForViewer, undefined, ["c_demo", v]).pages).toEqual([]);
  expect(describeForViewer("c_demo", v, member).pages).toHaveLength(1);
  const reader = { ...member, permission: "reader" as const };
  expect(describeForViewer("c_demo", v, reader).pages).toHaveLength(1);
  expect(describeForViewer("c_demo", v, reader, "editor").pages).toEqual([]);
});
