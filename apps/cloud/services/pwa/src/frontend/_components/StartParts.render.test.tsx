import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../../../../../../packages/ui/test/ssr-test-plugin";

const root = mkdtempSync(join(tmpdir(), "pwa-start-summary-"));
registerSsrTestPlugin({ dev: true, rootDir: root });

process.once("exit", () => rmSync(root, { recursive: true, force: true }));
const { default: StartParts } = await import("./StartParts.island");

test("Start SSR reserves the same summary line as the first browser render", () => {
  const html = renderToString(() =>
    createComponent(StartParts, {
      label: "Apps",
      endpoints: ["/api/inventory/summary"],
      parts: [
        {
          id: "inventory",
          label: "Inventory",
          icon: "ti ti-box",
          href: "/pwa/inventory",
          description: "Count the shelves",
          summary: "/api/inventory/summary",
        },
        { id: "notes", label: "Notes", icon: "ti ti-notes", href: "/pwa/notes", description: "Your notes" },
      ],
    }),
  );
  expect(html).not.toContain("Count the shelves");
  const descriptions = [...html.matchAll(/aria-describedby="([^"]+)"/g)].map((match) => match[1]);
  expect(descriptions).toHaveLength(2);
  expect(new Set(descriptions).size).toBe(2);
  expect(html).toContain(`<small id="${descriptions[0]}" aria-hidden="true">\u00a0</small>`);
  expect(html).toContain(`<small id="${descriptions[1]}" aria-hidden="true">Your notes</small>`);
});
