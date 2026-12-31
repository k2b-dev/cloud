import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, jest, setSystemTime, spyOn, test } from "bun:test";
import { createComponent } from "solid-js";
import { isServer, render } from "solid-js/web";
import { createDomTestHarness, type DomTestHarness } from "../../../../../../../../../packages/ui/test/dom";
import {
  DETAIL_PANEL_STATE_EVENT,
  DETAIL_PANEL_TOGGLE_EVENT,
  EDITOR_COPY_EVENT,
  EDITOR_DOWNLOAD_EVENT,
  NOTE_ACTION_EVENT,
  RECONNECT_EVENT,
  SYNC_STATE_EVENT,
} from "./events";

/** Waits for a condition; the test's own timeout bounds it. */
const until = async (predicate: () => boolean) => {
  while (!predicate()) await Bun.sleep(10);
};

describe("the note details on v2: recovery and the menu's actions", () => {
  if (isServer) {
    test.skip("runs with browser export conditions", () => {});
    return;
  }
  let dom: DomTestHarness;
  let Panel: typeof import("./NoteDetails").default;
  let LocaleProvider: typeof import("@k2b/ui").LocaleProvider;
  beforeAll(async () => {
    dom = createDomTestHarness();
    ({ LocaleProvider } = await import("@k2b/ui"));
    ({ default: Panel } = await import("./NoteDetails"));
  }, 30_000);
  beforeEach(() => {
    setSystemTime(new Date("2026-10-16T19:30:00.000Z"));
  });
  afterEach(() => {
    jest.useRealTimers();
    setSystemTime();
  });
  afterAll(() => dom.cleanup());

  const renderPanel = (initiallyOpen = true) =>
    render(
      () =>
        createComponent(LocaleProvider, {
          locale: "de",
          get children() {
            return createComponent(Panel, {
              mode: "edit",
              initiallyOpen,
              attachments: [],
              tags: [],
              namedBlocks: [],
              notebookId: "Book01",
              noteId: "Note01",
              noteTitle: "Plan",
              contentMd: "# Plan",
              lockedAt: null,
              historyIncomplete: false,
              isLocked: false,
              canWrite: true,
              currentUserId: "me",
              dateConfig: { locale: "de", timeZone: "UTC" },
            });
          },
        }),
      dom.root,
    );
  const button = (label: string) =>
    [...dom.root.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.textContent?.trim() === label);
  const offlineNotice = () => button("Erneut verbinden") ?? null;
  const pane = () => dom.root.querySelector('[data-k2-part="Pane"]');

  test("the toggle opens and closes the pane and tells the workspace its state", async () => {
    const states: boolean[] = [];
    const onState = (event: Event) => {
      if (event instanceof CustomEvent) states.push(event.detail.isOpen);
    };
    window.addEventListener(DETAIL_PANEL_STATE_EVENT, onState);
    const dispose = renderPanel(false);
    try {
      expect(pane()).toBeNull();
      window.dispatchEvent(new CustomEvent(DETAIL_PANEL_TOGGLE_EVENT));
      await until(() => pane() !== null);
      [...dom.root.querySelectorAll<HTMLButtonElement>('button[aria-label="Notizdetails schließen"]')][0]!.click();
      await until(() => pane() === null);
      expect(states).toEqual([false, true, false]);
    } finally {
      dispose();
      window.removeEventListener(DETAIL_PANEL_STATE_EVENT, onState);
    }
  });

  test("a manual reconnect becomes available again after five seconds without a connected event", async () => {
    const dispose = renderPanel();
    let attempts = 0;
    const onReconnect = () => {
      attempts++;
    };
    window.addEventListener(RECONNECT_EVENT, onReconnect);
    try {
      window.dispatchEvent(new CustomEvent(SYNC_STATE_EVENT, { detail: { connected: false, lastSavedAt: null } }));
      const reconnect = () => button("Erneut verbinden")!;
      jest.useFakeTimers();
      reconnect().click();
      expect(attempts).toBe(1);
      expect(reconnect().disabled).toBe(true);
      jest.advanceTimersByTime(4_999);
      expect(reconnect().disabled).toBe(true);
      jest.advanceTimersByTime(1);
      expect(reconnect().disabled).toBe(false);
      expect(offlineNotice()).not.toBeNull();
      reconnect().click();
      expect(attempts).toBe(2);
    } finally {
      dispose();
      window.removeEventListener(RECONNECT_EVENT, onReconnect);
    }
  });

  test("an ended session does not promise a resend or offer a reconnect that cannot work", async () => {
    const dispose = renderPanel();
    try {
      window.dispatchEvent(new CustomEvent(SYNC_STATE_EVENT, { detail: { connected: false, lastSavedAt: null, ended: true } }));
      await Bun.sleep(0);
      // The editor's own recovery bar owns this case.
      expect(offlineNotice()).toBeNull();
      expect(button("Erneut verbinden")).toBeUndefined();
      window.dispatchEvent(new CustomEvent(SYNC_STATE_EVENT, { detail: { connected: false, lastSavedAt: null } }));
      await Bun.sleep(0);
      expect(offlineNotice()).not.toBeNull();
    } finally {
      dispose();
    }
  });

  test("copying and saving the text use the editor's text, and the saved one while no editor takes the request", async () => {
    const { clipboard, files } = await import("@k2b/stdlib/browser");
    const copied = spyOn(clipboard, "copy").mockResolvedValue(undefined);
    const downloaded = spyOn(files, "downloadFileFromContent").mockImplementation(() => {});
    const ask = (action: string) => window.dispatchEvent(new CustomEvent(NOTE_ACTION_EVENT, { detail: { action } }));
    const take = (event: Event) => event.preventDefault();
    const dispose = renderPanel(false);
    try {
      ask("copy");
      ask("markdown");
      expect(copied.mock.calls).toEqual([["# Plan"]]);
      expect(downloaded.mock.calls).toEqual([["# Plan", "Plan.md", "text/markdown"]]);
      // a running editor takes the request and answers with its own text
      window.addEventListener(EDITOR_COPY_EVENT, take);
      window.addEventListener(EDITOR_DOWNLOAD_EVENT, take);
      ask("copy");
      ask("markdown");
      expect(copied).toHaveBeenCalledTimes(1);
      expect(downloaded).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener(EDITOR_COPY_EVENT, take);
      window.removeEventListener(EDITOR_DOWNLOAD_EVENT, take);
      dispose();
      copied.mockRestore();
      downloaded.mockRestore();
    }
  });
});
