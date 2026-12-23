import { expect, test } from "bun:test";
import { createDomTestHarness } from "../../../ui/test/dom";

test("selection finishes menu history before opening the next dialog", async () => {
  const dom = createDomTestHarness();
  const { dialogCore } = await import("@k2b/ui");
  const { openMobileMenu } = await import("./mobile-menu-history");
  history.replaceState({ applicationState: "kept" }, "");
  const entries = history.length;
  dom.document.body.dataset.k2bPrimary = "ai";
  let select = async () => false;
  const menu = openMobileMenu((beforeSelect) => () => {
    select = beforeSelect;
    return document.createElement("button");
  });
  expect(history.state.applicationState).toBe("kept");
  expect(history.length).toBe(entries + 1);
  expect(dom.document.querySelector("dialog[open]")?.getAttribute("data-k2b-primary")).toBe("blue");
  expect(openMobileMenu(() => () => document.createElement("button"))).toBe(menu);
  expect(await select()).toBe(true);
  await menu;
  expect(history.state).toEqual({ applicationState: "kept" });
  expect(dialogCore.isOpen()).toBe(false);
  let closeNext = () => {};
  const next = dialogCore.open((close) => {
    closeNext = close;
    return document.createElement("input");
  });
  expect(dialogCore.isOpen()).toBe(true);
  closeNext();
  await next;
  dom.cleanup();
});

test("Back dismisses; pagehide does not wait for an impossible history return", async () => {
  const dom = createDomTestHarness();
  const { dialogCore } = await import("@k2b/ui");
  const { openMobileMenu } = await import("./mobile-menu-history");
  const menu = openMobileMenu(() => () => document.createElement("button"));
  history.back();
  await menu;
  expect(dialogCore.isOpen()).toBe(false);
  const next = openMobileMenu(() => () => document.createElement("button"));
  window.dispatchEvent(new Event("pagehide"));
  await next;
  expect(dialogCore.isOpen()).toBe(false);
  dom.cleanup();
});

test("closing a filtered menu keeps the choice until the person goes Back", async () => {
  const dom = createDomTestHarness();
  const { openMobileMenu } = await import("./mobile-menu-history");
  history.replaceState({}, "", "/app/notes/one");
  let close = () => {};
  const menu = openMobileMenu(() => (dismiss) => {
    close = dismiss;
    return document.createElement("button");
  });
  // An action that keeps the menu open, such as a filter, writes its address on the menu's entry.
  const { replaceUrl, listenPopState } = await import("@k2b/ssr/nav");
  const followed: string[] = [];
  const stop = listenPopState(({ url }) => followed.push(url.search));
  replaceUrl("/app/notes/one?view=favorites");
  close();
  await menu;
  expect(`${location.pathname}${location.search}`).toBe("/app/notes/one?view=favorites");
  expect(followed).toEqual([]);
  const back = new Promise<void>((resolve) => window.addEventListener("popstate", () => resolve(), { once: true }));
  history.back();
  await back;
  stop();
  expect(`${location.pathname}${location.search}`).toBe("/app/notes/one");
  expect(followed).toEqual([""]);
  expect(history.state).toEqual({});
  dom.cleanup();
});
