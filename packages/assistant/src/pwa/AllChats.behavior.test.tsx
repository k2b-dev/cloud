import { afterEach, expect, spyOn, test } from "bun:test";
import type { AiConversationPage } from "@k2b/cloud/ai";
import { createSignal } from "solid-js";
import { delegateEvents, render } from "solid-js/web";
import { createDomTestHarness } from "../../../ui/test/dom";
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

test("a live revision cannot replace an in-flight search with the previous term", async () => {
  const dom = createDomTestHarness();
  const [revision, setRevision] = createSignal(0);
  const pending = Promise.withResolvers<AiConversationPage>();
  const started = Promise.withResolvers<void>();
  const list = spyOn(assistantApi, "listConversationsPage").mockImplementation(async (input) => {
    if (input?.perPage === 1) return { items: [], total: 0, page: 1, perPage: 1, hasNext: false };
    started.resolve();
    return pending.promise;
  });
  cleanup.push(dom.cleanup, () => list.mockRestore());
  const dispose = render(
    () => (
      <LocaleProvider locale="en">
        <AllChats
          archived={false}
          initial={{
            query: "",
            page: { items: fixtureConversations("usual").slice(0, 1), hasNext: false, total: 1, page: 1, perPage: 20 },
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
  const input = dom.root.querySelector<HTMLInputElement>("input[type=search]")!;
  input.value = "new term";
  input.dispatchEvent(new Event("input", { bubbles: true }));
  await started.promise;
  setRevision(1);
  pending.resolve({ items: [], total: 0, page: 1, perPage: 20, hasNext: false });
  await Bun.sleep(10);
  expect(list.mock.calls.filter(([read]) => read?.perPage === 20).map(([read]) => read?.q)).toEqual(["new term"]);
  expect(dom.root.textContent).toContain("new term");
});
