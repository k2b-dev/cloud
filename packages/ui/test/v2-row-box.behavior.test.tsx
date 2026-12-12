import { expect, test } from "bun:test";
import { createStore, produce } from "solid-js/store";
import { render } from "solid-js/web";
import { createDomTestHarness } from "./dom";

// RowBox in the shared test DOM: the controls in its cells take the cell as their field, Enter in the last cell of
// the last row adds a row (never while an input method composes), Alt+↑/↓ moves a row with the focus in its cell, and
// removing gives the focus to the row that takes the place.

const load = async () => {
  const dom = createDomTestHarness();
  try {
    return await import("../src/v2");
  } finally {
    await dom.cleanup();
  }
};
const { Input, RowBox } = await load();
type Columns = Parameters<typeof RowBox<Line>>[0]["columns"];
type Line = { text: string; amount: string };

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

const mount = (lines: Line[], removable = true) => {
  const dom = createDomTestHarness();
  // the words of the part in German, as a page with lang="de" has them
  dom.document.documentElement.lang = "de";
  const [rows, setRows] = createStore(lines.map((line) => ({ ...line })));
  const wrong = (row: Line) => row.amount !== "" && !/^\d+$/.test(row.amount);
  const columns: Columns = [
    {
      label: "Beschreibung",
      cell: (row, index) => <Input label="Beschreibung" value={row.text} onInput={(value) => setRows(index(), "text", value)} />,
    },
    {
      label: "Menge",
      width: 64,
      align: "end",
      required: true,
      state: (row) => (wrong(row) ? "error" : row.amount === "" ? "missing" : undefined),
      problem: (row) => (wrong(row) ? `Die Menge „${row.amount}“ ist keine Zahl.` : row.amount === "" ? "Die Menge fehlt." : undefined),
      cell: (row, index) => <Input label="Menge" value={row.amount} onInput={(value) => setRows(index(), "amount", value)} />,
    },
    { label: "Summe", width: 72, align: "end", text: true, derived: true, cell: (row) => row.amount || "–" },
  ];
  const dispose = render(
    () => (
      <RowBox
        label="Positionen"
        rowName="Position"
        columns={columns}
        rows={rows}
        onAdd={() => setRows(produce((list) => list.push({ text: "", amount: "" })))}
        onRemove={removable ? (index) => setRows(produce((list) => list.splice(index, 1))) : undefined}
        onMove={(from, to) => setRows(produce((list) => list.splice(to, 0, ...list.splice(from, 1))))}
      />
    ),
    dom.root,
  );
  const field = (name: string) => {
    const label = [...dom.root.querySelectorAll("label")].find((each) => each.querySelector(".k2-hidden-text")?.textContent === name);
    return label ? dom.document.getElementById(label.htmlFor) : null;
  };
  const key = (target: Element, init: { key: string; altKey?: boolean; isComposing?: boolean }) =>
    target.dispatchEvent(new dom.window.KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }) as never);
  return { dom, rows, field, key, dispose };
};

test("each control is named by its column and row, and says its cell's state and problem", async () => {
  const box = mount([
    { text: "Regal", amount: "2" },
    { text: "Bank", amount: "zwei" },
    { text: "Haken", amount: "" },
  ]);
  try {
    await settle();
    expect(box.dom.root.querySelector('[role="group"][aria-label="Positionen"]')).not.toBeNull();
    expect([...box.dom.root.querySelectorAll(".k2-rowbox-row")].map((row) => row.getAttribute("aria-label"))).toEqual([
      "Position 1",
      "Position 2",
      "Position 3",
    ]);
    const wrong = box.field("Menge, Position 2") as HTMLInputElement;
    expect(wrong.getAttribute("aria-invalid")).toBe("true");
    expect(wrong.required).toBe(true);
    const said = (control: Element) =>
      (control.getAttribute("aria-describedby") ?? "")
        .split(" ")
        .map((id) => box.dom.document.getElementById(id)?.textContent)
        .join(" ");
    expect(said(wrong)).toBe("Die Menge „zwei“ ist keine Zahl.");
    // the wrong cell's sentence shows under its box; the missing one is only heard
    expect(box.dom.root.querySelector(".k2-rowbox-msg")?.textContent?.trim()).toBe("Die Menge „zwei“ ist keine Zahl.");
    const missing = box.field("Menge, Position 3") as HTMLInputElement;
    expect(missing.getAttribute("aria-invalid")).toBe(null);
    expect(said(missing)).toBe("Die Menge fehlt.");
    expect(box.dom.document.getElementById(missing.getAttribute("aria-describedby")!)?.closest(".k2-hidden-text")).not.toBeNull();
    // the state stands on the cell, never on the row or its box
    const states = [...box.dom.root.querySelectorAll("[data-state]")];
    expect(states.map((cell) => [cell.className, cell.getAttribute("data-state")])).toEqual([
      ["k2-rowbox-c", "error"],
      ["k2-rowbox-c", "missing"],
    ]);
    expect((box.field("Menge, Position 1") as HTMLInputElement).getAttribute("aria-describedby")).toBe(null);
  } finally {
    box.dispose();
    await box.dom.cleanup();
  }
});

test("Enter in the last cell of the last row adds a row and focuses it, never while an input method composes", async () => {
  const box = mount([
    { text: "Regal", amount: "2" },
    { text: "Bank", amount: "1" },
  ]);
  try {
    await settle();
    // not the last row: nothing
    box.key(box.field("Menge, Position 1")!, { key: "Enter" });
    await settle();
    expect(box.rows.length).toBe(2);
    // the last row, but not its last cell: nothing
    box.key(box.field("Beschreibung, Position 2")!, { key: "Enter" });
    await settle();
    expect(box.rows.length).toBe(2);
    // an input method that composes keeps its Enter
    box.key(box.field("Menge, Position 2")!, { key: "Enter", isComposing: true });
    await settle();
    expect(box.rows.length).toBe(2);
    box.field("Menge, Position 2")!.focus();
    expect(box.key(box.field("Menge, Position 2")!, { key: "Enter" })).toBe(false);
    await settle();
    expect(box.rows.length).toBe(3);
    expect(box.dom.document.activeElement).toBe(box.field("Beschreibung, Position 3"));
  } finally {
    box.dispose();
    await box.dom.cleanup();
  }
});

test("Alt+↑ and Alt+↓ move a row from any cell and keep the focus in that cell", async () => {
  const box = mount([
    { text: "Regal", amount: "2" },
    { text: "Bank", amount: "1" },
    { text: "Haken", amount: "6" },
  ]);
  try {
    await settle();
    const control = box.field("Menge, Position 1")!;
    control.focus();
    box.key(control, { key: "ArrowDown", altKey: true });
    await settle();
    expect(box.rows.map((row) => row.text)).toEqual(["Bank", "Regal", "Haken"]);
    expect(box.dom.document.activeElement).toBe(box.field("Menge, Position 2"));
    // not past the ends
    box.key(box.field("Menge, Position 1")!, { key: "ArrowUp", altKey: true });
    await settle();
    expect(box.rows.map((row) => row.text)).toEqual(["Bank", "Regal", "Haken"]);
    box.key(box.field("Beschreibung, Position 2")!, { key: "ArrowUp", altKey: true });
    await settle();
    expect(box.rows.map((row) => row.text)).toEqual(["Regal", "Bank", "Haken"]);
  } finally {
    box.dispose();
    await box.dom.cleanup();
  }
});

test("the empty editor offers to add the first row, and its first control takes the focus", async () => {
  const box = mount([]);
  try {
    await settle();
    expect(box.dom.root.querySelector(".k2-rowbox-head")).toBeNull();
    expect(box.dom.root.textContent).toContain("Noch keine Zeile.");
    const add = [...box.dom.root.querySelectorAll("button")].find((button) => button.textContent?.includes("Position hinzufügen"));
    add!.click();
    await settle();
    expect(box.rows.length).toBe(1);
    expect(box.dom.document.activeElement).toBe(box.field("Beschreibung, Position 1"));
  } finally {
    box.dispose();
    await box.dom.cleanup();
  }
});

test("without a way to move or remove, a row has no grip and no menu", async () => {
  const dom = createDomTestHarness();
  const dispose = render(
    () => (
      <RowBox
        label="Konten"
        columns={[
          { label: "IBAN", text: true, cell: (row: { iban: string }) => row.iban },
          { label: "BIC", text: true, cell: (row: { iban: string }) => row.iban.slice(0, 4) },
        ]}
        rows={[{ iban: "DE02 1203 0000 0000 2020 51" }]}
      />
    ),
    dom.root,
  );
  try {
    await settle();
    expect(dom.root.querySelector(".k2-rowbox-lead")).toBeNull();
    expect(dom.root.querySelector(".k2-rowbox-tail")).toBeNull();
    expect(dom.root.querySelector(".k2-rowbox-add")).toBeNull();
    expect(dom.root.querySelector(".k2-rowbox-grid")?.hasAttribute("data-lead")).toBe(false);
  } finally {
    dispose();
    await dom.cleanup();
  }
});
