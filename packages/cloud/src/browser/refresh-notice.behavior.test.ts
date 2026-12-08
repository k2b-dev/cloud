import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import * as nav from "@k2b/ssr/nav";
import { createDomTestHarness } from "../../../ui/test/dom";

let dom: ReturnType<typeof createDomTestHarness>;
let stop = () => {};
// @k2b/ui needs the DOM when it loads.
beforeEach(async () => {
  dom = createDomTestHarness();
  const { installRefreshNotice } = await import("./refresh-notice");
  stop = installRefreshNotice(() => ({
    title: "Neuere Daten verfügbar",
    message: "Die Seite aktualisiert sich, sobald deine ungespeicherte Eingabe gespeichert oder verworfen ist.",
    action: "Aktualisieren",
  }));
});
afterEach(() => {
  stop();
  dom.cleanup();
});

/** Open toast slots with the notice; a closing one plays its exit, and the live region keeps its announcement. */
const notices = () =>
  [...dom.document.querySelectorAll<HTMLElement>(".k2b-toast-slot")].filter(
    (slot) => slot.dataset.state !== "closing" && slot.textContent?.includes("Neuere Daten verfügbar"),
  );
const shown = () => notices().length > 0;
const settle = () => new Promise<void>((resolve) => queueMicrotask(resolve));
const send = (type: string) => window.dispatchEvent(new CustomEvent(type, { detail: { root: dom.root } }));

test("a deferred refresh shows one notice, which stays through a partial refresh and closes with the full one", async () => {
  send("ssr:nav-refresh-deferred");
  send("ssr:nav-refresh-deferred");
  expect(notices().length).toBe(1);
  // A partial refresh: the column swapped, and the deferral follows at once.
  send("ssr:nav-swapped");
  send("ssr:nav-refresh-deferred");
  await settle();
  expect(notices().length).toBe(1);
  send("ssr:nav-swapped");
  await settle();
  expect(shown()).toBe(false);
});

test("the notice's action tries the refresh again", async () => {
  const refresh = spyOn(nav, "refreshCurrentPath").mockResolvedValue("refreshed");
  try {
    send("ssr:nav-refresh-deferred");
    const action = [...dom.document.body.querySelectorAll("button")].find((button) => button.textContent === "Aktualisieren");
    expect(action).toBeDefined();
    action!.click();
    expect(refresh).toHaveBeenCalledTimes(1);
    // The notice leaves with its action; the next deferral shows exactly one again.
    expect(shown()).toBe(false);
    send("ssr:nav-refresh-deferred");
    expect(notices().length).toBe(1);
  } finally {
    refresh.mockRestore();
  }
});
