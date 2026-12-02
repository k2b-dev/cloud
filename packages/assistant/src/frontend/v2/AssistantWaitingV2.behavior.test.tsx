import { afterEach, expect, test } from "bun:test";
import type { AiOpenQuestion } from "@k2b/cloud/ai";
import { type AiOpenQuestionsCursor, aiOpenQuestionsPage, compareAiOpenQuestions } from "@k2b/cloud/contracts/open-questions";
import { createSignal } from "solid-js";
import { delegateEvents, render } from "solid-js/web";
import { createDomTestHarness } from "../../../../ui/test/dom";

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

const mount = () => {
  const dom = createDomTestHarness();
  cleanups.push(() => void dom.cleanup());
  const server = { items: everything, fails: false, gate: undefined as Promise<void> | undefined };
  const loads: AiOpenQuestionsCursor[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), "http://localhost");
      if (url.pathname === "/api/approvals") return Response.json({ items: [], nextCursor: null, count: 0, elsewhere: 0 });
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
          initial={{ items: [], nextCursor: null, count: 0, elsewhere: 0 }}
          initialAutomations={[]}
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

test("Load more that brings no new row moves the focus to the last row instead of dropping it", async () => {
  const h = mount();
  await waitFor(() => h.more() !== null);
  const more = h.more()!;
  more.focus();
  // Elsewhere, the versions were switched on: only approvals are left, and the page's own list already shows those.
  h.server.items = approvals;
  more.click();
  await waitFor(() => h.more() === null && h.loads.length === 2);
  expect(h.row("Version 2")).toBeUndefined();
  expect(h.document.activeElement === h.document.body).toBe(false);
  expect(h.document.activeElement?.closest('[data-k2-part="Pane"]') === null).toBe(false);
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
