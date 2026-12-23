// The first picture of a searching Select: the chosen names, the words of the empty field and the values a form sends
// are in the server's HTML, before any script runs.
import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../test/ssr-test-plugin";

registerSsrTestPlugin({ dev: true, rootDir: mkdtempSync(resolve(tmpdir(), "ui-select-search-")) });
const { Field, Select } = await import("./index");

const ada = { value: "ada", label: "Ada Brandt", face: { avatar: { name: "Ada Brandt" } } };
const ben = { value: "ben", label: "Ben Conrad" };
const load = async () => ({ items: [] });
const field = (name: string, control: () => ReturnType<typeof Select>) =>
  renderToString(() =>
    createComponent(Field, {
      label: "People",
      name,
      get children() {
        return control();
      },
    }),
  );

test("the server draws the chosen names as chips and keeps their values for the form", () => {
  const html = field("people", () =>
    createComponent(Select, { multiple: true, placeholder: "Search people", value: ["ada", "ben"], known: [ada, ben], load }),
  );
  expect(html.match(/class="k2-chip-text"[^>]*>(?:<!--[^>]*-->)?([^<]+)/g)?.map((chip) => chip.replace(/^.*>/, ""))).toEqual([
    "Ada Brandt",
    "Ben Conrad",
  ]);
  expect(html).toContain("Remove: Ada Brandt");
  // people are searched: a magnifier leads the field, its words stay behind the chips, and no arrow promises a list
  expect(html).toContain("ti-search");
  expect(html).toContain('placeholder="Search people"');
  expect(html).not.toContain("ti-chevron-down");
  expect(html.match(/<input type="hidden"[^>]*>/g)?.map((entry) => entry.match(/ value="([^"]*)"/)?.[1])).toEqual(["ada", "ben"]);
  expect(html).not.toContain('role="option"');
});

test("one chosen value stands in the text field, and an empty field says what it searches", () => {
  const chosen = field("lead", () => createComponent(Select, { placeholder: "Search people", value: "ada", known: [ada], load }));
  expect(chosen).toMatch(/<input[^>]*role="combobox"[^>]*value="Ada Brandt"/);
  const empty = field("lead", () => createComponent(Select, { placeholder: "Search people", load }));
  expect(empty).toMatch(/<input[^>]*role="combobox"[^>]*placeholder="Search people"/);
});

test("a name the page does not know yet is a placeholder, never the bare value", () => {
  const html = field("people", () =>
    createComponent(Select, { multiple: true, placeholder: "Search people", value: ["zoe"], load, resolve: async () => [] }),
  );
  expect(html).toContain("k2-skel");
  expect(html).not.toContain("k2-chip-text");
});

test("options the page has keep the arrow of every Select, and a colour makes their chip a tag", () => {
  const html = field("topics", () =>
    createComponent(Select, {
      multiple: true,
      search: true,
      placeholder: "Search topics",
      options: [{ value: "launch", label: "Launch", color: "#2563eb" }],
      value: ["launch"],
    }),
  );
  expect(html).toContain("ti-chevron-down");
  expect(html).not.toContain("ti-search");
  expect(html).not.toContain("placeholder=");
  expect(html).toMatch(/<div[^>]*class="k2-chip ?"[^>]*data-kind="tag"/);
});
