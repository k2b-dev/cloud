import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { createComponent } from "solid-js";
import { isServer, render } from "solid-js/web";
import { createDomTestHarness, type DomTestHarness } from "../../../../../../../../../packages/ui/test/dom";
import { notebooksWorkspace } from "../../../../lib/workspace-events";
import { presencePeerId } from "../../../lib/presence-peer";
import {
  NOTE_SOFT_NAVIGATED_EVENT,
  PRESENCE_EVENT,
  PRESENCE_RETRY_EVENT,
  PRESENCE_STATUS_EVENT,
  SYNC_STATE_REQUEST_EVENT,
} from "../detail/events";
import { WORKSPACE_EVENT, type WorkspaceEventDetail } from "./workspace-events";

class FakeWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 3;
  static instances: FakeWebSocket[] = [];

  readyState = FakeWebSocket.CONNECTING;
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event: { code: number; reason: string }) => void) | null = null;
  onerror: (() => void) | null = null;

  constructor(readonly url: string) {
    FakeWebSocket.instances.push(this);
  }

  send(data: string) {
    this.sent.push(data);
  }

  open() {
    this.readyState = FakeWebSocket.OPEN;
    this.onopen?.();
  }

  message(type: string, payload: unknown) {
    this.onmessage?.({ data: JSON.stringify({ type, payload }) });
  }

  close(code = 1000, reason = "") {
    if (this.readyState === FakeWebSocket.CLOSED) return;
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.({ code, reason });
  }
}

const NOTEBOOK_ID = "Book01";
const WS = notebooksWorkspace.wsType;

describe("WorkspaceEventBridge", () => {
  if (isServer) {
    test.skip("runs with browser conditions", () => {});
    return;
  }

  const originalWebSocket = globalThis.WebSocket;
  const originalSetTimeout = globalThis.setTimeout;
  const originalClearTimeout = globalThis.clearTimeout;
  let dom: DomTestHarness;
  let timers: Array<{ run: () => void; delay: number } | null>;
  let reload: ReturnType<typeof spyOn>;
  let random: ReturnType<typeof spyOn>;
  let clock: ReturnType<typeof spyOn>;
  let now: number;
  const disposers: Array<() => void> = [];

  beforeEach(() => {
    dom = createDomTestHarness();
    dom.window.sessionStorage.clear();
    reload = spyOn(dom.window.location, "reload").mockImplementation(() => {});
    random = spyOn(Math, "random").mockReturnValue(0);
    now = 1_000_000;
    clock = spyOn(Date, "now").mockImplementation(() => now);
    FakeWebSocket.instances = [];
    timers = [];
    (globalThis as unknown as { WebSocket: unknown }).WebSocket = FakeWebSocket;
    globalThis.setTimeout = ((run: () => void, delay = 0) => {
      timers.push({ run, delay });
      return timers.length;
    }) as unknown as typeof setTimeout;
    globalThis.clearTimeout = ((id: number) => {
      if (id > 0) timers[id - 1] = null;
    }) as typeof clearTimeout;
  });

  afterEach(() => {
    for (const dispose of disposers.splice(0)) dispose();
    reload.mockRestore();
    random.mockRestore();
    clock.mockRestore();
    (globalThis as unknown as { WebSocket: unknown }).WebSocket = originalWebSocket;
    globalThis.setTimeout = originalSetTimeout;
    globalThis.clearTimeout = originalClearTimeout;
    dom.cleanup();
  });

  const mount = async (initialNoteId: string | null = "Note01") => {
    const { default: WorkspaceEventBridge } = await import("./WorkspaceEventBridge.island");
    const host = dom.document.createElement("div");
    dom.root.append(host);
    disposers.push(
      render(
        () =>
          createComponent(WorkspaceEventBridge, {
            notebookId: NOTEBOOK_ID,
            appUrl: "http://localhost",
            initialCursor: null,
            initialNoteId,
          }),
        host,
      ),
    );
  };

  const latestSocket = () => {
    const socket = FakeWebSocket.instances.at(-1);
    if (!socket) throw new Error("No socket was opened");
    return socket;
  };

  const pendingReconnects = () => timers.filter((timer) => timer !== null && timer.delay >= 2_000);

  /** Runs the pending reconnect and returns the delay it waited for. */
  const runReconnect = () => {
    const pending = pendingReconnects();
    expect(pending).toHaveLength(1);
    const timer = pending[0]!;
    timers[timers.indexOf(timer)] = null;
    timer.run();
    return timer.delay;
  };

  const signInRequired = (socket: FakeWebSocket) => {
    socket.open();
    socket.message(WS.error, { notebookId: NOTEBOOK_ID, code: "LOGIN_REQUIRED", message: "Login required" });
  };

  const reloadAction = () => Array.from(dom.document.querySelectorAll("button")).find((button) => button.textContent?.trim() === "Reload");

  test("an opened reader watches presence and forwards only its current note, including late panel mounts", async () => {
    const seen: unknown[] = [];
    const listener = (event: Event) => seen.push((event as CustomEvent).detail);
    window.addEventListener(PRESENCE_EVENT, listener);
    try {
      await mount();
      const socket = latestSocket();
      socket.open();
      socket.message(WS.ready, { notebookId: NOTEBOOK_ID });
      expect(socket.sent.map((raw) => JSON.parse(raw))).toContainEqual({
        type: "notes.workspace.presence.watch",
        payload: { noteId: "Note01", presencePeerId: presencePeerId() },
      });
      const participants = [
        {
          userId: "11111111-1111-4111-8111-111111111111",
          displayName: "Reader",
          avatarHash: null,
          color: "#123456",
          peerCount: 1,
          joinedAt: "2026-10-31T12:00:00.000Z",
        },
      ];
      socket.message("notes.presence.snapshot", { noteId: "Note01", participants });
      expect(seen.at(-1)).toEqual(participants);
      window.dispatchEvent(new CustomEvent(SYNC_STATE_REQUEST_EVENT));
      expect(seen.slice(-2)).toEqual([participants, participants]);
      window.dispatchEvent(new CustomEvent(NOTE_SOFT_NAVIGATED_EVENT, { detail: { noteId: "Note02" } }));
      expect(JSON.parse(socket.sent.at(-1)!)).toMatchObject({ type: "notes.workspace.presence.watch", payload: { noteId: "Note02" } });
      expect(seen.at(-1)).toEqual([]);
      socket.message("notes.presence.changed", { noteId: "Note01", participants });
      expect(seen.at(-1)).toEqual([]);
      socket.message("notes.presence.changed", { noteId: "Note02", participants });
      expect(seen.at(-1)).toEqual(participants);
      socket.close(1006);
      expect(seen.at(-1)).toEqual([]);
      runReconnect();
      latestSocket().open();
      latestSocket().message(WS.ready, { notebookId: NOTEBOOK_ID });
      expect(JSON.parse(latestSocket().sent.at(-1)!)).toMatchObject({ payload: { noteId: "Note02" } });
      // A callback queued on the previous connection cannot restore stale people.
      socket.message("notes.presence.changed", { noteId: "Note02", participants });
      expect(seen.at(-1)).toEqual([]);
    } finally {
      window.removeEventListener(PRESENCE_EVENT, listener);
    }
  });

  test("a delayed close from an unmounted bridge cannot clear the new page's participants", async () => {
    const seen: unknown[] = [];
    const listener = (event: Event) => seen.push((event as CustomEvent).detail);
    window.addEventListener(PRESENCE_EVENT, listener);
    try {
      await mount();
      const oldSocket = latestSocket();
      oldSocket.open();
      const delayedClose = oldSocket.onclose;
      oldSocket.onclose = null;
      for (const dispose of disposers.splice(0)) dispose();
      await mount();
      latestSocket().open();
      latestSocket().message(WS.ready, { notebookId: NOTEBOOK_ID });
      const participants = [
        {
          userId: "11111111-1111-4111-8111-111111111111",
          displayName: "Reader",
          color: "#123456",
          peerCount: 1,
          joinedAt: "2026-10-31T12:00:00.000Z",
        },
      ];
      latestSocket().message("notes.presence.snapshot", { noteId: "Note01", participants });
      expect(seen.at(-1)).toEqual(participants);
      delayedClose?.({ code: 1000, reason: "" });
      expect(seen.at(-1)).toEqual(participants);
      expect(pendingReconnects()).toHaveLength(0);
    } finally {
      window.removeEventListener(PRESENCE_EVENT, listener);
    }
  });

  test("recentering a graph does not open a reader presence watch", async () => {
    await mount(null);
    const socket = latestSocket();
    socket.open();
    socket.message(WS.ready, { notebookId: NOTEBOOK_ID });
    const initial = [...socket.sent];
    window.dispatchEvent(new CustomEvent(NOTE_SOFT_NAVIGATED_EVENT, { detail: { noteId: "Note02" } }));
    expect(socket.sent).toEqual(initial);
    expect(JSON.parse(socket.sent.at(-1)!)).toMatchObject({ type: "notes.workspace.presence.watch", payload: { noteId: null } });
  });

  test("presence reports connecting, live, and down, and Try again reconnects or watches again at once", async () => {
    const statuses: string[] = [];
    const listener = (event: Event) => statuses.push((event as CustomEvent<{ status: string }>).detail.status);
    window.addEventListener(PRESENCE_STATUS_EVENT, listener);
    try {
      await mount();
      const socket = latestSocket();
      socket.open();
      socket.message(WS.ready, { notebookId: NOTEBOOK_ID });
      socket.message("notes.presence.snapshot", { noteId: "Note01", participants: [] });
      expect(statuses.at(-1)).toBe("live");
      // One quick reconnect is routine; a second failure is an outage.
      socket.close(1006);
      expect(statuses.at(-1)).toBe("connecting");
      runReconnect();
      latestSocket().close(1006);
      expect(statuses.at(-1)).toBe("down");
      const before = FakeWebSocket.instances.length;
      window.dispatchEvent(new CustomEvent(PRESENCE_RETRY_EVENT));
      expect(FakeWebSocket.instances.length).toBe(before + 1);
      expect(pendingReconnects()).toHaveLength(0);
      expect(statuses.at(-1)).toBe("connecting");
      // A refused note sends no list, so the panel stops waiting; Try again asks for the note again.
      const retried = latestSocket();
      retried.open();
      retried.message(WS.ready, { notebookId: NOTEBOOK_ID });
      retried.message(WS.error, { noteId: "Note01", code: "ACCESS_DENIED", message: "Access denied" });
      expect(statuses.at(-1)).toBe("down");
      const sent = retried.sent.length;
      window.dispatchEvent(new CustomEvent(PRESENCE_RETRY_EVENT));
      expect(JSON.parse(retried.sent.at(-1)!)).toMatchObject({ type: "notes.workspace.presence.watch", payload: { noteId: "Note01" } });
      expect(retried.sent.length).toBe(sent + 1);
      expect(statuses.at(-1)).toBe("connecting");
    } finally {
      window.removeEventListener(PRESENCE_STATUS_EVENT, listener);
    }
  });

  test("a failed opened-note watch leaves the workspace connected without reloading", async () => {
    await mount();
    const socket = latestSocket();
    socket.open();
    socket.message(WS.ready, { notebookId: NOTEBOOK_ID });
    socket.message(WS.error, { noteId: "Note01", code: "ACCESS_DENIED", message: "Access denied" });
    expect(socket.readyState).toBe(FakeWebSocket.OPEN);
    expect(reload).not.toHaveBeenCalled();
    expect(pendingReconnects()).toHaveLength(0);
  });

  test("a sign-in failure reloads once and then offers a manual reload instead of looping", async () => {
    await mount();
    signInRequired(latestSocket());

    expect(reload).toHaveBeenCalledTimes(1);
    expect(pendingReconnects()).toHaveLength(0);

    // The reloaded page is still signed in, but its live socket is rejected
    // again, so a sign-in link would only lead back here.
    for (const dispose of disposers.splice(0)) dispose();
    await mount();
    signInRequired(latestSocket());

    expect(reload).toHaveBeenCalledTimes(1);
    expect(pendingReconnects()).toHaveLength(0);
    expect(FakeWebSocket.instances).toHaveLength(2);
    expect(dom.document.querySelector('a[href^="/auth/login"]')).toBeNull();
    expect(reloadAction()).toBeDefined();
  });

  test("repeated connection failures wait longer each time", async () => {
    await mount();
    const delays: number[] = [];
    for (let attempt = 0; attempt < 5; attempt += 1) {
      latestSocket().close(1006);
      delays.push(runReconnect());
    }

    expect(delays).toEqual([2_000, 4_000, 8_000, 16_000, 30_000]);
    expect(reload).not.toHaveBeenCalled();
  });

  test("a stream that fails right after the server accepts it reconnects with backoff instead of reloading", async () => {
    await mount();
    const delays: number[] = [];
    for (let attempt = 0; attempt < 3; attempt += 1) {
      // The server confirms the subscription before it reads the event stream.
      latestSocket().open();
      latestSocket().message(WS.ready, { notebookId: NOTEBOOK_ID });
      latestSocket().message(WS.error, { notebookId: NOTEBOOK_ID, code: "INTERNAL_ERROR", message: "Stream failed" });
      delays.push(runReconnect());
    }

    expect(delays).toEqual([2_000, 4_000, 8_000]);
    expect(reload).not.toHaveBeenCalled();
  });

  test("a subscription that stayed up resets the backoff", async () => {
    await mount();
    latestSocket().close(1006);
    runReconnect();
    latestSocket().close(1006);
    expect(runReconnect()).toBe(4_000);

    latestSocket().open();
    latestSocket().message(WS.ready, { notebookId: NOTEBOOK_ID });
    now += 30_000;
    latestSocket().close(1006);

    expect(runReconnect()).toBe(2_000);
  });

  test("a failed covering read cannot be skipped by an already queued later event", async () => {
    await mount();
    const socket = latestSocket();
    socket.open();
    socket.message(WS.ready, { notebookId: NOTEBOOK_ID });
    const failedRead = Promise.withResolvers<void>();
    const dispatched: string[] = [];
    const cover = (raw: Event) => {
      const detail = (raw as CustomEvent<WorkspaceEventDetail>).detail;
      dispatched.push(detail.cursor!);
      detail.cover(detail.cursor === "failed" ? failedRead.promise : Promise.resolve());
    };
    const hint = (cursor: string) =>
      socket.message(WS.event, {
        notebookId: NOTEBOOK_ID,
        cursor,
        event: { v: 1, type: "note.updated", notebookId: NOTEBOOK_ID, note: { id: "Note01" } },
      });
    const settle = async () => {
      for (let turn = 0; turn < 20; turn++) await Promise.resolve();
    };
    window.addEventListener(WORKSPACE_EVENT, cover);
    try {
      hint("covered");
      await settle();
      hint("failed");
      hint("later");
      await settle();
      failedRead.reject(new Error("Saved-text read failed after its retries"));
      await settle();
      expect(socket.readyState).toBe(FakeWebSocket.CLOSED);
      expect(dispatched).toEqual(["covered", "failed"]);
      runReconnect();
      const reconnected = latestSocket();
      reconnected.open();
      expect(JSON.parse(reconnected.sent[0]!)).toMatchObject({ payload: { fromCursor: "covered" } });
    } finally {
      window.removeEventListener(WORKSPACE_EVENT, cover);
    }
  });

  test("lost access reloads once, then offers a manual reload", async () => {
    await mount();
    latestSocket().close(1008, "ACCESS_REVOKED");
    expect(reload).toHaveBeenCalledTimes(1);

    for (const dispose of disposers.splice(0)) dispose();
    await mount();
    latestSocket().open();
    latestSocket().message(WS.revoked, { notebookId: NOTEBOOK_ID, code: "ACCESS_REVOKED", message: "Access revoked" });

    expect(reload).toHaveBeenCalledTimes(1);
    expect(pendingReconnects()).toHaveLength(0);
    const action = reloadAction();
    expect(action).toBeDefined();
    action?.click();
    expect(reload).toHaveBeenCalledTimes(2);
  });
});
