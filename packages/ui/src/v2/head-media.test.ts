import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { createComponent, type JSX } from "solid-js";
import { renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../test/ssr-test-plugin";

// What the server sends for the second part of the design pass: a setting with its unsaved change, the preview of an
// open file, media tiles in a selection, the quota of a storage. The first view comes whole from the server.
const root = mkdtempSync(resolve(tmpdir(), "k2-v2-head-media-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));
const { Preview } = await import("./marks");
const { Tiles } = await import("./layout");
const { Nav, NavQuota } = await import("./components");
const { Field, Input, Setting } = await import("./controls");
const { checkSettingMessages } = await import("./setting-messages");
const { LocaleProvider } = await import("../intl/locale");

const html = <P extends object>(component: (props: P) => JSX.Element, props: P) =>
  renderToString(() =>
    createComponent(LocaleProvider, {
      locale: "en-GB",
      get children() {
        return createComponent(component, props);
      },
    }),
  );

test("the words of Setting exist in every language", () => {
  expect(checkSettingMessages()).toEqual([]);
});

test("the touch hint leaves the exact text of a required password label intact", () => {
  const markup = html(Field, {
    label: "Password",
    required: true,
    get children() {
      return createComponent(Input, { type: "password" });
    },
  });
  const label = markup.match(/<label\b[^>]*>(.*?)<\/label>/)?.[1];
  expect(label?.replace(/<[^>]+>/g, "")).toBe("Password");
  expect(markup).toMatch(/<input\b[^>]*\brequired\b/);
});

test("a setting names its control and says what an unsaved change was", () => {
  const markup = html(Setting, {
    label: "Stay signed in",
    hint: "After that, people have to sign in again.",
    was: "12 hrs",
    children: createComponent(Input, { type: "number", value: "8" }),
  });
  expect(markup).toContain('data-k2-part="Setting"');
  expect(markup).toContain("data-setting");
  // the label names the control as in a field
  expect(markup).toMatch(/<label class="k2-field-label" id="([^"]+)" for="([^"]+)"/);
  expect(markup).toContain("changed · was 12 hrs");
  expect(markup).toContain("After that, people have to sign in again.");
  // a setting without a change says nothing about it
  expect(html(Setting, { label: "Address", children: createComponent(Input, { value: "x" }) })).not.toContain("k2-field-was");
});

test("a preview names its picture and keeps the symbol under it", () => {
  const markup = html(Preview, { label: "Preview of Plan.pdf", icon: "file-type-pdf", color: "#dc2626", image: "/p.png", kind: "PDF" });
  expect(markup).toMatch(/^<div class="k2-mk k2-preview" data-k2-part="Preview"/);
  expect(markup).toContain('aria-label="Preview of Plan.pdf"');
  expect(markup).toContain("ti-file-type-pdf");
  expect(markup).toContain('src="/p.png"');
});

test("media tiles send their pictures, boxes named by their titles, and which are selected", () => {
  const markup = html(Tiles, {
    variant: "media",
    label: "Files",
    select: { selected: ["b"], onChange: () => {} },
    items: [
      {
        key: "a",
        icon: "photo",
        title: "Front.jpg",
        image: "/a.jpg",
        people: [{ name: "Felix Thal" }],
        meta: "today",
        sign: { icon: "link", label: "Link" },
        href: "/f/a",
      },
      { key: "b", icon: "file-type-pdf", title: "Quote.pdf", kind: "PDF" },
    ],
  });
  expect(markup).toContain('data-variant="media"');
  expect(markup).toContain("data-selecting");
  expect(markup.match(/type="checkbox"/g)?.length).toBe(2);
  expect(markup.match(/data-selected/g)?.length).toBe(1);
  // each box is named by its tile's title
  const title = markup.match(/<span class="k2-tile-title" id="([^"]+)"/)?.[1];
  expect(title).toBeDefined();
  expect(markup).toContain(`aria-labelledby="${title}"`);
  expect(markup).toContain('aria-label="Link"');
  expect(markup).toContain('href="/f/a"');
});

test("a quota is a meter with its words, amber from 75% and red from 90%", () => {
  const nav = (value: number) =>
    html(Nav, {
      title: "Files",
      icon: "folders",
      groups: [],
      quota: createComponent(NavQuota, { label: "Workshop", value, of: 100, text: `${value} of 100 GB` }),
    });
  expect(nav(38)).toContain('role="meter"');
  expect(nav(38)).toContain('aria-valuetext="38 of 100 GB"');
  expect(nav(38)).not.toContain('data-status="');
  expect(nav(80)).toContain('data-status="warn"');
  expect(nav(95)).toContain('data-status="bad"');
});

test("among media the place to make one is the last tile: a dashed picture with a plus, then what it makes", () => {
  const markup = html(Tiles, {
    variant: "media",
    label: "Folder",
    items: [{ icon: "folder", title: "Survey", href: "#survey" }],
    create: { title: "New folder", meta: "or drag files here", onClick: () => {} },
  });
  expect(markup).toMatch(/data-create[^>]*>.*k2-tile-make.*New folder.*or drag files here/s);
  expect(markup.indexOf("Survey")).toBeLessThan(markup.indexOf("New folder"));
});
