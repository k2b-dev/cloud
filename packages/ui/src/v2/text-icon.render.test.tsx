import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../test/ssr-test-plugin";

// `Text icon` puts a quiet symbol before the words. A Text without one renders as it always did: its words are its
// only child, so the server sets no hydration markers in them ("since 08:48", not "since<!--!$--> <!--!$-->08:48"),
// in every Text of every app.

const root = mkdtempSync(resolve(tmpdir(), "k2b-ui-text-icon-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));

const { Text } = await import("./index");
const markup = (props: Parameters<typeof Text>[0]) => renderToString(() => createComponent(Text, props));

test("a Text without an icon renders its words alone, with no markers in them", () => {
  for (const children of ["Werkstatt", ["since ", "08:48"], ["seit ", "08:48", " Uhr"]]) {
    const html = markup({ children });
    expect(html).toMatch(/^<span[^>]*>[^<]*<\/span>$/);
    expect(html).not.toContain("<!--");
    expect(html).not.toContain("data-icon");
  }
  expect(markup({ children: ["since ", "08:48"] })).toContain(">since 08:48</span>");
});

test("a Text with an icon puts the symbol before its words", () => {
  const html = markup({ icon: "table", children: "Gegenstände" });
  expect(html).toContain('data-icon=""');
  expect(html.indexOf("ti-table")).toBeGreaterThan(-1);
  expect(html.indexOf("ti-table")).toBeLessThan(html.indexOf("Gegenstände"));
});
