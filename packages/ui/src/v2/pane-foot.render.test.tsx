import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { createComponent, type JSX } from "solid-js";
import { renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../test/ssr-test-plugin";

// The marks of the server's markup from which v2.css alone chooses the phone's fixed foot (`Pane foot`): `data-fixable`
// on a foot that may stand fixed, `data-foot` on a pane in which one survives the choice among the panes inside it,
// and on an open detail. The panes write them from what they and the panes inside them know while they render, so the
// first picture is the live one. Which foot stands fixed then is the stylesheet's choice (pane-foot-ssr.browser.test.ts,
// before any script runs).

const root = mkdtempSync(resolve(tmpdir(), "k2b-ui-pane-foot-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));

const { Button, Pane, UnsavedBar } = await import("./index");
type Props = Parameters<typeof Pane>[0];
const pane = (props: Props) => createComponent(Pane, props);
const split = (children: () => JSX.Element[]) =>
  createComponent(Pane.Split, {
    get children() {
      return children();
    },
  });
/** The feet of the markup in its order, each with whether it may stand fixed. */
const feet = (render: () => JSX.Element) =>
  [...renderToString(render).matchAll(/<div([^>]*data-slot="foot"[^>]*)>[\s\S]*?k2-btn-label[^>]*>([^<]+)/g)].map(
    ([, attributes, label]) => ({ label, fixable: attributes?.includes("data-fixable") ?? false }),
  );
/** The value of each foot's `data-fixable`, in the markup's order; `null` for a foot without one. */
const values = (render: () => JSX.Element) =>
  [...renderToString(render).matchAll(/<div([^>]*data-slot="foot"[^>]*)>/g)].map(
    ([, attributes]) => attributes?.match(/data-fixable(?:="([^"]*)")?/)?.[1] ?? (attributes?.includes("data-fixable") ? "" : null),
  );
/** The panes of the markup in its order, each with whether it takes part in the choice (`data-foot`). */
const panes = (render: () => JSX.Element) =>
  [...renderToString(render).matchAll(/<section([^>]*class="k2-pane"[^>]*)>/g)].map(([, attributes]) => ({
    label: attributes?.match(/aria-label="([^"]*)"/)?.[1],
    foot: attributes?.includes("data-foot") ?? false,
  }));
const foot = (label: string) => createComponent(Button, { children: label });
/** An UnsavedBar with one change, which shows from the server's picture on. */
const unsaved = () => createComponent(UnsavedBar, { changes: { count: () => 1, discard: () => undefined, save: async () => undefined } });

test("the foot of a form's pane may stand fixed, and its pane takes part", () => {
  const form = () => pane({ label: "Neuer Lieferant", foot: foot("Speichern") });
  expect(feet(form)).toEqual([{ label: "Speichern", fixable: true }]);
  expect(panes(form)).toEqual([{ label: "Neuer Lieferant", foot: true }]);
  // a pane without a foot has none and takes no part
  expect(feet(() => pane({ label: "Lieferanten" }))).toEqual([]);
  expect(panes(() => pane({ label: "Lieferanten" }))).toEqual([{ label: "Lieferanten", foot: false }]);
});

test("of panes inside each other only the outer foot may stand fixed, and none of a task for a wide screen", () => {
  const nested = () =>
    pane({
      label: "Neuer Lieferant",
      foot: foot("Speichern"),
      get children() {
        return pane({ label: "Ansprechpartner", foot: foot("Kontakt speichern") });
      },
    });
  expect(feet(nested)).toEqual([
    { label: "Kontakt speichern", fixable: false },
    { label: "Speichern", fixable: true },
  ]);
  const wide = () => pane({ label: "Tabelle einrichten", wideOnly: "Am Computer einrichten", foot: foot("Speichern") });
  expect(feet(wide)).toEqual([{ label: "Speichern", fixable: false }]);
  expect(panes(wide)).toEqual([{ label: "Tabelle einrichten", foot: false }]);
});

test("a pane without a foot takes part when a foot survives in the panes inside it", () => {
  // a form in a split inside a list, beside an open detail without a foot: list and detail take part, the detail last
  const page = () =>
    split(() => [
      pane({
        label: "Lieferanten",
        get children() {
          return split(() => [pane({ label: "Neuer Lieferant", foot: foot("Speichern") }), pane({ label: "Zuletzt" })]);
        },
      }),
      pane({ label: "Holzhandel Brandt", detail: true, back: { label: "Lieferanten", href: "#" } }),
    ]);
  expect(panes(page)).toEqual([
    { label: "Lieferanten", foot: true },
    { label: "Neuer Lieferant", foot: true },
    { label: "Zuletzt", foot: false },
    { label: "Holzhandel Brandt", foot: true },
  ]);
  expect(feet(page)).toEqual([{ label: "Speichern", fixable: true }]);
});

test("a pane whose foot inside gives way to an open detail there does not take part, so a form before it keeps its foot", () => {
  // form A with a foot, then B: a list with a foot beside its open detail without one; on the phone B shows the detail
  const page = () =>
    split(() => [
      pane({ label: "Neuer Lieferant", foot: foot("Speichern") }),
      pane({
        label: "Lieferanten",
        get children() {
          return split(() => [
            pane({ label: "Ansprechpartner", foot: foot("Kontakt speichern") }),
            pane({ label: "Holzhandel Brandt", detail: true, back: { label: "Ansprechpartner", href: "#" } }),
          ]);
        },
      }),
    ]);
  expect(panes(page)).toEqual([
    { label: "Neuer Lieferant", foot: true },
    { label: "Lieferanten", foot: false },
    { label: "Ansprechpartner", foot: true },
    { label: "Holzhandel Brandt", foot: true },
  ]);
  // the same detail with a foot of its own: B holds it, and wins as the later pane
  const withFoot = () =>
    split(() => [
      pane({ label: "Neuer Lieferant", foot: foot("Speichern") }),
      pane({
        label: "Lieferanten",
        get children() {
          return split(() => [
            pane({ label: "Ansprechpartner" }),
            pane({
              label: "Holzhandel Brandt",
              detail: true,
              back: { label: "Ansprechpartner", href: "#" },
              foot: foot("Notiz speichern"),
            }),
          ]);
        },
      }),
    ]);
  expect(panes(withFoot).find((each) => each.label === "Lieferanten")).toEqual({ label: "Lieferanten", foot: true });
});

test("a sheet's foot may stand fixed, in a layer of its own: it takes no part in the page's choice", () => {
  const sheet = () =>
    pane({
      label: "Lieferanten",
      foot: foot("Liste speichern"),
      get children() {
        return pane({
          label: "Neuer Lieferant",
          detail: true,
          phone: "sheet",
          back: { label: "Lieferanten", href: "#" },
          foot: foot("Speichern"),
        });
      },
    });
  // the stylesheet fixes the open sheet's foot over the page's (pane-foot-ssr.browser.test.ts)
  expect(feet(sheet)).toEqual([
    { label: "Speichern", fixable: true },
    { label: "Liste speichern", fixable: true },
  ]);
  expect(panes(sheet)).toEqual([
    { label: "Lieferanten", foot: true },
    { label: "Neuer Lieferant", foot: false },
  ]);
});

// The value says whether an UnsavedBar of the foot's own pane shows (`unsaved`): the stack then holds the bar on the
// foot. The server knows it from the pane's float, which the bar holds while it is made.
test("a foot's `data-fixable` is `unsaved` only while an UnsavedBar of its own pane shows", () => {
  const form = (bar: boolean) => () =>
    pane({
      label: "Neuer Lieferant",
      foot: foot("Speichern"),
      get children() {
        return bar ? unsaved() : undefined;
      },
    });
  expect(values(form(true))).toEqual(["unsaved"]);
  expect(values(form(false))).toEqual([""]);
  // a bar of another pane, such as a list beside the form, stands on its own pane, not on this foot
  const beside = () =>
    split(() => [
      pane({
        label: "Liste",
        get children() {
          return unsaved();
        },
      }),
      pane({ label: "Neuer Lieferant", foot: foot("Speichern") }),
    ]);
  expect(values(beside)).toEqual([""]);
});

// A foot for the phone only (`Pane footPhoneOnly`) carries its own sign in the server's markup, which the stylesheet reads
// to leave it out on a wide screen, and may stand fixed as any foot: the first picture on the phone is the fixed foot.
test("the server marks a foot for the phone only, which may stand fixed like any foot", () => {
  const markup = renderToString(() => pane({ label: "Artikel bearbeiten", foot: foot("Speichern"), footPhoneOnly: true }));
  expect(markup).toMatch(/data-slot="foot"[^>]*data-phone-only=""/);
  expect(values(() => pane({ label: "Artikel bearbeiten", foot: foot("Speichern"), footPhoneOnly: true }))).toEqual([""]);
  // without it the foot has no such sign
  expect(renderToString(() => pane({ label: "Neuer Lieferant", foot: foot("Speichern") }))).not.toContain("data-phone-only");
});
