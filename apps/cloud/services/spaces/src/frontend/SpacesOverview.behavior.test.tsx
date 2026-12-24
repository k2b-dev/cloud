import { expect, setSystemTime, test } from "bun:test";
import { createComponent } from "solid-js";
import { delegateEvents, isServer, render } from "solid-js/web";
import { createDomTestHarness } from "../../../../../../packages/ui/test/dom";
import { installV2Globals } from "../../test/v2-dom";
import type { OverviewView, OverviewWork } from "../overview-contracts";
import { invalidateSpacesData } from "./[id]/_components/workspace/workspace-events";
import { toWorkPage } from "./overview-rows";

// Compile the island outside the first case's budget, with a document for @k2b/ui's browser entry.
const loadOverview = async () => {
  const dom = createDomTestHarness();
  try {
    return (await import("./SpacesOverview.island")).default;
  } finally {
    dom.cleanup();
  }
};
const SpacesOverview = isServer ? undefined : await loadOverview();
/** The work column and the activity column of the v2 page. */
const work = () => document.querySelector(".xp-lpane");
const activity = () => document.querySelector(".xp-aside");

const snapshot = (view: OverviewView): OverviewWork => ({
  view,
  counts: { mine: 1, today: 1, upcoming: 1 },
  nextOffset: null,
  items: [
    {
      shortId: "Item01",
      spaceShortId: "Space1",
      spaceName: "Example",
      spaceColor: null,
      title: `${view} task`,
      priority: null,
      startsAt: null,
      endsAt: null,
      deadline: null,
      deadlineAllDay: false,
      canWrite: true,
    },
  ],
});

test.skipIf(isServer)("view invalidation refreshes overview work, counts and activity without clearing visible data", async () => {
  const dom = createDomTestHarness();
  // v2 controls (the head search) check their elements against the DOM classes.
  installV2Globals(dom);
  delegateEvents(["click"], dom.document);
  setSystemTime(new Date("2026-08-20T12:00:00.000Z"));
  const originalFetch = globalThis.fetch;
  const requests: Array<{ url: URL; resolve: (response: Response) => void }> = [];
  globalThis.fetch = Object.assign(
    (input: RequestInfo | URL) => {
      const url = new URL(String(input), "http://localhost");
      if (!url.pathname.endsWith("/overview/work") && !url.pathname.endsWith("/overview/activity")) {
        throw new Error(`Unexpected request: ${url.pathname}`);
      }
      return new Promise<Response>((resolve) => requests.push({ url, resolve }));
    },
    { preconnect: originalFetch.preconnect },
  );
  const initialWork = snapshot("mine");
  const initialEntry = {
    id: "1",
    space: { id: "Space1", name: "Example", color: "#3b82f6" },
    item: { id: "Item01", title: "mine task" },
    actor: { kind: "system" as const, id: null, displayName: "System", avatarHash: null },
    action: "task.created",
    metadata: {},
    occurrenceCount: 1,
    createdAt: "2026-08-20T10:00:00.000Z",
    lastOccurredAt: "2026-08-20T10:00:00.000Z",
  };
  const updatedWork: OverviewWork = {
    ...initialWork,
    counts: { mine: 2, today: 2, upcoming: 2 },
    items: [...initialWork.items, ...initialWork.items.map((item) => ({ ...item, shortId: "Item02", title: "Created task" }))],
  };
  const dispose = render(
    () =>
      createComponent(SpacesOverview!, {
        spaces: [],
        initialView: "mine",
        initialWork: toWorkPage(initialWork),
        initialPinnedSpaceIds: [],
        recentSpaceIds: [],
        unlistedSpaceCount: 0,
        initialActivity: { items: [initialEntry], nextCursor: null },
        initialActivityError: null,
        dateConfig: { locale: "en", timeZone: "UTC" },
        now: "2026-08-20T12:00:00.000Z",
      }),
    dom.root,
  );
  try {
    await Bun.sleep(30);
    expect(requests).toHaveLength(0);
    expect(activity()?.querySelector('[data-k2-part="Row"] [data-k2-part="Avatar"]')).toBeNull();
    await invalidateSpacesData(["detail"]);
    expect(requests).toHaveLength(0);

    let covered = false;
    const refresh = invalidateSpacesData(["view"]).then(() => {
      covered = true;
    });
    await Bun.sleep(30);
    expect(requests.map(({ url }) => url.pathname).sort()).toEqual(["/api/spaces/overview/activity", "/api/spaces/overview/work"]);
    expect(covered).toBe(false);
    expect(work()?.textContent).toContain("mine task");
    const first = activity()?.querySelector('[data-timeline] [data-k2-part="Digest.Entry"]');
    expect(first?.querySelector("a")?.textContent).toContain("Created mine task");
    expect(first?.querySelector("strong")?.textContent).toBe("mine task");
    expect(work()?.querySelector('[data-k2-part^="Loading"]')).toBeNull();
    expect(dom.root.textContent).not.toContain("No activity yet");

    const workRequest = requests.find(({ url }) => url.pathname.endsWith("/overview/work"));
    expect(workRequest?.url.searchParams.get("view")).toBe("mine");
    // The web overview asks for the day with every view; the PWA, which shows no agenda, does not.
    expect(workRequest?.url.searchParams.get("day")).toBe("true");
    workRequest?.resolve(Response.json(updatedWork));
    await Bun.sleep(30);
    expect(covered).toBe(false);
    expect(work()?.textContent).toContain("Created task");
    expect(Array.from(dom.root.querySelectorAll('[data-k2-part="Tabs"] a'), (tab) => tab.textContent?.trim())).toEqual([
      "For me2",
      "Today2",
      "Upcoming2",
    ]);
    requests
      .find(({ url }) => url.pathname.endsWith("/overview/activity"))
      ?.resolve(
        Response.json({
          data: [{ ...initialEntry, id: "2", item: { id: "Item02", title: "Created task" } }, initialEntry],
          nextCursor: null,
        }),
      );
    await refresh;
    expect(covered).toBe(true);
    expect(activity()?.textContent).toContain("Created Created task");
  } finally {
    dispose();
    globalThis.fetch = originalFetch;
    setSystemTime();
    dom.cleanup();
  }
});

test.skipIf(isServer)("overview keeps SSR work and ignores superseded tab requests, including history navigation", async () => {
  const dom = createDomTestHarness();
  // v2 controls (the head search) check their elements against the DOM classes.
  installV2Globals(dom);
  delegateEvents(["click"], dom.document);
  const originalCss = Object.getOwnPropertyDescriptor(globalThis, "CSS");
  Object.defineProperty(globalThis, "CSS", { configurable: true, value: dom.window.CSS });
  dom.window.history.replaceState(null, "", "/app/spaces");
  const originalFetch = globalThis.fetch;
  const requests: Array<{ view: OverviewView; signal?: AbortSignal | null; resolve: (response: Response) => void }> = [];
  globalThis.fetch = Object.assign(
    (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), "http://localhost");
      if (!url.pathname.endsWith("/overview/work")) throw new Error(`Unexpected request: ${url.pathname}`);
      const view = url.searchParams.get("view");
      if (view !== "mine" && view !== "today" && view !== "upcoming") throw new Error("Unexpected view");
      return new Promise<Response>((resolve) => requests.push({ view, signal: init?.signal, resolve }));
    },
    { preconnect: originalFetch.preconnect },
  );
  const dispose = render(
    () =>
      createComponent(SpacesOverview!, {
        spaces: [],
        initialView: "mine",
        initialWork: toWorkPage(snapshot("mine")),
        initialPinnedSpaceIds: [],
        recentSpaceIds: [],
        unlistedSpaceCount: 0,
        initialActivity: { items: [], nextCursor: null },
        initialActivityError: null,
        dateConfig: { locale: "en", timeZone: "UTC" },
        now: "2026-08-20T12:00:00.000Z",
      }),
    dom.root,
  );
  const settle = () => Bun.sleep(30);
  const labels: Record<string, string> = { today: "Today", upcoming: "Upcoming" };
  const select = (view: string) => {
    const option = Array.from(dom.root.querySelectorAll<HTMLAnchorElement>('[data-k2-part="Tabs"] a')).find((link) =>
      link.textContent?.startsWith(labels[view]!),
    );
    expect(option).toBeDefined();
    option!.click();
  };
  try {
    await settle();
    expect(requests).toHaveLength(0);
    expect(dom.root.textContent).toContain("mine task");
    select("today");
    await settle();
    expect(dom.window.location.search).toBe("?view=today");
    expect(dom.root.textContent).not.toContain("mine task");
    expect(work()?.querySelector('[data-k2-part="Loading.Text"]')).not.toBeNull();
    select("upcoming");
    await settle();
    expect(requests[0]!.signal?.aborted).toBe(true);
    requests[1]!.resolve(Response.json(snapshot("upcoming")));
    await settle();
    requests[0]!.resolve(Response.json(snapshot("today")));
    await settle();
    expect(dom.root.textContent).toContain("upcoming task");
    expect(dom.root.textContent).not.toContain("today task");
    dom.window.history.replaceState(null, "", "/app/spaces?view=today");
    dom.window.dispatchEvent(new dom.window.PopStateEvent("popstate"));
    await settle();
    expect(requests[2]!.view).toBe("today");
    requests[2]!.resolve(Response.json({ message: "Unavailable" }, { status: 503 }));
    await settle();
    expect(dom.root.textContent).toContain("Could not load work");
    expect(dom.root.textContent).not.toContain("upcoming task");
  } finally {
    dispose();
    globalThis.fetch = originalFetch;
    if (originalCss) Object.defineProperty(globalThis, "CSS", originalCss);
    else Reflect.deleteProperty(globalThis, "CSS");
    dom.cleanup();
  }
});

test.skipIf(isServer)("a failed older page keeps its rows and pager and offers one retry beside them", async () => {
  const dom = createDomTestHarness();
  // v2 controls (the head search) check their elements against the DOM classes.
  installV2Globals(dom);
  delegateEvents(["click"], dom.document);
  setSystemTime(new Date("2026-08-20T12:00:00.000Z"));
  const originalFetch = globalThis.fetch;
  const pages: string[] = [];
  const limits: string[] = [];
  let failNext = true;
  const entry = (id: string, title: string) => ({
    id,
    space: { id: "Space1", name: "Example", color: "#3b82f6" },
    item: { id: `Item${id}`, title },
    actor: { kind: "system" as const, id: null, displayName: "System", avatarHash: null },
    action: "task.created",
    metadata: {},
    occurrenceCount: 1,
    createdAt: "2026-08-20T10:00:00.000Z",
    lastOccurredAt: "2026-08-20T10:00:00.000Z",
  });
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "http://localhost");
      if (!url.pathname.endsWith("/overview/activity")) throw new Error(`Unexpected request: ${url.pathname}`);
      pages.push(url.searchParams.get("cursor") ?? "");
      limits.push(url.searchParams.get("limit") ?? "");
      if (failNext) {
        failNext = false;
        return Response.json({ message: "Older activity is unavailable" }, { status: 503 });
      }
      return Response.json({ data: [entry("02", "older task")], nextCursor: null });
    },
    { preconnect: originalFetch.preconnect },
  );
  const dispose = render(
    () =>
      createComponent(SpacesOverview!, {
        spaces: [],
        initialView: "mine",
        initialWork: toWorkPage(snapshot("mine")),
        initialPinnedSpaceIds: [],
        recentSpaceIds: [],
        unlistedSpaceCount: 0,
        initialActivity: { items: [entry("01", "newer task")], nextCursor: "next" },
        initialActivityError: null,
        dateConfig: { locale: "en", timeZone: "UTC" },
        now: "2026-08-20T12:00:00.000Z",
      }),
    dom.root,
  );
  try {
    const button = (label: string) =>
      Array.from(activity()?.querySelectorAll("button") ?? []).find((entry) => entry.textContent?.trim() === label);
    const failed = () => activity()?.querySelectorAll('[data-k2-part="Notice"][data-tone="bad"]') ?? [];
    // The rows wait for the reader instead of loading by themselves.
    await Bun.sleep(30);
    expect(pages).toEqual([]);
    const pager = button("Show more")!;
    pager.click();
    expect(activity()?.querySelectorAll('[data-k2-part="Loading"] [data-timeline]')).toHaveLength(1);
    await Bun.sleep(30);
    expect(pages).toEqual(["next"]);
    // the next page is as long as the first one the frame shows (seven)
    expect(limits).toEqual(["7"]);
    // The failure stands beside the mounted pager, once; the loaded rows stay.
    expect(failed()).toHaveLength(1);
    expect(failed()[0]!.textContent).toContain("Could not load activity");
    expect(button("Show more") === pager).toBe(true);
    expect(activity()?.textContent).toContain("newer task");

    failed()[0]!.querySelector("button")!.click();
    await Bun.sleep(30);
    expect(pages).toEqual(["next", "next"]);
    expect(activity()?.textContent).toContain("older task");
    expect(failed()).toHaveLength(0);
    expect(button("Show more")).toBeUndefined();
  } finally {
    dispose();
    globalThis.fetch = originalFetch;
    setSystemTime();
    dom.cleanup();
  }
});

// Mockup v6 (frame "home"): a task of My work leads with its round tick (#4656), as in a Space's list; ticking it off
// completes it in its Space, and the row stays, struck through, until My work reads again (the mockup's "Done just
// now"). A task the reader may not change shows the tick closed.
test.skipIf(isServer)("My work's task rows lead with a tick that completes the task, closed where the reader may not", async () => {
  const dom = createDomTestHarness();
  installV2Globals(dom);
  delegateEvents(["click"], dom.document);
  setSystemTime(new Date("2026-08-20T12:00:00.000Z"));
  const originalFetch = globalThis.fetch;
  const calls: Array<{ path: string; body: unknown }> = [];
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), "http://localhost");
      calls.push({ path: url.pathname, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (url.pathname.endsWith("/completed")) return Response.json({ id: "Item01" });
      if (url.pathname.endsWith("/overview/work")) return Response.json({ ...snapshot("mine"), items: [] });
      if (url.pathname.endsWith("/overview/activity")) return Response.json({ data: [], nextCursor: null });
      throw new Error(`Unexpected request: ${url.pathname}`);
    },
    { preconnect: originalFetch.preconnect },
  );
  const work = snapshot("mine");
  const readOnly = { ...work.items[0]!, shortId: "Item02", title: "read-only task", canWrite: false };
  const event = {
    ...work.items[0]!,
    shortId: "Item03",
    title: "an event",
    startsAt: "2026-08-20T14:00:00.000Z",
    endsAt: "2026-08-20T15:00:00.000Z",
  };
  const dispose = render(
    () =>
      createComponent(SpacesOverview!, {
        spaces: [],
        initialView: "mine",
        initialWork: toWorkPage({ ...work, items: [...work.items, readOnly, event] }),
        initialPinnedSpaceIds: [],
        recentSpaceIds: [],
        unlistedSpaceCount: 0,
        initialActivity: { items: [], nextCursor: null },
        initialActivityError: null,
        dateConfig: { locale: "en", timeZone: "UTC" },
        now: "2026-08-20T12:00:00.000Z",
      }),
    dom.root,
  );
  try {
    // the round tick before a task's title, named by the deed and the title (the port's markup)
    const tick = (title: string) =>
      [...dom.root.querySelectorAll<HTMLButtonElement>("button.xp-tick")].find(
        (button) => button.getAttribute("aria-label") === `Complete “${title}”`,
      );
    expect(tick("mine task")?.disabled).toBe(false);
    expect(tick("read-only task")?.disabled).toBe(true);
    expect(tick("an event")).toBeUndefined();
    tick("mine task")!.click();
    await Bun.sleep(30);
    expect(calls.filter((call) => call.path.endsWith("/completed"))).toEqual([
      { path: "/api/spaces/Space1/items/Item01/completed", body: { completed: true } },
    ]);
    // the row stays, ticked and struck through, and a press of the tick waits while the change is on its way
    expect(tick("mine task")?.getAttribute("aria-pressed")).toBe("true");
    expect(tick("mine task")?.closest(".xp-it")?.classList.contains("xp-done")).toBe(true);
  } finally {
    dispose();
    globalThis.fetch = originalFetch;
    setSystemTime();
    dom.cleanup();
  }
});

// A claim guards completion: My work sends the reader's own claim, and asks before taking someone else's over, as the
// list does ("Claimed by … – take over and complete?"); declining sends nothing.
test.skipIf(isServer)("My work's tick sends the reader's own claim and asks before taking someone else's over", async () => {
  const dom = createDomTestHarness();
  installV2Globals(dom);
  delegateEvents(["click"], dom.document);
  setSystemTime(new Date("2026-08-20T12:00:00.000Z"));
  const work = snapshot("mine");
  const mine = { ...work.items[0]!, title: "my claimed task", claimed: { id: "00000000-0000-4000-8000-0000000000c1" } };
  const theirs = {
    ...work.items[0]!,
    shortId: "Item02",
    title: "their claimed task",
    claimed: { id: "00000000-0000-4000-8000-0000000000c2", by: "Kim Example" },
  };
  const originalFetch = globalThis.fetch;
  const sent: unknown[] = [];
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), "http://localhost");
      if (url.pathname.endsWith("/completed")) {
        sent.push(JSON.parse(String(init?.body)));
        return Response.json({ id: "Item01" });
      }
      // My work reads again after each tick: the same two rows, so the second can still be ticked
      if (url.pathname.endsWith("/overview/work")) return Response.json({ ...work, items: [mine, theirs] });
      if (url.pathname.endsWith("/overview/activity")) return Response.json({ data: [], nextCursor: null });
      throw new Error(`Unexpected request: ${url.pathname}`);
    },
    { preconnect: originalFetch.preconnect },
  );
  const dispose = render(
    () =>
      createComponent(SpacesOverview!, {
        spaces: [],
        initialView: "mine",
        initialWork: toWorkPage({ ...work, items: [mine, theirs] }),
        initialPinnedSpaceIds: [],
        recentSpaceIds: [],
        unlistedSpaceCount: 0,
        initialActivity: { items: [], nextCursor: null },
        initialActivityError: null,
        dateConfig: { locale: "en", timeZone: "UTC" },
        now: "2026-08-20T12:00:00.000Z",
      }),
    dom.root,
  );
  try {
    // the round tick before a task's title, named by the deed and the title (the port's markup)
    const tick = (title: string) =>
      [...dom.root.querySelectorAll<HTMLButtonElement>("button.xp-tick")].find(
        (button) => button.getAttribute("aria-label") === `Complete “${title}”`,
      )!;
    tick("my claimed task").click();
    await Bun.sleep(30);
    expect(sent).toEqual([{ completed: true, claimId: "00000000-0000-4000-8000-0000000000c1" }]);
    tick("their claimed task").click();
    await Bun.sleep(30);
    const question = () => document.querySelector<HTMLElement>('[role="alertdialog"], [role="dialog"]');
    expect(question()?.textContent).toContain("Claimed by Kim Example – take over and complete?");
    [...question()!.querySelectorAll<HTMLButtonElement>("button")]
      .find((button) => button.textContent?.trim() === "Take over and complete")!
      .click();
    await Bun.sleep(30);
    expect(sent).toEqual([
      { completed: true, claimId: "00000000-0000-4000-8000-0000000000c1" },
      { completed: true, claimId: "00000000-0000-4000-8000-0000000000c2", force: true },
    ]);
    // A completion ends the claim: reopening the task here names none, so the server does not answer "no longer active".
    tick("my claimed task").click();
    await Bun.sleep(30);
    expect(sent.at(-1)).toEqual({ completed: false });
  } finally {
    dispose();
    globalThis.fetch = originalFetch;
    setSystemTime();
    dom.cleanup();
  }
});
