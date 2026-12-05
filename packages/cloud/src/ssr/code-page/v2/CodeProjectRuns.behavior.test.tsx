import { expect, spyOn, test } from "bun:test";
import { createComponent } from "solid-js";
import { delegateEvents, isServer, render } from "solid-js/web";
import { createDomTestHarness } from "../../../../../ui/test/dom";
import { capabilityResultSchema } from "../../../contracts/capabilities";
import type { CodePageData } from "../data";
import { codeRunsFixture, codeRunsPage } from "./runs.fixture";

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
const LIVE_RUN = "00000000-0000-4000-8003-000000000001";

const mount = (root: HTMLElement, data: CodePageData) => {
  const { CodeProject, LocaleProvider } = modules!;
  return render(
    () =>
      createComponent(LocaleProvider, {
        locale: "de",
        get children() {
          return createComponent(CodeProject, { data });
        },
      }),
    root,
  );
};

test.skipIf(isServer)("the filter's numbers appear once the last page of runs has loaded", async () => {
  const dom = createDomTestHarness();
  const { client, live } = modules!;
  const data = codeRunsFixture("huge");
  if (data.state.kind !== "ready" || !data.state.runs) throw new Error("Expected a ready fixture with runs");
  // The server's page is followed by the month's last 20 runs only: 70 in all.
  const last = `huge:${codeRunsPage("huge:0", 100_000).items.length - 20}`;
  const state = { ...data.state, runs: { ...data.state.runs, nextCursor: last } };
  const invoke = spyOn(client, "invokeCapabilityWithDataSchema").mockImplementation(async (invocation, schema) => {
    const { cursor, limit } = invocation.input as { cursor: string; limit: number };
    return { ok: true, data: capabilityResultSchema(schema).parse({ data: codeRunsPage(cursor, limit) }) };
  });
  const follow = spyOn(live, "followCodeRuns").mockImplementation(() => () => {});
  delegateEvents(["click"]);
  const dispose = mount(dom.root, { ...data, state });
  const seg = () => dom.root.querySelector(".cp-seg")?.textContent?.replace(/\s+/g, " ").trim();
  try {
    expect(seg()).toBe("AlleFehler");
    const button = [...dom.root.querySelectorAll<HTMLButtonElement>("button")].find(
      (node) => node.textContent?.trim() === "Ältere Läufe laden",
    );
    button?.click();
    for (let round = 0; round < 5; round++) await tick();
    expect(invoke.mock.calls.map((call) => (call[0].input as { cursor: string }).cursor)).toEqual([last]);
    expect(seg()).toMatch(/^Alle70Fehler\d+$/);
    expect(dom.root.textContent).not.toContain("Ältere Läufe laden");
  } finally {
    dispose();
    invoke.mockRestore();
    follow.mockRestore();
    dom.cleanup();
  }
});

test.skipIf(isServer)("the chosen run that fails while open keeps its one-line row when the page reads it again", async () => {
  const dom = createDomTestHarness();
  const { live, nav } = modules!;
  let hint: ((event: { runId: string; state: "failed"; at: string }) => void) | undefined;
  const follow = spyOn(live, "followCodeRuns").mockImplementation((_code, onRun) => {
    hint = onRun;
    return () => {};
  });
  const refresh = spyOn(nav, "refreshCurrentPath").mockResolvedValue("refreshed");
  const before = codeRunsFixture("live");
  if (before.state.kind !== "ready" || !before.state.runs || !before.state.run) throw new Error("Expected the live fixture");
  expect(before.state.run.run.id).toBe(LIVE_RUN);
  const row = () => dom.root.querySelector<HTMLAnchorElement>(`a.cp-rr[href*="run=${LIVE_RUN}"]`);
  let dispose = mount(dom.root, before);
  try {
    await tick();
    expect(row()?.querySelector(".cp-d")?.textContent).toBe("läuft");
    hint?.({ runId: LIVE_RUN, state: "failed", at: "2026-12-05T09:29:30.000Z" });
    await tick();
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(row()?.querySelector(".cp-why")).toBeNull();
    // The refresh mounts the page anew with the server's answer: the run failed, with its reason.
    dispose();
    const ended = { ...before.state.run.run, state: "failed" as const, outcome: "failed", endedAt: "2026-12-05T09:29:30.000Z" };
    const after: CodePageData = {
      ...before,
      state: {
        ...before.state,
        runs: { ...before.state.runs, items: before.state.runs.items.map((run) => (run.id === LIVE_RUN ? ended : run)) },
        run: { ...before.state.run, run: ended },
      },
    };
    dispose = mount(dom.root, after);
    await tick();
    expect(row()).not.toBeNull();
    expect(row()?.querySelector(".cp-why")).toBeNull();
    expect(row()?.querySelector(".cp-dot")?.getAttribute("data-tone")).toBe("bad");
    // A failure this page never saw running keeps its reason.
    expect(dom.root.querySelector('a.cp-rr[aria-label*="Ein Aufruf wurde abgelehnt."] .cp-why')?.textContent).toBe(
      "Ein Aufruf wurde abgelehnt.",
    );
  } finally {
    dispose();
    follow.mockRestore();
    refresh.mockRestore();
    dom.cleanup();
  }
});
