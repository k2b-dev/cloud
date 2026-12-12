import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../test/ssr-test-plugin";

registerSsrTestPlugin({ dev: true, rootDir: mkdtempSync(resolve(tmpdir(), "ui-pressed-")) });
const { Menu, Section } = await import("./index");
const { ActionButton } = await import("./button");

test("the server renders on, off and ordinary menu triggers distinctly", () => {
  for (const pressed of [true, false, undefined]) {
    const html = renderToString(() => createComponent(Menu, { label: "Delivery", pressed, items: [] }));
    if (pressed === undefined) expect(html).not.toContain("aria-pressed");
    else expect(html).toContain(`aria-pressed="${pressed}"`);
  }
});

test("section head, icon-only and menu actions carry pressed; links keep navigation semantics", () => {
  const html = renderToString(() =>
    createComponent(Section, {
      title: "Project",
      actions: [
        { label: "Follow", pressed: true },
        { label: "Delivery", pressed: false, items: [] },
      ],
    }),
  );
  expect(html).toContain('aria-pressed="true"');
  expect(html).toContain('aria-pressed="false"');
  expect(
    renderToString(() => createComponent(ActionButton, { iconOnly: true, action: { label: "Pin", icon: "pin", pressed: true } })),
  ).toContain('aria-pressed="true"');
  expect(
    renderToString(() => createComponent(ActionButton, { action: { label: "Project", href: "/project", pressed: true } })),
  ).not.toContain("aria-pressed");
});
