import { expect, spyOn, test } from "bun:test";
import { createComponent } from "solid-js";
import { delegateEvents, isServer, render } from "solid-js/web";
import { createDomTestHarness } from "../../../../../ui/test/dom";
import { codePageFixture } from "../code-page.fixture";
import type { CodePageData } from "../data";

const load = async () => {
  const dom = createDomTestHarness();
  try {
    const [{ default: CodeProject }, { LocaleProvider }, live, nav] = await Promise.all([
      import("./CodeProject"),
      import("@k2b/ui"),
      import("../code-live"),
      import("@k2b/ssr/nav"),
    ]);
    return { CodeProject, LocaleProvider, live, nav };
  } finally {
    dom.cleanup();
  }
};
const modules = isServer ? undefined : await load();
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

const mount = (data: CodePageData) => {
  const dom = createDomTestHarness();
  const { CodeProject, LocaleProvider, live } = modules!;
  // This DOM has no layout. Give the virtual table the visible viewport this interaction needs.
  const rect = new dom.window.DOMRect(0, 0, 1240, 800);
  const visible = spyOn(dom.window.HTMLTableSectionElement.prototype, "getClientRects").mockReturnValue(
    Object.assign([rect], { item: () => rect }),
  );
  Object.defineProperty(dom.document.documentElement, "clientHeight", { value: rect.height, configurable: true });
  const follow = spyOn(live, "followCodeRuns").mockImplementation(() => () => {});
  delegateEvents(["click"]);
  const dispose = render(
    () =>
      createComponent(LocaleProvider, {
        locale: "de",
        get children() {
          return createComponent(CodeProject, { data });
        },
      }),
    dom.root,
  );
  return {
    dom,
    async close() {
      dispose();
      await dom.settlePopupTimers();
      visible.mockRestore();
      follow.mockRestore();
      dom.cleanup();
    },
  };
};

test.skipIf(isServer)("Copy URL on a public route copies its full address under the Code", async () => {
  const { dom, close } = mount(codePageFixture("routes", "de"));
  const writeText = spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
  try {
    await tick();
    const copies = [...dom.document.querySelectorAll<HTMLButtonElement>('button[aria-label="URL kopieren"]')];
    // Only the public webhook has one: a private form or API route is called by the Code's own pages.
    expect(copies.map((button) => button.closest("tr")?.getAttribute("data-entrypoint"))).toEqual(["route:POST:/zahlung"]);
    copies[0]!.click();
    await tick();
    expect(writeText).toHaveBeenCalledWith(`${dom.window.location.origin}/code/c_3mfa/zahlung`);
  } finally {
    writeText.mockRestore();
    await close();
  }
});

test.skipIf(isServer)("an unreadable manifest offers Try again, which reloads the page in place", async () => {
  const base = codePageFixture("routes", "de");
  if (base.state.kind !== "ready") throw new Error("Expected a ready fixture");
  const refresh = spyOn(modules!.nav, "refreshCurrentPath").mockResolvedValue("refreshed");
  const { dom, close } = mount({ ...base, state: { ...base.state, automations: null, routeCounts: undefined } });
  try {
    await tick();
    const retry = [...dom.document.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent?.trim() === "Erneut versuchen",
    );
    expect(retry).toBeDefined();
    retry!.click();
    await tick();
    expect(refresh).toHaveBeenCalledTimes(1);
  } finally {
    refresh.mockRestore();
    await close();
  }
});
