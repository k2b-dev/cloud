import { afterEach, expect, spyOn, test } from "bun:test";
import type { AiConversationPage } from "@k2b/cloud/ai";
import { createSignal } from "solid-js";
import { delegateEvents, render } from "solid-js/web";
import { createDomTestHarness } from "../../../../../../packages/ui/test/dom";
import { assistantApi } from "../api/client";
import { FIXTURE_NOW, fixtureConversations } from "../frontend/v2/assistant-v2.fixture";

const bootstrap = createDomTestHarness();
const { LocaleProvider } = await import("@k2b/ui");
const { AllChats } = await import("./AllChats");
bootstrap.cleanup();

const cleanup: Array<() => void> = [];
afterEach(() => {
  for (const stop of cleanup.splice(0).reverse()) stop();
});

const empty = (perPage: number): AiConversationPage => ({ items: [], total: 0, page: 1, perPage, hasNext: false });

/** The installed app's list with one chat, its reads answered by `answer` (the archive count is answered at once). */
const mount = (answer: (read: { q?: string; page?: number }) => Promise<AiConversationPage>, hasNext = false) => {
  const dom = createDomTestHarness();
  const [revision, setRevision] = createSignal(0);
  const list = spyOn(assistantApi, "listConversationsPage").mockImplementation(async (input) =>
    input?.perPage === 1 ? empty(1) : answer(input ?? {}),
  );
  cleanup.push(dom.cleanup, () => list.mockRestore());
  const dispose = render(
    () => (
      <LocaleProvider locale="en">
        <AllChats
          archived={false}
          initial={{
            query: "",
            page: { items: fixtureConversations("usual").slice(0, 1), hasNext, total: hasNext ? 40 : 1, page: 1, perPage: 20 },
          }}
          questions={[]}
          selected={null}
          now={FIXTURE_NOW}
          timeZone="UTC"
          online={true}
          onOpen={() => {}}
          onArchive={() => {}}
          onQueryChange={() => {}}
          revision={revision()}
        />
      </LocaleProvider>
    ),
    dom.root,
  );
  cleanup.push(dispose);
  delegateEvents(["input"]);
  const search = (value: string) => {
    const input = dom.root.querySelector<HTMLInputElement>("input[type=search]")!;
    input.value = value;
    input.dispatchEvent(new Event("input", { bubbles: true }));
  };
  const reads = () => list.mock.calls.filter(([read]) => read?.perPage === 20).map(([read]) => read?.q);
  const pages = () => list.mock.calls.filter(([read]) => read?.perPage === 20).map(([read]) => read?.page);
  return { dom, setRevision, search, reads, pages };
};

test("a live revision during a search waits for it, then reads the list again once with the new term", async () => {
  const pending = Promise.withResolvers<AiConversationPage>();
  const started = Promise.withResolvers<void>();
  let calls = 0;
  const { dom, setRevision, search, reads } = mount(async () => {
    calls += 1;
    if (calls > 1) return empty(20);
    started.resolve();
    return pending.promise;
  });
  search("new term");
  await started.promise;
  // The hint never cancels the search or re-reads with the previous term ...
  setRevision(1);
  expect(reads()).toEqual(["new term"]);
  pending.resolve(empty(20));
  await Bun.sleep(10);
  // ... and is not dropped either: once the search settles, the list reads it again, quietly and once.
  expect(reads()).toEqual(["new term", "new term"]);
  expect(dom.root.textContent).toContain("new term");
});

test("a live revision during the search's delay is held by the search itself, with no second read", async () => {
  const { setRevision, search, reads } = mount(async () => empty(20));
  search("new term");
  // the search waits for typing to stop; the hint arrives before its read starts, so that read holds the change
  setRevision(1);
  expect(reads()).toEqual([]);
  await Bun.sleep(400);
  expect(reads()).toEqual(["new term"]);
});

test("a live revision on an idle list reads it again at once", async () => {
  const { setRevision, reads } = mount(async () => empty(20));
  setRevision(1);
  await Bun.sleep(10);
  expect(reads()).toEqual([undefined]);
});

test("a live revision after a failed page waits for the retry, then reads the list again", async () => {
  // the end of the list is always in view, so the next page loads as soon as the list is there
  const Observer = globalThis.IntersectionObserver;
  globalThis.IntersectionObserver = class {
    constructor(private readonly seen: IntersectionObserverCallback) {}
    observe() {
      // as a browser does, the answer comes after the call, not inside it
      queueMicrotask(() => this.seen([{ isIntersecting: true } as IntersectionObserverEntry], this as unknown as IntersectionObserver));
    }
    disconnect() {}
  } as unknown as typeof IntersectionObserver;
  cleanup.push(() => {
    globalThis.IntersectionObserver = Observer;
  });
  let failed = false;
  const { dom, setRevision, pages } = mount(async (read) => {
    if (read.page === 2 && !failed) {
      failed = true;
      throw new Error("offline");
    }
    return empty(20);
  }, true);
  await Bun.sleep(10);
  expect(pages()).toEqual([2]);
  // the hint arrives while the page's failure stands: it neither reads nor clears the failure ...
  setRevision(1);
  await Bun.sleep(10);
  expect(pages()).toEqual([2]);
  // ... and once the retry settles, the list reads its first page again, once
  [...dom.root.querySelectorAll("button")].find((button) => button.textContent === "Try again")!.click();
  await Bun.sleep(10);
  expect(pages()).toEqual([2, 2, 1]);
});
