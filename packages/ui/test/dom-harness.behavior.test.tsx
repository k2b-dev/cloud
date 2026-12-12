import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { isServer, render } from "solid-js/web";
import { createDomTestHarness, type DomTestHarness } from "./dom";

// The shared test DOM stands in for a browser in every app's behavior tests. A shared primitive may read a browser
// global while it renders (a v2 menu asks `matchMedia` whether the window is the phone), so the harness provides
// the globals a browser always has, without each test setting them.
if (isServer) test.skip("requires browser conditions", () => {});
else
  describe("the shared test DOM", () => {
    let dom: DomTestHarness;
    let dispose: (() => void) | undefined;

    beforeEach(() => {
      dom = createDomTestHarness();
    });
    afterEach(() => {
      dispose?.();
      dispose = undefined;
      dom.cleanup();
    });

    test("provides matchMedia, which follows the window's width", () => {
      expect(typeof matchMedia).toBe("function");
      dom.window.happyDOM.setWindowSize({ width: 1440, height: 900 });
      expect(matchMedia("not all and (min-width: 1024px)").matches).toBe(false);
      dom.window.happyDOM.setWindowSize({ width: 390, height: 844 });
      expect(matchMedia("not all and (min-width: 1024px)").matches).toBe(true);
    });

    test("renders a v2 menu, which asks for the phone on its first render", async () => {
      const { Menu } = await import("../src/v2");
      dispose = render(() => <Menu label="Weitere Aktionen" items={[{ label: "Umbenennen", onClick: () => {} }]} />, dom.root);
      expect(dom.root.querySelector('button[aria-label="Weitere Aktionen"]')).not.toBeNull();
    });

    for (const drain of [false, true]) {
      test(`a closed SDK question ${drain ? "drains its focus timers before teardown" : "fails teardown with pending focus timers"}`, async () => {
        const { createQuestion } = await import("../src/v2/behavior/overlays");
        const question = createQuestion<void>();
        dispose = render(() => {
          const dialog = question.useDialog();
          return (
            <>
              <button type="button">Opener</button>
              <dialog.Popup>
                <dialog.Title>Confirm</dialog.Title>
                <dialog.Close value="confirm">Yes</dialog.Close>
              </dialog.Popup>
            </>
          );
        }, dom.root);
        dom.root.querySelector<HTMLButtonElement>("button")!.focus();
        const answer = question.ask(undefined);
        dom.document.querySelector<HTMLButtonElement>('[role="alertdialog"] button')!.click();
        expect(await answer).toBe(true);
        dispose();
        dispose = undefined;
        if (drain) {
          await dom.settlePopupTimers();
          await dom.cleanup();
        } else expect(() => dom.cleanup()).toThrow("pending popup timer");
        expect(globalThis.document).toBeUndefined();
      });
    }
  });
