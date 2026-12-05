import { expect, spyOn, test } from "bun:test";
import { createComponent } from "solid-js";
import { delegateEvents, isServer, render } from "solid-js/web";
import { createDomTestHarness } from "../../../../../ui/test/dom";
import { capabilityResultSchema } from "../../../contracts/capabilities";
import { codePageFixture } from "../code-page.fixture";
import { linkedRoutes } from "../launch";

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

test.skipIf(isServer)("the menu holds the platform's deeds, then the app's own under its heading", async () => {
  const dom = createDomTestHarness();
  const { CodeProject, LocaleProvider, live } = modules!;
  const data = codePageFixture("with-pages", "en");
  const follow = spyOn(live, "followCodeRuns").mockImplementation(() => () => {});
  const writeText = spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
  let processed = 0;
  delegateEvents(["click"]);
  const dispose = render(
    () =>
      createComponent(LocaleProvider, {
        locale: "en",
        get children() {
          return createComponent(CodeProject, {
            data,
            menu: {
              title: "Mailbox info@",
              items: [{ label: "Process existing mails …", icon: "mail-forward", onClick: () => processed++ }],
            },
          });
        },
      }),
    dom.root,
  );
  try {
    await tick();
    const more = [...dom.document.querySelectorAll<HTMLElement>("button")].find(
      (node) => node.getAttribute("aria-label") === "More actions",
    );
    if (!more) throw new Error("Missing menu button");
    more.click();
    await tick();
    const entries = () => [...dom.document.querySelectorAll<HTMLElement>("[role=menuitem]")].map((node) => node.textContent?.trim() ?? "");
    expect(entries()).toEqual(expect.arrayContaining(["Pause automations", "Copy pull command", "Copy link", "Process existing mails …"]));
    expect(entries().some((entry) => entry.startsWith("Run an automation now"))).toBe(true);
    // Versions and secrets are tabs (Files, Rights) now, not menu entries.
    expect(entries()).not.toContain("Versions");
    expect(entries()).not.toContain("Secrets");
    expect(entries().indexOf("Process existing mails …")).toBeGreaterThan(entries().indexOf("Copy link"));
    expect(dom.document.body.textContent).toContain("Mailbox info@");
    const pull = [...dom.document.querySelectorAll<HTMLElement>("[role=menuitem]")].find(
      (node) => node.textContent?.trim() === "Copy pull command",
    );
    pull!.click();
    await tick();
    expect(writeText).toHaveBeenCalledWith(`cld code pull ${data.state.kind === "ready" ? data.state.code.id : ""}`);
  } finally {
    dispose();
    await dom.settlePopupTimers();
    follow.mockRestore();
    writeText.mockRestore();
    dom.cleanup();
  }
  expect(processed).toBe(0);
});

test.skipIf(isServer)("a run that fails while the page is open raises Failures, 7 days from none to one and links it", async () => {
  const dom = createDomTestHarness();
  const { CodeProject, LocaleProvider, live } = modules!;
  const base = codePageFixture("with-pages", "en");
  if (base.state.kind !== "ready") throw new Error("Expected ready fixture");
  const data = { ...base, state: { ...base.state, failures: { count: 0, latest: null } } };
  let onRun: Parameters<typeof live.followCodeRuns>[1] = () => {};
  const follow = spyOn(live, "followCodeRuns").mockImplementation((_codeId, callback) => {
    onRun = callback;
    return () => {};
  });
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
  const fact = () =>
    [...dom.root.querySelectorAll(".cp-facts > div")].find((node) => node.querySelector("dt")?.textContent === "Failures, 7 days");
  try {
    await tick();
    expect(fact()?.querySelector("dd")?.textContent).toBe("none");
    onRun({ runId: "r-live-1", state: "running", at: "2026-11-14T11:00:00.000Z" });
    await tick();
    expect(fact()?.querySelector("dd")?.textContent).toBe("none");
    onRun({ runId: "r-live-1", state: "failed", at: "2026-11-14T11:00:00.000Z" });
    await tick();
    expect(fact()?.querySelector("dd")?.textContent).toMatch(/^1 · last today /);
    expect(fact()?.querySelector("a")?.getAttribute("href")).toBe(`${data.href}?tab=runs&run=r-live-1`);
    // The same failure again does not count twice.
    onRun({ runId: "r-live-1", state: "failed", at: "2026-11-14T11:00:00.000Z" });
    await tick();
    expect(fact()?.querySelector("dd")?.textContent).toMatch(/^1 · /);
  } finally {
    dispose();
    follow.mockRestore();
    dom.cleanup();
  }
});

test.skipIf(isServer)("“Copy URL” on the routes tab copies a route under /code/ of this Code; a bad path has no button", async () => {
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
  const routeLinks = { base: `/code/${base.state.code.id}`, items: linkedRoutes(base.state.code.id, automations) };
  const data = { ...base, tab: "routes" as const, state: { ...base.state, automations, routeLinks } };
  const follow = spyOn(live, "followCodeRuns").mockImplementation(() => () => {});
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
  const written: string[] = [];
  // The DOM harness brings its own navigator: the clipboard goes on after mounting.
  Object.defineProperty(globalThis.navigator, "clipboard", {
    configurable: true,
    value: { writeText: async (value: string) => void written.push(value) },
  });
  try {
    await tick();
    // Copy URL lives on the routes tab (the overview lists only pages); a labelled icon button counts the same.
    const copies = [...dom.document.querySelectorAll("button")].filter(
      (button) => button.textContent?.trim() === "Copy URL" || button.getAttribute("aria-label") === "Copy URL",
    );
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
