import { expect, test } from "bun:test";
import type { CodeTestResult } from "@k2b/cloud/code";
import { checkCodePage } from "./page-gate";
import { gateCodeTestPages } from "./runner-jobs";

const codes = async (body: string) => (await checkCodePage(body)).map((finding) => `${finding.severity}:${finding.code}`);

test("a page written with the kit passes the gate", async () => {
  expect(
    await codes(`<title>Orders</title><main class="page"><h1>Orders</h1>
      <div class="stats"><div class="stat"><span>Open</span><strong>12</strong></div></div>
      <form method="post" action="/orders"><label class="field"><span>Customer</span><input name="customer"></label>
      <button class="btn primary">Add</button></form>
      <div class="scroll"><table class="table"><thead><tr><th>A</th><th>B</th><th>C</th><th>D</th><th>E</th></tr></thead>
      <tbody><tr><td>1</td><td>2</td><td>3</td><td>4</td><td>5</td></tr></tbody></table></div>
      <img src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'/%3E" alt="Logo"></main>`),
  ).toEqual([]);
});

test("the gate names what breaks a page: accessibility, the frame's limits and phone widths", async () => {
  const found = await codes(`<main><h1>Bad</h1>
    <img src="https://example.com/a.png"><input name="q"><button></button><a href="/x"></a>
    <input type="password" name="secret">
    <table><tr><td>1</td><td>2</td><td>3</td><td>4</td><td>5</td></tr></table>
    <iframe src="https://example.com"></iframe>
    <style>.wide { width: 1200px } .full { min-height: 100vh } @media (min-width: 800px) { .ok { width: 900px } }</style>
    <div style="position: fixed; width: 640px">Floating</div></main>`);
  for (const code of [
    "error:page_title",
    "error:page_external_resource",
    "error:page_nested_frame",
    "error:page_credentials",
    "warning:page_wide_table",
    "error:page_fixed_width",
    "error:page_viewport_height",
    "warning:page_fixed_position",
    "error:axe_image_alt",
    "error:axe_label",
    "error:axe_button_name",
    "error:axe_link_name",
  ])
    expect(found).toContain(code);
  // A width inside a media query decides for itself where it applies.
  expect(found.filter((code) => code === "error:page_fixed_width")).toHaveLength(2);
});

test("the gate never runs the page's scripts or loads anything", async () => {
  const marker = "__codeGateRan";
  await checkCodePage(`<title>T</title><h1>T</h1><img src=x onerror="globalThis.${marker}=1"><script>globalThis.${marker} = 1</script>`);
  expect(marker in globalThis).toBe(false);
});

test("test runs that answered with a page carry its findings; other runs stay as they were", async () => {
  const run = (value: CodeTestResult["cases"][number]["runs"][number]["value"]) => ({ entrypoint: "route:GET:/", ok: true, error: null, value, calls: [], failures: [] });
  const result: CodeTestResult = {
    version: 1,
    mode: "test",
    ok: true,
    error: null,
    diagnostics: [],
    cases: [
      {
        name: "page",
        file: null,
        ok: true,
        runs: [run({ kind: "html", status: 200, body: "<p>x</p>" }), run({ kind: "json", status: 200, body: "{}" })],
      },
    ],
  };
  const gated = await gateCodeTestPages(result, async (body) => [{ code: "page_title", severity: "error", message: body }]);
  expect(gated.cases[0]!.runs[0]!.page).toEqual({ findings: [{ code: "page_title", severity: "error", message: "<p>x</p>" }] });
  expect(gated.cases[0]!.runs[1]).toEqual(result.cases[0]!.runs[1]!);
});
