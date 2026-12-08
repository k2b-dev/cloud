import { expect, test } from "bun:test";
import { analyzeCode } from "./checker-analysis";
import { generateCodeSdk } from "./generator";

test("route metadata distinguishes pages from data, including named and imported helpers and an aliased tag", () => {
  const result = analyzeCode({
    sdk: generateCodeSdk([], { mode: "personal" }),
    entry: "code.ts",
    aiOperations: [],
    files: {
      "view.ts": `import { html } from "@sdk";
export const view = () => html\`<h1>Home</h1>\`;`,
      "code.ts": `import { app, html, html as page } from "@sdk";
import { view } from "./view";
app.get("/", () => html\`<h1>Home</h1>\`);
app.get("/data", c => c.json({ ok: true }));
app.get("/helper", () => view());
app.get("/unused", c => { const unused = () => view(); return c.text("Data"); });
app.get("/conditional", c => c.user ? view() : c.json({ error: "forbidden" }, 403));
app.get("/alias", () => page\`<h1>Alias</h1>\`);
export default app;`,
    },
  });
  expect(result.diagnostics).toEqual([]);
  expect(result.entrypoints.map((entry) => entry.route?.page)).toEqual([true, false, true, false, true, true]);
});

test("page evidence follows passed callbacks; unresolved calls stay unknown rather than claiming data", () => {
  const result = analyzeCode({
    sdk: generateCodeSdk([], { mode: "personal" }),
    entry: "code.ts",
    aiOperations: [],
    files: {
      "code.ts": `import { app, html } from "@sdk";
const view = () => html\`<p>Hello</p>\`;
const forward = <T,>(callback: () => T) => callback();
let dynamic = view;
app.get("/promise", () => Promise.resolve().then(() => view()));
app.get("/forward", () => forward(() => view()));
app.get("/unknown", () => dynamic());
app.get("/data", c => c.json({ ok: true }));
export default app;`,
    },
  });
  expect(result.diagnostics).toEqual([]);
  expect(result.entrypoints.map((entry) => entry.route?.page)).toEqual([true, true, undefined, false]);
  expect(result.entrypoints[2]!.route).not.toHaveProperty("page");
});

test("a tag of the same name that is not the SDK's makes no page", () => {
  const result = analyzeCode({
    sdk: generateCodeSdk([], { mode: "personal" }),
    entry: "code.ts",
    aiOperations: [],
    files: {
      "code.ts": `import { app } from "@sdk";
const html = (strings: TemplateStringsArray) => strings.join("");
app.get("/", c => c.text(html\`<p>Text</p>\`));
export default app;`,
    },
  });
  expect(result.diagnostics).toEqual([]);
  expect(result.entrypoints.map((entry) => entry.route?.page)).toEqual([false]);
});

test("only proven data returns exclude pages; constructors and dynamic response values stay unknown", () => {
  const result = analyzeCode({
    sdk: generateCodeSdk([], { mode: "personal" }),
    entry: "code.ts",
    aiOperations: [],
    files: {
      "code.ts": `import { app, html, type CodeResponse } from "@sdk";
app.get("/executor", () => new Promise<CodeResponse>(resolve => resolve(html\`<p>Hello</p>\`)));
app.get("/dynamic", c => {
  const responses = [() => html\`<p>Hello</p>\`, () => c.json({ ok: true })];
  return responses[c.user ? 0 : 1]!();
});
app.get("/mixed", c => c.user ? c.text("data") : new Promise<CodeResponse>(resolve => resolve(html\`<p>Hello</p>\`)));
const stateful = app.use<{ response: CodeResponse }>("/state", async (c, next) => {
  c.set("response", html\`<p>Hello</p>\`);
  return next();
});
stateful.get("/state", c => c.get("response"));
app.get("/data", async c => { if (c.user) return c.json({ ok: true }); return c.text("Data"); });
app.get("/redirect", c => c.redirect("/data"));
app.get("/conditional-data", c => c.user ? c.json({ ok: true }) : c.text("Data"));
export default app;`,
    },
  });
  expect(result.diagnostics).toEqual([]);
  expect(result.entrypoints.map((entry) => entry.route?.page)).toEqual([undefined, undefined, undefined, undefined, false, false, false]);
  for (const entry of result.entrypoints.slice(0, 4)) expect(entry.route).not.toHaveProperty("page");
});

test("a route is a download when it answers with the SDK's file, and otherwise only with an error status", () => {
  const result = analyzeCode({
    sdk: generateCodeSdk([], { mode: "personal" }),
    entry: "code.ts",
    aiOperations: [],
    files: {
      "export.ts": `import type { CodeContext } from "@sdk";
export const csv = (c: CodeContext) => c.file("a;b", { name: "export.csv", type: "text/csv" });
export const missing = (c: CodeContext) => c.text("Nicht gefunden", 404);`,
      "code.ts": `import { app, html } from "@sdk";
import { csv, missing } from "./export";
app.get("/export", c => c.file("a;b", { name: "export.csv", type: "text/csv" }));
app.get("/helper", async c => { return await csv(c); });
app.get("/either", c => c.user ? c.file("x", { name: "x.txt" }) : csv(c));
app.get("/data.json", c => c.json({ ok: true }));
app.get("/forbidden", c => c.user ? c.file("x", { name: "x.txt" }) : c.json({ error: "forbidden" }, 403));
app.get("/page", c => c.user ? html\`<p>Hi</p>\` : c.file("x", { name: "x.txt" }));
app.get("/found", c => { const f = c.req.query("f"); if (!f) return c.text("Nicht gefunden", 404); return c.file(f, { name: "f.txt" }); });
app.get("/caught", c => { try { return c.file("x", { name: "x.txt" }); } catch { return c.json({ error: "failed" }, 500); } });
app.get("/missing-helper", c => c.req.query("f") ? c.file("x", { name: "x.txt" }) : missing(c));
app.get("/only-errors", c => c.user ? c.text("Nein", 403) : c.text("Nicht gefunden", 404));
app.get("/ok-status", c => c.user ? c.file("x", { name: "x.txt" }) : c.json({ ok: true }, 200));
app.get("/dynamic-status", c => c.user ? c.file("x", { name: "x.txt" }) : c.text("Nein", c.user ? 403 : 200));
app.get("/redirect", c => c.user ? c.file("x", { name: "x.txt" }) : c.redirect("/"));
export default app;`,
    },
  });
  expect(result.diagnostics).toEqual([]);
  expect(result.entrypoints.map((entry) => [entry.route?.path, entry.route?.download])).toEqual([
    ["/export", true],
    ["/helper", true],
    ["/either", true],
    ["/data.json", undefined],
    // A refusal with a literal error status is the file's failure, not data: still a download.
    ["/forbidden", true],
    ["/page", undefined],
    ["/found", true],
    ["/caught", true],
    ["/missing-helper", true],
    // At least one path must answer with a file; an ordinary status, a computed one or a redirect is data.
    ["/only-errors", undefined],
    ["/ok-status", undefined],
    ["/dynamic-status", undefined],
    ["/redirect", undefined],
  ]);
  // Absent, never false: older versions carry no fact either way.
  expect(result.entrypoints[3]!.route).not.toHaveProperty("download");
});
