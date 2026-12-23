import { beforeAll, expect, jest, setSystemTime, test } from "bun:test";
import { createMemo, createSignal } from "solid-js";
import { createStore, reconcile, unwrap } from "solid-js/store";
import { isServer, render } from "solid-js/web";
import { createDomTestHarness } from "../../../../ui/test/dom";
import { emptyProjection, mergeActiveTurn, reduceProjection, visibleMessages } from "../client/projection";
import { type AiStreamEvent, type AiTurnBlock, type AiWireEvent, steerAppliedBlockId, steerMessageBlockId } from "../protocol";
import type { AiStoredMessage } from "../types";
import { aiTurnErrorText } from "./turn-error";

// The opened work loads its code on demand in the browser. Load it once before the tests, with time for a cold
// transpile, so a toggle shows its rows at once.
beforeAll(async () => {
  if (isServer) return;
  const dom = createDomTestHarness();
  try {
    await (await import("#chat-work-list")).preloadAiWorkSteps();
  } finally {
    dom.cleanup();
  }
}, 30_000);

/** The text a reader sees: without the screen-reader announcement and the resting word that only reduced motion shows. */
const visibleText = (node: Element | null | undefined) => {
  if (!node) return undefined;
  const copy = node.cloneNode(true) as Element;
  for (const hidden of copy.querySelectorAll(".k2b-sr-only, .k2b-chat-activity__word-rest")) hidden.remove();
  return copy.textContent?.trim();
};

(isServer ? test.skip : test)("streamed text and tool updates render each block exactly once", async () => {
  const dom = createDomTestHarness();
  // The expanded work line shows every folded text; the newest stays below it.
  window.sessionStorage.setItem("cloud.ai.tool-disclosure:work:ai-turn:turn:start", "open");
  const { Chat } = await import("@k2b/ui");
  const { createAiChatTimeline, AiChatActionsProvider } = await import("./presentation");
  const [state, setState] = createStore(emptyProjection());
  const emit = (event: AiWireEvent) => setState(reconcile(reduceProjection(state, event), { key: "id", merge: true }));
  const dispose = render(
    () => (
      <AiChatActionsProvider actions={{}}>
        {(() => {
          const items = createAiChatTimeline({ messages: createMemo(() => visibleMessages(state)), activeTurn: () => state.activeTurn });
          return <Chat.Timeline items={items()} />;
        })()}
      </AiChatActionsProvider>
    ),
    dom.root,
  );
  const base = { v: 1 as const, conversationId: "chat", turnId: "turn", attempt: 1 };
  // Text between steps is a step of its own whose card holds the text; every text shows exactly once.
  const openNotes = async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  };
  try {
    emit({ ...base, seq: 1, type: "turn_started", modelId: "model", providerModel: "model", blocks: [] });
    for (let index = 0; index < 10; index++) {
      emit({
        ...base,
        seq: 2 + index * 3,
        type: "block_delta",
        blockId: `text-${index}`,
        blockKind: "text",
        delta: `Unique message ${index}.`,
      });
      emit({
        ...base,
        seq: 3 + index * 3,
        type: "block_set",
        block: { id: `tool-${index}`, kind: "tool", callId: `call-${index}`, name: "code_run", args: {}, status: "running" },
      });
      await openNotes();
      for (let previous = 0; previous <= index; previous++)
        expect(dom.root.textContent?.split(`Unique message ${previous}.`).length).toBe(2);
      emit({
        ...base,
        seq: 4 + index * 3,
        type: "block_set",
        block: { id: `tool-${index}`, kind: "tool", callId: `call-${index}`, name: "code_run", args: {}, status: "completed", result: {} },
      });
    }
    const old = structuredClone(unwrap(state.activeTurn))!;
    const baseline = {
      ...old,
      seq: 100,
      blocks: old.blocks.map((block) => ({ ...block, id: block.kind === "text" ? `persisted-${block.id}` : block.id })),
    };
    setState("activeTurn", reconcile(mergeActiveTurn(state.activeTurn, baseline)));
    await openNotes();
    for (let index = 0; index < 10; index++) expect(dom.root.textContent?.split(`Unique message ${index}.`).length).toBe(2);
    setState("activeTurn", reconcile(mergeActiveTurn(state.activeTurn, old)));
    await openNotes();
    for (let index = 0; index < 10; index++) expect(dom.root.textContent?.split(`Unique message ${index}.`).length).toBe(2);
  } finally {
    dispose();
    window.sessionStorage.clear();
    dom.cleanup();
  }
});

(isServer ? test.skip : test)("a finished turn keeps its elements and host views when it becomes history", async () => {
  const dom = createDomTestHarness();
  const { Chat } = await import("@k2b/ui");
  const { createAiChatTimeline, AiChatActionsProvider } = await import("./presentation");
  const [state, setState] = createStore(emptyProjection());
  const emit = (event: AiStreamEvent) => setState(reconcile(reduceProjection(unwrap(state), event), { key: "id", merge: true }));
  const presentations: (() => unknown)[] = [];
  const dispose = render(
    () => (
      <AiChatActionsProvider
        actions={{
          renderCodePresentation: (result) => {
            presentations.push(result);
            return (
              <section class="host-view">
                {String((result() as { presentationId?: string } | undefined)?.presentationId ?? "pending")}
              </section>
            );
          },
        }}
      >
        {(() => {
          const items = createAiChatTimeline({ messages: createMemo(() => visibleMessages(state)), activeTurn: () => state.activeTurn });
          return <Chat.Timeline items={items()} />;
        })()}
      </AiChatActionsProvider>
    ),
    dom.root,
  );
  const base = { v: 1 as const, conversationId: "chat", turnId: "turn", attempt: 1 };
  const stored = (seq: number, message: AiStoredMessage["message"], patch: Partial<AiStoredMessage> = {}): AiStoredMessage => ({
    id: `m${seq}`,
    shortId: `m${seq}`,
    conversationId: "chat",
    seq,
    kind: "message",
    message,
    loopId: "turn",
    modelId: null,
    providerModel: null,
    usage: null,
    stopReason: null,
    loopAggregate: null,
    loopDoneReason: null,
    compactedAt: null,
    meta: null,
    createdAt: "2026-10-06T10:00:00.000Z",
    ...patch,
  });
  const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
  try {
    emit({ ...base, seq: 1, type: "turn_started", modelId: "model", providerModel: "model", blocks: [] });
    emit({ ...base, seq: 2, type: "block_delta", blockId: "a1-t0-0", blockKind: "text", delta: "I build the dashboard." });
    const running = {
      id: "tool-view",
      kind: "tool" as const,
      callId: "view",
      name: "code_present",
      args: { runId: "r", title: "Dashboard" },
    };
    emit({ ...base, seq: 3, type: "block_set", block: { ...running, status: "running" } });
    await tick();
    const turn = dom.root.querySelector(".ai-turn");
    const host = dom.root.querySelector(".host-view");
    expect(host?.textContent).toBe("pending");
    const result = { presentationId: "00000000-0000-4000-8000-000000000001", title: "Dashboard" };
    emit({ ...base, seq: 4, type: "block_set", block: { ...running, status: "completed", result } });
    emit({ ...base, seq: 5, type: "block_delta", blockId: "a1-t1-0", blockKind: "text", delta: "Revenue grew by 8 %." });
    await tick();
    expect(dom.root.querySelector(".host-view")).toBe(host);
    emit({
      ...base,
      seq: 6,
      type: "turn_finished",
      status: "completed",
      error: null,
      messages: [
        stored(10, { role: "user", content: [{ type: "text", text: "Build it" }] }),
        stored(11, {
          role: "assistant",
          content: [
            { type: "text", text: "I build the dashboard." },
            { type: "tool_call", id: "view", name: "code_present", args: running.args },
          ],
        }),
        stored(12, { role: "tool_result", callId: "view", name: "code_present", result, isError: false }),
        stored(13, { role: "assistant", content: [{ type: "text", text: "Revenue grew by 8 %." }] }, { loopDoneReason: "stop" }),
      ],
    });
    await tick();
    expect(state.activeTurn).toBeNull();
    expect(dom.root.querySelector(".ai-turn")).toBe(turn);
    expect(dom.root.querySelector(".host-view")).toBe(host);
    expect(host?.textContent).toBe(result.presentationId);
    expect(presentations).toHaveLength(1);
    expect(dom.root.textContent?.split("Revenue grew by 8 %.").length).toBe(2);
    expect(dom.root.textContent).not.toContain("I build the dashboard.");
  } finally {
    dispose();
    dom.cleanup();
  }
});

(isServer ? test.skip : test)("a provider retry shows calmly in the work line, or in a row before it has one", async () => {
  const dom = createDomTestHarness();
  const { Chat, LocaleProvider } = await import("@k2b/ui");
  const { createAiChatTimeline, AiChatActionsProvider } = await import("./presentation");
  const [state, setState] = createStore(emptyProjection());
  const [locale, setLocale] = createSignal("en");
  const emit = (event: AiWireEvent) => setState(reconcile(reduceProjection(state, event), { key: "id", merge: true }));
  const dispose = render(
    () => (
      <LocaleProvider locale={locale()}>
        <AiChatActionsProvider actions={{}}>
          {(() => {
            const items = createAiChatTimeline({ messages: createMemo(() => visibleMessages(state)), activeTurn: () => state.activeTurn });
            return <Chat.Timeline items={items()} />;
          })()}
        </AiChatActionsProvider>
      </LocaleProvider>
    ),
    dom.root,
  );
  const base = { v: 1 as const, conversationId: "chat", turnId: "turn", attempt: 1 };
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  const rows = () => Array.from(dom.root.querySelectorAll(".k2b-chat-activity")).map((row) => row.textContent?.trim());
  try {
    emit({ ...base, seq: 1, type: "turn_started", modelId: "model", providerModel: "model", blocks: [] });
    emit({ ...base, seq: 2, type: "provider_retry" });
    await settle();
    // The running turn has its work line from the start; it says in place that it reconnects, its time standing.
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toStartWith("Reconnecting");

    emit({ ...base, seq: 3, type: "block_delta", blockId: "text-1", blockKind: "text", delta: "Checking the files." });
    emit({
      ...base,
      seq: 4,
      type: "block_set",
      block: { id: "tool-1", kind: "tool", callId: "call-1", name: "code_run", args: {}, status: "completed", result: {} },
    });
    await settle();
    expect(rows().some((row) => row?.includes("Reconnecting"))).toBe(false);
    const before = Array.from(dom.root.querySelectorAll(".k2b-chat-activity, .k2b-chat-message"));
    const workLine = () => dom.root.querySelector(".ai-turn-work");
    const label = () => visibleText(workLine()?.querySelector(".k2b-chat-activity__copy strong"));

    emit({ ...base, seq: 5, type: "provider_retry" });
    await settle();
    // Once the turn has a work line, the wait changes its label in place: no row comes or goes.
    const during = Array.from(dom.root.querySelectorAll(".k2b-chat-activity, .k2b-chat-message"));
    expect(during).toEqual(before);
    expect(label()).toBe("Reconnecting");
    expect(workLine()?.getAttribute("data-busy")).toBeNull();

    setLocale("de");
    await settle();
    expect(label()).toBe("Verbindung wird wiederhergestellt");

    emit({ ...base, seq: 6, type: "block_delta", blockId: "text-2", blockKind: "text", delta: "Done." });
    await settle();
    expect(rows().some((row) => row?.includes("Verbindung"))).toBe(false);
    expect(dom.root.textContent).toContain("Done.");
  } finally {
    dispose();
    dom.cleanup();
  }
});

(isServer ? test.skip : test)("a provider retry stays visible after a steer that waits for the next model call", async () => {
  const dom = createDomTestHarness();
  const { Chat } = await import("@k2b/ui");
  const { createAiChatTimeline, AiChatActionsProvider } = await import("./presentation");
  const [state, setState] = createStore(emptyProjection());
  const emit = (event: AiWireEvent) => setState(reconcile(reduceProjection(state, event), { key: "id", merge: true }));
  const dispose = render(
    () => (
      <AiChatActionsProvider actions={{}}>
        {(() => {
          const items = createAiChatTimeline({ messages: createMemo(() => visibleMessages(state)), activeTurn: () => state.activeTurn });
          return <Chat.Timeline items={items()} />;
        })()}
      </AiChatActionsProvider>
    ),
    dom.root,
  );
  const base = { v: 1 as const, conversationId: "chat", turnId: "turn", attempt: 1 };
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  const rows = () => Array.from(dom.root.querySelectorAll(".k2b-chat-activity")).map((row) => row.textContent?.trim());
  const nodes = () => dom.root.querySelectorAll(".k2b-chat-activity, .k2b-chat-message");
  try {
    emit({ ...base, seq: 1, type: "turn_started", modelId: "model", providerModel: "model", blocks: [] });
    emit({ ...base, seq: 2, type: "block_delta", blockId: "text-1", blockKind: "text", delta: "Reading the report." });
    // The controller appends the steer locally; the server applies it with the next model call.
    setState("activeTurn", "blocks", (blocks): AiTurnBlock[] => [
      ...blocks,
      { id: "steer-request-1", kind: "steer_message", steerId: "1", text: "Use the newer file", status: "pending" },
    ]);
    await settle();
    const before = nodes();
    expect(rows()).toEqual([]);

    emit({ ...base, seq: 3, type: "provider_retry" });
    await settle();
    expect(rows().at(-1)).toBe("Reconnecting");
    expect(nodes()).toHaveLength(before.length + 1);
    expect(dom.root.textContent?.indexOf("Use the newer file")).toBeLessThan(dom.root.textContent?.indexOf("Reconnecting") ?? -1);

    emit({ ...base, seq: 4, type: "block_delta", blockId: "text-2", blockKind: "text", delta: "Using the newer file." });
    await settle();
    expect(rows().some((row) => row?.includes("Reconnecting"))).toBe(false);
    expect(dom.root.textContent).toContain("Using the newer file.");
  } finally {
    dispose();
    dom.cleanup();
  }
});

(isServer ? test.skip : test)("the segment above a waiting steer keeps working while the progress indicator moves below it", async () => {
  const dom = createDomTestHarness();
  const { Chat } = await import("@k2b/ui");
  const { createAiChatTimeline, AiChatActionsProvider } = await import("./presentation");
  const [state, setState] = createStore(emptyProjection());
  const emit = (event: AiWireEvent) => setState(reconcile(reduceProjection(state, event), { key: "id", merge: true }));
  const dispose = render(
    () => (
      <AiChatActionsProvider actions={{}}>
        {(() => {
          const items = createAiChatTimeline({ messages: createMemo(() => visibleMessages(state)), activeTurn: () => state.activeTurn });
          return <Chat.Timeline items={items()} />;
        })()}
      </AiChatActionsProvider>
    ),
    dom.root,
  );
  const base = { v: 1 as const, conversationId: "chat", turnId: "turn", attempt: 1 };
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  const work = () => dom.root.querySelector(".ai-turn-work");
  const messages = () => Array.from(dom.root.querySelectorAll(".k2b-chat-message"));
  const tool = {
    id: "tool-1",
    kind: "tool" as const,
    callId: "call-1",
    name: "code_run",
    args: { title: "report" },
    status: "running" as const,
  };
  try {
    emit({ ...base, seq: 1, type: "turn_started", modelId: "model", providerModel: "model", blocks: [] });
    emit({ ...base, seq: 2, type: "block_set", block: tool });
    await settle();
    const working = work();
    expect(working?.getAttribute("data-busy")).toBe("true");

    setState("activeTurn", "blocks", (blocks): AiTurnBlock[] => [
      ...blocks,
      { id: "steer-request-1", kind: "steer_message", steerId: "1", text: "Use the newer file", status: "pending" },
    ]);
    await settle();
    // The running call still belongs to the segment above the steer; only the progress indicator ends the turn.
    expect(work()).toBe(working);
    expect(work()?.getAttribute("data-busy")).toBe("true");
    expect(messages().map((message) => [message.getAttribute("data-role"), message.getAttribute("data-status")])).toEqual([
      ["assistant", "complete"],
      ["user", "pending"],
      ["assistant", "streaming"],
    ]);

    emit({ ...base, seq: 3, type: "block_set", block: { ...tool, status: "completed", result: {} } });
    await settle();
    expect(work()).toBe(working);
    expect(work()?.textContent).toContain("Thinking");
  } finally {
    dispose();
    dom.cleanup();
  }
});

const storedMessage = (seq: number, message: AiStoredMessage["message"], patch: Partial<AiStoredMessage> = {}): AiStoredMessage => ({
  id: `m${seq}`,
  shortId: `m${seq}`,
  conversationId: "chat",
  seq,
  kind: "message",
  message,
  loopId: "turn",
  modelId: null,
  providerModel: null,
  usage: null,
  stopReason: null,
  loopAggregate: null,
  loopDoneReason: null,
  compactedAt: null,
  meta: null,
  createdAt: "2026-10-06T10:00:00.000Z",
  ...patch,
});
const presentationResult = { presentationId: "00000000-0000-4000-8000-000000000002", title: "Inventory" };
const viewArgs = { runId: "r", title: "Inventory" };
/** A turn steered twice at one boundary, with a Studio view after the steering, as the server stores it. */
const steeredHistory = [
  storedMessage(10, { role: "user", content: [{ type: "text", text: "Build it" }] }),
  storedMessage(11, {
    role: "assistant",
    content: [
      { type: "text", text: "I read the data first." },
      { type: "tool_call", id: "read", name: "read_file", args: { path: "/a.csv" } },
    ],
  }),
  storedMessage(12, { role: "tool_result", callId: "read", name: "read_file", result: "a", isError: false }),
  storedMessage(13, { role: "user", content: [{ type: "text", text: "Use Q3." }] }, { meta: { steerId: "s1" } }),
  storedMessage(14, { role: "user", content: [{ type: "text", text: "And Q4." }] }, { meta: { steerId: "s2" } }),
  storedMessage(15, { role: "assistant", content: [{ type: "tool_call", id: "view", name: "code_present", args: viewArgs }] }),
  storedMessage(16, { role: "tool_result", callId: "view", name: "code_present", result: presentationResult, isError: false }),
  storedMessage(17, { role: "assistant", content: [{ type: "text", text: "Inventory is ready." }] }, { loopDoneReason: "stop" }),
];

const renderTimeline = async (
  dom: ReturnType<typeof createDomTestHarness>,
  source: { messages: () => readonly AiStoredMessage[]; activeTurn: () => ReturnType<typeof emptyProjection>["activeTurn"] },
) => {
  const { Chat } = await import("@k2b/ui");
  const { createAiChatTimeline, AiChatActionsProvider } = await import("./presentation");
  return render(
    () => (
      <AiChatActionsProvider
        actions={{
          renderCodePresentation: (result) => (
            <section class="host-view">
              {String((result() as { presentationId?: string } | undefined)?.presentationId ?? "pending")}
            </section>
          ),
        }}
      >
        {(() => {
          const items = createAiChatTimeline({ messages: createMemo(source.messages), activeTurn: source.activeTurn });
          return <Chat.Timeline items={items()} />;
        })()}
      </AiChatActionsProvider>
    ),
    dom.root,
  );
};

(isServer ? test.skip : test)("two steering messages at one boundary keep the steered segment when the turn ends", async () => {
  const dom = createDomTestHarness();
  const [state, setState] = createStore(emptyProjection());
  const emit = (event: AiStreamEvent) => setState(reconcile(reduceProjection(unwrap(state), event), { key: "id", merge: true }));
  const dispose = await renderTimeline(dom, { messages: () => visibleMessages(state), activeTurn: () => state.activeTurn });
  const base = { v: 1 as const, conversationId: "chat", turnId: "turn", attempt: 1 };
  const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
  let seq = 0;
  const set = (block: AiTurnBlock) => emit({ ...base, seq: ++seq, type: "block_set", block });
  try {
    emit({ ...base, seq: ++seq, type: "turn_started", modelId: "model", providerModel: "model", blocks: [] });
    emit({ ...base, seq: ++seq, type: "block_delta", blockId: "a1-t0-0", blockKind: "text", delta: "I read the data first." });
    set({ id: "tool-read", kind: "tool", callId: "read", name: "read_file", args: { path: "/a.csv" }, status: "completed", result: "a" });
    for (const [steerId, text] of [
      ["s1", "Use Q3."],
      ["s2", "And Q4."],
    ] as const) {
      set({ id: steerMessageBlockId(steerId), kind: "steer_message", steerId, text, status: "consumed" });
      set({ id: steerAppliedBlockId(steerId), kind: "steer_applied", steerId });
    }
    set({
      id: "tool-view",
      kind: "tool",
      callId: "view",
      name: "code_present",
      args: viewArgs,
      status: "completed",
      result: presentationResult,
    });
    emit({ ...base, seq: ++seq, type: "block_delta", blockId: "a1-t2-0", blockKind: "text", delta: "Inventory is ready." });
    await tick();
    // The steering messages follow each other without an empty response between them.
    const articles = () => [...dom.root.querySelectorAll("article")].map((article) => article.textContent ?? "");
    expect(articles().filter((text) => text.trim() === "")).toEqual([]);
    const host = dom.root.querySelector(".host-view");
    expect(host?.textContent).toBe(presentationResult.presentationId);

    emit({ ...base, seq: ++seq, type: "turn_finished", status: "completed", error: null, messages: steeredHistory });
    await tick();
    expect(state.activeTurn).toBeNull();
    expect(dom.root.querySelector(".host-view")).toBe(host);
    expect(articles().filter((text) => text.trim() === "")).toEqual([]);
  } finally {
    dispose();
    dom.cleanup();
  }
});

(isServer ? test.skip : test)("loading older history keeps the segments of a turn that started before the window", async () => {
  const dom = createDomTestHarness();
  // The first window starts at the steering messages, in the middle of the turn.
  const [messages, setMessages] = createSignal<readonly AiStoredMessage[]>(steeredHistory.slice(3));
  const dispose = await renderTimeline(dom, { messages, activeTurn: () => null });
  const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
  try {
    await tick();
    const host = dom.root.querySelector(".host-view");
    expect(host?.textContent).toBe(presentationResult.presentationId);
    setMessages(steeredHistory);
    await tick();
    expect(dom.root.textContent).toContain("Build it");
    expect(dom.root.querySelector(".host-view")).toBe(host);
  } finally {
    dispose();
    dom.cleanup();
  }
});

(isServer ? test.skip : test)("a timeline built after the page was rendered times its turn by the real clock", async () => {
  jest.useFakeTimers();
  const dom = createDomTestHarness();
  const { Chat } = await import("@k2b/ui");
  const { createAiChatTimeline, AiChatActionsProvider } = await import("./presentation");
  const [state, setState] = createStore(emptyProjection());
  const emit = (event: AiWireEvent) => setState(reconcile(reduceProjection(state, event), { key: "id", merge: true }));
  // The page was rendered an hour ago; this timeline is built now, such as for another chat.
  setSystemTime(new Date("2026-11-15T12:00:00.000Z"));
  const renderedAt = "2026-11-15T11:00:00.000Z";
  const dispose = render(
    () => (
      <AiChatActionsProvider actions={{}}>
        {(() => {
          const items = createAiChatTimeline({
            messages: createMemo(() => visibleMessages(state)),
            activeTurn: () => state.activeTurn,
            renderedAt,
          });
          return <Chat.Timeline items={items()} />;
        })()}
      </AiChatActionsProvider>
    ),
    dom.root,
  );
  const base = { v: 1 as const, conversationId: "chat", turnId: "turn", attempt: 1 };
  const clock = () => dom.root.querySelector(".ai-turn-work .k2b-chat-activity__duration")?.textContent?.trim();
  try {
    emit({ ...base, seq: 1, type: "turn_started", modelId: "model", providerModel: "model", blocks: [] });
    jest.advanceTimersByTime(5_000);
    expect(clock()).toBe("5 s");
  } finally {
    dispose();
    dom.cleanup();
    jest.useRealTimers();
    setSystemTime();
  }
});

(isServer ? test.skip : test)("an idle timeline starts the next turn at send time, even before a snapshot arrives", async () => {
  jest.useFakeTimers();
  setSystemTime(new Date("2026-12-17T14:00:00.000Z"));
  const dom = createDomTestHarness();
  const [state, setState] = createStore(emptyProjection());
  const dispose = await renderTimeline(dom, { messages: () => visibleMessages(state), activeTurn: () => state.activeTurn });
  const start = (turnId: string) => {
    const event: AiWireEvent = {
      v: 1,
      conversationId: "chat",
      turnId,
      attempt: 1,
      seq: 1,
      type: "turn_started",
      modelId: "model",
      providerModel: "model",
      blocks: [],
    };
    setState(reconcile(reduceProjection(unwrap(state), event), { key: "id", merge: true }));
  };
  const clock = () => dom.root.querySelector(".ai-turn-work .k2b-chat-activity__duration")?.textContent?.trim();
  try {
    setSystemTime(new Date("2026-12-17T14:54:00.000Z"));
    start("first");
    jest.advanceTimersByTime(5_000);
    expect(clock()).toBe("5 s");
    setState("activeTurn", null);
    setSystemTime(new Date("2026-12-17T15:48:00.000Z"));
    start("next");
    jest.advanceTimersByTime(2_000);
    expect(clock()).toBe("2 s");
    // A snapshot can report an earlier start and a completed wait for a person.
    setState("activeTurn", { createdAt: "2026-12-17T15:47:45.000Z", actionWaitMs: 4000 });
    expect(clock()).toBe("13 s");
  } finally {
    dispose();
    dom.cleanup();
    jest.useRealTimers();
    setSystemTime();
  }
});

(isServer ? test.skip : test)("the work line says that the stream reconnects and how long a long step runs", async () => {
  jest.useFakeTimers();
  const dom = createDomTestHarness();
  const { Chat } = await import("@k2b/ui");
  const { createAiChatTimeline, AiChatActionsProvider } = await import("./presentation");
  const [state, setState] = createStore(emptyProjection());
  const [reconnecting, setReconnecting] = createSignal(false);
  const emit = (event: AiWireEvent) => setState(reconcile(reduceProjection(state, event), { key: "id", merge: true }));
  const dispose = render(
    () => (
      <AiChatActionsProvider actions={{}}>
        {(() => {
          const items = createAiChatTimeline({
            messages: createMemo(() => visibleMessages(state)),
            activeTurn: () => state.activeTurn,
            reconnecting,
          });
          return <Chat.Timeline items={items()} />;
        })()}
      </AiChatActionsProvider>
    ),
    dom.root,
  );
  const base = { v: 1 as const, conversationId: "chat", turnId: "turn", attempt: 1 };
  const workLine = () => dom.root.querySelector(".ai-turn-work");
  const label = () => visibleText(workLine()?.querySelector(".k2b-chat-activity__copy strong"));
  const clock = () => workLine()?.querySelector(".k2b-chat-activity__duration")?.textContent?.trim();
  const run = { id: "tool-run", kind: "tool" as const, callId: "run", name: "code_run", args: { title: "Report" } };
  try {
    emit({ ...base, seq: 1, type: "turn_started", modelId: "model", providerModel: "model", blocks: [] });
    emit({ ...base, seq: 2, type: "block_set", block: { ...run, status: "running" } });
    jest.advanceTimersByTime(10_000);
    expect(label()).toBe("Running code · Report");
    expect(clock()).toBe("10 s");
    const nodes = Array.from(dom.root.querySelectorAll(".k2b-chat-activity, .k2b-chat-message"));

    // The connection drops: the line says so in place, calmly, and its clock stands.
    setReconnecting(true);
    expect(label()).toBe("Reconnecting");
    expect(workLine()?.getAttribute("data-busy")).toBeNull();
    jest.advanceTimersByTime(20_000);
    expect(clock()).toBe("10 s");
    expect(Array.from(dom.root.querySelectorAll(".k2b-chat-activity, .k2b-chat-message"))).toEqual(nodes);

    // Back online, the clock shows the true work time, and the step that ran all along shows how long.
    setReconnecting(false);
    jest.advanceTimersByTime(1_000);
    expect(clock()).toBe("31 s");
    expect(label()).toBe("Running code · Report");
    jest.advanceTimersByTime(15_000);
    expect(label()).toBe("Running code · 46 s");
    jest.advanceTimersByTime(120_000);
    expect(label()).toBe("Running code · 2 min");

    // The next step starts its own time.
    emit({ ...base, seq: 3, type: "block_set", block: { ...run, status: "completed", result: {} } });
    expect(label()).toBe("Thinking");
    expect(Array.from(dom.root.querySelectorAll(".k2b-chat-activity, .k2b-chat-message"))).toEqual(nodes);
  } finally {
    dispose();
    dom.cleanup();
    jest.useRealTimers();
  }
});

(isServer ? test.skip : test)("a survey left open when the answer breaks off says only that it was not answered", async () => {
  const dom = createDomTestHarness();
  const [state, setState] = createStore(emptyProjection());
  const emit = (event: AiStreamEvent) => setState(reconcile(reduceProjection(unwrap(state), event), { key: "id", merge: true }));
  const dispose = await renderFailedTurnTimeline(
    dom,
    { messages: () => visibleMessages(state), activeTurn: () => state.activeTurn },
    "de",
    () => {},
  );
  const base = { v: 1 as const, conversationId: "chat", turnId: "turn", attempt: 1 };
  const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
  const args = {
    title: "Neue Aufgabe: Inventur",
    questions: [
      {
        id: "where",
        type: "single",
        label: "Wohin soll die Aufgabe?",
        required: true,
        options: [
          { label: "Space Logistik", value: "space" },
          { label: "Meine persönlichen Aufgaben", value: "mine" },
        ],
      },
    ],
  };
  const survey = {
    id: "tool-survey",
    kind: "tool" as const,
    callId: "survey",
    name: "cloud_survey",
    args,
    frontendMode: "client_interaction" as const,
  };
  const card = () => dom.root.querySelector(".cloud-blocks__choice");
  try {
    let seq = 0;
    emit({ ...base, seq: ++seq, type: "turn_started", modelId: "model", providerModel: "model", blocks: [] });
    emit({ ...base, seq: ++seq, type: "block_set", block: { ...survey, status: "awaiting_client" } });
    await tick();
    // While Gustav waits for it, the question shows its choices.
    expect(card()?.querySelectorAll('[role="radio"]').length).toBe(2);

    // The answer did not come in time: the turn breaks off. One state: the card says it was not answered, its notice says
    // why. No locked choices, and nothing waits for Gustav to continue.
    const history: AiStoredMessage[] = [
      storedMessage(10, { role: "user", content: [{ type: "text", text: "Leg mir eine Aufgabe an" }] }),
      storedMessage(
        11,
        { role: "assistant", content: [{ type: "tool_call", id: "survey", name: "cloud_survey", args }] },
        { loopDoneReason: "error" },
      ),
    ];
    history.at(-1)!.meta = { turnError: { code: "wait_expired" } };
    emit({
      ...base,
      seq: ++seq,
      type: "turn_finished",
      status: "failed",
      error: "Die Freigabe oder Antwort kam nicht rechtzeitig.",
      messages: history,
    });
    await tick();
    const notice = dom.root.querySelector(".ai-turn__notice");
    expect(notice?.querySelector(".k2b-notice-card__title")?.textContent).toBe("Die Antwort wurde abgebrochen.");
    expect(notice?.querySelector(".k2b-notice-card__description")?.textContent).toContain(
      "Die Freigabe oder Antwort kam nicht rechtzeitig.",
    );
    expect(card()?.textContent).toContain("Neue Aufgabe: Inventur");
    expect(card()?.textContent).toContain("Nicht beantwortet.");
    // What was not answered stays readable.
    expect(card()?.textContent).toContain("Wohin soll die Aufgabe?");
    expect(card()?.querySelectorAll('[role="radio"]').length).toBe(0);
    expect(dom.root.textContent).not.toContain("weitermacht");
  } finally {
    dispose();
    dom.cleanup();
  }
});

(isServer ? test.skip : test)("thinking that runs on across blocks changes its word after 3 s of the whole phase", async () => {
  jest.useFakeTimers();
  setSystemTime(new Date("2026-11-16T09:00:00.000Z"));
  const dom = createDomTestHarness();
  const { Chat } = await import("@k2b/ui");
  const { createAiChatTimeline, AiChatActionsProvider } = await import("./presentation");
  const [state, setState] = createStore(emptyProjection());
  const emit = (event: AiWireEvent) => setState(reconcile(reduceProjection(state, event), { key: "id", merge: true }));
  const dispose = render(
    () => (
      <AiChatActionsProvider actions={{}}>
        {(() => {
          const items = createAiChatTimeline({ messages: createMemo(() => visibleMessages(state)), activeTurn: () => state.activeTurn });
          return <Chat.Timeline items={items()} />;
        })()}
      </AiChatActionsProvider>
    ),
    dom.root,
  );
  const base = { v: 1 as const, conversationId: "chat", turnId: "turn", attempt: 1 };
  const word = () => dom.root.querySelector(".ai-turn-work .k2b-chat-activity__word")?.textContent?.trim();
  const label = () => visibleText(dom.root.querySelector(".ai-turn-work .k2b-chat-activity__copy strong"));
  const load = { id: "tool-load", kind: "tool" as const, callId: "load", name: "load_tools", args: {} };
  try {
    // The line says "Thinking" all along: before the first block, in a thinking block, after a finished call, and in
    // the next thinking block. Each change of block arrives within a second, as in the Preview (finding 90).
    let seq = 1;
    emit({ ...base, seq: seq++, type: "turn_started", modelId: "model", providerModel: "model", blocks: [] });
    const steps: (() => void)[] = [
      () => emit({ ...base, seq: seq++, type: "block_delta", blockId: "think-1", blockKind: "thinking", delta: "Which tools" }),
      () => emit({ ...base, seq: seq++, type: "block_set", block: { ...load, status: "completed", result: {} } }),
      () => emit({ ...base, seq: seq++, type: "block_delta", blockId: "think-2", blockKind: "thinking", delta: "Now the notes" }),
      () => emit({ ...base, seq: seq++, type: "block_delta", blockId: "think-3", blockKind: "thinking", delta: "And the tasks" }),
    ];
    // The words load when the phase begins; their module is in the cache once this import settles.
    await import("./thinking-words");
    for (let flush = 0; flush < 5; flush++) await Promise.resolve();
    for (const step of steps) {
      jest.advanceTimersByTime(700);
      step();
      expect(label()).toBe("Thinking");
    }
    // 3.4 s into the phase: past its first 3 s, the word has changed, once the old one faded out.
    jest.advanceTimersByTime(600);
    expect(word()).toBeDefined();
    expect(word()).not.toBe("Thinking");
    // Screen readers heard once that Gustav thinks, by name.
    expect(document.querySelector("[data-k2b-live]")?.textContent).toContain("Gustav is thinking");
  } finally {
    dispose();
    dom.cleanup();
    jest.useRealTimers();
    setSystemTime();
  }
});

(isServer ? test.skip : test)("a step that starts right after a model retry times only itself", async () => {
  jest.useFakeTimers();
  const dom = createDomTestHarness();
  const { Chat } = await import("@k2b/ui");
  const { createAiChatTimeline, AiChatActionsProvider } = await import("./presentation");
  const [state, setState] = createStore(emptyProjection());
  const emit = (event: AiWireEvent) => setState(reconcile(reduceProjection(state, event), { key: "id", merge: true }));
  const dispose = render(
    () => (
      <AiChatActionsProvider actions={{}}>
        {(() => {
          const items = createAiChatTimeline({ messages: createMemo(() => visibleMessages(state)), activeTurn: () => state.activeTurn });
          return <Chat.Timeline items={items()} />;
        })()}
      </AiChatActionsProvider>
    ),
    dom.root,
  );
  const base = { v: 1 as const, conversationId: "chat", turnId: "turn", attempt: 1 };
  const workLine = () => dom.root.querySelector(".ai-turn-work");
  const label = () => visibleText(workLine()?.querySelector(".k2b-chat-activity__copy strong"));
  const clock = () => workLine()?.querySelector(".k2b-chat-activity__duration")?.textContent?.trim();
  const read = { id: "tool-read", kind: "tool" as const, callId: "read", name: "read_file", args: { path: "/a.csv" } };
  const run = { id: "tool-run", kind: "tool" as const, callId: "run", name: "code_run", args: { title: "Report" } };
  try {
    emit({ ...base, seq: 1, type: "turn_started", modelId: "model", providerModel: "model", blocks: [] });
    emit({ ...base, seq: 2, type: "block_set", block: { ...read, status: "completed", result: {} } });
    jest.advanceTimersByTime(5_000);

    // The model call waits 30 seconds for its retry; the shown time stands.
    emit({ ...base, seq: 3, type: "provider_retry" });
    expect(label()).toBe("Reconnecting");
    jest.advanceTimersByTime(30_000);
    expect(clock()).toBe("5 s");

    // The next step starts with the true work time and is timed from there.
    emit({ ...base, seq: 4, type: "block_set", block: { ...run, status: "running" } });
    expect(clock()).toBe("35 s");
    jest.advanceTimersByTime(16_000);
    expect(label()).toBe("Running code · Report");
    jest.advanceTimersByTime(30_000);
    expect(label()).toBe("Running code · 46 s");
  } finally {
    dispose();
    dom.cleanup();
    jest.useRealTimers();
  }
});

const renderFailedTurnTimeline = async (
  dom: ReturnType<typeof createDomTestHarness>,
  source: { messages: () => readonly AiStoredMessage[]; activeTurn: () => ReturnType<typeof emptyProjection>["activeTurn"] },
  locale: string,
  onContinueTurn?: (message: string) => void,
) => {
  const { Chat, LocaleProvider } = await import("@k2b/ui");
  const { createAiChatTimeline, AiChatActionsProvider } = await import("./presentation");
  return render(
    () => (
      <LocaleProvider locale={locale}>
        <AiChatActionsProvider actions={{ onContinueTurn }}>
          {(() => {
            const items = createAiChatTimeline(source);
            return <Chat.Timeline items={items()} />;
          })()}
        </AiChatActionsProvider>
      </LocaleProvider>
    ),
    dom.root,
  );
};

(isServer ? test.skip : test).each(["de", "en"])("a host rejection keeps its localized reason out of the title (%s)", async (locale) => {
  const dom = createDomTestHarness();
  const reason =
    locale === "de"
      ? "Für das Modell Test Model ist kein Preis hinterlegt. Die Administration kann den Preis eintragen."
      : "No price is configured for Test Model. An administrator can enter the price.";
  const history = [
    storedMessage(
      10,
      { role: "user", content: [{ type: "text", text: "Morning briefing" }] },
      { meta: { turnError: { code: "host_rejected", message: reason } } },
    ),
  ];
  const dispose = await renderFailedTurnTimeline(dom, { messages: () => history, activeTurn: () => null }, locale, () => {});
  try {
    await new Promise((resolve) => setTimeout(resolve, 0));
    const notice = dom.root.querySelector(".ai-turn__notice");
    expect(notice?.querySelector(".k2b-notice-card__title")?.textContent).toBe(
      locale === "de" ? "Die Antwort wurde abgebrochen." : "The answer was interrupted.",
    );
    expect(notice?.querySelector(".k2b-notice-card__description")?.textContent).toBe(reason);
    expect(notice?.querySelector("button")).toBeNull();
  } finally {
    dispose();
    dom.cleanup();
  }
});

(isServer ? test.skip : test).each([
  { code: "model_unavailable", rounds: 3, locale: "en" },
  { code: "tool_failed", rounds: 1, locale: "en" },
  { code: "tool_failed", rounds: 1, locale: "de" },
] as const)("failed steps end visibly live and after reload ($code, $locale)", async ({ code, rounds, locale }) => {
  const dom = createDomTestHarness();
  const [state, setState] = createStore(emptyProjection());
  const emit = (event: AiStreamEvent) => setState(reconcile(reduceProjection(unwrap(state), event), { key: "id", merge: true }));
  let dispose = await renderFailedTurnTimeline(
    dom,
    { messages: () => visibleMessages(state), activeTurn: () => state.activeTurn },
    locale,
    () => {},
  );
  const base = { v: 1 as const, conversationId: "chat", turnId: "turn", attempt: 1 };
  const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
  const progress = "I am passing the text correctly now.";
  const reason =
    locale === "de"
      ? "Ein Schritt ist fehlgeschlagen, und das Modell hat danach nicht geantwortet."
      : code === "tool_failed"
        ? "A step failed, and the model stopped without an answer."
        : "The model service did not answer.";
  const history: AiStoredMessage[] = [storedMessage(10, { role: "user", content: [{ type: "text", text: "Edit the note" }] })];
  let seq = 0;
  // Work text may be read in the disclosure, but must never become the final answer.
  const outsideWork = () => {
    const copy = dom.document.createElement("div");
    copy.innerHTML = dom.root.innerHTML;
    for (const work of copy.querySelectorAll(".ai-turn-work")) work.remove();
    return copy.textContent;
  };
  try {
    emit({ ...base, seq: ++seq, type: "turn_started", modelId: "model", providerModel: "model", blocks: [] });
    await tick();
    const turn = dom.root.querySelector(".ai-turn");
    for (let round = 0; round < rounds; round++) {
      const callId = `search-${round}`;
      emit({ ...base, seq: ++seq, type: "block_delta", blockId: `text-${round}`, blockKind: "text", delta: progress });
      emit({
        ...base,
        seq: ++seq,
        type: "block_set",
        block: {
          id: `tool-${callId}`,
          kind: "tool",
          callId,
          name: "search_tools",
          args: { query: 42 },
          status: "failed",
          result: "Invalid query",
          isError: true,
        },
      });
      history.push(
        storedMessage(
          11 + round * 2,
          {
            role: "assistant",
            content: [
              { type: "text", text: progress },
              { type: "tool_call", id: callId, name: "search_tools", args: { query: 42 } },
            ],
          },
          round === rounds - 1 && code === "model_unavailable" ? { loopDoneReason: "error" } : {},
        ),
        storedMessage(12 + round * 2, { role: "tool_result", callId, name: "search_tools", result: "Invalid query", isError: true }),
      );
    }
    if (code === "tool_failed") history.push(storedMessage(13, { role: "assistant", content: [] }, { loopDoneReason: "error" }));
    history.at(-1)!.meta = { turnError: { code } };
    await tick();
    expect(dom.root.querySelector(".ai-turn__notice")).toBeNull();
    emit({ ...base, seq: ++seq, type: "turn_finished", status: "failed", error: aiTurnErrorText({ code }, locale), messages: history });
    await tick();
    expect(dom.root.querySelector(".ai-turn")).toBe(turn);
    const notice = dom.root.querySelector(".ai-turn__notice");
    const noticeText = notice?.textContent;
    expect(notice?.querySelector(".k2b-notice-card__title")?.textContent).toBe(
      locale === "de" ? "Die Antwort wurde abgebrochen." : "The answer was interrupted.",
    );
    expect(notice?.querySelector(".k2b-notice-card__description")?.textContent).toContain(reason);
    expect(noticeText).toContain(reason);
    expect(noticeText).toContain(locale === "de" ? "Weiterarbeiten" : "Continue");
    expect(outsideWork()).not.toContain(progress);
    expect(turn?.lastElementChild).toBe(notice);
    // Unrelated later history must keep the same turn and notice nodes.
    setState("messages", (messages) => [
      ...messages,
      storedMessage(20, { role: "user", content: [{ type: "text", text: "Next question" }] }, { loopId: "next" }),
    ]);
    await tick();
    expect(dom.root.querySelector(".ai-turn")).toBe(turn);
    expect(dom.root.querySelector(".ai-turn__notice")).toBe(notice);
    dispose();
    dispose = await renderFailedTurnTimeline(dom, { messages: () => history, activeTurn: () => null }, locale, () => {});
    await tick();
    expect(dom.root.querySelector(".ai-turn__notice")?.textContent).toBe(noticeText);
    expect(outsideWork()).not.toContain(progress);
    expect(dom.root.querySelector(".ai-turn")?.lastElementChild).toBe(dom.root.querySelector(".ai-turn__notice"));
  } finally {
    dispose();
    dom.cleanup();
  }
});

(isServer ? test.skip : test)("a failed answer keeps the text it had begun and is not announced as ready", async () => {
  const dom = createDomTestHarness();
  const [state, setState] = createStore(emptyProjection());
  const emit = (event: AiStreamEvent) => setState(reconcile(reduceProjection(unwrap(state), event), { key: "id", merge: true }));
  const dispose = await renderFailedTurnTimeline(
    dom,
    { messages: () => visibleMessages(state), activeTurn: () => state.activeTurn },
    "de",
    () => {},
  );
  const base = { v: 1 as const, conversationId: "chat", turnId: "turn", attempt: 1 };
  const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
  const read = { id: "tool-read", kind: "tool" as const, callId: "read", name: "read_file", args: { path: "/q1.csv" } };
  const answer = "Jana fragt zwei Dinge:";
  try {
    emit({ ...base, seq: 1, type: "turn_started", modelId: "model", providerModel: "model", blocks: [] });
    emit({ ...base, seq: 2, type: "block_set", block: { ...read, status: "completed", result: "a" } });
    emit({ ...base, seq: 3, type: "block_delta", blockId: "a2-t0-0", blockKind: "text", delta: answer });
    await tick();
    emit({
      ...base,
      seq: 4,
      type: "turn_finished",
      status: "failed",
      error: "Der KI-Dienst hat nicht geantwortet.",
      messages: [
        storedMessage(10, { role: "user", content: [{ type: "text", text: "Was fragt Jana?" }] }),
        storedMessage(11, { role: "assistant", content: [{ type: "tool_call", id: "read", name: "read_file", args: read.args }] }),
        storedMessage(12, { role: "tool_result", callId: "read", name: "read_file", result: "a", isError: false }),
        storedMessage(
          13,
          { role: "assistant", content: [{ type: "text", text: answer }] },
          { loopDoneReason: "error", meta: { turnError: { code: "model_unavailable" } } },
        ),
      ],
    });
    await tick();
    expect(dom.root.querySelector(".ai-turn__text")?.textContent).toContain(answer);
    expect(dom.root.querySelector(".ai-turn__notice")?.textContent).toContain("Was bis hier steht, bleibt erhalten.");
    // Screen readers hear why the answer broke off, never that it is ready (announcements land after 100 ms).
    await new Promise((resolve) => setTimeout(resolve, 500));
    const heard = document.querySelector("[data-k2b-live]")?.textContent ?? "";
    expect(heard).toContain("Die Antwort wurde abgebrochen: Der KI-Dienst hat nicht geantwortet. Was bis hier steht, bleibt erhalten.");
    expect(heard).not.toContain("Antwort fertig");
  } finally {
    dispose();
    dom.cleanup();
  }
});

// Cloud now stores this ending as failed with provider_stopped (#3755); older history has it as a completed turn.
(isServer ? test.skip : test).each(["completed", "failed"] as const)(
  "a %s turn that ends after its steps without any answer says so and offers to go on, never ends in silence",
  async (status) => {
    const dom = createDomTestHarness();
    const [state, setState] = createStore(emptyProjection());
    const emit = (event: AiStreamEvent) => setState(reconcile(reduceProjection(unwrap(state), event), { key: "id", merge: true }));
    const continued: string[] = [];
    const dispose = await renderFailedTurnTimeline(
      dom,
      { messages: () => visibleMessages(state), activeTurn: () => state.activeTurn },
      "de",
      (message) => {
        continued.push(message);
      },
    );
    const base = { v: 1 as const, conversationId: "chat", turnId: "turn", attempt: 1 };
    const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
    const write = { id: "tool-write", kind: "tool" as const, callId: "write", name: "write_file", args: { path: "/code.ts" } };
    try {
      emit({ ...base, seq: 1, type: "turn_started", modelId: "model", providerModel: "model", blocks: [] });
      emit({ ...base, seq: 2, type: "block_set", block: { ...write, status: "completed", result: "ok" } });
      await tick();
      expect(dom.root.querySelector(".ai-turn__notice")).toBeNull();
      // The model answers with an empty message and a normal stop (kimi-k3 in the Preview, finding 85).
      emit({
        ...base,
        seq: 3,
        type: "turn_finished",
        status,
        error: status === "failed" ? "Der KI-Anbieter hat diese Antwort vorzeitig beendet." : null,
        messages: [
          storedMessage(10, { role: "user", content: [{ type: "text", text: "Bau die Automation fertig." }] }),
          storedMessage(11, { role: "assistant", content: [{ type: "tool_call", id: "write", name: "write_file", args: write.args }] }),
          storedMessage(12, { role: "tool_result", callId: "write", name: "write_file", result: "ok", isError: false }),
          storedMessage(
            13,
            { role: "assistant", content: [] },
            status === "failed"
              ? { loopDoneReason: "error", stopReason: "stop", meta: { turnError: { code: "provider_stopped" } } }
              : { loopDoneReason: "stop", stopReason: "stop" },
          ),
        ],
      });
      await tick();
      expect(dom.root.querySelectorAll(".ai-turn__notice")).toHaveLength(1);
      const notice = dom.root.querySelector(".ai-turn__notice");
      expect(notice?.textContent).toContain("Die Antwort endete ohne Text.");
      expect(notice?.textContent).toContain("Die Schritte oben bleiben.");
      const button = [...(notice?.querySelectorAll("button") ?? [])].find((element) => element.textContent?.includes("Weiterarbeiten"));
      expect(button).toBeDefined();
      button!.click();
      await tick();
      expect(continued).toEqual(["Mach an der Stelle weiter, an der du aufgehört hast."]);
    } finally {
      dispose();
      dom.cleanup();
    }
  },
);

(isServer ? test.skip : test)("a failed turn keeps its elements and names its reason and next step in the reader's language", async () => {
  const dom = createDomTestHarness();
  const [state, setState] = createStore(emptyProjection());
  const emit = (event: AiStreamEvent) => setState(reconcile(reduceProjection(unwrap(state), event), { key: "id", merge: true }));
  const continued: string[] = [];
  const dispose = await renderFailedTurnTimeline(
    dom,
    { messages: () => visibleMessages(state), activeTurn: () => state.activeTurn },
    "de",
    (message) => {
      continued.push(message);
    },
  );
  const base = { v: 1 as const, conversationId: "chat", turnId: "turn", attempt: 1 };
  const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
  const read = { id: "tool-read", kind: "tool" as const, callId: "read", name: "read_file", args: { path: "/q1.csv" } };
  try {
    emit({ ...base, seq: 1, type: "turn_started", modelId: "model", providerModel: "model", blocks: [] });
    emit({ ...base, seq: 2, type: "block_delta", blockId: "a1-t0-0", blockKind: "text", delta: "Jetzt lese ich die Daten." });
    emit({ ...base, seq: 3, type: "block_set", block: { ...read, status: "completed", result: "a" } });
    await tick();
    const turn = dom.root.querySelector(".ai-turn");
    expect(dom.root.querySelector(".ai-turn__notice")).toBeNull();

    emit({
      ...base,
      seq: 4,
      type: "turn_finished",
      status: "failed",
      error: "Der KI-Dienst hat nicht geantwortet.",
      messages: [
        storedMessage(10, { role: "user", content: [{ type: "text", text: "Lies die Daten" }] }),
        storedMessage(
          11,
          {
            role: "assistant",
            content: [
              { type: "text", text: "Jetzt lese ich die Daten." },
              { type: "tool_call", id: "read", name: "read_file", args: read.args },
            ],
          },
          { loopDoneReason: "error" },
        ),
        storedMessage(
          12,
          { role: "tool_result", callId: "read", name: "read_file", result: "a", isError: false },
          { meta: { turnError: { code: "model_unavailable" } } },
        ),
      ],
    });
    await tick();
    expect(state.activeTurn).toBeNull();
    // The live turn becomes history in place; its status text folds into the work line, the notice ends the turn.
    expect(dom.root.querySelector(".ai-turn")).toBe(turn);
    expect(dom.root.textContent).not.toContain("Jetzt lese ich die Daten.");
    const notice = dom.root.querySelector(".ai-turn__notice");
    expect(notice?.querySelector(".k2b-notice-card__title")?.textContent).toBe("Die Antwort wurde abgebrochen.");
    expect(notice?.querySelector(".k2b-notice-card__description")?.textContent).toBe(
      "Der KI-Dienst hat nicht geantwortet. Was bis hier steht, bleibt erhalten.",
    );
    expect(dom.root.querySelector(".ai-turn > :last-child")).toBe(notice);
    // The notice says why; the work line reads like any finished turn.
    expect(dom.root.querySelector(".ai-turn-work")?.textContent).not.toContain("abgebrochen");

    const live = dom.root.querySelector(".ai-turn")?.parentElement?.innerHTML;
    const history = structuredClone(unwrap(state.messages));

    const button = [...(notice?.querySelectorAll("button") ?? [])].find((element) => element.textContent?.includes("Weiterarbeiten"));
    expect(button).toBeDefined();
    button!.click();
    await tick();
    expect(continued).toEqual(["Mach an der Stelle weiter, an der du aufgehört hast."]);

    // Once the chat moved on, the turn keeps its reason but no longer offers to continue.
    setState("messages", (messages) => [
      ...messages,
      storedMessage(13, { role: "user", content: [{ type: "text", text: "Neue Frage" }] }, { loopId: "next" }),
    ]);
    await tick();
    expect(dom.root.querySelector(".ai-turn__notice")).toBe(notice);
    expect(notice?.textContent).not.toContain("Weiterarbeiten");

    // A reload renders the same turn from history alone.
    dispose();
    const reloaded = await renderFailedTurnTimeline(dom, { messages: () => history, activeTurn: () => null }, "de", () => {});
    try {
      await tick();
      expect(dom.root.querySelector(".ai-turn")?.parentElement?.innerHTML).toBe(live);
    } finally {
      reloaded();
    }
  } finally {
    dispose();
    dom.cleanup();
  }
});

(isServer ? test.skip : test)("a turn that failed before the model answered shows its reason where its progress stood", async () => {
  const dom = createDomTestHarness();
  const [state, setState] = createStore(emptyProjection());
  const emit = (event: AiStreamEvent) => setState(reconcile(reduceProjection(unwrap(state), event), { key: "id", merge: true }));
  const continued: string[] = [];
  const dispose = await renderFailedTurnTimeline(
    dom,
    { messages: () => visibleMessages(state), activeTurn: () => state.activeTurn },
    "en",
    (message) => {
      continued.push(message);
    },
  );
  const base = { v: 1 as const, conversationId: "chat", turnId: "turn", attempt: 1 };
  const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
  try {
    emit({ ...base, seq: 1, type: "turn_started", modelId: "model", providerModel: "model", blocks: [] });
    await tick();
    const progress = dom.root.querySelector(".ai-turn");
    expect(progress).not.toBeNull();
    emit({
      ...base,
      seq: 2,
      type: "turn_finished",
      status: "failed",
      error: "Your AI usage limit for this period is reached.",
      messages: [
        storedMessage(
          10,
          { role: "user", content: [{ type: "text", text: "Summarize" }] },
          { meta: { turnError: { code: "quota_exhausted" } } },
        ),
      ],
    });
    await tick();
    expect(dom.root.querySelector(".ai-turn")).toBe(progress);
    expect(dom.root.querySelector(".ai-turn-work")).toBeNull();
    const notice = dom.root.querySelector(".ai-turn__notice");
    expect(notice?.querySelector(".k2b-notice-card__title")?.textContent).toBe("The answer was interrupted.");
    expect(notice?.textContent).toContain("You can continue once it resets.");
    // Another turn would meet the same limit, so the notice offers no Continue.
    expect(notice?.querySelector("button")).toBeNull();
  } finally {
    dispose();
    dom.cleanup();
  }
});

(isServer ? test.skip : test)("a turn that failed after an accepted answer ends with its notice below the answer, in place", async () => {
  const dom = createDomTestHarness();
  const [state, setState] = createStore(emptyProjection());
  const emit = (event: AiStreamEvent) => setState(reconcile(reduceProjection(unwrap(state), event), { key: "id", merge: true }));
  const dispose = await renderFailedTurnTimeline(
    dom,
    { messages: () => visibleMessages(state), activeTurn: () => state.activeTurn },
    "en",
    () => {},
  );
  const base = { v: 1 as const, conversationId: "chat", turnId: "turn", attempt: 1 };
  const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
  const args = { title: "Invoice details", questions: [{ id: "amount", type: "text", label: "Amount" }] };
  const answer = { submitted: true, answers: { amount: "150 EUR" } };
  try {
    emit({ ...base, seq: 1, type: "turn_started", modelId: "model", providerModel: "model", blocks: [] });
    emit({
      ...base,
      seq: 2,
      type: "block_set",
      block: { id: "tool:survey-1", kind: "tool", callId: "survey-1", name: "survey", args, status: "completed", result: answer },
    });
    await tick();
    // After the answer, the live turn shows its progress below it.
    const progress = dom.root.querySelector(".ai-turn");
    expect(dom.root.textContent).toContain("150 EUR");
    expect(progress).not.toBeNull();

    emit({
      ...base,
      seq: 3,
      type: "turn_finished",
      status: "failed",
      error: "The model service did not answer.",
      messages: [
        storedMessage(10, { role: "user", content: [{ type: "text", text: "Book the invoice" }] }),
        storedMessage(
          11,
          { role: "assistant", content: [{ type: "tool_call", id: "survey-1", name: "survey", args }] },
          { loopDoneReason: "error" },
        ),
        storedMessage(
          12,
          { role: "tool_result", callId: "survey-1", name: "survey", result: answer, isError: false },
          { meta: { turnError: { code: "model_unavailable" } } },
        ),
      ],
    });
    await tick();
    expect(state.activeTurn).toBeNull();
    // The notice takes the progress's place, so nothing above it moves.
    expect(dom.root.querySelector(".ai-turn")).toBe(progress);
    const notice = dom.root.querySelector(".ai-turn__notice");
    expect(notice?.textContent).toContain("The model service did not answer.");
    expect(dom.root.textContent?.indexOf("150 EUR")).toBeLessThan(dom.root.textContent?.indexOf("The answer was interrupted.") ?? -1);
  } finally {
    dispose();
    dom.cleanup();
  }
});

(isServer ? test.skip : test)("a forwarded request whose turn failed before the model answered shows the notice below it", async () => {
  const dom = createDomTestHarness();
  const [state, setState] = createStore(emptyProjection());
  const emit = (event: AiStreamEvent) => setState(reconcile(reduceProjection(unwrap(state), event), { key: "id", merge: true }));
  const dispose = await renderFailedTurnTimeline(
    dom,
    { messages: () => visibleMessages(state), activeTurn: () => state.activeTurn },
    "en",
    () => {},
  );
  const base = { v: 1 as const, conversationId: "chat", turnId: "turn", attempt: 1 };
  const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
  const agentMessage = { id: "forward-1", sourceChatId: "cSrc12", sourceTurnId: "tSrc12", sourceTitle: "Planning" };
  try {
    emit({ ...base, seq: 1, type: "turn_started", modelId: "model", providerModel: "model", blocks: [] });
    await tick();
    const progress = dom.root.querySelector(".ai-turn");
    expect(progress).not.toBeNull();
    emit({
      ...base,
      seq: 2,
      type: "turn_finished",
      status: "failed",
      error: "The model service did not answer.",
      messages: [
        storedMessage(
          10,
          { role: "user", content: [{ type: "text", text: "Message from Planning\n\nPlease check the budget." }] },
          { meta: { agentMessage, turnError: { code: "model_unavailable" } } },
        ),
      ],
    });
    await tick();
    expect(dom.root.textContent).toContain("Please check the budget.");
    expect(dom.root.querySelector(".ai-turn")).toBe(progress);
    expect(dom.root.querySelector(".ai-turn__notice")?.textContent).toContain("The model service did not answer.");
  } finally {
    dispose();
    dom.cleanup();
  }
});

(isServer ? test.skip : test)(
  "a live text turns into a quiet status when a step starts after it; only the answer keeps answer style",
  async () => {
    const dom = createDomTestHarness();
    const { Chat } = await import("@k2b/ui");
    const { createAiChatTimeline, AiChatActionsProvider } = await import("./presentation");
    const [state, setState] = createStore(emptyProjection());
    const emit = (event: AiStreamEvent) => setState(reconcile(reduceProjection(unwrap(state), event), { key: "id", merge: true }));
    const dispose = render(
      () => (
        <AiChatActionsProvider actions={{}}>
          {(() => {
            const items = createAiChatTimeline({ messages: createMemo(() => visibleMessages(state)), activeTurn: () => state.activeTurn });
            return <Chat.Timeline items={items()} />;
          })()}
        </AiChatActionsProvider>
      ),
      dom.root,
    );
    const stored = (
      turnId: string,
      seq: number,
      message: AiStoredMessage["message"],
      patch: Partial<AiStoredMessage> = {},
    ): AiStoredMessage => ({
      id: `${turnId}-m${seq}`,
      shortId: `${turnId}-m${seq}`,
      conversationId: "chat",
      seq,
      kind: "message",
      message,
      loopId: turnId,
      modelId: null,
      providerModel: null,
      usage: null,
      stopReason: null,
      loopAggregate: null,
      loopDoneReason: null,
      compactedAt: null,
      meta: null,
      createdAt: "2026-10-06T10:00:00.000Z",
      ...patch,
    });
    const read = { id: "tool-read", kind: "tool" as const, callId: "read", name: "read_file", args: { path: "/chart.json" } };
    const write = { id: "tool-write", kind: "tool" as const, callId: "write", name: "write_file", args: { path: "/app.js" } };
    const status = "Good news: the chart API returns the data. Now I write the app files.";
    const answer = "The app is ready.";
    const place = () => dom.root.querySelector<HTMLElement>(".ai-turn__text");
    const quiet = () => place()?.classList.contains("ai-turn__text--status");
    const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
    const history = (turnId: string, loopDoneReason: "stop" | "aborted", final: boolean, at = turnId === "turn" ? 0 : 10) => [
      stored(turnId, at + 10, { role: "user", content: [{ type: "text", text: "Build the chart app" }] }),
      stored(turnId, at + 11, { role: "assistant", content: [{ type: "tool_call", id: "read", name: "read_file", args: read.args }] }),
      stored(turnId, at + 12, { role: "tool_result", callId: "read", name: "read_file", result: "{}", isError: false }),
      stored(
        turnId,
        at + 13,
        {
          role: "assistant",
          content: [
            { type: "text", text: status },
            { type: "tool_call", id: "write", name: "write_file", args: write.args },
          ],
        },
        final ? {} : { loopDoneReason },
      ),
      ...(final
        ? [
            stored(turnId, at + 14, { role: "tool_result", callId: "write", name: "write_file", result: "ok", isError: false }),
            stored(turnId, at + 15, { role: "assistant", content: [{ type: "text", text: answer }] }, { loopDoneReason }),
          ]
        : []),
    ];
    const live = (turnId: string) => {
      const base = { v: 1 as const, conversationId: "chat", turnId, attempt: 1 };
      let seq = 0;
      emit({ ...base, seq: ++seq, type: "turn_started", modelId: "model", providerModel: "model", blocks: [] });
      emit({ ...base, seq: ++seq, type: "block_set", block: { ...read, status: "completed", result: "{}" } });
      emit({ ...base, seq: ++seq, type: "block_delta", blockId: `${turnId}-t1`, blockKind: "text", delta: status });
      return { base, next: () => ++seq };
    };
    try {
      // A live update alongside work steps is quiet from its first paint.
      const first = live("turn");
      await tick();
      expect(place()?.textContent).toContain(status);
      expect(quiet()).toBe(true);
      // A step starts after it: the same element stays quiet.
      emit({ ...first.base, seq: first.next(), type: "block_set", block: { ...write, status: "running" } });
      await tick();
      const element = place();
      expect(element?.textContent).toContain(status);
      expect(quiet()).toBe(true);
      expect(element?.getAttribute("aria-live")).toBe("off");
      // The next text replaces the status once its first sentence is complete, and may be the answer again.
      emit({ ...first.base, seq: first.next(), type: "block_set", block: { ...write, status: "completed", result: "ok" } });
      emit({ ...first.base, seq: first.next(), type: "block_delta", blockId: "turn-t2", blockKind: "text", delta: "The app" });
      await tick();
      expect(quiet()).toBe(true);
      emit({ ...first.base, seq: first.next(), type: "block_delta", blockId: "turn-t2", blockKind: "text", delta: " is ready." });
      await tick();
      expect(place()).toBe(element);
      expect(place()?.textContent).toContain(answer);
      expect(quiet()).toBe(true);
      // Completed: the final message keeps its element and takes answer style.
      emit({
        ...first.base,
        seq: first.next(),
        type: "turn_finished",
        status: "completed",
        error: null,
        messages: history("turn", "stop", true),
      });
      await tick();
      expect(state.activeTurn).toBeNull();
      expect(place()).toBe(element);
      expect(quiet()).toBe(false);

      // Stopped while a step ran after the status: the stopped turn has no final message; its texts stay in the work line.
      const second = live("turn2");
      emit({
        ...second.base,
        seq: second.next(),
        type: "block_set",
        block: { ...write, id: "tool-write-2", callId: "write2", status: "running" },
      });
      await tick();
      const turns = () => dom.root.querySelectorAll(".ai-turn");
      expect(turns()).toHaveLength(2);
      expect(turns()[1]?.querySelector(".ai-turn__text--status")?.textContent).toContain(status);
      emit({
        ...second.base,
        seq: second.next(),
        type: "turn_finished",
        status: "aborted",
        error: null,
        messages: history("turn2", "aborted", false),
      });
      await tick();
      expect(turns()).toHaveLength(2);
      expect(turns()[1]?.querySelector(".ai-turn__text")).toBeNull();
    } finally {
      dispose();
      dom.cleanup();
    }
  },
);
