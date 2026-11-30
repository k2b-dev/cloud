import { expect, test } from "bun:test";
import type { CodeTestResult } from "@k2b/cloud/code";
import { gateCodeTestPages } from "./runner-jobs";

test("test runs that answered with a page carry its findings; other runs stay as they were", async () => {
  const run = (value: CodeTestResult["cases"][number]["runs"][number]["value"]) => ({
    entrypoint: "route:GET:/",
    ok: true,
    error: null,
    value,
    calls: [],
    failures: [],
  });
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
