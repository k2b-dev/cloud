import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { isServer, render } from "solid-js/web";
import { createDomTestHarness, type DomTestHarness } from "../../../../../../../packages/ui/test/dom";
import type { MailMessageDelivery } from "./mail-delivery-control-state";

const load = async () => {
  const dom = createDomTestHarness();
  try {
    return {
      nav: await import("@k2b/ssr/nav"),
      ...(await import("@k2b/ui")),
      ...(await import("./mail-delivery-control-state")),
      ...(await import("./mail-delivery-undo")),
    };
  } finally {
    await dom.cleanup();
  }
};
const modules = isServer ? undefined : await load();

const delivery = {
  submissionId: "Sub001",
  draftId: "Draft1",
  state: "scheduled",
  attempt: 0,
  maxAttempts: 5,
  scheduledAt: "2026-11-13T07:00:00.000Z",
  undoUntil: null,
  acceptedAt: null,
  lastErrorCode: null,
  lastErrorMessage: null,
  acceptedRecipients: [],
  rejectedRecipients: [],
} satisfies MailMessageDelivery;

describe.skipIf(isServer)("a send taken back at its message", () => {
  const { nav, toast, createMailDeliveryControl, turnToWriting } = modules!;
  const originalFetch = globalThis.fetch;
  let dom: DomTestHarness;
  let answer: PromiseWithResolvers<Response>;
  let asked: PromiseWithResolvers<void>;
  let swapped: string[];
  let links: (string | undefined)[];
  const spies: { mockRestore: () => void }[] = [];

  beforeEach(() => {
    dom = createDomTestHarness();
    answer = Promise.withResolvers<Response>();
    asked = Promise.withResolvers<void>();
    swapped = [];
    links = [];
    const serve = async () => {
      asked.resolve();
      return answer.promise;
    };
    globalThis.fetch = Object.assign(serve, { preconnect: originalFetch.preconnect });
    spies.push(
      spyOn(nav, "swapPage").mockImplementation((async (href: string) => void swapped.push(href)) as never),
      spyOn(toast, "success").mockImplementation(
        ((_text: string, options?: { action?: { href?: string } | null }) => void links.push(options?.action?.href)) as never,
      ),
    );
  });
  afterEach(async () => {
    for (const spy of spies.splice(0)) spy.mockRestore();
    globalThis.fetch = originalFetch;
    await dom.cleanup();
  });

  const mount = (onOpenDraft?: (draftId: string, written?: boolean) => void) => {
    let control!: ReturnType<typeof createMailDeliveryControl>;
    const leave = render(() => {
      control = createMailDeliveryControl({
        mailboxId: "Box001",
        requestUrl: "/app/mail/Box001",
        delivery,
        canWrite: true,
        onReconcile: async () => undefined,
        onOpenDraft,
      });
      return null;
    }, dom.root);
    return { control, leave };
  };
  const ways = {
    "a cancelled send": (control: ReturnType<typeof createMailDeliveryControl>) => control.cancel.mutate({ submissionId: "Sub001" }),
    "a recovery draft": (control: ReturnType<typeof createMailDeliveryControl>) => control.recoveryDraft.mutate({ mode: "all" }),
  };
  const comes = () => answer.resolve(Response.json({ draftId: "Draft1", id: "Draft1" }));

  for (const [name, press] of Object.entries(ways)) {
    test(`${name} says whether the person has turned to writing since the press`, async () => {
      for (const written of [false, true]) {
        answer = Promise.withResolvers<Response>();
        asked = Promise.withResolvers<void>();
        const opened: unknown[] = [];
        const { control, leave } = mount((...draft) => void opened.push(draft));
        const done = press(control);
        await asked.promise;
        if (written) turnToWriting();
        comes();
        await done;
        expect(opened).toEqual([["Draft1", written]]);
        leave();
      }
      expect(swapped).toEqual([]);
    });

    test(`${name} still reaches the reply box when the message left the screen before the answer`, async () => {
      const opened: unknown[] = [];
      const { control, leave } = mount((...draft) => void opened.push(draft));
      const done = press(control);
      leave();
      comes();
      await done;
      expect(opened).toEqual([["Draft1", false]]);
    });

    test(`${name} without a reply box opens its page only for somebody who waited for it`, async () => {
      const waited = mount();
      const done = press(waited.control);
      comes();
      await done;
      expect(swapped).toHaveLength(1);
      expect(swapped[0]).toContain("/compose/Draft1");
      waited.leave();

      for (const turnAway of ["writes", "left"] as const) {
        swapped = [];
        links = [];
        answer = Promise.withResolvers<Response>();
        asked = Promise.withResolvers<void>();
        const { control, leave } = mount();
        const after = press(control);
        await asked.promise;
        if (turnAway === "left") leave();
        else turnToWriting();
        comes();
        await after;
        expect({ turnAway, swapped }).toEqual({ turnAway, swapped: [] });
        expect(links.at(-1)).toContain("/compose/Draft1");
        leave();
      }
    });
  }
});
