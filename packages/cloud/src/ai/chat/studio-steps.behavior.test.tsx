import { afterAll, beforeAll, expect, test } from "bun:test";
import { createComponent, createSignal } from "solid-js";
import { isServer, render } from "solid-js/web";
import { createDomTestHarness } from "../../../../ui/test/dom";
import type { AiTurnBlock } from "../protocol";

const open = (details: HTMLDetailsElement) => {
  details.open = true;
  details.dispatchEvent(new Event("toggle"));
};

// Solid delegates clicks to the document that was current when the views loaded, so all tests share one document.
let dom: ReturnType<typeof createDomTestHarness> | undefined;
afterAll(() => dom?.cleanup());
// The opened work loads its code on demand in the browser. Load it once before the tests, with time for a cold
// transpile, so a toggle shows its rows at once.
beforeAll(async () => {
  if (isServer) return;
  dom ??= createDomTestHarness();
  await (await import("#chat-work-list")).preloadAiWorkSteps();
}, 30_000);

const mount = async (blocks: () => AiTurnBlock[], options: { locale?: string; opened?: string[] } = {}) => {
  dom ??= createDomTestHarness();
  const root = dom.root.appendChild(document.createElement("div"));
  const { AiTurnView } = await import("./turn-view");
  const { layoutAiTurn } = await import("./turn-layout");
  const { createAiToolDisclosureState } = await import("./tool-disclosure");
  const { AiChatActionsProvider } = await import("./message-actions");
  const { LocaleProvider } = await import("@k2b/ui");
  const disclosureState = createAiToolDisclosureState();
  const dispose = render(
    () =>
      createComponent(LocaleProvider, {
        locale: options.locale ?? "en",
        get children() {
          return createComponent(AiChatActionsProvider, {
            actions: {
              fileUrl: (path: string) => `/files?path=${encodeURIComponent(path)}`,
              onOpenFile: (path: string) => void options.opened?.push(path),
            },
            get children() {
              return createComponent(AiTurnView, {
                segment: () => ({
                  id: "ai-turn:turn:start",
                  turnId: "turn",
                  phase: "running",
                  layout: layoutAiTurn(blocks(), { phase: "running" }),
                  earlier: false,
                  duration: () => null,
                }),
                disclosureState,
              });
            },
          });
        },
      }),
    root,
  );
  const work = root.querySelector("details")!;
  open(work);
  return {
    work,
    cleanup: () => {
      dispose();
      root.remove();
    },
  };
};

if (isServer) test.skip("requires browser conditions and DOM transform", () => {});
else {
  test("a check's outcome replaces its running state in the same row, in words and with its own icon", async () => {
    const check = { id: "tool-check", kind: "tool" as const, callId: "check", name: "code_check", args: { codeId: "c_1234" } };
    const diagnostic = (line: number) => ({ code: "TS2339", message: "Property does not exist.", file: "code.ts", line, column: 1 });
    const [blocks, setBlocks] = createSignal<AiTurnBlock[]>([{ ...check, status: "running" }]);
    const view = await mount(blocks, { locale: "de" });
    try {
      const row = view.work.querySelector(".ai-turn-steps details")!;
      expect(row.querySelector("strong")!.textContent).toBe("Prüft");
      expect(row.querySelector("small")).toBeNull();

      setBlocks([
        {
          ...check,
          status: "completed",
          result: { version: 1, result: { ok: false, diagnostics: [diagnostic(3), diagnostic(9)] }, manifest: null, permissions: [] },
        },
      ]);
      expect(view.work.querySelector(".ai-turn-steps details")).toBe(row);
      expect(row.querySelector("small")!.textContent).toBe("2 Befunde");
      expect(row.querySelector(".ti-alert-triangle")).not.toBeNull();

      setBlocks([
        {
          ...check,
          callId: "check",
          status: "completed",
          result: { version: 1, result: { ok: true, diagnostics: [] }, manifest: null, permissions: [] },
        },
      ]);
      expect(row.querySelector("small")!.textContent).toBe("erfolgreich");
      expect(row.querySelector(".ti-circle-check")).not.toBeNull();
      expect(row.querySelector(".ti-alert-triangle")).toBeNull();
    } finally {
      view.cleanup();
    }
  });

  // The second path is one of a stored call for a file of a former Project, which the chat does not have.
  test.each(["/checks/3f9a/phone.png", "/project/fotos/phone.png"])(
    "the thumbnail of %s opens the chat file and keeps its box when the image fails",
    async (path) => {
      const opened: string[] = [];
      const viewed: AiTurnBlock = {
        // The session remembers an opened step by its id, so every case has its own.
        id: `tool-view-${path}`,
        kind: "tool",
        callId: `view-${path}`,
        name: "view_image",
        args: { path },
        status: "completed",
        result: { path, mediaType: "image/png", description: "The phone view of the budget app." },
      };
      const view = await mount(() => [viewed], { opened });
      try {
        const step = view.work.querySelector<HTMLDetailsElement>(".ai-turn-steps details")!;
        expect(step.querySelector("img")).toBeNull();
        open(step);
        const thumbnail = step.querySelector<HTMLButtonElement>("button.ai-step-image")!;
        expect(thumbnail.getAttribute("aria-label")).toBe("Open image phone.png");
        const image = thumbnail.querySelector("img")!;
        expect(image.getAttribute("src")).toBe(`/files?path=${encodeURIComponent(path)}`);
        expect(image.getAttribute("alt")).toBe("The phone view of the budget app.");
        expect(image.getAttribute("loading")).toBe("lazy");

        thumbnail.click();
        expect(opened).toEqual([path]);

        image.dispatchEvent(new Event("error"));
        expect(step.querySelector("button.ai-step-image")).toBe(thumbnail);
        expect(thumbnail.querySelector("img")).toBeNull();
        expect(thumbnail.querySelector(".ti-photo-off")).not.toBeNull();
      } finally {
        view.cleanup();
      }
    },
  );
}
