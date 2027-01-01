import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  AI_INVALIDATION_DOMAINS,
  type AiInvalidation,
  type AiInvalidationDomain,
  AiInvalidationSchema,
  AiResourceIdSchema,
} from "@k2b/cloud/ai/live-events";
import { liveConnection } from "@k2b/cloud/browser/live";
import { createRoot } from "solid-js";
import { isServer } from "solid-js/web";
import { z } from "zod";
import { createDomTestHarness, type DomTestHarness } from "../../../../../../packages/ui/test/dom";
import { createAssistantLiveHub, followAssistantLive, followMessageDrafts, matchesAssistantInvalidation } from "./assistant-live";

class FakeWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 3;
  static instances: FakeWebSocket[] = [];

  readyState = FakeWebSocket.CONNECTING;
  sent: { t: string; id?: string; channel?: string; scope?: unknown; after?: string }[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event: { code: number; reason: string }) => void) | null = null;
  onerror: (() => void) | null = null;

  constructor(readonly url: string) {
    FakeWebSocket.instances.push(this);
  }
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  open() {
    this.readyState = FakeWebSocket.OPEN;
    this.onopen?.();
  }
  message(frame: unknown) {
    this.onmessage?.({ data: JSON.stringify(frame) });
  }
  close(code = 1000, reason = "") {
    if (this.readyState === FakeWebSocket.CLOSED) return;
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.({ code, reason });
  }
}

const settle = async () => {
  for (let index = 0; index < 20; index += 1) await Promise.resolve();
};

const change = (domains: AiInvalidationDomain[], ids: { conversationId?: string } = {}): AiInvalidation => ({
  type: "ai.invalidated",
  changeId: crypto.randomUUID(),
  conversationId: ids.conversationId ?? null,
  domains,
  at: "2026-10-05T10:00:00.000Z",
});

describe("Assistant live updates", () => {
  if (isServer) {
    test.skip("runs with browser conditions", () => {});
    return;
  }

  const originalWebSocket = globalThis.WebSocket;
  let dom: DomTestHarness;
  const cleanups: Array<() => void> = [];

  beforeEach(() => {
    dom = createDomTestHarness();
    Object.defineProperty(dom.document, "visibilityState", { configurable: true, get: () => "visible" });
    FakeWebSocket.instances = [];
    (globalThis as unknown as { WebSocket: unknown }).WebSocket = FakeWebSocket;
  });

  afterEach(() => {
    for (const cleanup of cleanups.splice(0).reverse()) cleanup();
    (globalThis as unknown as { WebSocket: unknown }).WebSocket = originalWebSocket;
    dom.cleanup();
  });

  const socket = () => {
    const latest = FakeWebSocket.instances.at(-1);
    if (!latest) throw new Error("No socket was opened");
    return latest;
  };

  /** Closes the socket as a restarting replica does and opens the one the client reconnects with. */
  const reconnect = async () => {
    const before = FakeWebSocket.instances.length;
    socket().close(1012, "restart");
    const deadline = Date.now() + 5_000;
    while (FakeWebSocket.instances.length === before) {
      if (Date.now() > deadline) throw new Error("The client did not reconnect");
      await Bun.sleep(25);
    }
    socket().open();
  };

  /** Follows from `cursor` and records which views reloaded; `gate` holds back the reload of the conversation files. */
  const follow = (cursor: string, gate: Promise<void> = Promise.resolve()) => {
    const hub = createAssistantLiveHub();
    const reloaded: string[] = [];
    const view = (name: string, domains: AiInvalidationDomain[], ids: { conversationId?: string } = {}) =>
      hub.register({
        matches: matchesAssistantInvalidation(domains, ids),
        invalidate: async () => {
          if (name === "files") await gate;
          reloaded.push(name);
        },
      });
    view("sidebar", ["conversation-list"]);
    view("files", ["conversation-files"], { conversationId: "Chat01" });
    for (const domain of AI_INVALIDATION_DOMAINS) view(domain, [domain]);
    const states: string[] = [];
    const subscription = followAssistantLive(hub, {
      cursor,
      failing: (failing) => states.push(failing ? "failing" : "ok"),
      stopped: () => states.push("stopped"),
    });
    cleanups.push(() => subscription.close());
    return { reloaded, states };
  };

  test("subscribes to the user channel of Core's socket from the page's cursor", async () => {
    follow("s6t.live.10");
    expect(socket().url).toContain("/api/ai/live");
    socket().open();
    expect(socket().sent).toEqual([{ t: "sub", id: expect.any(String), channel: "user", scope: {}, after: "s6t.live.10" }]);
  });

  test("an update reloads only the views it matches, and the cursor moves only after they reloaded", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { reloaded } = follow("s6t.live.10", gate);
    socket().open();
    const id = socket().sent[0]?.id;
    socket().message({ t: "ready", id, cursor: "s6t.live.10" });
    socket().message({ t: "event", id, cursor: "s6t.live.11", data: change(["conversation-files"], { conversationId: "Chat02" }) });
    await settle();
    // Another chat's files: only the domain-wide view matches.
    expect(reloaded).toEqual(["conversation-files"]);

    socket().message({ t: "event", id, cursor: "s6t.live.12", data: change(["conversation-files"], { conversationId: "Chat01" }) });
    await settle();
    expect(reloaded).toEqual(["conversation-files", "conversation-files"]);

    // The chat's files still load: a reconnect now resumes after the first update, so the second is delivered again.
    await reconnect();
    expect(socket().sent.at(-1)?.after).toBe("s6t.live.11");

    release();
    await settle();
    expect(reloaded).toEqual(["conversation-files", "conversation-files", "files"]);
    await reconnect();
    expect(socket().sent.at(-1)?.after).toBe("s6t.live.12");
  });

  test("a batch of updates reloads each matching view once", async () => {
    const hub = createAssistantLiveHub();
    const reloaded: string[] = [];
    for (const [name, domains] of [
      ["sidebar", ["conversation-list"]],
      ["sources", ["conversation-sources"]],
      ["files", ["conversation-files"]],
    ] as const) {
      hub.register({ matches: matchesAssistantInvalidation(domains), invalidate: async () => void reloaded.push(name) });
    }
    await hub.apply([change(["conversation-list"], { conversationId: "Chat01" }), change(["conversation-sources", "conversation-detail"])]);
    expect(reloaded).toEqual(["sidebar", "sources"]);
  });

  test("a recording reloads the views of its own chat; updates that were missed reload every view of recordings", async () => {
    const hub = createAssistantLiveHub();
    const reloaded: string[] = [];
    for (const [name, domains, conversationId] of [
      ["recordings of this chat", ["recordings"], "Chat01"],
      ["recordings of another chat", ["recordings"], "Chat02"],
      ["files of this chat", ["conversation-files"], "Chat01"],
    ] as const)
      hub.register({
        matches: matchesAssistantInvalidation(domains, { conversationId }),
        invalidate: async () => void reloaded.push(name),
      });
    const loaded: string[] = [];
    const dispose = createRoot((dispose) => {
      followMessageDrafts(
        {
          activeConversationId: () => "Chat01",
          draftOf: () => ({ revision: 3 }),
          loadDraft: async (id) => void loaded.push(id),
        },
        hub,
        "s6t.live.10",
      );
      return dispose;
    });
    cleanups.push(dispose);
    await settle();
    socket().open();
    await settle();
    const id = socket().sent.find((frame) => frame.channel === "draft")?.id;
    expect(id).toBeString();
    socket().message({ t: "ready", id, cursor: "s6t.live.10" });
    socket().message({ t: "event", id, cursor: "s6t.live.11", data: { type: "ai.recordings_changed", conversationId: "Chat01" } });
    await settle();
    expect(reloaded).toEqual(["recordings of this chat"]);
    expect(loaded).toEqual([]);

    reloaded.length = 0;
    socket().message({ t: "event", id, cursor: "s6t.live.12", data: { type: "ai.draft_changed", conversationId: "Chat01", revision: 4 } });
    await settle();
    expect(reloaded).toEqual([]);
    expect(loaded).toEqual(["Chat01"]);

    socket().message({ t: "resync", id, cursor: "s6t.live.40" });
    await settle();
    expect(reloaded).toEqual(["recordings of this chat", "recordings of another chat"]);
  });

  test("a resync reloads every view of every domain", async () => {
    const { reloaded } = follow("s6t.elsewhere.3");
    socket().open();
    const id = socket().sent[0]?.id;
    socket().message({ t: "resync", id, cursor: "s6t.live.40" });
    await settle();
    expect(new Set(reloaded)).toEqual(new Set(["sidebar", "files", ...AI_INVALIDATION_DOMAINS]));
  });

  test("an update of an older Core reloads every view, and the next one only its own", async () => {
    const { reloaded, states } = follow("s6t.live.10");
    socket().open();
    const id = socket().sent[0]?.id;
    for (const [cursor, domains] of [
      ["s6t.live.11", ["conversation-list"]],
      ["s6t.live.12", ["project-list", "project-detail", "project-context"]],
      // Recordings had a domain of their own on this channel.
      ["s6t.live.13", ["conversation-dictations"]],
    ] as const) {
      reloaded.length = 0;
      socket().message({ t: "event", id, cursor, data: { ...change(["conversation-list"]), projectId: null, domains } });
      await settle();
      expect(new Set(reloaded)).toEqual(new Set(["sidebar", "files", ...AI_INVALIDATION_DOMAINS]));
    }
    reloaded.length = 0;
    socket().message({ t: "event", id, cursor: "s6t.live.14", data: change(["conversation-list"]) });
    await settle();
    expect(reloaded).toEqual(["sidebar", "conversation-list"]);
    expect(states).not.toContain("failing");
    // The page went past the old updates: after a reconnect it does not ask for them again.
    await reconnect();
    expect(socket().sent.at(-1)?.after).toBe("s6t.live.14");
  });

  test("a page from before Projects went away reloads everything for an update of today", async () => {
    // What such a page checks an update against, as cloud-v0.102.0 has it.
    const released = AiInvalidationSchema.extend({
      projectId: AiResourceIdSchema.nullable(),
      domains: z
        .array(z.enum([...AI_INVALIDATION_DOMAINS, "conversation-dictations", "project-list", "project-detail", "project-context"]))
        .min(1),
    });
    const seen: string[] = [];
    const subscription = liveConnection("/api/ai/live").subscribe(
      "user",
      {},
      {
        cursor: "s6t.live.20",
        parse: (data) => released.parse(data),
        apply: async () => void seen.push("update"),
        resync: async () => void seen.push("everything"),
        unavailable: () => void seen.push("stopped"),
      },
    );
    cleanups.push(() => subscription.close());
    socket().open();
    const id = socket().sent[0]?.id;
    socket().message({ t: "event", id, cursor: "s6t.live.21", data: { ...change(["conversation-list"]), projectId: null } });
    await settle();
    expect(seen).toEqual(["update"]);
    socket().message({ t: "event", id, cursor: "s6t.live.22", data: change(["conversation-list"]) });
    await settle();
    expect(seen).toEqual(["update", "everything"]);
    await reconnect();
    expect(socket().sent.at(-1)?.after).toBe("s6t.live.22");
  });

  test("a failed reload is reported and tried again; an ended session stops the subscription", async () => {
    const hub = createAssistantLiveHub();
    let attempts = 0;
    hub.register({
      matches: () => true,
      invalidate: async () => {
        attempts += 1;
        if (attempts === 1) throw new Error("Core is restarting");
      },
    });
    const states: string[] = [];
    const subscription = followAssistantLive(hub, {
      cursor: "s6t.live.1",
      failing: (failing) => states.push(failing ? "failing" : "ok"),
      stopped: () => states.push("stopped"),
    });
    cleanups.push(() => subscription.close());
    socket().open();
    const id = socket().sent[0]?.id;
    socket().message({ t: "event", id, cursor: "s6t.live.2", data: change(["conversation-list"]) });
    await settle();
    expect(states).toEqual(["failing"]);
    await Bun.sleep(1_100);
    await settle();
    expect(attempts).toBe(2);
    expect(states).toEqual(["failing", "ok"]);

    socket().message({ t: "error", code: "login_required", message: "Sign in again to receive live updates." });
    socket().close(1008, "session_expired");
    await settle();
    expect(states).toEqual(["failing", "ok", "stopped"]);
  });
});
