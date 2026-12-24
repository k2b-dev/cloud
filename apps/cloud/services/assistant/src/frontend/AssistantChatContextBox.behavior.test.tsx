import { afterEach, expect, jest, test } from "bun:test";
import { createRoot, createSignal } from "solid-js";
import { render } from "solid-js/web";
import { createDomTestHarness } from "../../../../../../packages/ui/test/dom";
import type { AssistantChatContextGroup, AssistantChatContextSnapshot } from "../chat-context";
import { emptySidebarSnapshot, SIDEBAR_NOW, source, upload } from "./AssistantChatSidebar.fixture";

const bootstrap = createDomTestHarness();
const { LocaleProvider } = await import("@k2b/ui");
const { AssistantChatContextBox } = await import("./AssistantChatContextBox");
const { createChatPanel } = await import("./v2/ChatPanelV2");
bootstrap.cleanup();

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const stop of cleanup.splice(0).reverse()) stop();
});

const noop = () => undefined;
const alarms: AssistantChatContextGroup = {
  key: "wakeups",
  label: "Wecker",
  count: 1,
  unfold: true,
  rows: [{ key: "wakeup:w1", icon: "ti ti-alarm", title: "Lena Vogt wegen der Messe Köln anrufen", word: "21:17", wakeup: "w1" }],
};
// A chat without project, Skills, memories, results, or sources: before the alarm rings its only content is the alarm.
const beforeRing = emptySidebarSnapshot({ groups: [alarms] });
const afterRing = emptySidebarSnapshot({ groups: [] });

const mount = (initial: AssistantChatContextSnapshot) => {
  const dom = createDomTestHarness();
  cleanup.push(dom.cleanup);
  const [snapshot, setSnapshot] = createSignal<AssistantChatContextSnapshot | null>(initial);
  cleanup.push(
    render(
      () => (
        <LocaleProvider locale="de">
          <AssistantChatContextBox
            variant="island"
            state={{ snapshot, projectContext: () => null, error: () => undefined, refresh: async () => undefined }}
            actions={{ onOpen: noop, onJump: noop, onOpenAll: noop, onOpenSources: noop, onOpenContext: noop }}
            frozen={() => false}
          />
        </LocaleProvider>
      ),
      dom.root,
    ),
  );
  const box = () => ({
    empty:
      [...dom.root.querySelectorAll(".assistant-context-box .k2b-placeholder")]
        .map((state) => state.textContent)
        .find((text) => text === "Ergebnisse, Quellen und Automationen dieses Chats erscheinen hier.") ?? null,
    text: dom.root.querySelector(".assistant-context-box")?.textContent ?? "",
  });
  return { box, setSnapshot };
};

test("when the chat's only alarm rings, the box keeps its lines instead of falling back to the empty sentence", () => {
  const view = mount(beforeRing);
  expect(view.box().empty).toBeNull();
  expect(view.box().text).toContain("Lena Vogt wegen der Messe Köln anrufen");

  view.setSnapshot(afterRing);
  expect(view.box().empty).toBeNull();
  expect(view.box().text).not.toContain("Lena Vogt wegen der Messe Köln anrufen");
  expect(view.box().text).toContain("Secrets & Freigaben");
});

test("a reload shows what the chat holds now, and another chat starts from its own content", () => {
  expect(mount(afterRing).box().empty).not.toBeNull();

  const view = mount(beforeRing);
  view.setSnapshot(emptySidebarSnapshot({ chatId: "Other01" }));
  expect(view.box().empty).not.toBeNull();
});

test("a dictation is new once, even across refresh, focus and a held reading snapshot", () => {
  const dom = createDomTestHarness();
  cleanup.push(dom.cleanup);
  jest.useFakeTimers();
  const [snapshot, setSnapshot] = createSignal(emptySidebarSnapshot());
  const [frozen, setFrozen] = createSignal(false);
  try {
    const panel = createRoot((dispose) => {
      cleanup.push(dispose);
      return createChatPanel({
        state: { snapshot, projectContext: () => null, error: () => undefined, refresh: async () => undefined },
        project: () => null,
        frozen,
      });
    });
    const file = { ...upload("speech.wav", SIDEBAR_NOW, "audio/wav"), dictationRecordedAt: SIDEBAR_NOW };
    const refresh = (version: number) => setSnapshot(emptySidebarSnapshot({ files: [{ ...file, version }], fileCount: 1 }));
    refresh(1);
    const source = panel.source();
    expect(source).not.toBeNull();
    expect([...panel.fresh()]).toEqual(["file:speech.wav"]);
    jest.advanceTimersByTime(1800);
    refresh(2);
    expect(panel.source()).toBe(source);
    jest.advanceTimersByTime(450);
    expect(panel.fresh().size).toBe(0);
    setFrozen(true);
    refresh(3);
    expect(panel.pending()).toBe(0);
    setSnapshot(emptySidebarSnapshot({ files: [file, upload("other.pdf", SIDEBAR_NOW)], fileCount: 2 }));
    expect(panel.pending()).toBe(1);
    setFrozen(false);
    expect([...panel.fresh()]).toEqual(["file:other.pdf"]);
    setSnapshot(emptySidebarSnapshot({ chatId: "another" }));
    expect(panel.source()).not.toBe(source);
    expect(panel.fresh().size).toBe(0);
  } finally {
    jest.useRealTimers();
  }
});

test("the first file opens context once even when sources were already there", () => {
  const dom = createDomTestHarness();
  cleanup.push(dom.cleanup);
  const sources = [source("web", "https://example.org", "Quelle", SIDEBAR_NOW)];
  const [snapshot, setSnapshot] = createSignal(emptySidebarSnapshot({ sources, sourceCount: 1 }));
  let openings = 0;
  createRoot((dispose) => {
    cleanup.push(dispose);
    createChatPanel({
      state: { snapshot, projectContext: () => null, error: () => undefined, refresh: async () => undefined },
      project: () => null,
      frozen: () => false,
      onFirstFile: () => openings++,
    });
  });
  const withFiles = emptySidebarSnapshot({ files: [upload("first.wav", SIDEBAR_NOW, "audio/wav")], fileCount: 1 });
  expect(openings).toBe(0);
  setSnapshot(withFiles);
  expect(openings).toBe(1);
  setSnapshot({ ...withFiles });
  setSnapshot(emptySidebarSnapshot());
  setSnapshot({ ...withFiles, fileCount: 2 });
  expect(openings).toBe(1);
  setSnapshot({ ...withFiles, chatId: "already" });
  expect(openings).toBe(1);
  setSnapshot(emptySidebarSnapshot({ chatId: "next" }));
  setSnapshot({ ...withFiles, chatId: "next" });
  expect(openings).toBe(2);
});
