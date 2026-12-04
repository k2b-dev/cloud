import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { createComponent, type JSX } from "solid-js";
import { renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../test/ssr-test-plugin";

// Which foot the server's markup fixes on the phone (`Pane foot`, `data-k2-foot-fixed`): the pane decides it from what
// it knows while it renders, so the first picture is the live one and nothing moves when the page comes alive. The
// browser keeps the mark right afterwards (pane-foot.browser.test.ts).

const root = mkdtempSync(resolve(tmpdir(), "k2b-ui-pane-foot-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));

const { Button, Pane, UnsavedBar } = await import("./index");
type Props = Parameters<typeof Pane>[0];
const pane = (props: Props) => createComponent(Pane, props);
/** The feet of the markup in its order, each with whether it is the fixed one. */
const feet = (render: () => JSX.Element) =>
  [...renderToString(render).matchAll(/<div([^>]*data-slot="foot"[^>]*)>[\s\S]*?k2-btn-label[^>]*>([^<]+)/g)].map(
    ([, attributes, label]) => ({ label, fixed: attributes?.includes("data-k2-foot-fixed") ?? false }),
  );
/** The value of each foot's mark, in the markup's order; `null` for a foot without one. */
const marks = (render: () => JSX.Element) =>
  [...renderToString(render).matchAll(/<div([^>]*data-slot="foot"[^>]*)>/g)].map(
    ([, attributes]) =>
      attributes?.match(/data-k2-foot-fixed(?:="([^"]*)")?/)?.[1] ?? (attributes?.includes("data-k2-foot-fixed") ? "" : null),
  );
const foot = (label: string) => createComponent(Button, { children: label });
/** An UnsavedBar with one change, which shows from the server's picture on. */
const unsaved = () => createComponent(UnsavedBar, { changes: { count: () => 1, discard: () => undefined, save: async () => undefined } });

test("the server fixes the foot of a form's pane", () => {
  expect(feet(() => pane({ label: "Neuer Lieferant", foot: foot("Speichern") }))).toEqual([{ label: "Speichern", fixed: true }]);
  // a pane without a foot has none
  expect(feet(() => pane({ label: "Lieferanten" }))).toEqual([]);
});

test("the server fixes the outer foot of panes inside each other, and none of a task for a wide screen", () => {
  const nested = () =>
    pane({
      label: "Neuer Lieferant",
      foot: foot("Speichern"),
      get children() {
        return pane({ label: "Ansprechpartner", foot: foot("Kontakt speichern") });
      },
    });
  expect(feet(nested)).toEqual([
    { label: "Kontakt speichern", fixed: false },
    { label: "Speichern", fixed: true },
  ]);
  expect(feet(() => pane({ label: "Tabelle einrichten", wideOnly: "Am Computer einrichten", foot: foot("Speichern") }))).toEqual([
    { label: "Speichern", fixed: false },
  ]);
});

test("the server fixes the foot of a sheet over a page whose pane has a foot", () => {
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
  // the page's pane does not know of the sheet when it marks its foot; the browser takes that mark (the page's foot
  // stands under the sheet, so nothing on screen moves)
  expect(feet(sheet).find((each) => each.label === "Speichern")).toEqual({ label: "Speichern", fixed: true });
});

// The mark's value says whether an UnsavedBar of the fixed foot's own pane shows (`unsaved`): the stack then holds the
// bar on the foot. The server knows it from the pane's float, which the bar holds while it is made.
test("the server's mark is `unsaved` only while an UnsavedBar of the foot's own pane shows", () => {
  const form = (bar: boolean) => () =>
    pane({
      label: "Neuer Lieferant",
      foot: foot("Speichern"),
      get children() {
        return bar ? unsaved() : undefined;
      },
    });
  expect(marks(form(true))).toEqual(["unsaved"]);
  expect(marks(form(false))).toEqual([""]);
  // a bar of another pane, such as a list beside the form, stands on its own pane, not on this foot
  const beside = () =>
    createComponent(Pane.Split, {
      get children() {
        return [
          pane({
            label: "Liste",
            get children() {
              return unsaved();
            },
          }),
          pane({ label: "Neuer Lieferant", foot: foot("Speichern") }),
        ];
      },
    });
  expect(marks(beside)).toEqual([""]);
});

// A foot for the phone only (`Pane footPhoneOnly`) carries its own sign in the server's markup, which the stylesheet reads
// to leave it out on a wide screen, and the mark as any foot: the first picture on the phone is the fixed foot.
test("the server marks a foot for the phone only, and fixes it like any foot", () => {
  const markup = renderToString(() => pane({ label: "Artikel bearbeiten", foot: foot("Speichern"), footPhoneOnly: true }));
  expect(markup).toMatch(/data-slot="foot"[^>]*data-phone-only=""/);
  expect(marks(() => pane({ label: "Artikel bearbeiten", foot: foot("Speichern"), footPhoneOnly: true }))).toEqual([""]);
  // without it the foot has no such sign
  expect(renderToString(() => pane({ label: "Neuer Lieferant", foot: foot("Speichern") }))).not.toContain("data-phone-only");
});
