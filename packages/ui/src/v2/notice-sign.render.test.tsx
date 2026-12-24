import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../test/ssr-test-plugin";

// A notice shows its sign once (#4313): a deed whose symbol is the notice's own sign stands with its words alone, in
// each place a deed can stand. A deed with another symbol keeps it, and so does every deed of a notice without a sign.

const root = mkdtempSync(resolve(tmpdir(), "k2b-ui-notice-sign-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));

const { Notice } = await import("./index");
type Props = Parameters<typeof Notice>[0];
/** The symbols of a notice in their order: its sign, then those of its deeds. */
const symbols = (props: Props) => {
  const html = renderToString(() => createComponent(Notice, props));
  return [...html.matchAll(/data-name="([^"]+)"/g)].map((match) => match[1]);
};
const reload = { label: "Neu laden", icon: "refresh" };
const later = { label: "Später", icon: "clock" };

test("a deed does not repeat the sign its notice was given, as action, primary or one of four deeds", () => {
  const offline = { tone: "warn", icon: "refresh", children: "Die Seite ist nicht mehr verbunden." } as const;
  expect(symbols({ ...offline, actions: [later, reload] })).toEqual(["refresh", "clock"]);
  expect(symbols({ ...offline, actions: [later], primary: reload })).toEqual(["refresh", "clock"]);
  expect(symbols({ ...offline, deeds: [reload, later] })).toEqual(["refresh", "clock"]);
});

test("a deed does not repeat the sign of its notice's tone", () => {
  const action = { label: "Ansehen", icon: "alert-circle" };
  expect(symbols({ tone: "bad", actions: [action], children: "Nicht gesendet." })).toEqual(["alert-circle"]);
  expect(symbols({ tone: "warn", actions: [action], children: "Nicht gesendet." })).toEqual(["alert-triangle", "alert-circle"]);
});

test("a notice without a sign leaves its deeds their symbols", () => {
  expect(symbols({ tone: "warn", icon: false, actions: [{ label: "Ansehen", icon: "alert-triangle" }], children: "Offen." })).toEqual([
    "alert-triangle",
  ]);
});
