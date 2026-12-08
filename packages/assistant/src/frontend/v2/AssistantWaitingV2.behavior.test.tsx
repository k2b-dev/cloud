import { afterEach, expect, setSystemTime, spyOn, test } from "bun:test";
import type { AiOpenQuestion } from "@k2b/cloud/ai";
import type { PendingApproval } from "@k2b/cloud/contracts/approvals";
import { type AiOpenQuestionsCursor, aiOpenQuestionsPage, compareAiOpenQuestions } from "@k2b/cloud/contracts/open-questions";
import { createSignal } from "solid-js";
import { delegateEvents, render } from "solid-js/web";
import { createDomTestHarness } from "../../../../ui/test/dom";
import type { WaitingAutomation } from "../../waiting-automations";

// Waiting for you on v2 keeps the reader's place: the focus goes to the first new entry after "Load more", and a live
// change neither moves a loaded row nor takes the focus from it.
const bootstrap = createDomTestHarness();
const { default: AssistantWaitingV2 } = await import("./AssistantWaitingV2");
const { LocaleProvider } = await import("@k2b/ui");
bootstrap.cleanup();

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});
const waitFor = async (condition: () => boolean) => {
  for (let i = 0; i < 200; i++) {
    if (condition()) return;
    await Bun.sleep(10);
  }
  throw new Error(`Condition did not settle: ${condition}`);
};

const question = (kind: AiOpenQuestion["kind"], id: string, short: string, createdAt: string): AiOpenQuestion => ({
  kind,
  id,
  conversationId: "Wart42",
  conversationTitle: "Wartung Oktober",
  anchor: `anchor-${id}`,
  short,
  app: { name: "Mail", icon: "ti ti-mail" },
  createdAt,
});
const approvals = Array.from({ length: 45 }, (_, index) =>
  question("approval", `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`, `Angebot ${index} senden`, "2026-11-10T12:00:00.000Z"),
);
const version = question("code_activate", "code:v2", "Version 2 einschalten", "2026-11-20T12:00:00.000Z");
const version3 = question("code_activate", "code:v3", "Version 3 einschalten", "2026-11-21T12:00:00.000Z");
const everything = [...approvals, version, version3];
const pageOf = (items: readonly AiOpenQuestion[], cursor?: AiOpenQuestionsCursor) =>
  aiOpenQuestionsPage(
    items.filter((item) => !cursor || compareAiOpenQuestions(item, cursor) > 0),
    items.length,
  );

const secret = question("secret", "secret-1", "Zugang eintragen", "2026-11-01T12:00:00.000Z");
/** Core's answer when the page reads the person's automations. */
const AUTOMATIONS: WaitingAutomation[] = [
  {
    id: "code:brief1",
    kind: "code_attention",
    short: "Kontostand braucht ein Secret",
    reason: "secret",
    href: "/app/assistant/code/c_konto",
  },
];
/** A request the approvals list shows as a card. */
const request = (id: string, offer: string): PendingApproval => ({
  id,
  app: { id: "mail", name: "Mail", icon: "ti ti-mail" },
  action: "draft.send",
  assurance: "confirm",
  sentence: `Mail: Angebot ${offer} senden`,
  review: null,
  requester: { kind: "chat", appId: "assistant", title: "Wartung Oktober", href: "/app/assistant?conversation=Wart42" },
  remember: { chat: false, always: false, website: false },
  createdAt: "2026-11-10T12:00:00.000Z",
  expiresAt: "2026-11-21T12:00:00.000Z",
});

// The cards read the clock themselves (how long they still wait, how long ago they came).
const NOW = new Date("2026-11-20T12:00:00.000Z");
const mount = (start: { items?: AiOpenQuestion[]; cards?: PendingApproval[]; automations?: WaitingAutomation[] | null } = {}) => {
  setSystemTime(NOW);
  cleanups.push(() => setSystemTime());
  const dom = createDomTestHarness();
  cleanups.push(() => void dom.cleanup());
  const server = { items: start.items ?? everything, fails: false, gate: undefined as Promise<void> | undefined };
  const loads: AiOpenQuestionsCursor[] = [];
  // Every read the page makes, by its path and, for Core's open questions, its kind.
  const reads: string[] = [];
  const cards = { items: start.cards ?? [], nextCursor: null, count: start.cards?.length ?? 0, elsewhere: 0 };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), "http://localhost");
      const kind = (JSON.parse(String(init?.body ?? "{}")) as { input?: { kind?: string } }).input?.kind;
      reads.push(kind ? `${url.pathname} ${kind}` : url.pathname);
      if (kind === "code_attention") return Response.json({ data: { items: AUTOMATIONS } });
      if (url.pathname === "/api/approvals") return Response.json(cards);
      if (url.pathname === "/api/capabilities/v1/queries/core/ai.open_questions") {
        const { cursor } = (JSON.parse(String(init?.body)) as { input: { cursor: AiOpenQuestionsCursor } }).input;
        loads.push(cursor);
        await server.gate;
        return server.fails
          ? Response.json({ message: "unavailable" }, { status: 503 })
          : Response.json({ data: pageOf(server.items, cursor) });
      }
      return Response.json({ message: "unavailable" }, { status: 503 });
    },
    { preconnect: originalFetch.preconnect },
  );
  cleanups.push(() => {
    globalThis.fetch = originalFetch;
  });
  const [page, setPage] = createSignal(pageOf(server.items));
  const dispose = render(
    () => (
      <LocaleProvider locale="de">
        <AssistantWaitingV2
          initial={cards}
          initialAutomations={start.automations === undefined ? [] : start.automations}
          questions={() => page().items}
          questionsPage={page}
          onJump={() => {}}
          timeZone="Europe/Berlin"
          total={() => page().count}
        />
      </LocaleProvider>
    ),
    dom.root,
  );
  cleanups.push(dispose);
  delegateEvents(["click"]);
  const row = (id: string) =>
    [...dom.root.querySelectorAll<HTMLElement>('[data-k2-part="Row"]')].find((entry) =>
      entry.querySelector(".k2-row-title")?.textContent?.includes(id),
    );
  return {
    ...dom,
    server,
    loads,
    reads,
    row,
    /** Core's next snapshot of the first page arrives, as a live change brings it. */
    live: (items: AiOpenQuestion[]) => {
      server.items = items;
      setPage(pageOf(items));
    },
    more: () => [...dom.root.querySelectorAll<HTMLButtonElement>('[data-k2-part="Band"] button')].at(-1) ?? null,
    failed: () => dom.root.querySelector<HTMLElement>('[data-k2-part="Failed"]'),
    button: (entry: HTMLElement) => entry.querySelector<HTMLButtonElement>("button")!,
  };
};

test("Load more crosses approval-only pages and focuses the first new entry", async () => {
  const h = mount();
  await waitFor(() => h.more() !== null);
  const more = h.more()!;
  more.focus();
  more.click();
  await waitFor(() => h.row("Version 2") !== undefined);
  expect(h.loads.map((cursor) => cursor.id)).toEqual([approvals[19]!.id, approvals[39]!.id]);
  expect(h.document.activeElement === h.button(h.row("Version 2")!)).toBe(true);
  expect(h.more()).toBeNull();
});

/** Presses "Load more" while, elsewhere, the versions were switched on: nothing new comes and the button goes. */
const loadNothingNew = async (h: ReturnType<typeof mount>, left: AiOpenQuestion[]) => {
  await waitFor(() => h.more() !== null);
  const more = h.more()!;
  more.focus();
  h.server.items = left;
  more.click();
  await waitFor(() => h.more() === null && h.loads.length === 2);
  expect(h.row("Version 2")).toBeUndefined();
};
const cards = [request("00000000-0000-4000-8000-0000000000a1", "1"), request("00000000-0000-4000-8000-0000000000a2", "2")];

test("Load more that brings nothing new moves the focus to the last row, also below the approval cards", async () => {
  const h = mount({ items: [secret, ...everything], cards });
  await loadNothingNew(h, [secret, ...approvals]);
  expect(h.root.querySelectorAll(".cloud-approval")).toHaveLength(2);
  expect(h.document.activeElement === h.button(h.row("Zugang eintragen")!)).toBe(true);
});

/**
 * The clock that arms the approval cards (`Armed` in Approvals.tsx, 500 ms), in the test's hands: a card is inert, and
 * takes no focus, until `arm` is called.
 */
const holdArming = () => {
  const pending: (() => void)[] = [];
  const real = globalThis.setTimeout;
  const spy = spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void, ms?: number, ...args: unknown[]) => {
    if (ms !== 500) return real(run, ms, ...args);
    pending.push(run);
    return real(() => {}, 0);
  }) as typeof setTimeout);
  cleanups.push(() => spy.mockRestore());
  return () => {
    for (const run of pending.splice(0)) run();
  };
};
/** The cards that take no focus yet. */
const inert = (h: ReturnType<typeof mount>) => h.root.querySelectorAll(".cloud-approval [inert]").length;

test("without a row it moves to the last approval card, and never to one of its answers", async () => {
  const arm = holdArming();
  const h = mount({ cards });
  await waitFor(() => inert(h) === 2);
  arm();
  expect(inert(h)).toBe(0);
  await loadNothingNew(h, approvals);
  const all = [...h.root.querySelectorAll(".cloud-approval")];
  expect(all).toHaveLength(2);
  expect(h.document.activeElement === all[1]!.querySelector("[data-approval-frame]")).toBe(true);
});

test("without a row or a card it moves to the page itself", async () => {
  const h = mount();
  await loadNothingNew(h, approvals);
  expect(h.document.activeElement?.getAttribute("data-k2-part")).toBe("Pane");
});

test("a card whose answers are not armed yet takes no focus, so it moves to the page itself", async () => {
  holdArming();
  const h = mount({ cards });
  await waitFor(() => inert(h) === 2);
  await loadNothingNew(h, approvals);
  expect(inert(h)).toBe(2);
  expect(h.document.activeElement?.getAttribute("data-k2-part")).toBe("Pane");
});

for (const [what, leave] of [
  [
    "a press on plain content",
    (h: ReturnType<typeof mount>, outside: HTMLElement) => {
      outside.dispatchEvent(new Event("pointerdown", { bubbles: true }));
      h.more()?.blur();
    },
  ],
  [
    "a key elsewhere",
    (h: ReturnType<typeof mount>, outside: HTMLElement) => {
      h.more()?.blur();
      outside.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    },
  ],
] as const)
  test(`${what} while the read runs keeps the focus where the person went, although it is the body`, async () => {
    const h = mount();
    const outside = h.document.createElement("p");
    h.document.body.append(outside);
    await waitFor(() => h.more() !== null);
    let release = () => {};
    h.server.gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    h.more()!.focus();
    h.more()!.click();
    await waitFor(() => h.loads.length === 1);
    leave(h, outside);
    expect(h.document.activeElement === h.document.body).toBe(true);
    release();
    await waitFor(() => h.row("Version 2") !== undefined);
    expect(h.document.activeElement === h.document.body).toBe(true);
    outside.remove();
  });

test("a slow read still hands the focus on when the person stays at the button", async () => {
  const h = mount();
  await waitFor(() => h.more() !== null);
  let release = () => {};
  h.server.gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const more = h.more()!;
  more.focus();
  more.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  more.click();
  await waitFor(() => h.loads.length === 1);
  // Pressing the same button again is no navigation.
  more.dispatchEvent(new Event("pointerdown", { bubbles: true }));
  release();
  await waitFor(() => h.row("Version 2") !== undefined);
  expect(h.document.activeElement === h.button(h.row("Version 2")!)).toBe(true);
});

test("a failed Load more hands the focus to the retry, and a successful retry to the first new row", async () => {
  const h = mount();
  await waitFor(() => h.more() !== null);
  h.server.fails = true;
  h.more()!.focus();
  h.more()!.click();
  await waitFor(() => h.failed() !== null);
  const retry = h.failed()!.querySelector("button")!;
  expect(h.document.activeElement === retry).toBe(true);
  h.server.fails = false;
  retry.click();
  await waitFor(() => h.row("Version 2") !== undefined);
  expect(h.document.activeElement === h.button(h.row("Version 2")!)).toBe(true);
});

test("a live change to the focused entry itself updates its row in place", async () => {
  const h = mount();
  // The entries of the first page, which the snapshot brings, and one loaded further down.
  h.live([version, version3]);
  await waitFor(() => h.row("Version 3") !== undefined);
  const row = h.row("Version 3")!;
  const button = h.button(row);
  button.focus();
  h.live([version, { ...version3, conversationTitle: "Wartung November" }]);
  await waitFor(() => row.textContent?.includes("Wartung November") === true);
  expect(h.row("Version 3") === row).toBe(true);
  expect(h.document.activeElement === button).toBe(true);
});

test("a live change keeps the loaded rows and the focus, and takes a resolved entry out once the new read covers it", async () => {
  const h = mount();
  await waitFor(() => h.more() !== null);
  h.more()!.click();
  await waitFor(() => h.row("Version 3") !== undefined);
  const row = h.row("Version 3")!;
  const button = h.button(row);
  button.focus();
  let release = () => {};
  h.server.gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  // A request on page one is answered elsewhere: the next one moves into that page, both versions stay on page three.
  h.live(everything.slice(1));
  await waitFor(() => h.loads.length === 3);
  expect(h.row("Version 3") === row).toBe(true);
  expect(h.document.activeElement === button).toBe(true);
  release();
  await waitFor(() => h.loads.length === 4);
  await waitFor(() => h.root.querySelector("[aria-busy='true']") === null);
  expect(h.row("Version 3") === row).toBe(true);
  expect(h.document.activeElement === button).toBe(true);
  // The other version is switched on elsewhere: it leaves, and the focused row stays where it is.
  h.server.gate = undefined;
  h.live(everything.slice(1).filter((item) => item !== version));
  await waitFor(() => h.row("Version 2") === undefined);
  expect(h.row("Version 3") === row).toBe(true);
  expect(h.document.activeElement === button).toBe(true);
});

test("a failed live read keeps the loaded rows, says so and offers the retry", async () => {
  const h = mount();
  await waitFor(() => h.more() !== null);
  h.more()!.click();
  await waitFor(() => h.row("Version 2") !== undefined);
  const row = h.row("Version 2")!;
  h.server.fails = true;
  h.live(everything.slice(1));
  await waitFor(() => h.failed() !== null);
  expect(h.row("Version 2") === row).toBe(true);
  expect(h.failed()!.getAttribute("role")).toBe("alert");
  expect(h.failed()!.textContent).toContain("Die offenen Fragen konnten nicht geladen werden.");
  h.server.fails = false;
  h.failed()!.querySelector("button")!.click();
  await waitFor(() => h.failed() === null && h.root.querySelector("[aria-busy='true']") === null);
  expect(h.more()).toBeNull();
  expect(h.row("Version 2") === row).toBe(true);
});

test("every row's button is named by its words and its entry", async () => {
  const h = mount();
  await waitFor(() => h.more() !== null);
  h.more()!.click();
  await waitFor(() => h.row("Version 3") !== undefined);
  const names = ["Version 2", "Version 3"].map((title) => {
    const button = [...h.row(title)!.querySelectorAll<HTMLElement>(".k2-btn")].at(-1)!;
    return button
      .getAttribute("aria-labelledby")!
      .split(" ")
      .map((id) => h.document.getElementById(id)?.textContent)
      .join(" ");
  });
  expect(names).toEqual(["Ansehen Version 2 einschalten", "Ansehen Version 3 einschalten"]);
});

test("a first automations read that failed waits for the person: no read on its own, one with Erneut versuchen", async () => {
  const h = mount({ automations: null });
  const section = () => h.root.querySelector<HTMLElement>('[data-k2-part="Section"][aria-label="Automationen"]');
  await waitFor(() => section()?.querySelector('[data-k2-part="Failed"]') != null);
  // Mounting with the server's failed read starts no read of its own, not even a little later.
  await Bun.sleep(100);
  expect(h.reads).toEqual([]);
  const retry = [...section()!.querySelectorAll<HTMLButtonElement>("button")].find((button) =>
    button.textContent?.includes("Erneut versuchen"),
  );
  expect(retry).toBeDefined();
  retry!.click();
  await waitFor(() => section()?.textContent?.includes("Kontostand braucht ein Secret") === true);
  expect(h.reads).toEqual(["/api/capabilities/v1/queries/core/ai.open_questions code_attention"]);
});
