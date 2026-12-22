import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { Window } from "happy-dom";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../test/ssr-test-plugin";
import type { RowProps } from "./content";

const root = mkdtempSync(resolve(tmpdir(), "k2b-ui-row-lead-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));

// A row knows what it renders. Asking every ancestor about each possible grandchild is
// especially expensive when the browser inserts or removes a slot in a virtual list.
test("list alignment and dividers read the row's lead marker without enumerating its children", () => {
  const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
  expect(css.includes(".k2-row[data-lead]")).toBe(true);
  expect(css).not.toMatch(/:has\(> \.k2-row-(marks|end)\)/);
  expect(css.includes(".k2-list:has(> .k2-row[data-lead])")).toBe(true);
  expect(css.includes(":where(.k2-row-lead) >")).toBe(false);
  expect(/:has\([^{}]*\.k2-row-lead > \*/.test(css)).toBe(false);
});

test("the slot markers agree with the rendered row, including loading rows and both kinds of digest", async () => {
  const { Row, Digest, Loading } = await import("./index");
  const document = new Window().document;
  const person = { name: "Alex Turner" };
  const check = (html: string, filled: boolean) => {
    document.body.innerHTML = html;
    const row = document.querySelector(".k2-row")!;
    expect(row.querySelector(":scope > .k2-row-lead")!.childElementCount > 0).toBe(filled);
    expect(row.hasAttribute("data-lead")).toBe(filled);
    for (const slot of ["end", "marks"]) expect(row.hasAttribute(`data-${slot}`)).toBe(!!row.querySelector(`:scope > .k2-row-${slot}`));
  };
  const row = (props: Partial<RowProps>, filled = true) =>
    check(
      renderToString(() => createComponent(Row, { lines: ["Title"], ...props })),
      filled,
    );
  row({}, false);
  row({ marks: "New" }, false);
  row({ marks: false, end: null }, false);
  row({ marks: "New", end: "4" }, false);
  row({ action: { label: "Accept", onClick: () => undefined } }, false);
  check(
    renderToString(() => createComponent(Loading, { rows: 1, marks: true, end: "text" })),
    false,
  );
  row({ select: { mode: "tint", selected: true } }, false);
  row({ tick: { done: false, onChange() {} } });
  row({ state: { status: "app", label: "Active" } });
  row({ avatar: person });
  row({ mark: { icon: "folder" } });
  row({ icon: "folder" });
  row({ unread: true });
  row({ badge: { icon: "lock", label: "Private" } });
  row({ select: { selected: false, onChange() {} } });
  for (const lead of [undefined, "icon", "mark", "avatar"] as const) {
    check(
      renderToString(() => createComponent(Loading, { rows: 1, lead })),
      !!lead,
    );
  }
  check(
    renderToString(() => createComponent(Digest, { activity: [{ person, text: "Opened", time: "Today" }] })),
    true,
  );
  check(
    renderToString(() =>
      createComponent(Digest, {
        items: [{ date: "Today", title: "Work", icon: "folder", text: "Created", state: { icon: "check", label: "Done" } }],
      }),
    ),
    true,
  );
});
