import { expect, spyOn, test } from "bun:test";
import { isServer, render } from "solid-js/web";
import { createDomTestHarness } from "../../../ui/test/dom";

// The notice about code that could not load belongs to the tab, and it stays while a part it stands for is missing. So
// every part here arrives in the end, and these tests stand apart from those that leave a part missing.

const domTest = isServer ? test.skip : test;
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const Field = () => <form />;

/** Open notices. A dismissed one stays until its exit ends, marked `data-closing`. */
const notices = (dom: ReturnType<typeof createDomTestHarness>) => dom.document.querySelectorAll("[data-k2b-toast]:not([data-closing])");
/** Parts whose code fails until the test lets it through. */
const cutParts = async () => {
  const { onDemandView } = await import("./on-demand");
  const { toast } = await import("@k2b/ui");
  toast.dismissAll();
  const warned = spyOn(console, "warn").mockImplementation(() => {});
  const cut = () => {
    let offline = true;
    const part = onDemandView(async () => {
      if (offline) throw new Error("offline");
      return { Field };
    });
    const show = (root: HTMLElement) =>
      render(
        () => (
          <part.View name="note" pending={(failed) => <p>{failed() ? "Not available" : "Waiting"}</p>}>
            {(loaded) => <loaded.Field />}
          </part.View>
        ),
        root,
      );
    return {
      ...part,
      show,
      online: () => {
        offline = false;
      },
    };
  };
  return {
    cut,
    restore: () => {
      toast.dismissAll();
      warned.mockRestore();
    },
  };
};

domTest("the notice goes when loading ahead brings the code, and a load that fails again adds none", async () => {
  const dom = createDomTestHarness();
  const { cut, restore } = await cutParts();
  const part = cut();
  const dispose = part.show(dom.root);
  try {
    await tick();
    expect(dom.root.textContent).toBe("Not available");
    const [notice] = notices(dom);
    await part.preload();
    await tick();
    expect([...notices(dom)]).toEqual([notice!]);
    part.online();
    await part.preload();
    await tick();
    expect(dom.root.querySelector("form")).not.toBeNull();
    expect(notices(dom)).toHaveLength(0);
  } finally {
    dispose();
    restore();
    await dom.cleanup();
  }
});

domTest("the notice goes when loading ahead brings the code of a part that was closed, and nothing opens", async () => {
  const dom = createDomTestHarness();
  const { cut, restore } = await cutParts();
  const part = cut();
  const dispose = part.show(dom.root);
  try {
    await tick();
    expect(notices(dom)).toHaveLength(1);
    dispose();
    part.online();
    await part.preload();
    await tick();
    expect(dom.root.innerHTML).toBe("");
    expect(notices(dom)).toHaveLength(0);
  } finally {
    restore();
    await dom.cleanup();
  }
});

domTest.each([
  [0, 1],
  [1, 0],
] as const)("one notice for two parts stays until both are there: part %d arrives first, then part %d", async (first, second) => {
  const dom = createDomTestHarness();
  const { cut, restore } = await cutParts();
  const parts = [cut(), cut()];
  const roots = parts.map(() => dom.root.appendChild(dom.document.createElement("div")));
  const disposes = parts.map((part, index) => part.show(roots[index]!));
  try {
    await tick();
    expect(notices(dom)).toHaveLength(1);
    parts[first]!.online();
    await parts[first]!.preload();
    await tick();
    expect(roots[first]!.querySelector("form")).not.toBeNull();
    expect(notices(dom)).toHaveLength(1);
    parts[second]!.online();
    await parts[second]!.preload();
    await tick();
    expect(notices(dom)).toHaveLength(0);
  } finally {
    for (const dispose of disposes) dispose();
    restore();
    await dom.cleanup();
  }
});
