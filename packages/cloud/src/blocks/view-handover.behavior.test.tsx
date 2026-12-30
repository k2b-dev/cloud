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
