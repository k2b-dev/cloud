import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { createComponent, mergeProps } from "solid-js";
import { renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../test/ssr-test-plugin";

// Solid's server `mergeProps` defines getters that cannot be reconfigured; props read through `safeProps` keep them as
// they are, so spreading such props again on the server does not throw.
const root = mkdtempSync(resolve(tmpdir(), "k2-v2-safe-props-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));
const { safeProps } = await import("./safe-props");
const { HeadSearch } = await import("./head-search");

test("props with getters that cannot be reconfigured read and spread through safeProps", () => {
  const fixed = Object.defineProperty({}, "label", { get: () => "Suche", enumerable: true, configurable: false });
  const safe = safeProps(fixed as { label: string });
  expect(Object.getOwnPropertyDescriptor(safe, "label")?.get?.()).toBe("Suche");
  expect({ ...safe }).toEqual({ label: "Suche" });
  expect("label" in safe).toBe(true);
  expect(Object.keys(safe)).toEqual(["label"]);
});

test("a HeadSearch spread again with props of its own renders on the server", () => {
  const searchProps = { value: "", onInput: () => {}, placeholder: "In Anfragen suchen" };
  const html = renderToString(() => createComponent(HeadSearch, mergeProps(searchProps, { label: "Suche" })));
  expect(html).toContain("In Anfragen suchen");
  expect(html).toContain('aria-label="Suche"');
});
