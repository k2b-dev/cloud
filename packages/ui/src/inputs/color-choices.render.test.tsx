import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../test/ssr-test-plugin";
import { radioKeyTarget } from "../internal/radio-keys";

const root = mkdtempSync(resolve(tmpdir(), "k2b-ui-color-choices-tests-"));
registerSsrTestPlugin({ dev: true, rootDir: root });

process.once("exit", () => rmSync(root, { recursive: true, force: true }));

const { ColorChoices } = await import("./ColorChoices");

describe("radioKeyTarget", () => {
  test("arrows wrap, Home and End jump, other keys are left alone", () => {
    expect(radioKeyTarget("ArrowRight", 2, 3)).toBe(0);
    expect(radioKeyTarget("ArrowDown", 0, 3)).toBe(1);
    expect(radioKeyTarget("ArrowLeft", 0, 3)).toBe(2);
    expect(radioKeyTarget("ArrowUp", 1, 3)).toBe(0);
    expect(radioKeyTarget("Home", 2, 3)).toBe(0);
    expect(radioKeyTarget("End", 0, 3)).toBe(2);
    expect(radioKeyTarget("Enter", 0, 3)).toBeUndefined();
    expect(radioKeyTarget("ArrowRight", 0, 0)).toBeUndefined();
  });
});

describe("ColorChoices", () => {
  test("names every swatch, so colour is never the only signal", () => {
    const html = renderToString(() =>
      createComponent(ColorChoices, {
        label: "Hair colour",
        value: "red",
        options: [
          { value: "black", label: "Black", color: "#26201d" },
          { value: "red", label: "Red", color: "#b9532d" },
        ],
      }),
    );
    expect(html).toContain('role="radiogroup"');
    expect(html).toContain('aria-label="Black"');
    expect(html).toContain('title="Red"');
    expect(html).toContain("--k2b-color-choice:#b9532d");
    expect(html).toMatch(/aria-checked="true"[^>]*tabindex="0"/);
    expect(html.match(/tabindex="0"/g)).toHaveLength(1);
  });
});
