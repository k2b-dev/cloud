import { expect, test } from "bun:test";
import { isServer, render } from "solid-js/web";
import { createDomTestHarness } from "../../../../ui/test/dom";
import { hasAppActions } from "../../browser/app-actions";
import type { ViewFormReply } from "../../contracts/view-forms";
import type { AiTurnBlock } from "../protocol";

const domTest = isServer ? test.skip : test;
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const block = (): Extract<AiTurnBlock, { kind: "tool" }> => ({
  id: "source",
  kind: "tool",
  callId: "source-call",
  name: "art.edit",
  status: "completed",
  form: { state: "open" },
  presentation: { kind: "capability", appId: "art", appName: "Art", appIcon: "ti ti-box", title: "Edit", capabilityKind: "query" },
  view: {
    version: 1,
    blocks: [
      {
        kind: "Form",
        id: "item",
        title: "Edit item",
        submit: "Save",
        then: { query: "art.query.inspect" },
        fields: [{ kind: "text", name: "title", label: "Title", required: true, value: "Old" }],
      },
    ],
  },
});

domTest("the chat's real form submits through its host, preserves failed input and holds PWA reloads while editing", async () => {
  const dom = createDomTestHarness();
  const originalCss = Object.getOwnPropertyDescriptor(globalThis, "CSS");
  Object.defineProperty(globalThis, "CSS", { configurable: true, value: dom.window.CSS });
  dom.window.location.href = "http://localhost/pwa/assistant";
  const { LocaleProvider } = await import("@k2b/ui");
  const { AiChatActionsProvider } = await import("./message-actions");
  const { CapabilityViewBlock } = await import("./capability-view");
  await (await import("#view-form")).preloadViewForm();
  const sent: unknown[] = [];
  let result: ViewFormReply = { status: "invalid", errors: { title: "required" } };
  const dispose = render(
    () => (
      <LocaleProvider locale="en">
        <AiChatActionsProvider
          actions={{
            onForm: async (request, blockId, values) => {
              sent.push({ request, blockId, values });
              return result;
            },
          }}
        >
          <CapabilityViewBlock block={block()} turnId="Trn234" live={false} />
        </AiChatActionsProvider>
      </LocaleProvider>
    ),
    dom.root,
  );
  try {
    const input = dom.root.querySelector<HTMLInputElement>("input")!;
    expect(dom.root.querySelector("[data-chat-approval]")).toBeNull();
    input.focus();
    input.value = "New";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await tick();
    expect(hasAppActions()).toBe(true);
    dom.root.querySelector<HTMLFormElement>("form")!.requestSubmit();
    await tick();
    expect(sent).toEqual([{ request: { turnId: "Trn234", toolCallId: "source-call" }, blockId: "item", values: { title: "New" } }]);
    expect(input.value).toBe("New");
    expect(dom.root.querySelector("[role=alert]")?.textContent).toBeTruthy();
    result = { status: "done" };
    dom.root.querySelector<HTMLFormElement>("form")!.requestSubmit();
    await tick();
    expect(sent).toHaveLength(2);
    expect(dom.root.querySelector("form")?.getAttribute("data-state")).toBe("done");
  } finally {
    dispose();
    expect(hasAppActions()).toBe(false);
    if (originalCss) Object.defineProperty(globalThis, "CSS", originalCss);
    else Reflect.deleteProperty(globalThis, "CSS");
    await dom.cleanup();
  }
});

domTest.each(["answered", "superseded"] as const)(
  "a reloaded %s chat form is read-only and an answer shows the actual saved values",
  async (state) => {
    const dom = createDomTestHarness();
    const { LocaleProvider } = await import("@k2b/ui");
    const { AiChatActionsProvider } = await import("./message-actions");
    const { CapabilityViewBlock } = await import("./capability-view");
    await (await import("#view-form")).preloadViewForm();
    const source = block();
    source.form = { state, values: { title: "Submitted" } };
    let sent = false;
    const dispose = render(
      () => (
        <LocaleProvider locale="en">
          <AiChatActionsProvider
            actions={{
              onForm: async () => {
                sent = true;
                return { status: "done" };
              },
            }}
          >
            <CapabilityViewBlock block={source} turnId="Trn234" live={false} />
          </AiChatActionsProvider>
        </LocaleProvider>
      ),
      dom.root,
    );
    try {
      expect(dom.root.querySelector("form")?.getAttribute("data-state")).toBe(state);
      const input = dom.root.querySelector<HTMLInputElement>("input")!;
      expect(input.disabled).toBe(true);
      expect(input.value).toBe(state === "answered" ? "Submitted" : "Old");
      expect(dom.root.querySelector("button[type=submit]")).toBeNull();
      expect(sent).toBe(false);
    } finally {
      dispose();
      await dom.cleanup();
    }
  },
);
