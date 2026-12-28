import { afterEach, beforeEach, describe, expect, jest, test } from "bun:test";
import { setImmediate } from "node:timers";
import { isServer } from "solid-js/web";
import { createDomTestHarness, type DomTestHarness } from "../../../../../packages/ui/test/dom";
import { detailMessages } from "../src/frontend/_components/detail-messages";
import type { Contact, ContactDuplicateMatch } from "../src/service";
import { feedbackContact } from "./fixtures/feedback-contact";

// What the dialog says after each answer to a merge, and with what it closes. The browser tests of the page keep one
// example of each ending; every combination stands here, on the test's own clock.
const says = detailMessages.resolve(["en"]).t;
const at = feedbackContact.updatedAt;
const later = "2026-12-01T10:00:00.000Z";
const mail = (contactId: string) => ({ id: `mail-${contactId}`, contactId, label: null, email: "ada@example.test" });
const phone = (contactId: string) => ({ id: `phone-${contactId}`, contactId, label: null, phone: "+49 30 23125 000" });
const row = { createdAt: at, updatedAt: at, position: 0 };
/** `kept` lacks the number that `other` has. */
const kept: Contact = { ...feedbackContact, id: "Keep01", emails: [{ ...mail("Keep01"), ...row }] };
const other: Contact = {
  ...feedbackContact,
  id: "Gone01",
  emails: [{ ...mail("Gone01"), ...row }],
  phones: [{ ...phone("Gone01"), ...row }],
};
const pair: ContactDuplicateMatch = { first: kept, second: other, reasons: ["email"] };
const further = [2, 3].map(
  (index): ContactDuplicateMatch => ({
    first: { ...kept, id: `Keep0${index}` },
    second: { ...other, id: `Gone0${index}` },
    reasons: ["name"],
  }),
);
const lists = { "one pair": [pair], "three pairs": [pair, ...further] };

/** What Contacts has under each ID: an entry, `null` for one that is gone, or nothing where it gives no answer. */
type Entries = Record<string, Contact | null | undefined>;
const merged: Entries = { Keep01: { ...kept, phones: [{ ...phone("Keep01"), ...row }], updatedAt: later }, Gone01: null };

type Answer = { status: number; json: unknown };
const timeout: Answer = { status: 504, json: { code: "upstream_timeout" } };
const failedAfterwards: Answer = { status: 500, json: { code: "INTERNAL", message: "Failed to load merged contact" } };
const notFound: Answer = { status: 404, json: { code: "NOT_FOUND", message: "Contact not found" } };
const changed: Answer = { status: 409, json: { code: "CONFLICT", message: "Contacts changed while merging; review them again" } };

describe("The review of duplicates", () => {
  if (isServer) {
    test.skip("runs with browser conditions", () => {});
    return;
  }
  let dom: DomTestHarness;
  const previousFetch = globalThis.fetch;
  /** The server: the pairs it lists, how many reads of them get lost, its entries, and its answer to a merge. */
  let server: { left: ContactDuplicateMatch[]; lost: number; entries: Entries; merge: (attempt: number) => Answer | undefined };
  let attempts = 0;
  beforeEach(() => {
    dom = createDomTestHarness();
    dom.document.documentElement.lang = "en";
    attempts = 0;
    globalThis.fetch = Object.assign(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const request = input instanceof Request ? input : new Request(new URL(String(input), "http://localhost"), init);
        const path = new URL(request.url).pathname;
        const reply = (answer: Answer | undefined) => {
          if (!answer) throw new TypeError("Failed to fetch");
          return Response.json(answer.json, { status: answer.status });
        };
        if (path.endsWith("/duplicates/merge")) return reply(server.merge(++attempts));
        if (path.endsWith("/duplicates")) return reply(server.lost-- > 0 ? undefined : { status: 200, json: server.left });
        const entry = server.entries[path.split("/").at(-1)!];
        return reply(entry ? { status: 200, json: entry } : entry === null ? notFound : { status: 503, json: { code: "app_unavailable" } });
      },
      { preconnect: previousFetch.preconnect },
    );
    jest.useFakeTimers();
  });
  afterEach(async () => {
    const { dialogCore } = await import("@k2b/ui");
    dialogCore.close();
    jest.useRealTimers();
    globalThis.fetch = previousFetch;
    await dom.cleanup();
  });

  const turns = async (count: number, done = () => false) => {
    for (let turn = 0; turn < count && !done(); turn += 1) await new Promise<void>((resolve) => setImmediate(() => resolve()));
  };
  const until = async (done: () => boolean) => {
    await turns(500, done);
    expect(done()).toBe(true);
  };
  /** Opens the review and presses its buttons as a person does who looks at each pair first. */
  const review = async (list: ContactDuplicateMatch[], options: Partial<typeof server>) => {
    server = { left: list, lost: 0, entries: {}, merge: () => timeout, ...options };
    const { openContactDuplicatesDialog } = await import("../src/frontend/_components/ContactDuplicatesDialog");
    const closed: unknown[] = [];
    void openContactDuplicatesDialog("Book01").then((outcome) => closed.push(outcome));
    const dialog = () => dom.document.querySelector('[role="dialog"]');
    const text = () => dialog()?.textContent ?? "";
    const button = (label: string) => [...dialog()!.querySelectorAll("button")].find((entry) => entry.textContent?.trim() === label);
    const idle = () => until(() => dialog() !== null && !dialog()!.querySelector('[data-slot="foot"] [aria-busy="true"]'));
    const press = async (label: string) => {
      await until(() => button(label) !== undefined);
      await idle();
      jest.advanceTimersByTime(1000);
      button(label)!.click();
      await turns(20);
    };
    const status = () => dialog()?.querySelector('[data-slot="foot"] [role="status"]')?.textContent?.trim() ?? "";
    /** Waits for the pair that stands there, such as "2 of 3", and for what the dialog says. */
    const shows = async (count: string, sentence: string) => {
      await until(() => text().includes(count) && status() === sentence);
      await idle();
      expect(status()).toBe(sentence);
    };
    await until(() => text().includes(`1 of ${list.length}`));
    return { closed, press, shows };
  };

  for (const [name, answer, sentence] of [
    ["upstream_timeout", timeout, says.mergeUnclear],
    ["upstream_connection_closed", { status: 503, json: { code: "upstream_connection_closed" } }, says.mergeUnclear],
    ["app_unavailable", { status: 503, json: { code: "app_unavailable" } }, says.mergeUnclear],
    ["nothing", undefined, says.mergeUnclear],
    // the gateway never asked Contacts
    ["maintenance", { status: 503, json: { code: "maintenance" } }, says.mergeContactsFailed],
    ["gateway_resource_exhausted", { status: 503, json: { code: "gateway_resource_exhausted" } }, says.mergeContactsFailed],
    ["400", { status: 400, json: { code: "BAD_INPUT", message: "Choose two different contacts" } }, "Choose two different contacts"],
    ["403", { status: 403, json: { code: "FORBIDDEN", message: "No write access" } }, "No write access"],
    ["404", notFound, "Contact not found"],
    ["409", changed, says.contactsChangedMeanwhile],
    ["500", failedAfterwards, "Failed to load merged contact"],
  ] as const)
    test(`a merge answered with ${name} says so and keeps the pair`, async () => {
      const { press, shows } = await review(lists["three pairs"], { merge: () => answer });
      await press(says.merge);
      await shows("1 of 3", sentence);
      expect(attempts).toBe(1);
    });

  // The merge happened, and only its answer is missing: whichever read or answer says so first settles it, for good.
  for (const [size, list] of Object.entries(lists))
    for (const [first, sentence] of [
      [timeout, says.mergeUnclear],
      // Contacts merged them and failed only afterwards
      [failedAfterwards, "Failed to load merged contact"],
      [undefined, says.mergeUnclear],
    ] as const)
      for (const settledBy of [
        "the read after it",
        "a read that got lost first",
        "a second try with 404",
        "a second try with 409",
      ] as const)
        test(`a merge that worked is called one, ${size}, first ${first?.status ?? "nothing"}, settled by ${settledBy}`, async () => {
          const { closed, press, shows } = await review(list, {
            entries: merged,
            merge: (attempt) => {
              if (attempt > 1) return settledBy === "a second try with 404" ? notFound : changed;
              if (!settledBy.startsWith("a second")) server.left = list.slice(1);
              // the dialog reads twice after a try without an answer
              if (settledBy === "a read that got lost first") server.lost = 2;
              return first;
            },
          });
          await press(says.merge);
          if (settledBy === "a read that got lost first") {
            await shows(`1 of ${list.length}`, `${sentence}${says.retryReload}`);
            await press(says.retryReload);
          } else if (settledBy !== "the read after it") {
            await shows(`1 of ${list.length}`, sentence);
            server.left = list.slice(1);
            await press(says.merge);
          }
          if (list.length > 1) return shows("2 of 3", says.contactsMerged);
          // nothing is left to ask: the dialog closes, and the page says what happened
          await until(() => dom.document.querySelector('[data-slot="foot"] [aria-busy="true"]') === null);
          jest.advanceTimersByTime(1000);
          await until(() => closed.length > 0);
          expect(closed).toEqual(["merged"]);
        });

  // A pair also leaves the list when somebody else deletes or changes one of its entries, and a second try then gets the
  // 404 of a merge that was made. Only the entries themselves tell the two apart.
  const meanwhile: Record<string, { entries: Entries; sentence: string; second?: Contact }> = {
    "the other entry was deleted": { entries: { Keep01: kept, Gone01: null }, sentence: says.mergeOvertaken },
    "the entry that stays was deleted": { entries: { Keep01: null, Gone01: other }, sentence: says.mergeOvertaken },
    "the other entry was changed": {
      entries: { Keep01: kept, Gone01: { ...other, emails: [], updatedAt: later } },
      sentence: says.mergeOvertaken,
    },
    "both entries were deleted": { entries: { Keep01: null, Gone01: null }, sentence: says.mergeUnclear },
    "one was deleted and the other changed": {
      entries: { Keep01: { ...kept, updatedAt: later }, Gone01: null },
      sentence: says.mergeUnclear,
    },
    // a merge would look the same, and nothing tells them apart
    "one was deleted that had nothing to hand over, and the other changed": {
      entries: { Keep01: { ...kept, updatedAt: later }, Gone01: null },
      sentence: says.mergeUnclear,
      second: { ...other, phones: [] },
    },
    "the entries cannot be read": { entries: {}, sentence: says.mergeUnclear },
  };
  for (const [name, { entries, sentence, second = other }] of Object.entries(meanwhile))
    for (const [size, [, ...rest]] of Object.entries(lists))
      for (const seenBy of ["the next try", "the read after the first"] as const)
        test(`a merge that was not made is not called one: ${name}, ${size}, seen by ${seenBy}`, async () => {
          const { closed, press, shows } = await review([{ ...pair, second }, ...rest], {
            entries,
            merge: (attempt) => {
              if (seenBy === "the read after the first") server.left = rest;
              return attempt > 1 ? notFound : timeout;
            },
          });
          await press(says.merge);
          if (seenBy === "the next try") {
            await shows(`1 of ${rest.length + 1}`, says.mergeUnclear);
            server.left = rest;
            await press(says.merge);
          }
          // the pair is gone and does not count as decided
          await shows(rest.length > 0 ? "1 of 2" : says.noDuplicatesFound, sentence);
          jest.advanceTimersByTime(5000);
          await turns(20);
          expect(closed).toEqual([]);
          if (rest.length > 0) return;
          await press(says.close);
          await until(() => closed.length > 0);
          // the page reads its list again, but does not say that they were merged
          expect(closed).toEqual(["unclear"]);
        });

  // the dialog cannot be closed while it reads, so a read that never gets an answer has to end by itself
  for (const held of ["the list", "an entry"] as const)
    test(`${held} that is never read again after a merge leaves the dialog free to close`, async () => {
      const limits: AbortController[] = [];
      const timeoutSignal = AbortSignal.timeout;
      AbortSignal.timeout = () => {
        const controller = new AbortController();
        limits.push(controller);
        return controller.signal;
      };
      try {
        let tried = false;
        let asked = 0;
        const { closed, press, shows } = await review(lists["one pair"], {
          entries: merged,
          merge: () => {
            tried = true;
            if (held === "an entry") server.left = [];
            return timeout;
          },
        });
        const answered = globalThis.fetch;
        globalThis.fetch = Object.assign(
          async (input: RequestInfo | URL, init?: RequestInit) => {
            const request = input instanceof Request ? input : new Request(new URL(String(input), "http://localhost"), init);
            const path = new URL(request.url).pathname;
            const hangs = held === "the list" ? path.endsWith("/duplicates") : /\/contacts\/(Keep|Gone)01$/.test(path);
            if (!tried || !hangs) return answered(input, init);
            // as WebKit leaves an aborted `fetch` now and then: neither answered nor failed
            asked += 1;
            return new Promise<Response>(() => {});
          },
          { preconnect: previousFetch.preconnect },
        );
        await press(says.merge);
        const dialog = () => dom.document.querySelector('[role="dialog"]');
        const runOut = async (reads: number) => {
          // the reads of the list, or of both entries, and only then their limit
          await until(() => asked >= reads * (held === "the list" ? 1 : 2));
          for (const limit of limits) limit.abort(new DOMException("The time ran out", "TimeoutError"));
          await turns(20);
        };
        // the dialog reads twice after a try without an answer
        await runOut(1);
        await runOut(2);
        if (held === "the list") await shows("1 of 1", `${says.mergeUnclear}${says.retryReload}`);
        else await until(() => dialog()!.textContent!.includes(says.mergeUnclear));
        await until(() => dialog()!.querySelector('[data-slot="foot"] [aria-busy="true"]') === null);
        jest.advanceTimersByTime(1000);
        // the pair still stands there with the close button of the head; without a pair the foot has one
        if (held === "the list") dialog()!.querySelector<HTMLButtonElement>('button[aria-label="Close"]')!.click();
        else await press(says.close);
        await until(() => closed.length > 0);
        expect(closed).toEqual(["unclear"]);
      } finally {
        AbortSignal.timeout = timeoutSignal;
      }
    });

  for (const [name, answer] of [
    ["409", changed],
    ["maintenance", { status: 503, json: { code: "maintenance" } }],
  ] as const)
    test(`a list that is never read again after a merge refused with ${name} leaves the dialog free to close`, async () => {
      const limits: AbortController[] = [];
      const timeoutSignal = AbortSignal.timeout;
      AbortSignal.timeout = () => {
        const controller = new AbortController();
        limits.push(controller);
        return controller.signal;
      };
      try {
        const { closed, press, shows } = await review(lists["one pair"], { merge: () => answer });
        const answered = globalThis.fetch;
        let asked = 0;
        globalThis.fetch = Object.assign(
          async (input: RequestInfo | URL, init?: RequestInit) => {
            const request = input instanceof Request ? input : new Request(new URL(String(input), "http://localhost"), init);
            if (!new URL(request.url).pathname.endsWith("/duplicates")) return answered(input, init);
            asked += 1;
            return new Promise<Response>(() => {});
          },
          { preconnect: previousFetch.preconnect },
        );
        const refused = `${name === "409" ? says.contactsChangedMeanwhile : says.mergeContactsFailed}${says.retryReload}`;
        const runOut = async (read: number) => {
          await until(() => asked === read);
          for (const limit of limits) limit.abort(new DOMException("The time ran out", "TimeoutError"));
          await shows("1 of 1", refused);
        };
        await press(says.merge);
        await runOut(1);
        // the same for the read that "Retry reload" asks for
        await press(says.retryReload);
        await runOut(2);
        dom.document.querySelector<HTMLButtonElement>('[role="dialog"] button[aria-label="Close"]')!.click();
        await until(() => closed.length > 0);
        expect(closed).toEqual([undefined]);
      } finally {
        AbortSignal.timeout = timeoutSignal;
      }
    });
});
