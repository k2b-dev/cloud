import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../../../../../ui/test/ssr-test-plugin";
import type { SourceSwitchView } from "./SourceSwitch";

const root = mkdtempSync(join(tmpdir(), "core-source-switch-render-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
afterAll(() => rmSync(root, { recursive: true, force: true }));
const { SourceSwitch } = await import("./SourceSwitch");

const base: SourceSwitchView = {
  source: "FreeIPA",
  switched: false,
  fingerprint: "0123456789ab",
  action: "/admin/sources/freeipa/confirm?fp=x",
  returnAction: "/admin/sources/freeipa/return",
  reauthenticateHref: null,
  issued: null,
  notice: null,
};
const render = (view: Partial<SourceSwitchView>) =>
  renderToString(() => createComponent(SourceSwitch, { view: { ...base, ...view } })).replace(/<!--[^>]*-->/g, "");

test("the administrator compares the fingerprint, then confirms; the ticket shows once, without the confirmation", () => {
  const confirm = render({});
  expect(confirm).toContain("Preview fingerprint");
  expect(confirm).toContain("Confirm takeover");
  expect(confirm).not.toContain("Give back to Core");
  const issued = render({ issued: { ticket: "TICKETTOKEN", expiresAt: "2030-01-01T10:15:00Z" } });
  expect(issued).toContain("10:15");
  expect(issued).not.toContain("Confirm takeover");
  expect(issued).not.toContain("Preview fingerprint");
});

test("without a fresh sign-in the page asks for one, and once switched it only gives back", () => {
  expect(render({ reauthenticateHref: "/auth/login" })).toContain("Confirm identity");
  const switched = render({ switched: true, fingerprint: null });
  expect(switched).toContain("Give back to Core");
  expect(switched).not.toContain("Confirm takeover");
  expect(render({ fingerprint: null, notice: "invalid" })).toContain("Open the link the CLI printed with the preview.");
});
