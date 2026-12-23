import { expect, spyOn, test } from "bun:test";
import { createSignal, For, type JSX, Show } from "solid-js";
import { isServer, render } from "solid-js/web";
import { createDomTestHarness } from "../../../ui/test/dom";

const domTest = isServer ? test.skip : test;
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
// `on:input` stands alone: a delegated handler would need a document when this module loads, before a test has one.
const Field = () => (
  <form>
    <input name="title" value="Old" on:input={(event) => event.currentTarget.setAttribute("data-heard", event.currentTarget.value)} />
    <button type="submit">Save</button>
  </form>
);
const drawing =
  '<cloud-chart-drawing data-cloud-chart-server data-cloud-chart-key="note"><form><input name="title" value="Old"><button type="submit">Save</button></form></cloud-chart-drawing>';

domTest("the server's form stays until its code is there and hands over what the person typed", async () => {
  const dom = createDomTestHarness();
  const { onDemandView } = await import("./on-demand");
  const code = Promise.withResolvers<{ Field: typeof Field }>();
  let loads = 0;
  const part = onDemandView(() => {
    loads += 1;
    return code.promise;
  });
  dom.root.innerHTML = drawing;
  const server = dom.root.querySelector("form")!;
  const typed = server.querySelector("input")!;
  typed.value = "New";
  // An island removes the server's children and renders in the same call.
  dom.root.replaceChildren();
  const dispose = render(
    () => (
      <part.View name="note" pending={() => <p>Waiting</p>}>
        {(loaded) => <loaded.Field />}
      </part.View>
    ),
    dom.root,
  );
  try {
    expect(dom.root.querySelector("form")).toBe(server);
    expect(server.querySelector("button")!.disabled).toBe(true);
    expect(dom.root.textContent).not.toContain("Waiting");
    typed.focus();
    code.resolve({ Field });
    await tick();
    const form = dom.root.querySelector("form")!;
    expect(form).not.toBe(server);
    expect(dom.root.querySelectorAll("form")).toHaveLength(1);
    expect(form.querySelector("input")!.value).toBe("New");
    expect(form.querySelector("input")!.getAttribute("data-heard")).toBe("New");
    expect(dom.document.activeElement).toBe(form.querySelector("input"));
    expect(form.querySelector("button")!.disabled).toBe(false);
    expect(loads).toBe(1);
  } finally {
    dispose();
    await dom.cleanup();
  }
});

domTest("a checkbox changed by keyboard keeps its state, and an untouched one stays quiet", async () => {
  const dom = createDomTestHarness();
  const { onDemandView } = await import("./on-demand");
  const code = Promise.withResolvers<{ Checks: () => JSX.Element }>();
  const part = onDemandView(() => code.promise);
  const heard: string[] = [];
  const Checks = () => (
    <For each={["mail", "post", "phone"]}>
      {(name) => (
        <input
          type="checkbox"
          name={name}
          checked={name !== "post"}
          on:input={() => heard.push(`${name} input`)}
          on:change={(event) => heard.push(`${name} ${event.currentTarget.checked}`)}
        />
      )}
    </For>
  );
  dom.root.innerHTML =
    '<cloud-chart-drawing data-cloud-chart-server data-cloud-chart-key="note"><form><input type="checkbox" name="mail" checked><input type="checkbox" name="post"><input type="checkbox" name="phone" checked></form></cloud-chart-drawing>';
  dom.root.replaceChildren();
  const dispose = render(
    () => (
      <part.View name="note" pending={() => <p>Waiting</p>}>
        {(loaded) => <loaded.Checks />}
      </part.View>
    ),
    dom.root,
  );
  try {
    const box = (name: string) => dom.root.querySelector<HTMLInputElement>(`[name="${name}"]`)!;
    // the space bar toggles a focused checkbox without a pointer
    box("mail").checked = false;
    box("post").checked = true;
    code.resolve({ Checks });
    await tick();
    expect(["mail", "post", "phone"].map((name) => box(name).checked)).toEqual([false, true, true]);
    expect(heard).toEqual(["mail false", "post true"]);
  } finally {
    dispose();
    await dom.cleanup();
  }
});

domTest("without a drawing the place is kept, a failed load says so and the next use tries again", async () => {
  const dom = createDomTestHarness();
  const { onDemandView } = await import("./on-demand");
  let fail = true;
  const part = onDemandView(async () => {
    if (fail) throw new Error("offline");
    return { Field };
  });
  const [shown, setShown] = createSignal(true);
  const dispose = render(
    () => (
      <Show when={shown()}>
        <part.View name="note" pending={(failed) => <p>{failed() ? "Not available" : "Waiting"}</p>}>
          {(loaded) => <loaded.Field />}
        </part.View>
      </Show>
    ),
    dom.root,
  );
  try {
    expect(dom.root.textContent).toBe("Waiting");
    await tick();
    expect(dom.root.textContent).toBe("Not available");
    expect(part.failed()).toBe(true);
    fail = false;
    setShown(false);
    setShown(true);
    await tick();
    expect(dom.root.querySelector("input")!.value).toBe("Old");
    expect(part.failed()).toBe(false);
  } finally {
    dispose();
    await dom.cleanup();
  }
});

domTest.each(["before", "after"] as const)(
  "code loaded ahead fails in silence; the part that needs it says so when it appears %s that failure",
  async (appears) => {
    const dom = createDomTestHarness();
    const { onDemandView } = await import("./on-demand");
    const warned = spyOn(console, "warn").mockImplementation(() => {});
    const code = Promise.withResolvers<{ Field: typeof Field }>();
    let loads = 0;
    const part = onDemandView(() => {
      loads += 1;
      return code.promise;
    });
    let dispose = () => {};
    const show = () => {
      dispose = render(
        () => (
          <part.View name="note" pending={(failed) => <p>{failed() ? "Not available" : "Waiting"}</p>}>
            {(loaded) => <loaded.Field />}
          </part.View>
        ),
        dom.root,
      );
    };
    try {
      const ahead = part.preload();
      if (appears === "before") show();
      code.reject(new Error("offline"));
      await ahead;
      if (appears === "after") {
        expect(warned).not.toHaveBeenCalled();
        expect(part.failed()).toBe(false);
        show();
      }
      await tick();
      expect(loads).toBe(appears === "before" ? 1 : 2);
      expect(dom.root.textContent).toBe("Not available");
      expect(warned).toHaveBeenCalledTimes(1);
    } finally {
      dispose();
      warned.mockRestore();
      await dom.cleanup();
    }
  },
);
