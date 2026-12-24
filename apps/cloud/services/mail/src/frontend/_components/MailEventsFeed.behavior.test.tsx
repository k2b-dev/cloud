import { afterAll, afterEach, beforeAll, expect, setSystemTime, test } from "bun:test";
import { createComponent, createRoot } from "solid-js";
import { isServer, render } from "solid-js/web";
import { createDomTestHarness } from "../../../../../../../packages/ui/test/dom";
import { EMPTY_MAIL_EVENTS_FILTER, type MailEventsFilter, mailEventsHref } from "../../mail-events-route";
import type { MailActivityEvent } from "../../service/collaboration";
import type { MailEventsPage } from "../../service/workspace";

const settle = async () => {
  await Promise.resolve();
  await Bun.sleep(30);
};

const ME = "11111111-1111-4111-8111-111111111111";
const MIRA = "22222222-2222-4222-8222-222222222222";
const NOW = "2026-11-03T12:00:00.000Z";
const today = "2026-11-03T09:00:00.000Z";

const event = (id: string, overrides: Partial<MailActivityEvent> = {}): MailActivityEvent => ({
  id,
  conversationId: "Conv01",
  actor: { kind: "user", id: MIRA, displayName: "Mira Schulz", avatarHash: null },
  action: "conversation.comment_created",
  outcome: "confirmed",
  targetType: "comment",
  targetId: "Comm01",
  metadata: {},
  createdAt: today,
  conversationSubject: "Invoice 4711",
  assignees: null,
  ...overrides,
});

const page = (
  items: MailActivityEvent[],
  filter: MailEventsFilter = EMPTY_MAIL_EVENTS_FILTER,
  nextCursor: string | null = null,
): MailEventsPage => ({
  items,
  nextCursor,
  filter,
  people: [
    { id: ME, displayName: "Lea Brandt", avatarHash: null },
    { id: MIRA, displayName: "Mira Schulz", avatarHash: null },
  ],
});

const originalFetch = globalThis.fetch;
let dom: ReturnType<typeof createDomTestHarness>;
beforeAll(() => {
  setSystemTime(new Date(NOW));
  dom = createDomTestHarness();
  dom.document.documentElement.lang = "de";
});
afterAll(async () => {
  setSystemTime();
  await dom.cleanup();
});
afterEach(() => {
  globalThis.fetch = originalFetch;
});

const renderFeed = async (input: {
  page: MailEventsPage | null;
  error?: string | null;
  loading?: boolean;
  filter?: MailEventsFilter;
  selectedConversationId?: string | null;
}) => {
  const [{ createMailEventsFeed }, { LocaleProvider }, { default: MailEventsList }, { mailV2Messages }] = await Promise.all([
    import("./mail-event-pages"),
    import("@k2b/ui"),
    import("./v2/MailEventsListV2"),
    import("./v2/mail-v2-messages"),
  ]);
  const hrefs: string[] = [];
  const opened: Array<[string, string, string]> = [];
  let retries = 0;
  const { feed, disposeFeed } = createRoot((disposeFeed) => ({
    feed: createMailEventsFeed({ mailboxId: "Box001", page: () => input.page, failedMessage: () => "Failed" }),
    disposeFeed,
  }));
  const dispose = render(
    () =>
      createComponent(LocaleProvider, {
        locale: "de",
        get children() {
          return createComponent(MailEventsList, {
            text: mailV2Messages.resolve(["de"]).t,
            requestPath: mailEventsHref("/app/mail/Box001", { filter: input.filter ?? input.page?.filter ?? EMPTY_MAIL_EVENTS_FILTER }),
            feed,
            page: input.page,
            filter: input.filter ?? input.page?.filter ?? EMPTY_MAIL_EVENTS_FILTER,
            error: input.error ?? null,
            loading: input.loading ?? false,
            selectedConversationId: input.selectedConversationId ?? null,
            currentUserId: ME,
            dateConfig: { timeZone: "UTC", locale: "de" },
            localTags: [],
            onOpenHref: (href) => hrefs.push(href),
            onOpenConversation: async (nav, id, subject) => {
              opened.push([nav.href, id, subject]);
            },
            onRetry: () => {
              retries += 1;
            },
          });
        },
      }),
    dom.root,
  );
  await settle();
  const text = () => dom.root.textContent?.replace(/\s+/g, " ") ?? "";
  return {
    dom,
    hrefs,
    opened,
    retries: () => retries,
    text,
    rows: () => Array.from(dom.root.querySelectorAll<HTMLElement>('[data-k2-part="Digest.Entry"]')),
    cleanup: () => {
      dispose();
      disposeFeed();
      dom.root.replaceChildren();
    },
  };
};

test.skipIf(isServer)("lists events under their day, opens a conversation in place, and leaves events without one unlinked", async () => {
  const feed = await renderFeed({
    page: page([
      event("3", {
        actor: { kind: "user", id: MIRA, displayName: "Mira Schulz", avatarHash: "fixture-picture" },
        action: "message.sent",
        metadata: { result: "failed", intent: "reply" },
      }),
      event("2", { action: "draft.created", conversationId: null, conversationSubject: null }),
      event("1", {
        actor: { kind: "workflow", id: null, displayName: "Rechnungen", avatarHash: null },
        action: "conversation.local_tags_added",
      }),
    ]),
  });
  try {
    expect(feed.text()).toContain("Heute");
    expect(feed.dom.root.querySelectorAll(".k2-event")).toHaveLength(3);
    expect(feed.dom.root.querySelectorAll(".k2-event [title]")).toHaveLength(0);
    expect(feed.rows()[0]?.querySelector(".ti-alert-circle")).not.toBeNull();
    expect(feed.rows()[0]?.querySelector("img")?.getAttribute("src")).toBe(`/api/accounts/users/${MIRA}/avatar?rev=fixture-picture`);
    expect(feed.rows()[0]?.textContent).toContain("Details in der Unterhaltung.");
    expect(feed.rows()[1]?.querySelector("a")).toBeNull();
    expect(feed.rows()[2]?.querySelector(".k2-row-lead .ti-robot")).not.toBeNull();
    const link = feed.rows()[0]!.querySelector<HTMLAnchorElement>("a")!;
    expect(link.getAttribute("href")).toBe("/app/mail/Box001?view=events&conversation=Conv01");
    link.click();
    await settle();
    expect(feed.opened).toEqual([["/app/mail/Box001?view=events&conversation=Conv01", "Conv01", "Invoice 4711"]]);
    // A modified click keeps the link for a new tab.
    link.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, metaKey: true }));
    await settle();
    expect(feed.opened).toHaveLength(1);
  } finally {
    feed.cleanup();
  }
});

test.skipIf(isServer)("shows the empty, filtered empty, loading and error states in the feed's place", async () => {
  const empty = await renderFeed({ page: page([]) });
  try {
    expect(empty.text()).toContain("Sobald jemand zuweist, sendet oder erledigt, steht es hier.");
  } finally {
    empty.cleanup();
  }
  const none = await renderFeed({ page: page([], { kind: "sent", actorId: null, mine: true }) });
  try {
    expect(none.text()).toContain("Kein Ereignis passt zu diesem Filter. Du kannst den Filter zurücksetzen.");
    none.dom.root.querySelector<HTMLButtonElement>('[data-k2-part="Empty"] button')!.click();
    await settle();
    expect(none.hrefs.at(-1)).toBe("/app/mail/Box001?view=events");
  } finally {
    none.cleanup();
  }
  const loading = await renderFeed({ page: page([event("1")]), loading: true });
  try {
    expect(loading.dom.root.querySelector("[role='status']")).not.toBeNull();
    expect(loading.dom.root.querySelectorAll('[data-k2-part="Loading"] [data-timeline]')).toHaveLength(6);
    expect(loading.rows()).toHaveLength(0);
  } finally {
    loading.cleanup();
  }
  const failed = await renderFeed({ page: null, error: "Keine Berechtigung" });
  try {
    const alert = failed.dom.root.querySelector("[role='alert']");
    expect(alert?.querySelector(".k2-state-title")).toBeNull();
    expect(alert?.textContent).toContain("Die Ereignisse konnten nicht geladen werden. Erneut versuchen");
    Array.from(failed.dom.root.querySelectorAll<HTMLButtonElement>("button"))
      .find((button) => button.textContent?.trim() === "Erneut versuchen")!
      .click();
    expect(failed.retries()).toBe(1);
  } finally {
    failed.cleanup();
  }
});

test.skipIf(isServer)("loads older events with the feed's filter, and a failed load keeps what is shown", async () => {
  const requests: string[] = [];
  let fail = true;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    requests.push(String(input instanceof Request ? input.url : input));
    if (fail)
      return new Response(JSON.stringify({ error: "Unavailable" }), { status: 503, headers: { "content-type": "application/json" } });
    return new Response(
      JSON.stringify({ items: [event("1", { id: "1", conversationId: "Conv09", conversationSubject: "Older" })], nextCursor: null }),
      {
        headers: { "content-type": "application/json" },
      },
    );
  }) as typeof fetch;
  const feed = await renderFeed({ page: page([event("5")], { kind: "comment", actorId: null, mine: false }, "cursor-5") });
  try {
    // The list's end is within reach of a short list, so the next page loads by itself.
    const more = () => feed.dom.root.querySelector<HTMLButtonElement>('[data-k2-part="Band"] button');
    more()!.click();
    await settle();
    expect(requests).toHaveLength(1);
    expect(new URL(requests[0]!, "http://localhost").searchParams.get("kind")).toBe("comment");
    expect(new URL(requests[0]!, "http://localhost").searchParams.get("cursor")).toBe("cursor-5");
    expect(feed.rows()).toHaveLength(1);
    expect(feed.dom.root.querySelector('[data-k2-part="Notice"]')?.textContent).toContain(
      "Ältere Ereignisse konnten nicht geladen werden.",
    );
    // A failed page waits for the reader instead of asking again.
    expect(requests).toHaveLength(1);
    fail = false;
    Array.from(feed.dom.root.querySelectorAll<HTMLButtonElement>("button"))
      .find((button) => button.textContent?.trim() === "Erneut versuchen")!
      .click();
    await settle();
    expect(feed.rows().map((row) => row.querySelector("a")?.getAttribute("href")?.split("conversation=").at(-1))).toEqual([
      "Conv01",
      "Conv09",
    ]);
    expect(more()).toBeNull();
    // Day headings come from the list itself: one per day, also for the page that loaded later.
    expect(feed.dom.root.querySelectorAll(".k2-digest > .k2-list-group").length).toBeGreaterThan(0);
  } finally {
    feed.cleanup();
  }
});

test.skipIf(isServer)("marks the open conversation across day groups without selecting neighbours", async () => {
  const feed = await renderFeed({
    selectedConversationId: "Conv01",
    page: page([
      event("5"),
      event("4", { action: "message.sent", metadata: { result: "sent", intent: "reply" } }),
      event("3", { action: "draft.created" }),
      event("2", { conversationId: "Conv02", conversationSubject: "Return label" }),
      event("1", { createdAt: "2026-11-02T09:00:00.000Z" }),
    ]),
  });
  try {
    expect(feed.rows().map((row) => !!row.querySelector("[data-selected]"))).toEqual([true, true, true, false, true]);
  } finally {
    feed.cleanup();
  }
});
