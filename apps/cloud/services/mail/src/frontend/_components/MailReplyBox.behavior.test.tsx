import { afterEach, beforeEach, describe, expect, type Mock, spyOn, test } from "bun:test";
import { type Accessor, createSignal } from "solid-js";
import { delegateEvents, isServer, render } from "solid-js/web";
import { createDomTestHarness, type DomTestHarness } from "../../../../../../../packages/ui/test/dom";
import type { ConversationDraftSummary, MailDraft, MailDraftSeed, SenderIdentity } from "../../contracts";
import type { MessageDetail } from "../../service/messages";
import type { MailComposerHost, MailInlineDraftControls } from "./MailComposer";
import type { MailReplyBoxApi } from "./MailReplyBox";
import type { MailReplyFrame } from "./mail-reply-frame";

const now = "2026-11-12T10:00:00.000Z";
const message: MessageDetail = {
  id: "Msg001",
  subject: "Workbench",
  messageId: "<workbench@example.test>",
  internalDate: now,
  sentAt: now,
  from: [{ name: "Mara Lindqvist", address: "mara@example.test" }],
  to: [{ name: null, address: "shop@example.test" }],
  preview: "",
  hasAttachments: false,
  replyTo: [],
  cc: [],
  flags: [],
  keywords: [],
  hydrationStatus: "complete",
  attachmentsState: "complete",
  remoteAvailable: true,
  folderId: "Fold01",
  deletedOnServer: false,
  contentType: "text/plain",
  sizeBytes: 64,
  plainText: "Hello",
  sanitizedHtml: null,
  forwardText: "",
  selectedHeaders: {},
  sourceAvailable: false,
  mailingList: null,
  remoteContent: { imageIds: [], allowedByRule: false, allowRules: [], sender: "mara@example.test", domain: "example.test" },
  delivery: null,
  attachments: [],
};
const identity = {
  id: "Send01",
  mailboxId: "Box001",
  label: "Shop",
  displayName: "Shop",
  fromAddress: "shop@example.test",
  isDefault: true,
  status: "verified",
} as SenderIdentity;
const draft = (overrides: Partial<MailDraft> = {}): MailDraft =>
  ({
    id: "Draft1",
    mailboxId: "Box001",
    conversationId: "Conv01",
    intent: "reply",
    sourceMessageId: "Msg001",
    senderIdentityId: "Send01",
    to: [{ name: "Mara Lindqvist", address: "mara@example.test" }],
    cc: [],
    bcc: [],
    subject: "Re: Workbench",
    body: "Reply text",
    revision: 3,
    state: "draft",
    attachments: [],
    suggestion: false,
    consolidatedCount: 0,
    ...overrides,
  }) as MailDraft;
const summary = (overrides: Partial<ConversationDraftSummary> = {}): ConversationDraftSummary => ({
  id: "Draft1",
  intent: "reply",
  subject: "Re: Workbench",
  updatedAt: now,
  suggestion: false,
  bodyPreview: "Reply text",
  createdByDisplayName: "Jule",
  ...overrides,
});

const waitFor = async (condition: () => boolean) => {
  // Bounded by the test's own timeout.
  while (!condition()) await Bun.sleep(5);
};

describe("MailReplyBox", () => {
  if (isServer) {
    test.skip("runs in the dedicated browser-conditions test process", () => {});
    return;
  }
  const originalFetch = globalThis.fetch;
  let dom: DomTestHarness;
  let dispose = () => {};
  let requests: Array<{ method: string; path: string; body: unknown }>;
  let mounts: Array<{ host: MailComposerHost; initialDraft?: MailDraft; initialSeed?: MailDraftSeed; controls: MailInlineDraftControls }>;
  let composerMock: Mock<(...args: never[]) => unknown> | undefined;
  /** What the fake composer holds as typed text. */
  let typed = "";
  /** How many of the next replies cannot be prepared. */
  let seedFailures = 0;
  /** Holds the answer to a request back; the test lets it go, with another answer if it wants. */
  let gate: ((path: string, intent: string | undefined) => Promise<Response | undefined> | undefined) | undefined;
  /** The composer has its editor. Until then the first field keeps what is typed. */
  let editorReady: Accessor<boolean> = () => true;
  let commentFailure: { status: number; message: string } | "offline" | null = null;
  let mailbox = 0;

  const posts = (suffix: string) => requests.filter((request) => request.method === "POST" && request.path.endsWith(suffix));
  const _controls = () => mounts.at(-1)!.controls;
  const host = () => mounts.at(-1)!.host;

  beforeEach(async () => {
    dom = createDomTestHarness();
    delegateEvents(["click", "keydown", "input"]);
    requests = [];
    mounts = [];
    typed = "";
    commentFailure = null;
    seedFailures = 0;
    gate = undefined;
    editorReady = () => true;
    mailbox += 1;
    Object.defineProperty(globalThis, "localStorage", { configurable: true, value: dom.window.localStorage });
    const composer = await import("./MailComposer");
    composerMock = spyOn(composer, "default").mockImplementation(((props: {
      host: MailComposerHost;
      initialDraft?: MailDraft;
      initialSeed?: MailDraftSeed;
    }) => {
      const fake: MailInlineDraftControls = {
        collapse: spyOn({ fn: async () => props.host.leave("closed") }, "fn"),
        send: spyOn({ fn: () => undefined }, "fn"),
        sendAt: spyOn({ fn: (_at: string) => undefined }, "fn"),
        focusText: spyOn({ fn: () => undefined }, "fn"),
        selection: () => undefined,
        ready: () => editorReady(),
        text: () => typed,
        changed: () => typed !== "",
        appendText: spyOn({ fn: (_text: string) => undefined }, "fn"),
        takeOver: spyOn(
          {
            fn: (field: HTMLTextAreaElement, _focus: boolean) => {
              typed = field.value + typed;
            },
          },
          "fn",
        ),
        quoteText: spyOn({ fn: (_text: string) => undefined }, "fn"),
        release: spyOn({ fn: async () => undefined }, "fn"),
        forgetLocal: spyOn({ fn: () => undefined }, "fn"),
        settleMaterialization: async () => undefined,
      };
      props.host.register(fake);
      mounts.push({ host: props.host, initialDraft: props.initialDraft, initialSeed: props.initialSeed, controls: fake });
      return (
        <section data-mail-reply-box="mail" data-test-draft={props.initialDraft?.id ?? "seed"}>
          {props.host.box?.banner?.()}
          {props.host.box?.modeMenu()}
        </section>
      );
    }) as never) as never;
    globalThis.fetch = Object.assign(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const request = input instanceof Request ? input : new Request(new URL(String(input), "http://localhost"), init);
        const path = new URL(request.url).pathname;
        const raw = request.method === "GET" ? "" : await request.text();
        const body: unknown = raw ? JSON.parse(raw) : null;
        requests.push({ method: request.method, path, body });
        const intent = (body as { origin?: { input: { intent: string } } } | null)?.origin?.input.intent;
        const instead = await gate?.(path, intent);
        if (instead) return instead;
        if (path.endsWith("/draft-seeds")) {
          if (seedFailures-- > 0) return Response.json({ message: "Not now" }, { status: 503 });
          const input = (body as { origin: { input: { intent: string; sourceMessageId: string; body: string } } }).origin.input;
          return Response.json({
            id: `seed-${input.intent}`,
            mailboxId: "Box001",
            conversationId: "Conv01",
            intent: input.intent,
            sourceMessageId: input.sourceMessageId,
            content: { body: input.body },
            attachments: [],
            origin: { kind: "compose", input },
            createdAt: now,
          });
        }
        if (/\/drafts\/Draft\d$/.test(path)) return Response.json(draft({ id: path.split("/").at(-1)! }));
        if (path.endsWith("/attachment-uploads")) return Response.json([]);
        if (path.endsWith("/intent")) {
          const intent = (body as { intent: MailDraft["intent"] }).intent;
          return Response.json(draft({ intent, revision: 4, to: [] }));
        }
        if (path.endsWith("/consolidation/acknowledge")) return Response.json(draft({ consolidatedCount: 0 }));
        if (path.endsWith("/cancel")) return Response.json({ draftId: "Draft2" });
        if (path.endsWith("/comments")) {
          if (commentFailure === "offline") {
            Object.defineProperty(dom.window.navigator, "onLine", { configurable: true, value: false });
            throw new TypeError("Failed to fetch");
          }
          if (commentFailure) return Response.json({ message: commentFailure.message }, { status: commentFailure.status });
          return Response.json({ id: "Note01", conversationId: "Conv01", body: (body as { body: string }).body });
        }
        return Response.json([]);
      },
      { preconnect: originalFetch.preconnect },
    );
  });
  afterEach(() => {
    dispose();
    composerMock?.mockRestore();
    globalThis.fetch = originalFetch;
    Reflect.deleteProperty(dom.window.navigator, "onLine");
    Reflect.deleteProperty(globalThis, "localStorage");
    dom.cleanup();
  });

  const mount = async (
    options: {
      onRegister?: (api: MailReplyBoxApi) => void;
      canReplyAll?: boolean;
      drafts?: () => ConversationDraftSummary[];
      messages?: () => MessageDetail[];
      onReconcile?: () => Promise<void>;
      frame?: MailReplyFrame;
    } = {},
  ) => {
    const [{ default: MailReplyBox }, { LocaleProvider }] = await Promise.all([import("./MailReplyBox"), import("@k2b/ui")]);
    let api: MailReplyBoxApi | undefined;
    const reconciles: number[] = [];
    dispose = render(
      () => (
        <LocaleProvider locale="en">
          <MailReplyBox
            mailboxId={`Box${mailbox}`}
            conversationId="Conv01"
            subject="Workbench"
            messages={options.messages?.() ?? [message]}
            conversationDrafts={options.drafts?.() ?? []}
            identities={[identity]}
            canReplyAll={options.canReplyAll ?? true}
            customerName="Mara Lindqvist"
            currentUserId="Usr001"
            currentUserEmail={null}
            dateConfig={{ locale: "en", timeZone: "Europe/Berlin" }}
            canAdmin={false}
            mailboxRecipientSuggestions={true}
            calendarIntegrationAvailable={false}
            liveDictation={false}
            returnHref="/app/mail/Box001"
            messageSource={() => null}
            frame={options.frame}
            createNote={async (text, failed) => {
              const response = await fetch(`/api/mail/mailboxes/Box001/conversations/Conv01/comments`, {
                method: "POST",
                body: JSON.stringify({ body: text }),
              });
              if (!response.ok) throw new Error(((await response.json()) as { message?: string }).message ?? failed);
              return response.json();
            }}
            onReconcile={async () => {
              reconciles.push(performance.now());
              await options.onReconcile?.();
            }}
            onExplainSenderUnavailable={() => undefined}
            register={(next) => {
              api = next;
              options.onRegister?.(next);
            }}
          />
        </LocaleProvider>
      ),
      dom.root,
    );
    await waitFor(() => mounts.length > 0);
    return { api: () => api!, reconciles };
  };
  const chooseMode = async (label: string) => {
    dom.root.querySelector<HTMLButtonElement>("[data-mail-reply-mode]")!.click();
    await waitFor(() =>
      Array.from(dom.document.querySelectorAll('[role="menuitemradio"]')).some((item) => item.textContent?.includes(label)),
    );
    Array.from(dom.document.querySelectorAll<HTMLElement>('[role="menuitemradio"]'))
      .find((item) => item.textContent?.includes(label))!
      .click();
  };
  const noteField = () => dom.root.querySelector<HTMLTextAreaElement>("[data-mail-reply-box='note'] textarea")!;
  const writeNote = (text: string) => {
    noteField().value = text;
    noteField().dispatchEvent(new Event("input", { bubbles: true }));
  };
  const modEnter = (target: Element) =>
    target.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true, cancelable: true }));
  /** No draft write of any kind, and no send. */
  const noDraftWrites = () =>
    requests.filter(
      (request) =>
        request.method !== "GET" &&
        (request.path.includes("/drafts") || request.path.endsWith("/commands") || request.path.includes("/materialize")),
    );
  const noSend = () => {
    for (const mounted of mounts) {
      expect(mounted.controls.send).not.toHaveBeenCalled();
      expect(mounted.controls.sendAt).not.toHaveBeenCalled();
      expect(mounted.controls.appendText).not.toHaveBeenCalled();
    }
  };

  test("Try again asks for the same message, the same way of answering and the same quote, also when a newer message came", async () => {
    const older = { ...message, id: "Msg000", cc: [{ name: null, address: "copy@example.test" }] };
    const newer = { ...message, id: "Msg999" };
    for (const [intent, quote] of [
      ["reply", undefined],
      ["reply_all", undefined],
      ["reply", "Selected words"],
    ] as const) {
      const [messages, setMessages] = createSignal([older, message]);
      const { api } = await mount({ messages });
      expect(mounts.at(-1)!.initialSeed?.sourceMessageId).toBe(message.id);
      const before = mounts.length;
      seedFailures = 1;
      api().open(intent, { message: older, quote });
      const retry = () => [...dom.root.querySelectorAll("button")].find((button) => button.textContent?.trim() === "Try again");
      await waitFor(() => Boolean(retry()));
      setMessages([older, message, newer]);
      await Bun.sleep(30);
      retry()!.click();
      await waitFor(() => mounts.length > before);
      const { initialSeed, controls } = mounts.at(-1)!;
      expect({ intent: initialSeed?.intent, source: initialSeed?.sourceMessageId }).toEqual({ intent, source: older.id });
      if (quote) await waitFor(() => (controls.quoteText as Mock<(text: string) => void>).mock.calls.length > 0);
      expect((controls.quoteText as Mock<(text: string) => void>).mock.calls.flat()).toEqual(quote ? [quote] : []);
      dispose();
      mounts = [];
    }
  });

  test("opening a conversation without a reply draft prepares a seed and creates no draft", async () => {
    await mount();
    expect(mounts[0]!.initialSeed?.intent).toBe("reply");
    expect(mounts[0]!.host.box?.autofocus).toBe(false);
    await Bun.sleep(30);
    expect(posts("/draft-seeds")).toHaveLength(1);
    expect(noDraftWrites()).toEqual([]);
  });

  test("reply all uses the picked message, and a typed reply cannot silently change its source", async () => {
    const { api } = await mount({ canReplyAll: false });
    api().open("reply_all", { message: { ...message, id: "Msg002", cc: [{ name: null, address: "copy@example.test" }] } });
    await waitFor(() => mounts.length === 2);
    expect(posts("/draft-seeds")[1]!.body).toMatchObject({ origin: { input: { intent: "reply_all", sourceMessageId: "Msg002" } } });
    typed = "Keep these words";
    api().open("reply", { message: { ...message, id: "Msg003" } });
    await Bun.sleep(20);
    expect(posts("/draft-seeds")).toHaveLength(2);
    expect(mounts[1]!.controls.text()).toBe(typed);
  });
  test("a reply quotes the message it answers by default; a quoted selection goes in the text instead, never both", async () => {
    const { api } = await mount();
    await waitFor(() => posts("/draft-seeds").length === 1);
    expect(posts("/draft-seeds")[0]!.body).toMatchObject({
      origin: { input: { quoteSource: { locale: "en", timeZone: "Europe/Berlin" } } },
    });
    api().open("reply", { message: { ...message, id: "Msg002" }, quote: "> The van only fits twelve chairs." });
    await waitFor(() => posts("/draft-seeds").length === 2);
    expect(posts("/draft-seeds")[1]!.body).toMatchObject({ origin: { input: { quoteSource: null } } });
    await waitFor(() => mounts.length === 2 && (mounts[1]!.controls.quoteText as Mock<(text: string) => void>).mock.calls.length === 1);
    expect(mounts[1]!.controls.quoteText).toHaveBeenCalledWith("> The van only fits twelve chairs.");
    expect(mounts[1]!.controls.appendText).not.toHaveBeenCalled();
  });

  test("an arrow used before the draft loads compares the actual source first", async () => {
    const { api } = await mount({ drafts: () => [summary({ intent: "reply" })], onRegister: (box) => box.open("reply", { message }) });
    expect(mounts[0]!.initialDraft?.id).toBe("Draft1");
    expect(dom.root.querySelector("[data-mail-reply-switch-failed]")).toBeNull();
    api().open("reply", { message: { ...message, id: "Msg002" } });
    expect(dom.root.querySelector("[data-mail-reply-switch-failed]")?.textContent).toContain("another message");
    expect(posts("/draft-seeds")).toHaveLength(0);
  });

  test("forward beside a message keeps a reply draft a reply and says why; the box's own choice still switches", async () => {
    const { api } = await mount({ drafts: () => [summary({ intent: "reply" })] });
    api().open("forward", { message, window: true });
    await waitFor(() => Boolean(dom.root.querySelector("[data-mail-reply-switch-failed]")));
    expect(dom.root.querySelector("[data-mail-reply-switch-failed]")!.textContent).toContain("already has a reply as a draft");
    expect(posts("/intent")).toEqual([]);
    expect(noDraftWrites()).toEqual([]);
    expect(mounts).toHaveLength(1);
    // Reply to the same message goes on with the draft, and the reason leaves.
    api().open("reply", { message });
    expect(dom.root.querySelector("[data-mail-reply-switch-failed]")).toBeNull();
    await chooseMode("Forward");
    await waitFor(() => posts("/intent").length === 1);
  });

  /** Lets a test decide when, and whether, the server answers with the draft. */
  const holdDraft = () => {
    const answer = globalThis.fetch;
    const held = Promise.withResolvers<Response | undefined>();
    globalThis.fetch = Object.assign(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(input instanceof Request ? input.url : String(input), "http://localhost");
        const instead = url.pathname.endsWith("/drafts/Draft1") ? await held.promise : undefined;
        return instead?.clone() ?? answer(input, init);
      },
      { preconnect: answer.preconnect },
    );
    return held;
  };

  test("an arrow of another message, used before the draft loads, says that the draft answers another one", async () => {
    await mount({
      drafts: () => [summary()],
      onRegister: (box) => box.open("reply", { message: { ...message, id: "Msg002" } }),
    });
    await waitFor(() => Boolean(dom.root.querySelector("[data-mail-reply-switch-failed]")));
    expect(dom.root.querySelector("[data-mail-reply-switch-failed]")!.textContent).toContain("another message");
    expect(mounts).toHaveLength(1);
    expect(noDraftWrites()).toEqual([]);
  });

  test("a note chosen while the draft loads stays a note, whatever arrow was used before", async () => {
    const held = holdDraft();
    let annotate: (() => void) | undefined;
    const mounted = mount({
      drafts: () => [summary()],
      frame: {
        render: () => null,
        placeholder: () => "",
        modes: (state) => {
          annotate = state.annotate;
          return null;
        },
      },
      onRegister: (box) => box.open("reply", { message: { ...message, id: "Msg002" } }),
    });
    await waitFor(() => Boolean(annotate));
    annotate!();
    held.resolve(undefined);
    await mounted;
    await Bun.sleep(20);
    expect(dom.root.querySelector("[data-mail-reply-box='note'] textarea")).not.toBeNull();
    expect(dom.root.querySelector("[data-mail-reply-switch-failed]")).toBeNull();
  });

  describe("on a phone, where the text of the message comes first", () => {
    const phone = (over: Partial<NonNullable<MailReplyFrame["afterText"]>> = {}): MailReplyFrame => ({
      render: () => null,
      placeholder: () => "",
      afterText: {
        applies: () => true,
        opened: () => false,
        textStands: () => false,
        around: (field) => <div data-first-field>{field}</div>,
        ...over,
      },
    });
    const field = () => dom.root.querySelector<HTMLTextAreaElement>("[data-first-field] textarea");
    const write = (text: string) => {
      field()!.value = text;
      field()!.dispatchEvent(new Event("input", { bubbles: true }));
    };
    /** Mounts the box and gives it time in which it would have set up an editor that does not wait. */
    const mountWaiting = async (options: Parameters<typeof mount>[0]) => {
      let api: MailReplyBoxApi | undefined;
      const mounted = mount({ ...options, onRegister: (box) => (api = box) });
      await waitFor(() => Boolean(api));
      await Bun.sleep(100);
      return { api: api!, mounted };
    };

    test("the editor waits for the text", async () => {
      const [stands, setStands] = createSignal(false);
      const { mounted } = await mountWaiting({ frame: phone({ textStands: stands }) });
      expect(requests).toEqual([]);
      setStands(true);
      await mounted;
      expect(posts("/draft-seeds")).toHaveLength(1);
      expect(mounts).toHaveLength(1);
    });

    test("a stored reply, an open box and a layout that shows the box do not wait", async () => {
      await mount({ frame: phone(), drafts: () => [summary()] });
      expect(mounts[0]!.initialDraft?.id).toBe("Draft1");
      dispose();
      await mount({ frame: phone({ opened: () => true }) });
      dispose();
      await mount({ frame: phone({ applies: () => false }) });
    });

    test("a reply that a colleague begins meanwhile ends the wait", async () => {
      const [drafts, setDrafts] = createSignal<ConversationDraftSummary[]>([]);
      const { mounted } = await mountWaiting({ frame: phone(), drafts });
      expect(mounts).toHaveLength(0);
      setDrafts([summary()]);
      await mounted;
      expect(mounts[0]!.initialDraft?.id).toBe("Draft1");
      expect(posts("/draft-seeds")).toHaveLength(0);
    });

    test("a reply that is still being saved shows as soon as its draft exists", async () => {
      const { keepClosingReply } = await import("./mail-reply-box");
      const saved = Promise.withResolvers<string | null>();
      keepClosingReply(`Box${mailbox}`, "Conv01", saved.promise);
      const { mounted } = await mountWaiting({ frame: phone() });
      saved.resolve("Draft1");
      await mounted;
      expect(mounts[0]!.initialDraft?.id).toBe("Draft1");
    });

    test("Reply gives a field within the call, and the editor takes its words once", async () => {
      const { api, mounted } = await mountWaiting({ frame: phone() });
      api.open("reply");
      expect(dom.document.activeElement === field()).toBe(true);
      write("Hello Mara");
      await mounted;
      expect(field()).toBeNull();
      expect(typed).toBe("Hello Mara");
      expect(posts("/draft-seeds")).toHaveLength(1);
      expect(mounts[0]!.controls.appendText).not.toHaveBeenCalled();
      expect(localStorage.getItem(`cloud:user:Usr001:mail:reply-box:Box${mailbox}:Conv01:pending`)).toBeNull();
    });

    test("the caret goes to the editor from any button, not from another field or a note", async () => {
      const several = { ...message, cc: [{ name: null, address: "copy@example.test" }] };
      for (const [mode, place, focus] of [
        ["reply", "button", true],
        ["reply_all", "button", true],
        ["reply", "input", false],
      ] as const) {
        const { api, mounted } = await mountWaiting({ frame: phone(), canReplyAll: true });
        api.open(mode, mode === "reply_all" ? { message: several } : {});
        write("Hello Mara");
        const other = dom.document.body.appendChild(dom.document.createElement(place));
        other.focus();
        await mounted;
        expect(mounts.at(-1)!.initialSeed?.intent).toBe(mode);
        expect(mounts.at(-1)!.controls.takeOver).toHaveBeenCalledWith(expect.anything(), focus);
        other.remove();
        dispose();
        mounts = [];
        typed = "";
      }
      const { api, mounted } = await mountWaiting({ frame: phone() });
      api.open("reply");
      write("Hello Mara");
      api.open("note");
      await mounted;
      expect(mounts[0]!.controls.takeOver).toHaveBeenCalledWith(expect.anything(), false);
      expect(typed).toBe("Hello Mara");
    });

    const older = { ...message, id: "Msg000", cc: [{ name: null, address: "copy@example.test" }] };
    const both = () => [older, message];
    const seeded = () => [mounts.at(-1)!.initialSeed?.intent, mounts.at(-1)!.initialSeed?.sourceMessageId];
    const notice = () => dom.root.querySelector("[data-first-field] [data-mail-reply-switch-failed]")?.textContent ?? "";
    const copies = () => JSON.parse(localStorage.getItem(`cloud:user:Usr001:mail:reply-box:Box${mailbox}:Conv01:meanwhile`) ?? "[]");
    const onDevice = () => JSON.stringify({ ...localStorage });

    test("a reply that was started keeps its words and its message, whatever is chosen on another message", async () => {
      for (const [mode, quote] of [
        ["reply", undefined],
        ["reply_all", undefined],
        ["forward", undefined],
        ["reply", "Selected words"],
      ] as const) {
        const { api, mounted } = await mountWaiting({ frame: phone(), messages: both });
        api.open("reply", { message: older });
        write("Only for Jan");
        api.open(mode, { message, quote, window: mode === "forward" });
        expect(field()?.value).toBe("Only for Jan");
        expect(notice()).toContain("The existing draft replies to another message");
        expect(onDevice()).not.toContain("Only for Jan");
        await mounted;
        expect({ mode, seeded: seeded(), typed }).toEqual({ mode, seeded: ["reply", "Msg000"], typed: "Only for Jan" });
        expect(mounts[0]!.controls.quoteText).not.toHaveBeenCalled();
        expect(posts("/draft-seeds")).toHaveLength(1);
        expect(copies()).toEqual([]);
        dispose();
        mounts = [];
        requests.length = 0;
        typed = "";
      }
    });

    test("without words, Reply on another message changes to it", async () => {
      const { api, mounted } = await mountWaiting({ frame: phone(), messages: both });
      api.open("reply", { message: older });
      write("  ");
      api.open("reply", { message });
      expect(notice()).toBe("");
      await mounted;
      expect(seeded()).toEqual(["reply", "Msg001"]);
    });

    test("another way of answering the same message takes the words along, once", async () => {
      for (const from of ["the message", "the reply"] as const) {
        const { api, mounted } = await mountWaiting({ frame: phone(), messages: both });
        api.open("reply", { message: older });
        write("Only for Jan");
        api.open("reply_all", from === "the message" ? { message: older } : {});
        await mounted;
        await waitFor(() => !field());
        expect({ from, seeded: seeded(), typed }).toEqual({ from, seeded: ["reply_all", "Msg000"], typed: "Only for Jan" });
        expect(mounts.at(-1)!.controls.appendText).not.toHaveBeenCalled();
        dispose();
        mounts = [];
        typed = "";
      }
    });

    test("words of a reply that could not be prepared stay in the field, for the same message on the next try", async () => {
      seedFailures = 1;
      const { api, mounted } = await mountWaiting({ frame: phone(), messages: both });
      api.open("reply_all", { message: older });
      write("Only for Jan");
      const retry = () => [...dom.root.querySelectorAll("button")].find((button) => button.textContent?.trim() === "Try again");
      await waitFor(() => Boolean(retry()));
      api.open("reply", { message });
      expect(field()?.value).toBe("Only for Jan");
      expect(onDevice()).not.toContain("Only for Jan");
      retry()!.click();
      await mounted;
      expect({ seeded: seeded(), typed }).toEqual({ seeded: ["reply_all", "Msg000"], typed: "Only for Jan" });
      expect(copies()).toEqual([]);
    });

    test("words that no editor took go with the box", async () => {
      const { api } = await mountWaiting({ frame: phone(), messages: both });
      api.open("reply", { message: older });
      write("Only for Jan");
      dispose();
      expect(onDevice()).not.toContain("Only for Jan");
      mounts = [];
      await mount({ messages: both });
      expect(seeded()).toEqual(["reply", "Msg001"]);
      expect(typed).toBe("");
      expect(copies()).toEqual([]);
    });

    test("a draft that takes the place never gets the words; they wait beside it", async () => {
      for (const way of ["opened here", "begun by a colleague"] as const) {
        const [drafts, setDrafts] = createSignal<ConversationDraftSummary[]>([]);
        const { api } = await mountWaiting({ frame: phone(), drafts });
        seedFailures = way === "opened here" ? 0 : 1;
        api.open("reply");
        write("Hello Mara");
        if (way === "opened here") api.openDraft("Draft1");
        else {
          const retry = () => [...dom.root.querySelectorAll("button")].find((button) => button.textContent?.trim() === "Try again");
          await waitFor(() => Boolean(retry()));
          setDrafts([summary()]);
          retry()!.click();
        }
        await waitFor(() => mounts.at(-1)?.initialDraft?.id === "Draft1");
        expect(field()).toBeNull();
        expect({ way, typed, copies: copies() }).toEqual({ way, typed: "", copies: ["Hello Mara"] });
        // Whoever is still typing must not write on in the draft.
        expect(host().box!.autofocus).toBe(false);
        dispose();
        mounts = [];
        localStorage.clear();
      }
    });

    test("a reply that is scheduled meanwhile takes the place, and the words wait for the next one", async () => {
      const scheduled = {
        ...message,
        id: "Msg002",
        delivery: {
          submissionId: "Sub002",
          draftId: "Draft2",
          state: "scheduled",
          scheduledAt: "2026-11-13T07:00:00.000Z",
          undoUntil: null,
          lastErrorCode: null,
        },
      } as MessageDetail;
      const [messages, setMessages] = createSignal<MessageDetail[]>([message]);
      const { api } = await mountWaiting({ frame: phone(), messages });
      api.open("reply");
      write("Hello Mara");
      setMessages([message, scheduled]);
      await waitFor(() => Boolean(dom.root.querySelector('[data-mail-reply-box="scheduled"]')));
      expect(field()).toBeNull();
      expect(copies()).toEqual(["Hello Mara"]);
    });

    // Something asked for earlier answers late. By then the box can belong to a reply to somebody else.
    describe("the last choice counts, not a late answer", () => {
      const newer = { ...message, id: "Msg002" };
      const withNewer = () => [message, newer];
      const open = () => phone({ opened: () => true });
      const forDraft = (id: string) => (path: string) => path.endsWith(`/drafts/${id}`);
      /** Holds the first request that fits; `asked` tells that it came. */
      const holdOne = (fits: (path: string, intent: string | undefined) => boolean) => {
        const answer = Promise.withResolvers<Response | undefined>();
        let asked = false;
        gate = (path, intent) => {
          if (asked || !fits(path, intent)) return undefined;
          asked = true;
          return answer.promise;
        };
        return { asked: () => asked, answer: answer.resolve };
      };
      /** Long enough for an answer that came to change the box. */
      const quiet = () => Bun.sleep(40);

      test("Reply all that is answered late does not take the words of a reply to another message", async () => {
        for (const outcome of ["answered first", "answered last", "failed", "with a quote"] as const) {
          const { api } = await mount({ frame: open(), messages: both });
          api().open("reply", { message: older });
          await waitFor(() => seeded()[1] === older.id);
          const all = holdOne((path, intent) => path.endsWith("/draft-seeds") && intent === "reply_all");
          api().open("reply_all", { message: older, quote: outcome === "with a quote" ? "Selected words" : undefined });
          await waitFor(all.asked);
          const team = Promise.withResolvers<undefined>();
          const held = gate!;
          gate = (path, intent) => held(path, intent) ?? (intent === "reply" ? team.promise : undefined);
          // The first tap replaces the untouched editor, the second one opens the field.
          api().open("reply", { message });
          api().open("reply", { message });
          write("Only for the team");
          const late = outcome === "failed" ? Response.json({ message: "Too late" }, { status: 503 }) : undefined;
          if (outcome === "answered last") {
            team.resolve(undefined);
            await waitFor(() => !field());
            all.answer(late);
          } else {
            all.answer(late);
            await quiet();
            expect({ outcome, field: field()?.value }).toEqual({ outcome, field: "Only for the team" });
            team.resolve(undefined);
            await waitFor(() => !field());
          }
          await quiet();
          expect({ outcome, seeded: seeded(), typed }).toEqual({ outcome, seeded: ["reply", "Msg001"], typed: "Only for the team" });
          expect(mounts.at(-1)!.controls.quoteText).not.toHaveBeenCalled();
          expect(dom.root.querySelector("[data-mail-reply-switch-failed]")).toBeNull();
          // The box is free again for the next choice.
          api().open("reply_all", { message });
          await waitFor(() => seeded()[0] === "reply_all");
          expect(seeded()).toEqual(["reply_all", "Msg001"]);
          dispose();
          mounts = [];
          typed = "";
        }
      });

      test("a second way of answering the same message counts at once, and the editor takes the caret and keeps its words", async () => {
        for (const last of ["reply", "forward"] as const) {
          const { api } = await mount({ frame: open(), messages: both });
          api().open("reply", { message: older });
          await waitFor(() => seeded()[1] === older.id);
          const all = holdOne((path, intent) => path.endsWith("/draft-seeds") && intent === "reply_all");
          api().open("reply_all", { message: older });
          await waitFor(all.asked);
          const { controls } = mounts.at(-1)!;
          const focused = (controls.focusText as Mock<() => void>).mock.calls.length;
          api().open(last, { message: older });
          if (last === "reply") expect(controls.focusText).toHaveBeenCalledTimes(focused + 1);
          typed = "Hello Jan";
          await waitFor(() => seeded()[0] === last);
          all.answer(undefined);
          await quiet();
          expect(mounts.map(({ initialSeed }) => initialSeed?.intent)).toEqual(["reply", "reply", ...(last === "forward" ? [last] : [])]);
          expect(seeded()[1]).toBe("Msg000");
          if (last === "forward") expect(mounts.at(-1)!.controls.appendText).toHaveBeenCalledWith("Hello Jan");
          else expect(typed).toBe("Hello Jan");
          dispose();
          mounts = [];
          typed = "";
        }
      });

      test("a second choice for a stored draft follows the change that is on its way, and the caret comes with it", async () => {
        const { api } = await mount({ frame: open(), drafts: () => [summary()] });
        const change = holdOne((path) => path.endsWith("/intent"));
        api().open("reply_all", { message });
        await waitFor(change.asked);
        const { controls } = mounts.at(-1)!;
        api().open("reply", { message });
        // The server changes the draft, so its old editor is given up. The caret comes with the changed draft.
        expect(controls.focusText).not.toHaveBeenCalled();
        change.answer(undefined);
        await waitFor(() => mounts.length === 2);
        await quiet();
        // No editor of the older choice stands in between, where words would be lost.
        expect(mounts).toHaveLength(2);
        expect(posts("/intent").map(({ body }) => (body as { intent: string }).intent)).toEqual(["reply_all", "reply"]);
        expect(mounts.at(-1)!.initialDraft?.intent).toBe("reply");
        expect(host().box!.autofocus).toBe(true);
      });

      test("Reply again before the editor takes input keeps the text that waits for it", async () => {
        const [ready, setReady] = createSignal(false);
        editorReady = ready;
        localStorage.setItem(`cloud:user:Usr001:mail:reply-box:Box${mailbox}:Conv01:pending`, "Kept from before");
        const { api } = await mount();
        api().open("reply", { message });
        setReady(true);
        await waitFor(() => (mounts[0]!.controls.appendText as Mock<(text: string) => void>).mock.calls.length > 0);
        expect(mounts[0]!.controls.appendText).toHaveBeenCalledWith("Kept from before");
      });

      test("no field opens while a draft that the list does not name is loading", async () => {
        const { keepClosingReply } = await import("./mail-reply-box");
        for (const way of ["saved on leaving", "opened here"] as const) {
          for (const choice of [undefined, newer]) {
            const draftAnswer = holdOne(forDraft("Draft1"));
            const saved = Promise.withResolvers<string | null>();
            if (way === "saved on leaving") keepClosingReply(`Box${mailbox}`, "Conv01", saved.promise);
            let api: MailReplyBoxApi | undefined;
            const mounted = mount({ frame: phone(), messages: withNewer, onRegister: (box) => (api = box) });
            await waitFor(() => Boolean(api));
            if (way === "opened here") api!.openDraft("Draft1");
            saved.resolve("Draft1");
            await waitFor(draftAnswer.asked);
            api!.open("reply", { message: choice });
            expect({ way, field: field() }).toEqual({ way, field: null });
            draftAnswer.answer(undefined);
            await mounted;
            await quiet();
            expect(mounts.map(({ initialDraft }) => initialDraft?.id)).toEqual(["Draft1"]);
            // The draft answers the older message: whoever chose the newer one learns why it stands here.
            expect(Boolean(dom.root.querySelector("[data-mail-reply-switch-failed]"))).toBe(choice !== undefined);
            expect(posts("/draft-seeds")).toEqual([]);
            dispose();
            mounts = [];
          }
        }
      });

      test("no field opens while a sent reply is on its way back; without it, the choice counts", async () => {
        const toasts = await import("./mail-delivery-toast");
        let reopen: ((submissionId: string) => void) | undefined;
        const toast = spyOn(toasts, "showDeliveryToast").mockImplementation((_delivery, options) => {
          reopen = options.reopen;
        });
        try {
          for (const outcome of ["back", "back while writing", "failed"] as const) {
            const { api } = await mount({ frame: open(), messages: withNewer });
            host().delivered!({ submissionId: "Sub001", scheduledAt: null, undoSeconds: 10, undoUntil: now });
            const cancel = holdOne((path) => path.endsWith("/cancel"));
            reopen!("Sub001");
            await waitFor(cancel.asked);
            const { controls } = mounts[0]!;
            // The editor of another message takes no caret; the one of this message does.
            api().open("reply", { message });
            expect(controls.focusText).not.toHaveBeenCalled();
            api().open("reply", { message: newer });
            expect(controls.focusText).toHaveBeenCalledTimes(1);
            if (outcome === "back while writing") {
              typed = "Hello again";
              dom.root.querySelector<HTMLElement>("[data-mail-reply-box='mail'] button")!.focus();
            }
            if (outcome === "failed") api().open("reply", { message });
            expect(field()).toBeNull();
            await quiet();
            expect(mounts).toHaveLength(1);
            cancel.answer(outcome === "failed" ? Response.json({ message: "Too late" }, { status: 409 }) : undefined);
            if (outcome !== "back while writing") await waitFor(() => mounts.length === 2);
            await quiet();
            if (outcome === "back") {
              expect(mounts.at(-1)!.initialDraft?.id).toBe("Draft2");
              // The last choice was a reply to another message, so the caret does not go into this one.
              expect(host().box!.autofocus).toBe(false);
              expect(mounts.at(-1)!.controls.focusText).not.toHaveBeenCalled();
            } else if (outcome === "back while writing") {
              // The editor, its words and its caret stay; the first save offers the draft that came back.
              expect(mounts).toHaveLength(1);
              expect(controls.forgetLocal).not.toHaveBeenCalled();
              expect(copies()).toEqual([]);
            } else expect(seeded()).toEqual(["reply", "Msg001"]);
            dispose();
            mounts = [];
            typed = "";
          }
        } finally {
          toast.mockRestore();
        }
      });

      test("a list that comes late after Discard leaves the reply that was chosen since", async () => {
        const list = Promise.withResolvers<void>();
        const { api } = await mount({ frame: open(), messages: both, onReconcile: () => list.promise });
        host().leave("discarded");
        const seed = holdOne((path) => path.endsWith("/draft-seeds"));
        api().open("reply", { message: older });
        expect(field()).not.toBeNull();
        list.resolve();
        await quiet();
        write("Only for Jan");
        seed.answer(undefined);
        await waitFor(() => !field());
        expect({ seeded: seeded(), typed }).toEqual({ seeded: ["reply", "Msg000"], typed: "Only for Jan" });
        expect(posts("/draft-seeds")).toHaveLength(2);
      });

      test("Reply right after Send waits for the sent message and answers the message that was chosen", async () => {
        const list = Promise.withResolvers<void>();
        const { api } = await mount({ frame: open(), messages: both, onReconcile: () => list.promise });
        host().leave("sent");
        api().open("reply", { message: older });
        expect(field()).toBeNull();
        list.resolve();
        await waitFor(() => mounts.length > 1 && seeded()[1] === older.id);
        expect(seeded()).toEqual(["reply", "Msg000"]);
      });

      test("a draft that a colleague begins leaves the open field alone", async () => {
        const [ready, setReady] = createSignal(false);
        editorReady = ready;
        const [drafts, setDrafts] = createSignal<ConversationDraftSummary[]>([]);
        const { api, mounted } = await mountWaiting({ frame: phone(), messages: both, drafts });
        api.open("reply", { message: older });
        write("Only for Jan");
        await mounted;
        setDrafts([summary()]);
        await quiet();
        expect(field()?.value).toBe("Only for Jan");
        setReady(true);
        await waitFor(() => !field());
        expect({ seeded: seeded(), typed, copies: copies() }).toEqual({ seeded: ["reply", "Msg000"], typed: "Only for Jan", copies: [] });
        expect(mounts).toHaveLength(1);
      });

      test("a reply that is saved late on leaving does not replace a draft that was opened since", async () => {
        const { keepClosingReply } = await import("./mail-reply-box");
        const saved = Promise.withResolvers<string | null>();
        keepClosingReply(`Box${mailbox}`, "Conv01", saved.promise);
        const { api, mounted } = await mountWaiting({ frame: phone(), messages: withNewer });
        api.openDraft("Draft2");
        await mounted;
        api.open("reply", { message: newer });
        saved.resolve("Draft1");
        await waitFor(() => Boolean(dom.root.querySelector("[data-mail-reply-switch-failed]")));
        await quiet();
        expect(mounts.map(({ initialDraft }) => initialDraft?.id)).toEqual(["Draft2"]);
      });

      test("the first save of a reply that has left the box does not name the draft that stands there", async () => {
        const { api } = await mount({ messages: withNewer });
        const before = host();
        api().openDraft("Draft2");
        await waitFor(() => mounts.length === 2);
        before.box!.materialized(draft({ id: "Draft1" }));
        await chooseMode("Forward");
        await waitFor(() => posts("/intent").length === 1);
        expect(posts("/intent")[0]!.path).toContain("/drafts/Draft2/");
      });
    });
  });

  test("an arrow used before a draft that is gone answers its message once the box fills again", async () => {
    holdDraft().resolve(Response.json({ message: "Draft not found" }, { status: 404 }));
    const [drafts, setDrafts] = createSignal([summary()]);
    const mounted = mount({ drafts, onRegister: (box) => box.open("reply", { message: { ...message, id: "Msg002" } }) });
    await waitFor(() => Boolean(dom.root.textContent?.includes("Draft not found")));
    setDrafts([]);
    dom.root.querySelector<HTMLButtonElement>("[data-mail-reply-box='pending'] button")!.click();
    await mounted;
    await waitFor(() => mounts.at(-1)!.initialSeed?.sourceMessageId === "Msg002");
    expect(posts("/draft-seeds").at(-1)!.body).toMatchObject({ origin: { input: { intent: "reply", sourceMessageId: "Msg002" } } });
  });

  test("an existing reply draft opens in its mode; switching keeps its text through the mode API", async () => {
    await mount({ drafts: () => [summary({ intent: "reply" })] });
    expect(mounts[0]!.initialDraft?.id).toBe("Draft1");
    await chooseMode("Forward");
    await waitFor(() => mounts.length === 2);
    expect(mounts[0]!.controls.collapse).toHaveBeenCalledWith({ preserveDraft: true });
    expect(posts("/intent").map((call) => call.body)).toEqual([{ intent: "forward", expectedRevision: 3 }]);
    expect(mounts[1]!.initialDraft?.intent).toBe("forward");
    expect(mounts[1]!.initialDraft?.body).toBe("Reply text");
    expect(requests.some((request) => request.method === "PUT" || request.path.endsWith("/discard"))).toBe(false);
  });

  test("switching the mode of a seed carries typed text over without creating a draft", async () => {
    await mount();
    typed = "Typed before switching";
    await chooseMode("Reply all");
    await waitFor(() => mounts.length === 2);
    expect(mounts[0]!.controls.forgetLocal).toHaveBeenCalled();
    expect(mounts[1]!.initialSeed?.intent).toBe("reply_all");
    await waitFor(() => (mounts[1]!.controls.appendText as Mock<(text: string) => void>).mock.calls.length === 1);
    expect(mounts[1]!.controls.appendText).toHaveBeenCalledWith("Typed before switching");
    expect(noDraftWrites()).toEqual([]);
  });

  describe("internal note (never a mail)", () => {
    test("Mod+Enter in note mode saves the note and never sends", async () => {
      await mount({ drafts: () => [summary()] });
      await chooseMode("Internal note");
      await waitFor(() => Boolean(dom.root.querySelector("[data-mail-reply-box='note']")));
      expect(host().box!.suspended()).toBe(true);
      writeNote("Order the oak before Friday");
      modEnter(noteField());
      await waitFor(() => posts("/comments").length === 1);
      expect(posts("/comments")[0]!.body).toEqual({ body: "Order the oak before Friday" });
      // A held key repeats; Mod+Enter on the note's own button area never reaches the draft either.
      modEnter(dom.root.querySelector("[data-mail-reply-box-frame]")!);
      await Bun.sleep(30);
      noSend();
      expect(noDraftWrites()).toEqual([]);
      await waitFor(() => !dom.root.querySelector("[data-mail-reply-box='note']"));
      expect(host().box!.suspended()).toBe(false);
    });

    test("Save note writes only a comment; the reply draft stays and comes back unchanged", async () => {
      await mount({ drafts: () => [summary()] });
      await chooseMode("Internal note");
      await waitFor(() => Boolean(noteField()));
      const saveButton = () => dom.root.querySelector<HTMLButtonElement>("[data-mail-note-save]")!;
      expect(saveButton().disabled).toBe(true);
      expect(dom.root.textContent).toContain("Only for the team. Mara Lindqvist never sees it.");
      expect(dom.root.textContent).toContain("Your reply draft stays saved");
      expect(mounts[0]!.controls.release).toHaveBeenCalled();
      writeNote("Internal only");
      saveButton().click();
      await waitFor(() => posts("/comments").length === 1);
      await waitFor(() => !dom.root.querySelector("[data-mail-reply-box='note']"));
      // The same draft composer stays mounted all along: no reload, no write.
      expect(mounts).toHaveLength(1);
      expect(noDraftWrites()).toEqual([]);
      noSend();
      expect(dom.window.localStorage.getItem(`cloud:user:Usr001:mail:reply-box:Box${mailbox}:Conv01:note`)).toBeNull();
    });

    test("switching modes with text keeps note text out of the draft and keeps it for later", async () => {
      await mount({ drafts: () => [summary()] });
      await chooseMode("Internal note");
      await waitFor(() => Boolean(noteField()));
      writeNote("Note text that must stay internal");
      await chooseMode("Reply");
      await waitFor(() => !dom.root.querySelector("[data-mail-reply-box='note']"));
      expect(host().box!.suspended()).toBe(false);
      noSend();
      expect(noDraftWrites()).toEqual([]);
      expect(JSON.stringify(requests)).not.toContain("Note text that must stay internal");
      expect(posts("/comments")).toEqual([]);
      await chooseMode("Internal note");
      await waitFor(() => Boolean(noteField()));
      expect(noteField().value).toBe("Note text that must stay internal");
    });

    test("after a failed send, switching to note suspends the draft and saving writes only the note", async () => {
      await mount({ drafts: () => [summary()] });
      // The composer reported a failed send in its own bar; the person turns to a note instead.
      await chooseMode("Internal note");
      await waitFor(() => Boolean(noteField()));
      expect(host().box!.suspended()).toBe(true);
      writeNote("Mail server is down, I call her");
      dom.root.querySelector<HTMLButtonElement>("[data-mail-note-save]")!.click();
      await waitFor(() => posts("/comments").length === 1);
      noSend();
      expect(noDraftWrites()).toEqual([]);
    });

    test("a failed note save turns the bar light red, keeps the text, and saves again", async () => {
      await mount();
      await chooseMode("Internal note");
      await waitFor(() => Boolean(noteField()));
      writeNote("Keep me");
      commentFailure = { status: 503, message: "The server is busy." };
      dom.root.querySelector<HTMLButtonElement>("[data-mail-note-save]")!.click();
      await waitFor(() => Boolean(dom.root.querySelector("[data-mail-note-failed]")));
      expect(dom.root.querySelector("[data-mail-note-failed]")!.textContent).toContain("Not saved. The server is busy.");
      expect(noteField().value).toBe("Keep me");
      commentFailure = null;
      dom.root.querySelector<HTMLButtonElement>("[data-mail-note-retry]")!.click();
      await waitFor(() => !dom.root.querySelector("[data-mail-reply-box='note']"));
      expect(posts("/comments")).toHaveLength(2);
      noSend();
    });

    test("offline, a note save keeps the text and says why", async () => {
      await mount();
      await chooseMode("Internal note");
      await waitFor(() => Boolean(noteField()));
      writeNote("Offline note");
      commentFailure = "offline";
      modEnter(noteField());
      await waitFor(() => Boolean(dom.root.querySelector("[data-mail-note-failed]")));
      expect(dom.root.textContent).toContain("You are offline. Save the note once you are back online.");
      expect(noteField().value).toBe("Offline note");
      noSend();
      expect(noDraftWrites()).toEqual([]);
    });

    test("a colleague editing the reply draft while I write a note changes neither the note nor the draft", async () => {
      const [drafts, setDrafts] = createSignal([summary()]);
      await mount({ drafts });
      await chooseMode("Internal note");
      await waitFor(() => Boolean(noteField()));
      writeNote("My note");
      setDrafts([summary({ bodyPreview: "Reply text, edited by Tom", updatedAt: "2026-11-12T10:05:00.000Z" })]);
      await Bun.sleep(40);
      expect(mounts).toHaveLength(1);
      expect(noteField().value).toBe("My note");
      expect(host().box!.suspended()).toBe(true);
      modEnter(noteField());
      await waitFor(() => posts("/comments").length === 1);
      noSend();
      expect(noDraftWrites()).toEqual([]);
    });

    test("mail mode never creates a comment: Mod+Enter in the reply stays with the draft", async () => {
      await mount({ drafts: () => [summary()] });
      modEnter(dom.root.querySelector("[data-mail-reply-box-frame]")!);
      await Bun.sleep(30);
      expect(posts("/comments")).toEqual([]);
      expect(dom.root.querySelector("[data-mail-reply-box='note']")).toBeNull();
    });

    test("unsaved note text survives leaving the conversation and brings the box back in note mode", async () => {
      await mount();
      await chooseMode("Internal note");
      await waitFor(() => Boolean(noteField()));
      writeNote("Half a thought");
      dispose();
      dom.root.textContent = "";
      mounts = [];
      await mount();
      await waitFor(() => Boolean(noteField()));
      expect(noteField().value).toBe("Half a thought");
      expect(host().box!.suspended()).toBe(true);
    });
  });

  test("while the last reply waits in its undo window, the box takes typing and holds the draft back", async () => {
    const [messages, setMessages] = createSignal<MessageDetail[]>([
      message,
      {
        ...message,
        id: "Msg002",
        from: [{ name: "Shop", address: "shop@example.test" }],
        delivery: {
          submissionId: "Sub001",
          draftId: "Draft1",
          state: "undo_window",
          attempt: 0,
          maxAttempts: 5,
          scheduledAt: now,
          undoUntil: "2026-11-12T10:00:18.000Z",
          acceptedAt: null,
          lastErrorCode: null,
          lastErrorMessage: null,
          acceptedRecipients: [],
          rejectedRecipients: [],
        },
      },
    ]);
    const { api } = await mount({ messages });
    expect(mounts[0]!.initialSeed).toBeDefined();
    // The seed answers the newest message that can be answered, not the pending one.
    expect(mounts[0]!.initialSeed!.sourceMessageId).toBe("Msg001");
    expect(host().box!.holdCreate()).toBe(true);
    typed = "Written during the undo window";
    // Undo: the restored draft takes the box; what was typed meanwhile waits as a copy to restore.
    api().openDraft("Draft1");
    await waitFor(() => mounts.length === 2);
    expect(mounts[0]!.controls.forgetLocal).toHaveBeenCalled();
    expect(mounts[1]!.initialDraft?.id).toBe("Draft1");
    await waitFor(() => Boolean(dom.root.querySelector("[data-mail-reply-meanwhile]")));
    Array.from(dom.root.querySelectorAll<HTMLButtonElement>("[data-mail-reply-meanwhile] button"))
      .find((button) => button.textContent === "Restore changes")!
      .click();
    await waitFor(() => (mounts[1]!.controls.appendText as Mock<(text: string) => void>).mock.calls.length === 1);
    expect(mounts[1]!.controls.appendText).toHaveBeenCalledWith("Written during the undo window");
    // The other order: the window ends and the hold lifts, so the seed's own autosave creates the next draft.
    setMessages([message]);
    expect(mounts[1]!.host.box!.holdCreate()).toBe(false);
  });

  test("the hold lifts by itself once the send has left", async () => {
    const pending = { ...message, id: "Msg002", delivery: { state: "undo_window", undoUntil: now, lastErrorCode: null } };
    const [messages, setMessages] = createSignal<MessageDetail[]>([message, pending as MessageDetail]);
    await mount({ messages });
    expect(host().box!.holdCreate()).toBe(true);
    setMessages([message, { ...pending, delivery: { ...pending.delivery, state: "sent" } } as MessageDetail]);
    expect(host().box!.holdCreate()).toBe(false);
    expect(mounts).toHaveLength(1);
  });

  test("after Send the box is empty again and puts the caret back in", async () => {
    const { reconciles } = await mount({ drafts: () => [summary()] });
    host().leave("sent");
    await waitFor(() => mounts.length === 2);
    expect(reconciles).toHaveLength(1);
    expect(mounts[1]!.initialSeed).toBeDefined();
    expect(mounts[1]!.host.box!.autofocus).toBe(true);
  });

  test("the one-time consolidation line names how many drafts were here and is acknowledged once", async () => {
    const consolidated = draft({ consolidatedCount: 2 });
    const serve = globalThis.fetch;
    globalThis.fetch = Object.assign(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = input instanceof Request ? input.url : String(input);
        if (url.endsWith("/drafts/Draft1") && (input instanceof Request ? input.method : (init?.method ?? "GET")) === "GET") {
          requests.push({ method: "GET", path: "/drafts/Draft1", body: null });
          return Response.json(consolidated);
        }
        return serve(input, init);
      },
      { preconnect: originalFetch.preconnect },
    );
    await mount({ drafts: () => [summary()] });
    await waitFor(() => Boolean(dom.root.querySelector("[data-mail-reply-consolidated]")));
    expect(dom.root.textContent).toContain("There were 3 drafts here. The most recently edited one is in the box.");
    expect(dom.root.querySelector("[data-mail-reply-consolidated]")!.textContent).not.toContain("Insert");
    dom.root.querySelector<HTMLButtonElement>("[data-mail-reply-consolidated] button")!.click();
    await waitFor(() => !dom.root.querySelector("[data-mail-reply-consolidated]"));
    expect(posts("/consolidation/acknowledge")).toHaveLength(1);
  });

  test("a scheduled reply shows its time; Cancel and edit brings the draft back into the box", async () => {
    const scheduled = {
      ...message,
      id: "Msg002",
      delivery: {
        submissionId: "Sub002",
        draftId: "Draft2",
        state: "scheduled",
        scheduledAt: "2026-11-13T07:00:00.000Z",
        undoUntil: null,
        lastErrorCode: null,
      },
    } as MessageDetail;
    const [messages, setMessages] = createSignal<MessageDetail[]>([message, scheduled]);
    dispose = () => {};
    const [{ default: MailReplyBox }, { LocaleProvider }] = await Promise.all([import("./MailReplyBox"), import("@k2b/ui")]);
    dispose = render(
      () => (
        <LocaleProvider locale="en">
          <MailReplyBox
            mailboxId={`Box${mailbox}`}
            conversationId="Conv01"
            subject="Workbench"
            messages={messages()}
            conversationDrafts={[]}
            identities={[identity]}
            canReplyAll={true}
            customerName="Mara Lindqvist"
            currentUserId="Usr001"
            currentUserEmail={null}
            dateConfig={{ locale: "en", timeZone: "Europe/Berlin" }}
            canAdmin={false}
            mailboxRecipientSuggestions={true}
            calendarIntegrationAvailable={false}
            liveDictation={false}
            returnHref="/app/mail/Box001"
            messageSource={() => null}
            createNote={async () => {
              throw new Error("never");
            }}
            onReconcile={async () => {
              setMessages([message]);
            }}
            onExplainSenderUnavailable={() => undefined}
            register={() => undefined}
          />
        </LocaleProvider>
      ),
      dom.root,
    );
    await waitFor(() => Boolean(dom.root.querySelector("[data-mail-reply-box='scheduled']")));
    expect(dom.root.textContent).toContain("Send scheduled:");
    expect(mounts).toHaveLength(0);
    Array.from(dom.root.querySelectorAll<HTMLButtonElement>("[data-mail-reply-box='scheduled'] button"))
      .find((button) => button.textContent === "Cancel and edit")!
      .click();
    await waitFor(() => mounts.length === 1);
    expect(posts("/cancel").map((call) => call.body)).toEqual([{ disposition: "draft" }]);
    expect(mounts[0]!.initialDraft?.id).toBe("Draft2");
  });

  test("a draft detached into a window leaves a line to bring it back", async () => {
    await mount({ drafts: () => [summary()] });
    host().leave("moved");
    await waitFor(() => Boolean(dom.root.querySelector("[data-mail-reply-box='detached']")));
    expect(dom.root.textContent).toContain("Opened in a window");
    dom.root.querySelector<HTMLButtonElement>("[data-mail-reply-box='detached'] button")!.click();
    await waitFor(() => mounts.length === 2);
    expect(mounts[1]!.initialDraft?.id).toBe("Draft1");
  });

  test("Write large hands the draft to a large window and takes it back with the caret where it stood", async () => {
    const windows = await import("./mail-compose-windows");
    const opened: Array<{ draftId: string; options: Record<string, unknown> }> = [];
    const [open, setOpen] = createSignal<string | null>(null);
    const recalls: string[] = [];
    await mount({ drafts: () => [summary()] });
    const unregister = windows.registerDraftWindowHost({
      mailboxId: `Box${mailbox}`,
      open: (draftId, options) => {
        opened.push({ draftId, options: { ...options } });
        setOpen(draftId);
      },
      isOpen: (draftId) => open() === draftId,
      recall: async (draftId) => {
        recalls.push(draftId);
        setOpen(null);
        return true;
      },
    });
    try {
      const written = draft({ body: "Written on" });
      host().box!.detach("Draft1", { draft: written, uploads: [], selection: { anchor: 2, head: 5 } });
      await waitFor(() => Boolean(dom.root.querySelector("[data-mail-reply-box='detached']")));
      expect(opened).toMatchObject([
        { draftId: "Draft1", options: { mailboxId: `Box${mailbox}`, large: true, origin: "reply-box", selection: { anchor: 2, head: 5 } } },
      ]);
      // The window loads nothing: it takes the next key with what the box had.
      expect(Reflect.get(opened[0]!.options, "loaded")).toMatchObject({ draft: written, uploads: [], signatures: { templates: [] } });
      // Making the large window smaller: the box takes the draft back, with the caret the window reports.
      expect(windows.returnDraftToReplyBox("Draft1", { anchor: 4, head: 4 })).toBe(true);
      await waitFor(() => mounts.length === 2);
      expect(recalls).toEqual(["Draft1"]);
      expect(mounts[1]!.initialDraft?.id).toBe("Draft1");
      expect(mounts[1]!.host.initialSelection).toEqual({ anchor: 4, head: 4 });
      // Back in the box, the window has nobody to return to: a later "smaller" keeps it a window.
      expect(windows.returnDraftToReplyBox("Draft1", undefined)).toBe(false);
    } finally {
      unregister();
    }
  });

  test("a large window that keeps its draft (failed save, running upload) keeps it; the box opens no second editor", async () => {
    const windows = await import("./mail-compose-windows");
    const [open, setOpen] = createSignal<string | null>(null);
    await mount({ drafts: () => [summary()] });
    const unregister = windows.registerDraftWindowHost({
      mailboxId: `Box${mailbox}`,
      open: (draftId) => setOpen(draftId),
      isOpen: (draftId) => open() === draftId,
      recall: async () => false,
    });
    try {
      host().box!.detach("Draft1", { draft: draft(), uploads: [], selection: undefined });
      await waitFor(() => Boolean(dom.root.querySelector("[data-mail-reply-box='detached']")));
      expect(windows.returnDraftToReplyBox("Draft1", undefined)).toBe(true);
      await Bun.sleep(30);
      expect(mounts).toHaveLength(1);
      expect(dom.root.querySelector("[data-mail-reply-box='detached']")).not.toBeNull();
      // It can still be asked again later.
      expect(windows.returnDraftToReplyBox("Draft1", undefined)).toBe(true);
    } finally {
      unregister();
    }
  });

  test("after a reload the untouched box steps aside once its draft's window comes back", async () => {
    const windows = await import("./mail-compose-windows");
    await mount({ drafts: () => [summary()] });
    expect(mounts.at(-1)!.initialDraft?.id).toBe("Draft1");
    // The windows of this tab restore after the box loaded.
    const unregister = windows.registerDraftWindowHost({
      mailboxId: `Box${mailbox}`,
      open: () => undefined,
      isOpen: (draftId) => draftId === "Draft1",
      recall: async () => true,
    });
    try {
      await waitFor(() => Boolean(dom.root.querySelector("[data-mail-reply-box='detached']")));
      expect(mounts).toHaveLength(1);
    } finally {
      unregister();
    }
  });
});
