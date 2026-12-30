import { expect, test } from "bun:test";
import { createSignal, For, Show } from "solid-js";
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

type Tab = { name: string; count?: number };
/** Tabs with their counts, and the names of the pressed ones in order. */
const Tabs = (props: { tabs: Tab[] }) => {
  const [pressed, setPressed] = createSignal<string[]>([]);
  return (
    <>
      <For each={props.tabs}>
        {(tab) => (
          <button type="button" on:click={() => setPressed((names) => [...names, tab.name])}>
            {tab.name}{" "}
            <Show when={tab.count !== undefined}>
              <em>{tab.count}</em>
            </Show>
          </button>
        )}
      </For>
      <output>{pressed().join(", ")}</output>
    </>
  );
};
const drawnTabs = (tabs: Tab[]) =>
  `<cloud-chart-drawing data-cloud-chart-server data-cloud-chart-key="tabs" data-cloud-view>${tabs
    .map(({ name, count }) => `<button type="button">${name}${count === undefined ? "" : ` <em>${count}</em>`}</button>`)
    .join("")}<output></output></cloud-chart-drawing>`;
/** Presses tabs of a drawing by their place, then brings the view, which knows other tabs by then. */
const pressedTabs = async (drawn: Tab[], presses: number[], tabs: Tab[]) => {
  const dom = createDomTestHarness();
  const [{ onDemandView }, { takeOverDrawing }] = await Promise.all([import("./on-demand"), import("./view-handover")]);
  const code = Promise.withResolvers<{ Tabs: typeof Tabs }>();
  const view = onDemandView(() => code.promise, takeOverDrawing);
  dom.root.innerHTML = drawnTabs(drawn);
  dom.root.replaceChildren();
  const dispose = render(
    () => (
      <view.View name="tabs" pending={() => <p>Waiting</p>}>
        {(loaded) => <loaded.Tabs tabs={tabs} />}
      </view.View>
    ),
    dom.root,
  );
  try {
    await tick();
    const buttons = [...dom.root.querySelectorAll("button")];
    for (const press of presses) buttons[press]?.click();
    code.resolve({ Tabs });
    await tick();
    return dom.root.querySelector("output")?.textContent;
  } finally {
    dispose();
    await dom.cleanup();
  }
};

domTest("the last press wins when a button is pressed again after another one", async () => {
  const tabs = [{ name: "Chats" }, { name: "Context" }];
  expect(await pressedTabs(tabs, [1, 0, 1], tabs)).toBe("Chats, Context");
});

domTest("a press finds its button again when counts, order and number of the buttons changed", async () => {
  const drawn = [{ name: "Chats", count: 3 }, { name: "Context", count: 4 }, { name: "Report 2025" }];
  // The count changed, and one more button came.
  expect(await pressedTabs(drawn, [1], [{ name: "New" }, { name: "Chats", count: 3 }, { name: "Context", count: 1_205 }])).toBe("Context");
  // The count was not known before.
  expect(await pressedTabs([{ name: "Chats" }, { name: "Context" }], [1], [{ name: "Chats" }, { name: "Context", count: 5 }])).toBe(
    "Context",
  );
  // As many buttons as before in another order.
  expect(await pressedTabs(drawn, [2], [{ name: "Report 2025" }, { name: "Chats", count: 3 }, { name: "Context", count: 4 }])).toBe(
    "Report 2025",
  );
});

domTest("a press on a button that is gone never goes to another one", async () => {
  const chats = { name: "Chats", count: 3 };
  // Another one stands in its place.
  expect(await pressedTabs([chats, { name: "Report 2025" }], [1], [chats, { name: "Report 2026" }])).toBe("");
  // The number is its name: a new run came and the oldest left the list.
  const runs = (...numbers: number[]) => numbers.map((count) => ({ name: "Run", count }));
  expect(await pressedTabs(runs(5, 4), [1], runs(6, 5))).toBe("");
});

domTest("a switch and a deed of a row find their row again when the rows changed", async () => {
  const dom = createDomTestHarness();
  const [{ onDemandView }, { takeOverDrawing }] = await Promise.all([import("./on-demand"), import("./view-handover")]);
  const Rows = (props: { rows: string[] }) => {
    const [done, setDone] = createSignal<string[]>([]);
    const note = (what: string) => setDone((before) => [...before, what]);
    return (
      <>
        <For each={props.rows}>
          {(row, index) => (
            <div>
              <label>
                <input type="checkbox" on:click={() => note(`switch ${row}`)} /> <span id={`new-${index()}`}>{row}</span>
              </label>
              <button
                type="button"
                id={`new-open-${index()}`}
                aria-labelledby={`new-open-${index()} new-${index()}`}
                on:click={() => note(`open ${row}`)}
              >
                Open
              </button>
            </div>
          )}
        </For>
        <output>{done().join(", ")}</output>
      </>
    );
  };
  const code = Promise.withResolvers<{ Rows: typeof Rows }>();
  const view = onDemandView(() => code.promise, takeOverDrawing);
  dom.root.innerHTML = `<cloud-chart-drawing data-cloud-chart-server data-cloud-chart-key="rows" data-cloud-view>${["Invoices", "Reports"]
    .map(
      (row, index) =>
        `<div><label><input type="checkbox"> <span id="old-${index}">${row}</span></label><button type="button" id="old-open-${index}" aria-labelledby="old-open-${index} old-${index}">Open</button></div>`,
    )
    .join("")}<output></output></cloud-chart-drawing>`;
  dom.root.replaceChildren();
  const dispose = render(
    () => (
      <view.View name="rows" pending={() => <p>Waiting</p>}>
        {(loaded) => <loaded.Rows rows={["Letters", "Invoices"]} />}
      </view.View>
    ),
    dom.root,
  );
  try {
    await tick();
    // "Invoices" moves to the second place, where "Reports" stood, and "Reports" is gone.
    for (const control of dom.root.querySelectorAll<HTMLElement>("input, button")) control.click();
    code.resolve({ Rows });
    await tick();
    expect(dom.root.querySelector("output")?.textContent).toBe("switch Invoices, open Invoices");
  } finally {
    dispose();
    await dom.cleanup();
  }
});
