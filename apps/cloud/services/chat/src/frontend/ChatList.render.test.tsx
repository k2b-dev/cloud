import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../../../../../packages/ui/test/ssr-test-plugin";

const root = mkdtempSync(resolve(tmpdir(), "chat-list-render-"));
registerSsrTestPlugin({ dev: true, rootDir: root });

process.once("exit", () => rmSync(root, { recursive: true, force: true }));

const { ChatAvatar } = await import("./ChatList");
type Row = Parameters<typeof ChatAvatar>[0]["row"];
const avatar = (row: Partial<Row>) =>
  renderToString(() =>
    createComponent(ChatAvatar, { row: { title: "Delivery board", kind: "chat", channel: false, icon: null, resource: null, ...row } }),
  );

test("a chat shows its initials in the tint of its name, the same tint for the same name", () => {
  const html = avatar({});
  expect(html).toContain(">DB<");
  expect(html).not.toContain("data-shape");
  const tint = html.match(/data-tint="(\d+)"/)?.[1];
  expect(tint).toBeDefined();
  expect(avatar({ icon: null })).toContain(`data-tint="${tint}"`);
});

test("a chosen icon replaces the initials; a channel without one shows its sign", () => {
  expect(avatar({ icon: "ti ti-rocket" })).toContain('class="ti ti-rocket"');
  expect(avatar({ channel: true })).toContain('class="ti ti-speakerphone"');
  expect(avatar({ channel: true, icon: "ti ti-run" })).toContain('class="ti ti-run"');
});

test("a discussion renders the catalog type icon in a square", () => {
  // System rows receive the provider type's icon from Chat's authorized projection.
  const html = avatar({ kind: "system", icon: "ti ti-box", resource: { type: "inventory.collection", id: "collection/warehouse" } });
  expect(html).toContain('data-shape="square"');
  expect(html).toContain('class="ti ti-box"');
});

test("a discussion uses the generic fallback for absent or invalid catalog icons", () => {
  for (const icon of [null, "ti ti-box arbitrary-class", " ti ti-box", "not-an-icon"]) {
    const html = avatar({ kind: "system", icon, resource: { type: "inventory.collection", id: "collection/warehouse" } });
    expect(html).toContain('data-shape="square"');
    expect(html).toContain('class="ti ti-messages"');
  }
});
