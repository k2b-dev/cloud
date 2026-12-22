import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "@typescript/typescript6";
import { compileExample } from "./code/compile";
import { printCode } from "./code/template";
import { exampleQuery, lineChartHref } from "./shared-links";
import { readChoice, retryChoice, writeChoice } from "./values";

test("links to saved form choices select their current variant only on the matching page", () => {
  const old = "https://docs.example/en/ui/v2/forms-and-input/input?variant=PasswordInput&p.label=Key";
  const request = exampleQuery("input", old);
  expect(request.get("variant")).toBe("secret");
  expect(request.get("p.label")).toBe("Key");
  expect(exampleQuery("button", old).get("variant")).toBe("PasswordInput");
  expect(exampleQuery("input", old.replace("PasswordInput", "with-icon")).get("variant")).toBe("with-icon");
});

test("shared traffic links keep the selected state, series and point markers", () => {
  expect(lineChartHref(new URLSearchParams())).toBe("/en/ui/charts/line");
  const url = new URL(lineChartHref(new URLSearchParams("state=error&points=1&area=0&compare=0")), "https://docs.example");
  expect(Object.fromEntries(url.searchParams)).toEqual({ variant: "failed", "p.series": "1", "p.points": "true" });
  expect(lineChartHref(new URLSearchParams("state=empty"))).toContain("variant=empty");
});

test("retry keeps the selected options and produces a reloadable address without the failure", () => {
  const item = {
    start: { content: "data", points: false },
    variants: { Comparison: {}, Points: { points: true }, Failed: { content: "failed" } },
  };
  for (const [before, after] of [
    ["?variant=failed&p.points=true", "?p.points=true"],
    ["?variant=points&p.content=failed", "?variant=points"],
  ] as const) {
    const failed = readChoice(item, new URLSearchParams(before));
    const next = retryChoice(item, failed.variant, failed.values);
    expect(next.values).toEqual({ content: "data", points: true });
    expect(writeChoice(item, next.variant, next.values)).toBe(after);
    expect(readChoice(item, new URLSearchParams(after))).toEqual(next);
  }
});

test("the source of every chart failure offers an actual retry and leaves it out of the working chart", () => {
  const components = join(import.meta.dir, "components");
  const seen: string[] = [];
  for (const file of readdirSync(components).filter((file) => file.startsWith("chart-") && file.endsWith(".tsx"))) {
    const source = readFileSync(join(components, file), "utf8");
    if (!source.includes('content: "failed"')) continue;
    seen.push(file);
    const template = compileExample(ts, file.slice(0, -4), source);
    expect(printCode(template, { content: "failed" }), file).toContain("onRetry={retry}");
    expect(printCode(template, { content: "data" }), file).not.toContain("retry");
  }
  expect(seen).toContain("chart-line.tsx");
});
