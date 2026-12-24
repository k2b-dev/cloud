import { afterEach, beforeEach, describe, expect, setSystemTime, spyOn, test } from "bun:test";
import { createRoot, createSignal } from "solid-js";
import { isServer } from "solid-js/web";
import { createDomTestHarness, type DomTestHarness } from "../../../../../packages/ui/test/dom";
import { feedbackContact } from "./fixtures/feedback-contact";

const until = async (done: () => boolean) => {
  for (let i = 0; i < 40 && !done(); i++) await Bun.sleep(10);
  expect(done()).toBe(true);
};

describe("Contact action recovery", () => {
  if (isServer) {
    test.skip("runs with browser conditions", () => {});
    return;
  }
  let dom: DomTestHarness;
  let dispose = () => {};
  const originalFetch = globalThis.fetch;
  const bodies: unknown[] = [];
  let status = 500;
  beforeEach(() => {
    setSystemTime(new Date("2026-10-03T10:00:00.000Z"));
    dom = createDomTestHarness();
    bodies.length = 0;
    status = 500;
    globalThis.fetch = Object.assign(
      async (_input: RequestInfo | URL, init?: RequestInit) => {
        if (init?.body) bodies.push(JSON.parse(String(init.body)));
        return status === 200 ? Response.json(feedbackContact) : Response.json({ message: "Action unavailable" }, { status });
      },
      { preconnect: originalFetch.preconnect },
    );
  });
  afterEach(() => {
    dispose();
    dispose = () => {};
    globalThis.fetch = originalFetch;
    dom.cleanup();
    setSystemTime();
  });

  const detailActions = async () => {
    const { createContactDetailActions } = await import("../src/frontend/_components/ContactDetailPanel.actions");
    return createRoot((cleanup) => {
      dispose = cleanup;
      const [source, setSource] = createSignal<string | null>(null);
      const [, setMode] = createSignal<"details" | "tree">("details");
      return createContactDetailActions({
        bookId: () => "Book01",
        writableBooks: [
          { id: "Book01", name: "Source" },
          { id: "Book02", name: "Target" },
        ],
        orgTreeSource: source,
        setOrgTreeSource: setSource,
        setDetailMode: setMode,
        invalidateDetail: async () => {},
      });
    });
  };

  test("move Retry repeats the chosen target and dismisses its old notice", async () => {
    const { prompts, toast } = await import("@k2b/ui");
    const picker = spyOn(prompts, "form").mockResolvedValue({ targetBookId: "Book02" });
    let dismissed = 0;
    const errors = spyOn(toast, "error").mockImplementation(() => ({
      dismiss() {
        dismissed++;
      },
      update() {},
    }));
    try {
      const actions = await detailActions();
      await actions.moveToBook(feedbackContact);
      expect(bodies).toEqual([{ targetBookId: "Book02" }]);
      const retry = errors.mock.calls[0]?.[1]?.action;
      expect(retry && "onClick" in retry).toBe(true);
      if (retry && "onClick" in retry) await retry.onClick();
      await until(() => bodies.length === 2);
      expect(bodies).toEqual([{ targetBookId: "Book02" }, { targetBookId: "Book02" }]);
      expect(dismissed).toBe(1);
      dispose();
      dispose = () => {};
      expect(dismissed).toBeGreaterThanOrEqual(1);
    } finally {
      picker.mockRestore();
      errors.mockRestore();
    }
  });

  test("a failed tree read exposes an inline recovery state without an error prompt", async () => {
    const { prompts } = await import("@k2b/ui");
    const errors = spyOn(prompts, "error").mockResolvedValue(undefined);
    try {
      const actions = await detailActions();
      actions.openOrgTree(feedbackContact);
      await until(() => actions.orgTreeError() !== null);
      expect(actions.orgTreeError()?.message).toBe("Action unavailable");
      expect(errors).not.toHaveBeenCalled();
      status = 200;
      await actions.retryOrgTree();
      expect(actions.orgTreeError()).toBeNull();
    } finally {
      errors.mockRestore();
    }
  });

  test("destination feedback waits for its contact and consumes its URL marker once", async () => {
    const { announceContactOutcome, contactOutcomeHref } = await import("../src/frontend/_components/contact-outcome");
    dom.window.history.replaceState({}, "", contactOutcomeHref(feedbackContact, "created"));
    const text = { contactCreated: "Contact created", contactMoved: "Contact moved", contactUpdated: "Contact updated" };
    announceContactOutcome({ ...feedbackContact, id: "Other" }, text);
    expect(dom.window.location.search).toContain("contactOutcome=created");
    announceContactOutcome(feedbackContact, text);
    announceContactOutcome(feedbackContact, text);
    await Bun.sleep(150);
    expect(dom.window.location.search).not.toContain("contactOutcome");
    expect([...dom.document.querySelectorAll('[data-k2b-live] [role="status"] > div')].map((line) => line.textContent)).toEqual([
      "Contact created",
    ]);
  });
});
