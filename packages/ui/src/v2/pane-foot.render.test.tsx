import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { createComponent, createSignal, type JSX } from "solid-js";
import { renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../test/ssr-test-plugin";

// The marks of the server's markup that v2.css reads for the phone's fixed foot: `data-foot-fixed` on the foot of a
// pane marked `footFixed` (the app marks it; nothing chooses), and `data-detail-open` on a split while a detail of it is
// open, so a marked foot beside it does not count. Which foot stands fixed then is the stylesheet's
// (pane-foot-ssr.browser.test.ts, before any script runs).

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
/** The feet of the markup in its order, each with its `data-foot-fixed` (`null` without one). */
const feet = (render: () => JSX.Element) =>
  [...renderToString(render).matchAll(/<div([^>]*data-slot="foot"[^>]*)>[\s\S]*?k2-btn-label[^>]*>([^<]+)/g)].map(
    ([, attributes, label]) => ({
      label,
      fixed: attributes?.match(/data-foot-fixed(?:="([^"]*)")?/) ? (attributes.match(/data-foot-fixed="([^"]*)"/)?.[1] ?? "") : null,
    }),
  );
/** Whether each split of the markup, in its order, has an open detail. */
const splits = (render: () => JSX.Element) =>
  [...renderToString(render).matchAll(/<div([^>]*class="k2-split"[^>]*)>/g)].map(
    ([, attributes]) => attributes?.includes("data-detail-open") ?? false,
  );
const foot = (label: string) => createComponent(Button, { children: label });
/** An UnsavedBar with one change, which shows from the server's picture on. */
const unsaved = () => createComponent(UnsavedBar, { changes: { count: () => 1, discard: () => undefined, save: async () => undefined } });

test("only a foot the app marks `footFixed` carries the mark; a plain foot stays a bar", () => {
  expect(feet(() => pane({ label: "Neuer Lieferant", foot: foot("Speichern"), footFixed: true }))).toEqual([
    { label: "Speichern", fixed: "" },
  ]);
  expect(feet(() => pane({ label: "Neuer Lieferant", foot: foot("Speichern") }))).toEqual([{ label: "Speichern", fixed: null }]);
  // a mark without a foot marks nothing
  expect(renderToString(() => pane({ label: "Lieferanten", footFixed: true }))).not.toContain("data-foot-fixed");
  // nested, wideOnly, a sheet: the mark is what the app wrote; the stylesheet decides whether it shows
  const nested = () =>
    pane({
      label: "Neuer Lieferant",
      foot: foot("Speichern"),
      footFixed: true,
      get children() {
        return pane({ label: "Ansprechpartner", foot: foot("Kontakt speichern") });
      },
    });
  expect(feet(nested)).toEqual([
    { label: "Kontakt speichern", fixed: null },
    { label: "Speichern", fixed: "" },
  ]);
  const wide = () => pane({ label: "Tabelle einrichten", wideOnly: "Am Computer einrichten", foot: foot("Speichern"), footFixed: true });
  expect(feet(wide)).toEqual([{ label: "Speichern", fixed: "" }]);
});

test("a split carries `data-detail-open` while a detail of it is open, a sheet too, and only that split", () => {
  const list = (detail: boolean, phone?: "sheet") => () =>
    split(() => [
      pane({
        label: "Lieferanten",
        get children() {
          return split(() => [pane({ label: "Neuer Lieferant", foot: foot("Speichern"), footFixed: true }), pane({ label: "Zuletzt" })]);
        },
      }),
      ...(detail ? [pane({ label: "Holzhandel Brandt", detail: true, phone, back: { label: "Lieferanten", href: "#" } })] : []),
    ]);
  expect(splits(list(false))).toEqual([false, false]);
  expect(splits(list(true))).toEqual([true, false]);
  expect(splits(list(true, "sheet"))).toEqual([true, false]);
});

test("a default detail keeps its room but does not mark its split open on the phone", () => {
  const preview = (detailDefault: boolean) => () =>
    split(() => [pane({ label: "Liste" }), pane({ label: "Vorschau", detail: true, detailDefault })]);
  expect(splits(preview(true))).toEqual([false]);
  expect(renderToString(preview(true))).toContain('data-detail-default=""');
  expect(splits(preview(false))).toEqual([true]);
  expect(renderToString(preview(false))).not.toContain("data-detail-default");
  expect(renderToString(() => pane({ detailDefault: true }))).not.toContain("data-detail-default");
});

// The value says whether an UnsavedBar of the foot's own pane shows (`unsaved`): the stack then holds the bar on the
// foot. The server knows it from the pane's float, which the bar holds while it is made.
test("a marked foot is `unsaved` only while an UnsavedBar of its own pane shows", () => {
  const form = (bar: boolean) => () =>
    pane({
      label: "Neuer Lieferant",
      foot: foot("Speichern"),
      footFixed: true,
      get children() {
        return bar ? unsaved() : undefined;
      },
    });
  expect(feet(form(true))).toEqual([{ label: "Speichern", fixed: "unsaved" }]);
  expect(feet(form(false))).toEqual([{ label: "Speichern", fixed: "" }]);
  // a bar of another pane, such as a list beside the form, stands on its own pane, not on this foot
  const beside = () =>
    split(() => [
      pane({
        label: "Liste",
        get children() {
          return unsaved();
        },
      }),
      pane({ label: "Neuer Lieferant", foot: foot("Speichern"), footFixed: true }),
    ]);
  expect(feet(beside)).toEqual([{ label: "Speichern", fixed: "" }]);
});

// Round 3: what a pane around a persistent form does (a toggled outer foot) changes nothing about the form's mark, as no
// pane derives it from the panes around or inside it.
test("a toggled outer foot leaves the inner form's mark as the app wrote it", () => {
  const [outer, setOuter] = createSignal(false);
  const page = () =>
    pane({
      label: "Lieferanten",
      get foot() {
        return outer() ? foot("Liste speichern") : undefined;
      },
      get children() {
        return pane({ label: "Neuer Lieferant", foot: foot("Speichern"), footFixed: true });
      },
    });
  // the server's markup in each state; the live toggle is in pane-foot.browser.test.ts
  const read = () => feet(page);
  expect(read()).toEqual([{ label: "Speichern", fixed: "" }]);
  setOuter(true);
  expect(read()).toEqual([
    { label: "Speichern", fixed: "" },
    { label: "Liste speichern", fixed: null },
  ]);
  setOuter(false);
  expect(read()).toEqual([{ label: "Speichern", fixed: "" }]);
});

// A foot for the phone only (`Pane footPhoneOnly`) carries its own sign in the server's markup, which the stylesheet reads
// to leave it out on a wide screen, and may be the marked one as any foot: the first picture on the phone is the fixed foot.
test("the server marks a foot for the phone only, which may stand fixed like any foot", () => {
  const phoneOnly = () => pane({ label: "Artikel bearbeiten", foot: foot("Speichern"), footPhoneOnly: true, footFixed: true });
  expect(renderToString(phoneOnly)).toMatch(/data-slot="foot"[^>]*data-phone-only=""/);
  expect(feet(phoneOnly)).toEqual([{ label: "Speichern", fixed: "" }]);
  // without it the foot has no such sign
  expect(renderToString(() => pane({ label: "Neuer Lieferant", foot: foot("Speichern") }))).not.toContain("data-phone-only");
});

test("the row `below` stands after the scroller, and parts that show nothing leave none", () => {
  const html = (below: JSX.Element) => renderToString(() => pane({ label: "Dateien", children: "Zeilen", below }));
  expect(html("Wird hochgeladen")).toMatch(/Zeilen[\s\S]*data-slot="below"[^>]*>\s*(?:<!--[^>]*-->)?Wird hochgeladen/);
  expect(html([undefined, null, false])).not.toContain('data-slot="below"');
  expect(html(undefined)).not.toContain('data-slot="below"');
});
