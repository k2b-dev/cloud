import { expect, test } from "bun:test";
import { render } from "solid-js/web";
import { createDomTestHarness } from "./dom";

// Load once outside any test, so the cold Solid transform of the library source does not count against the test
// timeout. The library needs a document while its modules evaluate.
const load = async () => {
  const dom = createDomTestHarness();
  try {
    return await import("../src/v2");
  } finally {
    await dom.cleanup();
  }
};
const { Field, Menu, Slider, Table } = await load();

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

// The shared test DOM is a browser for the v2 parts: a form control asks `instanceof HTMLInputElement`, and a sheet on
// the phone cancels its move as it opens, whose cancelled animation a browser marks as handled. Both hold here, so a
// behavior test of an app needs no local patch for them (Tools patched the first in its own test).

test("a v2 slider renders in a field and sends its value", async () => {
  const dom = createDomTestHarness();
  const form = dom.document.createElement("form");
  dom.root.append(form);
  const dispose = render(
    () => (
      <Field name="quality" label="Qualität">
        <Slider value={82} />
      </Field>
    ),
    form,
  );
  try {
    await settle();
    // the native range input under the thumb holds the value
    expect(dom.root.querySelector<HTMLInputElement>('input[role="slider"]')?.value).toBe("82");
    expect(new dom.window.FormData(form as never).get("quality")).toBe("82");
  } finally {
    dispose();
    await dom.cleanup();
  }
});

test("a v2 menu opens as a sheet on the phone", async () => {
  const dom = createDomTestHarness();
  dom.window.happyDOM.setViewport({ width: 390, height: 800 });
  const dispose = render(
    () => <Menu label="Weitere Aktionen" items={[{ label: "Umbenennen", icon: "pencil", onClick: () => {} }]} />,
    dom.root,
  );
  try {
    await settle();
    dom.root.querySelector<HTMLButtonElement>('button[aria-label="Weitere Aktionen"]')!.click();
    for (let attempt = 0; attempt < 20 && !dom.document.querySelector('[role="menuitem"]'); attempt++) await settle();
    expect(dom.document.querySelector('[role="menuitem"]')?.textContent).toContain("Umbenennen");
    // it stands as a sheet from the bottom of the screen
    expect(dom.document.querySelector('[data-presentation="sheet"]')).not.toBeNull();
  } finally {
    dispose();
    // the popup looks for the lost focus a task after it leaves: the page is still there then
    await settle();
    await dom.cleanup();
  }
});

test("a v2 table with a phone form holds each row once", async () => {
  const dom = createDomTestHarness();
  const dispose = render(
    () => (
      <Table
        label="Orders"
        rows={[{ id: "1" }, { id: "2" }]}
        rowKey={(row) => row.id}
        columns={[{ title: "Order", cell: (row) => `Order ${row.id}` }]}
        phone={(row) => ({ lines: [`Order ${row.id}`, "Paid"] })}
      />
    ),
    dom.root,
  );
  try {
    await settle();
    // no layout says which form shows, so a test that looks for a row finds it in the wide form alone
    expect([...(dom.root.textContent ?? "").matchAll(/Order \d/g)].map(([row]) => row)).toEqual(["Order 1", "Order 2"]);
  } finally {
    dispose();
    await dom.cleanup();
  }
});
