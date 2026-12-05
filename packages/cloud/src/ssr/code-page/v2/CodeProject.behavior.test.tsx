import { expect, spyOn, test } from "bun:test";
import { createComponent } from "solid-js";
import { delegateEvents, isServer, render } from "solid-js/web";
import { createDomTestHarness } from "../../../../../ui/test/dom";
import { capabilityResultSchema } from "../../../contracts/capabilities";
import { codePageFixture } from "../code-page.fixture";

const load = async () => {
  const dom = createDomTestHarness();
  try {
    const [{ default: CodeProject }, { LocaleProvider }, client, live, nav] = await Promise.all([
      import("./CodeProject"),
      import("@k2b/ui"),
      import("../../../capabilities/client"),
      import("../code-live"),
      import("@k2b/ssr/nav"),
    ]);
    return { CodeProject, LocaleProvider, client, live, nav };
  } finally {
    dom.cleanup();
  }
};
const modules = isServer ? undefined : await load();
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

for (const pause of [false, true]) {
  test.skipIf(isServer)(
    `${pause ? "pause menu" : "resume button"} keeps the call pending, reports once and retries its intent`,
    async () => {
      const dom = createDomTestHarness();
      const { CodeProject, LocaleProvider, client, live, nav } = modules!;
      const data = codePageFixture(pause ? "overview" : "paused", "en");
      if (data.state.kind !== "ready") throw new Error("Expected ready fixture");
      let release = () => {};
      const pending = new Promise<void>((resolve) => {
        release = resolve;
      });
      const invoke = spyOn(client, "invokeCapabilityWithDataSchema").mockImplementation(async () => {
        await pending;
        return { ok: false, error: { code: "BAD_INPUT", message: "Fixture refusal", status: 400 } };
      });
      const follow = spyOn(live, "followCodeRuns").mockImplementation(() => () => {});
      const refresh = spyOn(nav, "refreshCurrentPath").mockResolvedValue("refreshed");
      delegateEvents(["click"]);
      const dispose = render(
        () =>
          createComponent(LocaleProvider, {
            locale: "en",
            get children() {
              return createComponent(CodeProject, { data });
            },
          }),
        dom.root,
      );
      const button = (label: string) => {
        const element = [...dom.document.querySelectorAll<HTMLElement>("button, [role=menuitem]")].find(
          (node) => node.textContent?.trim() === label || node.getAttribute("aria-label") === label,
        );
        if (!element) throw new Error(`Missing control ${label}`);
        return element;
      };
      try {
        await tick();
        if (pause) {
          button("More actions").click();
          await tick();
        }
        const action = button(pause ? "Pause automations" : "Resume automations");
        action.click();
        await tick();
        expect(invoke).toHaveBeenCalledTimes(1);
        const invocation = invoke.mock.calls[0]?.[0];
        expect(invocation).toMatchObject({
          appId: "core",
          kind: "action",
          capabilityId: pause ? "code.pause" : "code.resume",
          target: { type: "core.code", id: data.state.code.id },
          input: {},
          idempotencyKey: expect.any(String),
        });
        expect(invocation?.signal).toBeInstanceOf(AbortSignal);
        if (!pause) {
          expect(action.getAttribute("aria-busy")).toBe("true");
          action.click();
          await tick();
          expect(invoke).toHaveBeenCalledTimes(1);
        }
        release();
        await tick();
        await tick();
        const failure = pause ? "The automations could not be paused." : "The automations could not be resumed.";
        expect(dom.document.body.textContent?.split(failure)).toHaveLength(2);
        button("Try again").click();
        await tick();
        await tick();
        expect(invoke).toHaveBeenCalledTimes(2);
        expect(invoke.mock.calls[1]?.[0].capabilityId).toBe(pause ? "code.pause" : "code.resume");
        expect(refresh).not.toHaveBeenCalled();
      } finally {
        release();
        dispose();
        invoke.mockRestore();
        follow.mockRestore();
        refresh.mockRestore();
        dom.cleanup();
      }
    },
  );
}

test.skipIf(isServer)("a successful resume stays busy until full navigation leaves and unmount does not abort the write", async () => {
  const dom = createDomTestHarness();
  const { CodeProject, LocaleProvider, client, live, nav } = modules!;
  const data = codePageFixture("paused", "en");
  let release = () => {};
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const invoke = spyOn(client, "invokeCapabilityWithDataSchema").mockImplementation(async (_invocation, schema) => {
    await pending;
    return { ok: true, data: capabilityResultSchema(schema).parse({ data: { state: "active" } }) };
  });
  const follow = spyOn(live, "followCodeRuns").mockImplementation(() => () => {});
  const refresh = spyOn(nav, "refreshCurrentPath").mockResolvedValue("loaded");
  delegateEvents(["click"]);
  const dispose = render(
    () =>
      createComponent(LocaleProvider, {
        locale: "en",
        get children() {
          return createComponent(CodeProject, { data });
        },
      }),
    dom.root,
  );
  try {
    await tick();
    const button = [...dom.root.querySelectorAll<HTMLButtonElement>("button")].find(
      (node) => node.textContent?.trim() === "Resume automations",
    );
    if (!button) throw new Error("Missing resume button");
    button.click();
    await tick();
    release();
    await tick();
    await tick();
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(button.getAttribute("aria-busy")).toBe("true");
    button.click();
    expect(invoke).toHaveBeenCalledTimes(1);
    dispose();
    expect(invoke.mock.calls[0]?.[0].signal?.aborted).toBe(false);
  } finally {
    release();
    dispose();
    invoke.mockRestore();
    follow.mockRestore();
    refresh.mockRestore();
    dom.cleanup();
  }
});

test.skipIf(isServer)("“Copy address” copies a route under /code/ as a route of this Code; a path without a URL has no button", async () => {
  const dom = createDomTestHarness();
  const { CodeProject, LocaleProvider, live } = modules!;
  const base = codePageFixture("overview", "en");
  if (base.state.kind !== "ready") throw new Error("Expected ready fixture");
  const route = (entrypoint: string, method: string, path: string) => ({
    entrypoint,
    kind: "route" as const,
    route: { method, path, public: true },
    cron: null,
    isNew: false,
    lastRun: null,
  });
  const automations = [route("import", "POST", "/code/import"), route("odd", "POST", "/../x")];
  const follow = spyOn(live, "followCodeRuns").mockImplementation(() => () => {});
  delegateEvents(["click"]);
  const dispose = render(
    () =>
      createComponent(LocaleProvider, {
        locale: "en",
        get children() {
          return createComponent(CodeProject, { data: { ...base, state: { ...base.state, automations } } });
        },
      }),
    dom.root,
  );
  const written: string[] = [];
  // The DOM harness brings its own navigator: the clipboard goes on after mounting.
  Object.defineProperty(globalThis.navigator, "clipboard", {
    configurable: true,
    value: { writeText: async (value: string) => void written.push(value) },
  });
  try {
    await tick();
    const copies = [...dom.document.querySelectorAll("button")].filter((button) => button.textContent?.trim() === "Copy address");
    expect(copies).toHaveLength(1);
    copies[0]!.click();
    await tick();
    expect(written).toHaveLength(1);
    expect(new URL(written[0]!).pathname).toBe(`/code/${base.state.code.id}/code/import`);
  } finally {
    dispose();
    follow.mockRestore();
    dom.cleanup();
  }
});
