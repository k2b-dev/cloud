import { expect, setDefaultTimeout, test } from "bun:test";
import { CHECKER_TEST_TIMEOUT } from "../../../../scripts/fixtures/checker-isolate";
import { CodeAutomationTitleSchema, CodeCheckedVersionManifestSchema } from "../contracts/code-version";
import { analyzeCode } from "./checker-analysis";
import { CodeVersionManifestSchema } from "./checker-contract";
import { generateCodeSdk } from "./generator";

setDefaultTimeout(CHECKER_TEST_TIMEOUT);

const sdk = generateCodeSdk([], { mode: "personal" });
const route = (options: string, handlerLast = true) =>
  analyzeCode({
    sdk,
    entry: "code.ts",
    aiOperations: [],
    files: {
      "code.ts": `import { app, html } from "@sdk";
const name = "Rückgabe an der Theke" as const;
app.get("/returns", ${handlerLast ? `${options}, () => html\`<p>Ready</p>\`` : `() => html\`<p>Ready</p>\`, ${options}`});`,
    },
  });

test("route titles use the bounded display contract in both overloads without changing routing or policy", () => {
  for (const handlerLast of [true, false]) {
    for (const [options, title] of [
      ['{ title: "  Rückgabe an der Theke  " }', "Rückgabe an der Theke"],
      ["{ title: name }", "Rückgabe an der Theke"],
      ['{ title: "' + "x".repeat(200) + '" }', "x".repeat(200)],
      ["{}", undefined],
      ["{ title: undefined }", undefined],
    ] as const) {
      const result = route(options, handlerLast);
      expect(result.diagnostics).toEqual([]);
      expect(result.entrypoints).toEqual([
        {
          kind: "route",
          entrypoint: "route:GET:/returns",
          cron: null,
          route: { method: "GET", path: "/returns", public: false, page: true },
          file: "code.ts",
          line: 3,
          ...(title === undefined ? {} : { title }),
        },
      ]);
      expect(result.permissions).toEqual([]);
    }
  }
});

test("route titles reject dynamic, blank, oversized, markup and formatting text", () => {
  for (const title of [
    "String(Date.now())",
    '"   "',
    JSON.stringify("x".repeat(201)),
    '"<b>Returns</b>"',
    '"one\\ntwo"',
    '"one\\u202etwo"',
    '"one\\u2028two"',
    "null",
    "42",
  ]) {
    expect(route(`{ title: ${title} }`).diagnostics).toContainEqual(expect.objectContaining({ code: "code_static_title" }));
  }
});

test("runtime route descriptors retain trimmed titles and reject the same invalid display text", async () => {
  const runtime = await import(`data:text/javascript;base64,${Buffer.from(`${sdk.runtime}\n// route titles`).toString("base64")}`);
  runtime.app.get("/returns", { title: "  Rückgabe an der Theke  " }, () => new Response());
  runtime.app.get("/", () => new Response());
  expect(runtime.__codeSdk.entries()).toEqual([
    {
      kind: "route",
      entrypoint: "route:GET:/returns",
      route: { method: "GET", path: "/returns", public: false },
      cron: null,
      title: "Rückgabe an der Theke",
    },
    { kind: "route", entrypoint: "route:GET:/", route: { method: "GET", path: "/", public: false }, cron: null },
  ]);
  for (const title of ["", " ", "x".repeat(201), "<b>Returns</b>", "one\ntwo", "one\u202etwo", "one\u2028two", null, 42])
    expect(() => runtime.app.get("/invalid", () => new Response(), { title })).toThrow("code_sdk_invalid_route_title");
});

const analyze = (options: string, files: Record<string, string> = {}) =>
  analyzeCode({
    sdk,
    entry: "code.ts",
    aiOperations: [],
    files: {
      ...files,
      "code.ts": `import { app } from "@sdk"; import { options } from "./options";
app.schedule(${options === "options" ? options : options.replace("{", '{ cron: "0 8 * * 1",')}, async () => {});`,
      "options.ts": files["options.ts"] ?? "export const options = {};",
    },
  });

test("schedule titles are optional reviewed metadata; the runner key and source line stay unchanged", () => {
  for (const [options, title] of [
    ['{ name: "deliver", title: "  Lieferungen eintragen  " }', "Lieferungen eintragen"],
    ['{ name: "deliver" }', undefined],
    ['{ name: "deliver", title: undefined }', undefined],
    ["options", "Lieferungen eintragen"],
  ] as const) {
    const result = analyze(options, {
      "options.ts": 'export const options = { cron: "0 8 * * 1", name: "deliver", title: "Lieferungen eintragen" } as const;',
    });
    expect(result.diagnostics).toEqual([]);
    expect(result.entrypoints).toEqual([
      { kind: "schedule", entrypoint: "deliver", cron: "0 8 * * 1", file: "code.ts", line: 2, ...(title === undefined ? {} : { title }) },
    ]);
  }
});

test("dynamic, blank, oversized, markup and multiline titles are checker errors", () => {
  for (const title of [
    "String(Date.now())",
    '"   "',
    JSON.stringify("x".repeat(201)),
    '"<b>Lieferungen</b>"',
    '"one\\ntwo"',
    '"one\\u202etwo"',
  ]) {
    expect(analyze(`{ name: "deliver", title: ${title} }`).diagnostics).toContainEqual(
      expect.objectContaining({ code: "code_static_title" }),
    );
  }
  expect(
    analyze("options", {
      "options.ts": 'export const options = { cron: "0 8 * * 1", name: "deliver" as const, title: String(Date.now()) };',
    }).diagnostics,
  ).toContainEqual(expect.objectContaining({ code: "code_static_title" }));
});

test("titles are display metadata and distinct identifiers may share a title", () => {
  const result = analyzeCode({
    sdk,
    entry: "code.ts",
    aiOperations: [],
    files: {
      "code.ts": `import { app } from "@sdk";
app.schedule({ cron: "0 8 * * 1", name: "first", title: "Weekly review" }, async () => {});
app.schedule({ cron: "0 9 * * 1", name: "second", title: "Weekly review" }, async () => {});`,
    },
  });
  expect(result.diagnostics).toEqual([]);
  expect(result.entrypoints.map(({ entrypoint, title }) => ({ entrypoint, title }))).toEqual([
    { entrypoint: "first", title: "Weekly review" },
    { entrypoint: "second", title: "Weekly review" },
  ]);
});

test("checker and stored manifests share the bounded title contract and accept old manifests", () => {
  const manifest = {
    version: 1,
    ai: false,
    permissions: [],
    hashes: { source: "a".repeat(64), sdk: "b".repeat(64), bundle: "c".repeat(64) },
    entrypoints: [{ kind: "schedule", entrypoint: "deliver", cron: "0 8 * * 1", file: "code.ts", line: 2 }],
  };
  for (const title of [undefined, "  Lieferungen eintragen  ", "x".repeat(200)]) {
    const titled = { ...manifest, entrypoints: [{ ...manifest.entrypoints[0], ...(title === undefined ? {} : { title }) }] };
    expect(CodeVersionManifestSchema.parse(titled).entrypoints[0]?.title).toBe(title?.trim());
    expect(CodeCheckedVersionManifestSchema.parse({ ...titled, entry: "code.ts", policyRows: [] }).entrypoints[0]?.title).toBe(
      title?.trim(),
    );
  }
  for (const title of ["", " ", "x".repeat(201), "<b>Title</b>", "one\ntwo", "one\u202etwo"]) {
    expect(CodeAutomationTitleSchema.safeParse(title).success).toBe(false);
    const titled = { ...manifest, entrypoints: [{ ...manifest.entrypoints[0], title }] };
    expect(CodeVersionManifestSchema.safeParse(titled).success).toBe(false);
    expect(CodeCheckedVersionManifestSchema.safeParse({ ...titled, entry: "code.ts", policyRows: [] }).success).toBe(false);
  }
});
