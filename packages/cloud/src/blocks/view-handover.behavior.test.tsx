import { expect, test } from "bun:test";
import { createSignal } from "solid-js";
import { isServer, render } from "solid-js/web";
import { createDomTestHarness } from "../../../ui/test/dom";

const domTest = isServer ? test.skip : test;
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

const drawing = `<cloud-chart-drawing data-cloud-chart-server data-cloud-chart-key="settings" data-cloud-view>
  <input name="title" value="Old"><button type="button">Add</button><details><summary>More</summary></details>
</cloud-chart-drawing>`;

/** The view in the browser: it counts its presses, so a repeated or a lost one shows. */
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

domTest("a view takes over what the person typed, opened and pressed in its drawing, each press once", async () => {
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
    expect(dom.root.querySelector("output")!.textContent).toBe("1");
  } finally {
    dispose();
    await dom.cleanup();
  }
});

domTest("a press in a drawing whose code could not load tries again and then takes effect", async () => {
  const dom = createDomTestHarness();
  const [{ onDemandView }, { takeOverDrawing }] = await Promise.all([import("./on-demand"), import("./view-handover")]);
  let loads = 0;
  const view = onDemandView(async () => {
    loads += 1;
    if (loads === 1) throw new Error("offline");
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
    dom.root.querySelector("button")!.click();
    await tick();
    expect(loads).toBe(2);
    expect(dom.root.querySelector("output")!.textContent).toBe("1");
  } finally {
    dispose();
    await dom.cleanup();
  }
});

/**
 * Draws `before`, lets a person `act` in it, and brings the view, which draws `after` by then. Returns the `data-is` of what
 * was clicked in the view, and what its fields hold. The handover does not read `data-is`.
 */
const handedOver = async (before: string, act: (drawing: HTMLElement) => void, after: string, onInput?: (page: HTMLElement) => void) => {
  const dom = createDomTestHarness();
  const [{ onDemandView }, { takeOverDrawing }] = await Promise.all([import("./on-demand"), import("./view-handover")]);
  const clicked: (string | null | undefined)[] = [];
  const Page = () => {
    let page!: HTMLDivElement;
    return (
      <div
        ref={page}
        innerHTML={after}
        on:click={(event) =>
          clicked.push(event.target instanceof Element ? event.target.closest("[data-is]")?.getAttribute("data-is") : null)
        }
        on:input={() => onInput?.(page)}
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
    return { clicked, typed: [...dom.root.querySelectorAll("input")].map((field) => field.value) };
  } finally {
    dispose();
    await dom.cleanup();
  }
};
/** Presses what the drawing marks with these `data-is`, in order, and returns what is clicked in the view. */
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
  `<button type="button" data-is="${name}">${name}${count === undefined ? "" : ` <em>${count}</em>`}</button>`;

domTest("only the last press counts, also when a button is pressed again after another one", async () => {
  const tabs = tab("Chats") + tab("Context");
  expect(await pressed(tabs, ["Context", "Chats"], tabs)).toEqual(["Chats"]);
  expect(await pressed(tabs, ["Context", "Chats", "Context"], tabs)).toEqual(["Context"]);
  // The last one is gone: an earlier one does not step in.
  expect(await pressed(tabs, ["Chats", "Context"], tab("Chats"))).toEqual([]);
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
  names.map((name) => `<div><span>${name}</span><p><button type="button" data-is="${name}">Delete</button></p></div>`).join("");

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
  // Two rows that say the same.
  expect(await pressed(rows("A", "A", "B"), ["A"], rows("A", "A", "B"))).toEqual([]);
});

domTest("the only button of its kind stays with its row of a list or a table", async () => {
  const list = (name: string) => `<ul><li>${name} <button type="button" data-is="${name}">Delete</button></li></ul>`;
  expect(await pressed(list("A"), ["A"], list("A"))).toEqual(["A"]);
  expect(await pressed(list("A"), ["A"], list("B"))).toEqual([]);
  // Rows that say the same, told apart by the key of their list and by a title.
  const keyed = (...keys: string[]) =>
    keys.map((key) => `<div data-virtual-key="${key}">Hello <button type="button" data-is="${key}">Menu</button></div>`).join("");
  expect(await pressed(keyed("a", "b"), ["b"], keyed("b", "a"))).toEqual(["b"]);
  expect(await pressed(keyed("a"), ["a"], keyed("b"))).toEqual([]);
  const file = (path: string) => `<button type="button" title="${path}" data-is="${path}">Invoice.pdf</button>`;
  expect(await pressed(file("May/Invoice.pdf"), ["May/Invoice.pdf"], file("June/Invoice.pdf"))).toEqual([]);
});

domTest("a button named by its row through aria-labelledby finds its row again", async () => {
  const named = (side: string, ...names: string[]) =>
    names
      .map(
        (name, index) =>
          `<span id="${side}-${index}">${name}</span><button type="button" id="${side}-open-${index}" aria-labelledby="${side}-open-${index} ${side}-${index}" data-is="${name}">Open</button>`,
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
});

domTest("a press still finds its button when the text typed before it draws that part again", async () => {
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
