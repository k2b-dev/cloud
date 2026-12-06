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
    const [{ default: CodeProject }, { LocaleProvider }, client, live, nav, socket] = await Promise.all([
      import("./CodeProject"),
      import("@k2b/ui"),
      import("../../../capabilities/client"),
      import("../code-live"),
      import("@k2b/ssr/nav"),
      import("../../../browser/live"),
    ]);
    return { CodeProject, LocaleProvider, client, live, nav, socket };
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
    // A cancelled run counts as a failure, as Core counts it.
    onRun({ runId: "r-live-2", state: "cancelled", at: "2026-11-14T11:05:00.000Z" });
    await tick();
    expect(fact()?.querySelector("dd")?.textContent).toMatch(/^2 · /);
    expect(fact()?.querySelector("a")?.getAttribute("href")).toBe(`${data.href}?tab=runs&run=r-live-2`);
  } finally {
    dispose();
    follow.mockRestore();
    dom.cleanup();
  }
});

test.skipIf(isServer)("the version switcher in Files leads to all versions, after the file choices", async () => {
  const dom = createDomTestHarness();
  const { CodeProject, LocaleProvider, live } = modules!;
  const data = codePageFixture("code", "en");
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
  try {
    await tick();
    const switcher = [...dom.root.querySelectorAll<HTMLElement>(".cp-fbar button")].find((node) =>
      node.textContent?.includes("Version 4 · on"),
    );
    if (!switcher) throw new Error("Missing version switcher");
    switcher.click();
    await tick();
    const entries = [...dom.document.querySelectorAll<HTMLElement>("[role=menuitemradio], [role=menuitem]")];
    const labels = entries.map((node) => node.textContent?.trim() ?? "");
    expect(labels[0]).toBe("Version 4 · on");
    expect(labels.at(-1)).toBe("All versions");
    expect(entries.at(-1)?.getAttribute("href")).toBe("/app/mail/Mb4kd2/code?tab=versions");
  } finally {
    dispose();
    await dom.settlePopupTimers();
    follow.mockRestore();
    dom.cleanup();
  }
});

test.skipIf(isServer)(
  "all versions load older ones on request, after the last number shown, and the way ends with the history",
  async () => {
    const dom = createDomTestHarness();
    const { CodeProject, LocaleProvider, client, live } = modules!;
    const data = codePageFixture("versions-long", "en");
    if (data.state.kind !== "ready") throw new Error("Expected ready fixture");
    const oldest = data.state.versions.at(-1)!;
    const invoke = spyOn(client, "invokeCapabilityWithDataSchema").mockImplementation(async (_invocation, schema) => ({
      ok: true,
      data: capabilityResultSchema(schema).parse({
        data: {
          items: [
            {
              version: { id: "00000000-0000-4000-8000-0000000000e0", number: 0, createdBy: null, createdAt: "2026-10-01T09:00:00.000Z" },
              status: "superseded",
              decision: null,
            },
          ],
          nextBefore: null,
        },
      }),
    }));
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
    const rows = () => [...dom.root.querySelectorAll(".cp-vrow b")].map((node) => node.textContent);
    try {
      await tick();
      expect(rows()).toHaveLength(data.state.versions.length);
      const more = [...dom.root.querySelectorAll<HTMLButtonElement>(".cp-vers button")].find((node) =>
        node.textContent?.includes("older versions"),
      );
      if (!more) throw new Error("Missing older versions button");
      more.click();
      await tick();
      await tick();
      expect(invoke).toHaveBeenCalledTimes(1);
      expect(invoke.mock.calls[0]?.[0]).toMatchObject({
        appId: "core",
        capabilityId: "code.version.list",
        input: { codeId: data.state.code.id, limit: 20, before: oldest.number },
      });
      expect(rows().at(-1)).toBe("Version 0");
      // The history has no more: the button goes.
      expect([...dom.root.querySelectorAll(".cp-vers button")].some((node) => node.textContent?.includes("older versions"))).toBe(false);
    } finally {
      dispose();
      invoke.mockRestore();
      follow.mockRestore();
      dom.cleanup();
    }
  },
);

test.skipIf(isServer)("a version's unchanged rows unfold from their one line on request", async () => {
  const dom = createDomTestHarness();
  const { CodeProject, LocaleProvider, live } = modules!;
  const data = codePageFixture("versions", "en");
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
  const rows = () => [...dom.root.querySelectorAll(".cp-vers .cp-diff li")].map((node) => node.textContent?.replace(/\s+/g, " ").trim());
  try {
    await tick();
    expect(rows().at(-1)).toBe("= 5 more stay the same. See everything");
    const open = [...dom.root.querySelectorAll<HTMLButtonElement>(".cp-vers .cp-diff button")].find(
      (node) => node.textContent === "See everything",
    );
    if (!open) throw new Error("Missing See everything");
    open.click();
    await tick();
    expect(rows().filter((row) => row?.startsWith("="))).toHaveLength(5);
    expect(rows().some((row) => row?.includes("See everything"))).toBe(false);
  } finally {
    dispose();
    follow.mockRestore();
    dom.cleanup();
  }
});

test.skipIf(isServer)(
  "a scheduled run the page did not load updates its automation, and keeps its result when 30 runs of another follow",
  async () => {
    const dom = createDomTestHarness();
    const { CodeProject, LocaleProvider, socket } = modules!;
    const data = codePageFixture("overview", "en");
    if (data.state.kind !== "ready") throw new Error("Expected ready fixture");
    // The real follower and its parser run; only the socket is replaced, so events arrive as Core's outbox writes them.
    let handlers: { parse: (data: unknown) => unknown; apply: (events: { data: unknown; cursor: string }[]) => Promise<void> } | null =
      null;
    const connection = spyOn(socket, "liveConnection").mockImplementation(() => ({
      subscribe: (_channel, _scope, given) => {
        handlers = given as typeof handlers;
        return { close: () => {} };
      },
    }));
    const send = async (event: Record<string, unknown>, cursor: number) => {
      await handlers!.apply([{ data: handlers!.parse({ type: "code.run", ...event }), cursor: String(cursor) }]);
      await tick();
    };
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
    const weekly = () =>
      [...dom.root.querySelectorAll<HTMLElement>(".cp-ov tbody tr")].find((row) => row.textContent?.includes("Sends the weekly overview"));
    const weeklyRun = "00000000-0000-4000-8000-0000000000aa";
    try {
      await tick();
      expect(handlers).not.toBeNull();
      expect(weekly()?.textContent).toContain("none yet");
      await send(
        {
          runId: weeklyRun,
          state: "running",
          at: "2026-11-14T11:00:00.000Z",
          entrypoint: "wochenbericht",
          createdAt: "2026-11-14T11:00:00.000Z",
        },
        1,
      );
      expect(weekly()?.textContent?.toLowerCase()).toContain("running");
      // 11:00 UTC is 12:00 on the page's clock (Europe/Berlin).
      await send(
        {
          runId: weeklyRun,
          state: "failed",
          at: "2026-11-14T11:00:04.000Z",
          entrypoint: "wochenbericht",
          createdAt: "2026-11-14T11:00:00.000Z",
        },
        2,
      );
      expect(weekly()?.textContent).toMatch(/Failed, today 12:00/);
      expect(weekly()?.textContent).not.toContain("none yet");
      // 30 runs of the frequent automation push the weekly run out of the bounded run window; its row keeps the result.
      for (let index = 0; index < 30; index++) {
        const id = `00000000-0000-4000-8000-0000000001${String(index).padStart(2, "0")}`;
        const at = new Date(Date.parse("2026-11-14T11:01:00.000Z") + index * 60_000).toISOString();
        await send({ runId: id, state: "succeeded", at, entrypoint: "lieferungenEintragen", createdAt: at }, 3 + index);
      }
      expect(weekly()?.textContent).toMatch(/Failed, today 12:00/);
    } finally {
      dispose();
      connection.mockRestore();
      dom.cleanup();
    }
  },
);

test.skipIf(isServer)(
  "a run that is queued after a result and then cancelled gives the row back that result, also past the run window",
  async () => {
    const dom = createDomTestHarness();
    const { CodeProject, LocaleProvider, socket } = modules!;
    const data = codePageFixture("overview", "en");
    if (data.state.kind !== "ready") throw new Error("Expected ready fixture");
    let handlers: { parse: (data: unknown) => unknown; apply: (events: { data: unknown; cursor: string }[]) => Promise<void> } | null =
      null;
    const connection = spyOn(socket, "liveConnection").mockImplementation(() => ({
      subscribe: (_channel, _scope, given) => {
        handlers = given as typeof handlers;
        return { close: () => {} };
      },
    }));
    let cursor = 0;
    const send = async (runId: string, state: string, createdAt: string, entrypoint = "wochenbericht") => {
      const event = { type: "code.run", runId, state, at: createdAt, entrypoint, createdAt };
      await handlers!.apply([{ data: handlers!.parse(event), cursor: String(++cursor) }]);
      await tick();
    };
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
    const weekly = () =>
      [...dom.root.querySelectorAll<HTMLElement>(".cp-ov tbody tr")].find((row) => row.textContent?.includes("Sends the weekly overview"));
    const runA = "00000000-0000-4000-8000-0000000000a1";
    const runB = "00000000-0000-4000-8000-0000000000b1";
    try {
      await tick();
      expect(weekly()?.textContent).toContain("none yet");
      // A succeeds (11:00 UTC is 12:00 on the page's clock), then B is queued and replaces it in the row …
      await send(runA, "running", "2026-11-14T11:00:00.000Z");
      await send(runA, "succeeded", "2026-11-14T11:00:00.000Z");
      expect(weekly()?.textContent).toMatch(/Succeeded, today 12:00/);
      await send(runB, "queued", "2026-11-14T11:30:00.000Z");
      expect(weekly()?.textContent?.toLowerCase()).toContain("waiting");
      // … and is cancelled: no result of its own, so A's result stands again, never "none yet".
      await send(runB, "cancelled", "2026-11-14T11:30:00.000Z");
      expect(weekly()?.textContent).toMatch(/Succeeded, today 12:00/);
      expect(weekly()?.textContent).not.toContain("none yet");
      // Also when 30 runs of another automation push A and B out of the run window.
      for (let index = 0; index < 30; index++) {
        const at = new Date(Date.parse("2026-11-14T11:31:00.000Z") + index * 60_000).toISOString();
        await send(`00000000-0000-4000-8000-0000000002${String(index).padStart(2, "0")}`, "succeeded", at, "lieferungenEintragen");
      }
      expect(weekly()?.textContent).toMatch(/Succeeded, today 12:00/);
    } finally {
      dispose();
      connection.mockRestore();
      dom.cleanup();
    }
  },
);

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
