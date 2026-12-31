import { expect, test } from "bun:test";
import { createSignal } from "solid-js";
import { isServer, render } from "solid-js/web";
import { createDomTestHarness } from "../../../ui/test/dom";

const domTest = isServer ? test.skip : test;
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

const drawing = `<cloud-chart-drawing data-cloud-chart-server data-cloud-chart-key="settings" data-cloud-view>
  <input name="title" value="Old"><button type="button">Add</button><details><summary>More</summary></details>
</cloud-chart-drawing>`;

/** The view in the browser: it counts its presses, so a repeated one shows. */
const Settings = () => {
  const [added, setAdded] = createSignal(0);
  return (
    <>
      <input name="title" value="Old" on:input={(event) => event.currentTarget.setAttribute("data-heard", event.currentTarget.value)} />
      <button type="button" on:click={() => setAdded((count) => count + 1)}>
        Add
      </button>
      <details>
        <summary>More</summary>
      </details>
      <output>{added()}</output>
    </>
  );
};

domTest("a view takes over what the person typed and opened in its drawing, and a button does nothing until then", async () => {
  const dom = createDomTestHarness();
  const [{ onDemandView }, { takeOverDrawing }] = await Promise.all([import("./on-demand"), import("./view-handover")]);
  const code = Promise.withResolvers<{ Settings: typeof Settings }>();
  const view = onDemandView(() => code.promise, takeOverDrawing);
  dom.root.innerHTML = drawing;
  const typed = dom.root.querySelector("input")!;
  // An island removes the server's children and renders in the same call.
  dom.root.replaceChildren();
  const dispose = render(
    () => (
      <view.View name="settings" pending={() => <p>Waiting</p>}>
        {(loaded) => <loaded.Settings />}
      </view.View>
    ),
    dom.root,
  );
  try {
    await tick();
    expect(dom.root.querySelector("input")).toBe(typed);
    const button = dom.root.querySelector("button")!;
    expect(button.disabled).toBe(false);
    typed.value = "New";
    typed.focus();
    dom.root.querySelector("details")!.open = true;
    button.click();
    code.resolve({ Settings });
    await tick();
    const next = dom.root.querySelector("input")!;
    expect(next).not.toBe(typed);
    expect(dom.root.querySelector("cloud-chart-drawing")).toBeNull();
    expect({ value: next.value, heard: next.getAttribute("data-heard"), focused: dom.document.activeElement === next }).toEqual({
      value: "New",
      heard: "New",
      focused: true,
    });
    expect(dom.root.querySelector("details")!.open).toBe(true);
    expect(dom.root.querySelector("output")!.textContent).toBe("0");
    dom.root.querySelector("button")!.click();
    expect(dom.root.querySelector("output")!.textContent).toBe("1");
  } finally {
    dispose();
    await dom.cleanup();
  }
});

domTest("a press or a change in a drawing whose code could not load tries again, and what was typed stays", async () => {
  const dom = createDomTestHarness();
  const [{ onDemandView }, { takeOverDrawing }] = await Promise.all([import("./on-demand"), import("./view-handover")]);
  let loads = 0;
  const view = onDemandView(async () => {
    loads += 1;
    if (loads < 3) throw new Error("offline");
    return { Settings };
  }, takeOverDrawing);
  dom.root.innerHTML = drawing;
  dom.root.replaceChildren();
  const dispose = render(
    () => (
      <view.View name="settings" pending={() => <p>Waiting</p>}>
        {(loaded) => <loaded.Settings />}
      </view.View>
    ),
    dom.root,
  );
  try {
    await tick();
    expect({ failed: view.failed(), loads, stands: dom.root.querySelector("cloud-chart-drawing") !== null }).toEqual({
      failed: true,
      loads: 1,
      stands: true,
    });
    const field = dom.root.querySelector("input")!;
    field.value = "New";
    field.dispatchEvent(new Event("change", { bubbles: true }));
    await tick();
    expect(loads).toBe(2);
    dom.root.querySelector("button")!.click();
    await tick();
    expect(loads).toBe(3);
    expect(dom.root.querySelector("input")!.value).toBe("New");
    expect(dom.root.querySelector("output")!.textContent).toBe("0");
  } finally {
    dispose();
    await dom.cleanup();
  }
});

/**
 * Draws `before`, lets a person `act` in it, and brings the view, which draws `after` by then. Returns the `data-is` of what
 * was clicked in the view and of what holds the focus, and what its fields hold. The handover does not read `data-is`.
 */
const handedOver = async (
  before: string,
  act: (drawing: HTMLElement) => void,
  after: string,
  onChange?: (page: HTMLElement, changed: EventTarget | null) => void,
) => {
  const dom = createDomTestHarness();
  const [{ onDemandView }, { takeOverDrawing }] = await Promise.all([import("./on-demand"), import("./view-handover")]);
  const clicked: (string | null | undefined)[] = [];
  const Page = () => {
    let page!: HTMLDivElement;
    return (
      <div
        ref={page}
        innerHTML={after}
        on:click={(event) => {
          clicked.push(event.target instanceof Element ? event.target.closest("[data-is]")?.getAttribute("data-is") : null);
          if (event.target instanceof HTMLButtonElement) onChange?.(page, event.target);
        }}
        on:input={(event) => onChange?.(page, event.target)}
      />
    );
  };
  const code = Promise.withResolvers<{ Page: typeof Page }>();
  const view = onDemandView(() => code.promise, takeOverDrawing);
  dom.root.innerHTML = `<cloud-chart-drawing data-cloud-chart-server data-cloud-chart-key="page" data-cloud-view><div>${before}</div></cloud-chart-drawing>`;
  dom.root.replaceChildren();
  const dispose = render(
    () => (
      <view.View name="page" pending={() => <p>Waiting</p>}>
        {(loaded) => <loaded.Page />}
      </view.View>
    ),
    dom.root,
  );
  try {
    await tick();
    act(dom.root);
    code.resolve({ Page });
    await tick();
    expect(dom.root.querySelector("cloud-chart-drawing")).toBeNull();
    const focused = dom.document.activeElement?.getAttribute("data-is");
    return { clicked, focused, typed: [...dom.root.querySelectorAll("input")].map((field) => field.value) };
  } finally {
    dispose();
    await dom.cleanup();
  }
};
/**
 * Presses what the drawing marks with these `data-is`, in order, and returns what is clicked in the view. Only what holds a
 * state is pressed again there, so the buttons below hold one.
 */
const pressed = async (before: string, presses: string[], after: string) =>
  (
    await handedOver(
      before,
      (drawing) => {
        for (const press of presses) drawing.querySelector<HTMLElement>(`[data-is="${press}"]`)?.click();
      },
      after,
    )
  ).clicked;

const tab = (name: string, count?: number) =>
  `<button type="button" aria-pressed="false" data-is="${name}">${name}${count === undefined ? "" : ` <em>${count}</em>`}</button>`;

domTest("a button without a state is never pressed by the page", async () => {
  const plain = ["Delete", "Open"].map((name) => `<button type="button" data-is="${name}">${name}</button>`).join("");
  const others =
    '<a role="button" href="#" data-is="Menu">Menu</a><button type="button" role="tab" aria-selected="false" data-is="Runs">Runs</button>';
  expect(await pressed(plain + others, ["Delete", "Open", "Menu", "Runs"], plain + others)).toEqual([]);
});

domTest("a press finds its button again when counts, order and number of the buttons changed", async () => {
  const drawn = tab("Chats", 3) + tab("Context", 4) + tab("Report 2025");
  // The count changed, and one more button came.
  expect(await pressed(drawn, ["Context"], tab("New") + tab("Chats", 3) + tab("Context", 1_205))).toEqual(["Context"]);
  // The count was not known before.
  expect(await pressed(tab("Chats") + tab("Context"), ["Context"], tab("Chats") + tab("Context", 5))).toEqual(["Context"]);
  // As many buttons as before in another order.
  expect(await pressed(drawn, ["Report 2025"], tab("Report 2025") + tab("Chats", 3) + tab("Context", 4))).toEqual(["Report 2025"]);
  // Another one stands in its place.
  expect(await pressed(drawn, ["Report 2025"], tab("Chats", 3) + tab("Context", 4) + tab("Report 2026"))).toEqual([]);
  // The number is the name here: a new run came and the oldest left the list.
  expect(await pressed(tab("Run", 5) + tab("Run", 4), ["Run"], tab("Run", 7) + tab("Run", 6))).toEqual([]);
});

/** Rows whose buttons all say the same. */
const rows = (...names: string[]) =>
  names
    .map((name) => `<div><span>${name}</span><p><button type="button" aria-pressed="false" data-is="${name}">Delete</button></p></div>`)
    .join("");

domTest("of several buttons with the same words, a press goes to the one in its row, or nowhere", async () => {
  // Sorted: as many rows as before, in another order.
  expect(await pressed(rows("A", "B"), ["B"], rows("B", "A"))).toEqual(["B"]);
  // A left and C came: B has moved to the place of A, and C stands in the place of B.
  expect(await pressed(rows("A", "B"), ["B"], rows("B", "C"))).toEqual(["B"]);
  expect(await pressed(rows("A", "B"), ["A"], rows("B", "C"))).toEqual([]);
  // Fewer and more rows.
  expect(await pressed(rows("A", "B"), ["A"], rows("B"))).toEqual([]);
  expect(await pressed(rows("A", "B"), ["B"], rows("B"))).toEqual(["B"]);
  expect(await pressed(rows("A"), ["A"], rows("B", "A"))).toEqual(["A"]);
  // Two rows that say the same, and one of them left.
  expect(await pressed(rows("A", "A", "B"), ["A"], rows("A", "A", "B"))).toEqual([]);
  expect(await pressed(rows("A", "A", "B"), ["A"], rows("A", "B"))).toEqual([]);
  // Only a count tells them apart, and it did not change.
  const numbers = (...counts: number[]) =>
    counts
      .map(
        (count) => `<div>Hello <em>${count}</em><p><button type="button" aria-pressed="false" data-is="${count}">Delete</button></p></div>`,
      )
      .join("");
  expect(await pressed(numbers(5, 4), ["4"], numbers(4, 5))).toEqual(["4"]);
});

domTest("the only button of its kind stays with its row of a list or a table", async () => {
  const list = (name: string) => `<ul><li>${name} <button type="button" aria-pressed="false" data-is="${name}">Delete</button></li></ul>`;
  expect(await pressed(list("A"), ["A"], list("A"))).toEqual(["A"]);
  expect(await pressed(list("A"), ["A"], list("B"))).toEqual([]);
  // Rows that say the same, told apart by the key of their list and by a title.
  const keyed = (...keys: string[]) =>
    keys
      .map((key) => `<div data-virtual-key="${key}">Hello <button type="button" aria-pressed="false" data-is="${key}">Menu</button></div>`)
      .join("");
  expect(await pressed(keyed("a", "b"), ["b"], keyed("b", "a"))).toEqual(["b"]);
  expect(await pressed(keyed("a"), ["a"], keyed("b"))).toEqual([]);
  const file = (path: string) => `<button type="button" aria-pressed="false" title="${path}" data-is="${path}">Invoice.pdf</button>`;
  expect(await pressed(file("May/Invoice.pdf"), ["May/Invoice.pdf"], file("June/Invoice.pdf"))).toEqual([]);
});

domTest("of rows in a row the innermost one counts, by its key or by its words", async () => {
  /** The controls of an entry of the inner list, and what the person does to them. */
  const controls = (name: string) =>
    `<button type="button" aria-pressed="false" data-is="${name}">Done</button><label><input type="checkbox" data-is="${name}"> Read</label><label>Note <input type="text"></label>`;
  const act = (name: string) => (drawing: HTMLElement) => {
    for (const control of drawing.querySelectorAll<HTMLElement>(`[data-is="${name}"]`)) control.click();
    const note = drawing.querySelector<HTMLInputElement>('input[type="text"]');
    if (note) note.value = "Call back";
  };
  const inner = [
    (...names: string[]) => `<ul>${names.map((name) => `<li>${name} ${controls(name)}</li>`).join("")}</ul>`,
    (...names: string[]) => `<table>${names.map((name) => `<tr><td>${name}</td><td>${controls(name)}</td></tr>`).join("")}</table>`,
    (...names: string[]) =>
      `<div role="list">${names.map((name) => `<div role="listitem">${name} ${controls(name)}</div>`).join("")}</div>`,
    (...names: string[]) => `<div role="table">${names.map((name) => `<div role="row">${name} ${controls(name)}</div>`).join("")}</div>`,
  ];
  const outer = [
    (list: string, key = "mail1") => `<div data-virtual-key="${key}">Mail ${list}</div>`,
    (list: string, key = "mail1") => `<table><tr data-virtual-key="${key}"><td>Mail</td><td>${list}</td></tr></table>`,
    (list: string, key = "mail1") => `<ul><li>${key} ${list}</li></ul>`,
  ];
  for (const row of outer)
    for (const list of inner) {
      const same = await handedOver(row(list("A")), act("A"), row(list("A")));
      expect({ clicked: same.clicked, note: same.typed.at(-1) }).toEqual({ clicked: ["A", "A"], note: "Call back" });
      const another = await handedOver(row(list("A")), act("A"), row(list("B")));
      expect({ clicked: another.clicked, note: another.typed.at(-1) }).toEqual({ clicked: [], note: "" });
      // The same entry in another row is another one.
      const elsewhere = await handedOver(row(list("A")), act("A"), row(list("A"), "mail2"));
      expect({ clicked: elsewhere.clicked, note: elsewhere.typed.at(-1) }).toEqual({ clicked: [], note: "" });
      // One more entry changes nothing for this one.
      const more = await handedOver(row(list("A")), act("A"), row(list("A", "B")));
      expect({ clicked: more.clicked, notes: more.typed.filter((text) => text === "Call back").length }).toEqual({
        clicked: ["A", "A"],
        notes: 1,
      });
    }
  // A key of its own keeps an inner row whose numbers go on.
  const file = (name: string, size: string) =>
    outer[0]?.(
      `<ul><li data-virtual-key="${name}">${size} <button type="button" aria-pressed="false" data-is="${name}">Done</button></li></ul>`,
    ) ?? "";
  expect(await pressed(file("a", "48 KB"), ["a"], file("a", "52 KB"))).toEqual(["a"]);
  expect(await pressed(file("a", "48 KB"), ["a"], file("b", "48 KB"))).toEqual([]);
});

const ROWS = [
  (name: string, extra: string, key = "") =>
    `<ul><li ${key}>${name} ${extra} <button type="button" aria-pressed="false" data-is="${name}">Open</button></li></ul>`,
  (name: string, extra: string, key = "") =>
    `<table><tbody><tr ${key}><td>${name}</td><td>${extra}</td><td><button type="button" aria-pressed="false" data-is="${name}">Open</button></td></tr></tbody></table>`,
  (name: string, extra: string, key = "") =>
    `<div ${key}>${name} ${extra} <p><button type="button" aria-pressed="false" data-is="${name}">Open</button></p></div><div>Other <p><button type="button" aria-pressed="false">Open</button></p></div>`,
  (name: string, extra: string, key = "") =>
    `<ul><li ${key}><button type="button" aria-pressed="false" title="May/${name}" data-is="${name}"><b>${name}</b> ${extra}</button></li></ul>`,
];
domTest("a press finds its row again when the time in it went on", async () => {
  for (const row of ROWS) {
    const [then, now] = ["<time>9 minutes ago</time>", "<time>an hour ago</time>"];
    expect(await pressed(row("A", then), ["A"], row("A", now))).toEqual(["A"]);
    expect(await pressed(row("A", then), ["A"], row("B", now))).toEqual([]);
  }
});

domTest("a number in a row can be its name, so only a row with a key may change it", async () => {
  for (const row of ROWS)
    for (const [then, now] of [
      ["<em>1024</em>", "<em>1025</em>"],
      ["1024", "1025"],
      ["<em>46.9 KB</em>", "<em>1.2 MB</em>"],
      ["<em>512 B</em>", "<em>4 KB</em>"],
    ] as const)
      expect(await pressed(row("Invoice", then), ["Invoice"], row("Invoice", now))).toEqual([]);
  const [list, table, , inside] = ROWS;
  for (const row of [list, table, inside])
    for (const [then, now] of [
      ["<em>3</em>", "<em>1,204</em>"],
      ["<em>46.9 KB</em>", "<em>1.2 MB</em>"],
      ["<em>512 B</em>", "<em>4 KB</em>"],
    ] as const) {
      const key = (name: string) => `data-virtual-key="${name}"`;
      expect(await pressed(row?.("A", then, key("a")) ?? "", ["A"], row?.("A", now, key("a")) ?? "")).toEqual(["A"]);
      expect(await pressed(row?.("A", then, key("a")) ?? "", ["A"], row?.("A", now, key("b")) ?? "")).toEqual([]);
    }
});

domTest("what stands in a field does not count as words of its row", async () => {
  const list = (choice: string) =>
    `<ul><li>A <select><option>${choice}</option></select> <button type="button" aria-pressed="false" data-is="A">Save</button></li></ul>`;
  const plain = (choice: string) =>
    ["A", "B"]
      .map(
        (name) =>
          `<div>${name} <textarea>${choice}</textarea><p><button type="button" aria-pressed="false" data-is="${name}">Save</button></p></div>`,
      )
      .join("");
  for (const row of [list, plain]) expect(await pressed(row("Daily"), ["A"], row("Weekly"))).toEqual(["A"]);
});

domTest("the focus stays on a link while its address is the same, whatever it says", async () => {
  const link = (address: string, words: string) => `<ul><li><a href="${address}" data-is="${address}">${words}</a></li></ul>`;
  const focus = (drawing: HTMLElement) => drawing.querySelector("a")?.focus();
  expect((await handedOver(link("/runs/1", "Export, running"), focus, link("/runs/1", "Export, 2 s"))).focused).toBe("/runs/1");
  expect((await handedOver(link("/runs/1", "Export"), focus, link("/runs/2", "Export"))).focused).toBeNull();
  // A link that acts as a button needs its row, since a press on another one does harm.
  const button = (name: string) => `<ul><li>${name} <a role="button" aria-pressed="false" href="#" data-is="${name}">Delete</a></li></ul>`;
  expect(await pressed(button("A"), ["A"], button("B"))).toEqual([]);
});

domTest("everything that holds a state keeps what the person set, in the order of the last presses", async () => {
  const boxes = ["A", "B"].map((name) => `<label><input type="checkbox" role="switch" data-is="${name}"> ${name}</label>`).join("");
  const buttons = (attributes: string) =>
    ["A", "B"].map((name) => `<button type="button" ${attributes} data-is="${name}">${name}</button>`).join("");
  const action = '<button type="button" data-is="Save">Save</button>';
  // The browser keeps a box that also says its state in `aria-checked`.
  const said = boxes.replaceAll("<input", '<input aria-checked="false"');
  for (const states of [boxes, said, buttons('aria-pressed="false"'), buttons('role="switch" aria-checked="false"')]) {
    expect(await pressed(states, ["A", "B"], states)).toEqual(["A", "B"]);
    expect(await pressed(states + action, ["A", "Save", "B", "Save"], states + action)).toEqual(["A", "B"]);
  }
  // The browser shows the box at once, so a second press takes the first one back.
  for (const states of [boxes, said]) expect(await pressed(states, ["A", "B", "A"], states)).toEqual(["B"]);
  // A button of the drawing shows nothing yet. Of a group the last choice holds.
  const group = buttons('role="radio" aria-checked="false"');
  expect(await pressed(group, ["A", "B", "A", "A"], group)).toEqual(["B", "A"]);
});

domTest("a button whose state changed meanwhile is left alone", async () => {
  const button = (name: string, state: string, on: string) =>
    `<button type="button" ${state === "aria-checked" ? 'role="switch"' : ""} ${state}="${on}" data-is="${name}">${name}</button>`;
  for (const state of ["aria-pressed", "aria-checked"])
    for (const [then, now] of [
      ["false", "true"],
      ["true", "false"],
    ] as const) {
      const drawn = button("A", state, then) + button("B", state, then);
      expect(await pressed(drawn, ["A", "B"], button("A", state, now) + button("B", state, then))).toEqual(["B"]);
    }
  // The browser's own boxes too.
  const box = (on: string) => `<label><input type="checkbox" role="switch" ${on} data-is="A"> A</label>`;
  expect(await pressed(box(""), ["A"], box("checked"))).toEqual([]);
  // The last choice of a group holds, also when the press before it takes it away.
  const radio = (name: string, on: string) => `<button type="button" role="radio" aria-checked="${on}" data-is="${name}">${name}</button>`;
  const group = radio("A", "false") + radio("B", "true");
  const { clicked } = await handedOver(
    group,
    (drawing) => {
      for (const choice of drawing.querySelectorAll("button")) choice.click();
    },
    group,
    (view, chosen) => {
      for (const choice of view.querySelectorAll("button")) choice.setAttribute("aria-checked", String(choice === chosen));
    },
  );
  expect(clicked).toEqual(["A", "B"]);
});

domTest("a second choice still finds its box when the first one draws that part again", async () => {
  const boxes = ["A", "B"].map((name) => `<label><input type="checkbox" data-is="${name}"> ${name}</label>`).join("");
  const { clicked } = await handedOver(
    boxes,
    (drawing) => {
      for (const box of drawing.querySelectorAll("input")) box.click();
    },
    boxes,
    (view) => {
      view.innerHTML = boxes;
    },
  );
  expect(clicked).toEqual(["A", "B"]);
});

domTest("a button named by its row through aria-labelledby finds its row again", async () => {
  const named = (side: string, ...names: string[]) =>
    names
      .map(
        (name, index) =>
          `<span id="${side}-${index}">${name}</span><button type="button" aria-pressed="false" id="${side}-open-${index}" aria-labelledby="${side}-open-${index} ${side}-${index}" data-is="${name}">Open</button>`,
      )
      .join("");
  expect(await pressed(named("old", "A", "B"), ["A"], named("new", "C", "A"))).toEqual(["A"]);
  expect(await pressed(named("old", "A", "B"), ["B"], named("new", "C", "A"))).toEqual([]);
});

domTest("a box that was ticked goes by its label or its row, and stays alone when that is gone", async () => {
  const labelled = (...names: string[]) => names.map((name) => `<label><input type="checkbox" data-is="${name}"> ${name}</label>`).join("");
  const bare = (...names: string[]) => names.map((name) => `<div>${name} <p><input type="checkbox" data-is="${name}"></p></div>`).join("");
  for (const boxes of [labelled, bare]) {
    expect(await pressed(boxes("A", "B"), ["B"], boxes("B", "A"))).toEqual(["B"]);
    // Another box stands in its place.
    expect(await pressed(boxes("A", "B"), ["A"], boxes("C", "B"))).toEqual([]);
    expect(await pressed(boxes("A", "B"), ["A"], boxes("B", "C"))).toEqual([]);
  }
  expect(await pressed(labelled("A"), ["A"], labelled("B"))).toEqual([]);
});

domTest("typed text goes to the field with the same label, or nowhere", async () => {
  const fields = (...names: string[]) => names.map((name) => `<label>${name} <input type="text"></label>`).join("");
  const type = (drawing: HTMLElement) => {
    const field = drawing.querySelector("input");
    if (field) field.value = "Mira";
  };
  expect((await handedOver(fields("Name", "Role"), type, fields("Title", "Name", "Role"))).typed).toEqual(["", "Mira", ""]);
  expect((await handedOver(fields("Name", "Role"), type, fields("Role"))).typed).toEqual([""]);
  expect((await handedOver(fields("Name", "Role"), type, fields("Title", "Role"))).typed).toEqual(["", ""]);
  // Nothing names these: their place counts as long as the fields are the same.
  const bare = '<input type="text"><input type="text">';
  expect((await handedOver(bare, type, bare)).typed).toEqual(["Mira", ""]);
  expect((await handedOver(bare, type, `${fields("Name")}${bare}`)).typed).toEqual(["", "", ""]);
  // The row they stand in tells them apart, and so do the words around them.
  const list = (...names: string[]) => `<ul>${names.map((name) => `<li>${name} <input type="text"></li>`).join("")}</ul>`;
  const plain = (...names: string[]) => names.map((name) => `<div>${name} <p><input type="text"></p></div>`).join("");
  expect((await handedOver(list("A", "B"), type, list("C", "B", "A"))).typed).toEqual(["", "", "Mira"]);
  expect((await handedOver(list("A", "B"), type, list("B"))).typed).toEqual([""]);
  expect((await handedOver(plain("A", "B"), type, plain("B", "A"))).typed).toEqual(["", "Mira"]);
  expect((await handedOver(plain("A", "B"), type, plain("C", "B"))).typed).toEqual(["", ""]);
  // Their hint is a name too.
  const hinted = (...hints: string[]) => hints.map((hint) => `<input type="text" placeholder="${hint}">`).join("");
  expect((await handedOver(hinted("Name", "Role"), type, hinted("Search", "Name"))).typed).toEqual(["", "Mira"]);
});

domTest("a button with a state is still found when the text typed before it draws that part again", async () => {
  const page = `<label>Search <input type="text"></label><div class="hits">${rows("A", "B")}</div>`;
  const { clicked } = await handedOver(
    page,
    (drawing) => {
      const field = drawing.querySelector("input");
      if (field) field.value = "b";
      drawing.querySelector<HTMLElement>('[data-is="B"]')?.click();
    },
    page,
    (view) => {
      const hits = view.querySelector(".hits");
      if (hits) hits.innerHTML = rows("B");
    },
  );
  expect(clicked).toEqual(["B"]);
});
