import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../test/ssr-test-plugin";

registerSsrTestPlugin({ dev: true, rootDir: mkdtempSync(resolve(tmpdir(), "steps-compact-")) });
const { Steps } = await import("./index");
test("compact steps preserve the ordered sequence, current step and metadata link on the server", () => {
  const props: Parameters<typeof Steps>[0] = {
    label: "Delivery progress",
    compact: true,
    vertical: true,
    items: [
      { label: "Received", state: "done" },
      { label: "Prepared", state: "partial", share: 0.6, meta: "Reference", href: "#reference" },
      { label: "Delivered", state: "next" },
    ],
  };
  const html = renderToString(() => createComponent(Steps, props));
  expect(html).toMatch(/<ol[^>]*data-vertical[^>]*data-compact[^>]*aria-label="Delivery progress"/);
  expect(html).toContain('aria-current="step"');
  expect(html).toContain('href="#reference"');
  expect(html.match(/<li /g)).toHaveLength(3);
  expect(renderToString(() => createComponent(Steps, { ...props, compact: false }))).not.toContain("data-compact");
});
