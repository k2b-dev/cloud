import { expect, test } from "bun:test";
import { createComponent, createSignal } from "solid-js";
import { isServer, render } from "solid-js/web";
import type { DotStripTone } from "../src/surfaces/DotStrip";
import { createDomTestHarness } from "./dom";

if (isServer) throw new Error("Run behavior tests with the browser export condition.");

test("a linked strip evaluates each derived array once per update, including across keyboard focus", async () => {
  const dom = createDomTestHarness();
  const { DotStrip } = await import("../src/surfaces/DotStrip");
  const reads = { dots: 0, links: 0, labels: 0 };
  const initial: { tone: DotStripTone; href: string | undefined; label: string }[] = Array.from({ length: 30 }, (_, index) => ({
    tone: "success",
    href: `#run-${index}`,
    label: `Run ${index} succeeded`,
  }));
  const [runs, setRuns] = createSignal(initial);
  const dispose = render(
    () =>
      createComponent(DotStrip, {
        label: "Last 30 runs",
        get dots() {
          reads.dots++;
          return runs().map((run) => run.tone);
        },
        get links() {
          reads.links++;
          return runs().map((run) => run.href);
        },
        get dotLabels() {
          reads.labels++;
          return runs().map((run) => run.label);
        },
      }),
    dom.root,
  );
  const links = () => [...dom.root.querySelectorAll<HTMLAnchorElement>("a")];
  const tabStops = () => dom.root.querySelectorAll<HTMLAnchorElement>('a[tabindex="0"]');
  try {
    expect(links().map((link) => link.getAttribute("aria-label"))).toEqual(runs().map((run) => run.label));
    expect(reads).toEqual({ dots: 1, links: 1, labels: 1 });
    expect(tabStops()).toHaveLength(1);
    expect(tabStops()[0]).toBe(links()[29]);
    links()[29]!.focus();
    links()[29]!.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true }));
    expect(dom.document.activeElement).toBe(links()[0] ?? null);
    expect(tabStops()[0]).toBe(links()[0]);
    expect(reads).toEqual({ dots: 1, links: 1, labels: 1 });

    setRuns((current) => current.map((run, index) => (index === 7 ? { tone: "danger", href: undefined, label: "Run 7 failed" } : run)));
    expect(links()).toHaveLength(29);
    const mark = dom.root.querySelector('[role="img"][aria-label="Run 7 failed"]');
    expect(mark?.querySelector("i")?.getAttribute("data-state")).toBe("danger");
    expect(links()[0]!.getAttribute("aria-label")).toBe("Run 0 succeeded");
    expect(dom.document.activeElement).toBe(links()[0] ?? null);
    expect(tabStops()).toHaveLength(1);
    expect(reads).toEqual({ dots: 2, links: 2, labels: 2 });
  } finally {
    dispose();
    await dom.settlePopupTimers();
    await dom.cleanup();
  }
});
