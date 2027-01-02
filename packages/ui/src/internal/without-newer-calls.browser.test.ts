import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type { parts as Parts } from "../../test/without-newer-calls.client";

// Safari 15.4 lacks calls that the library needs. The browsers of the tests have them all, so here they are taken away
// before the script starts, and each part has to answer as it does with them.

declare const parts: typeof Parts;
type Checked = Element & { asked?: Element["checkVisibility"] };

let browser: Browser;
let script: string;
beforeAll(async () => {
  [script, browser] = await Promise.all([bundleV2Entry("without-newer-calls.client.ts", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

/** Takes away what Safari 15.4 lacks. A selector that it does not know throws there, and so it does here. */
const asSafari154 = () => {
  const supports = CSS.supports.bind(CSS);
  const unknown = /:popover-open|:modal/;
  CSS.supports = (...query: [string, string?]) => !unknown.test(query[0]) && Reflect.apply(supports, CSS, query);
  for (const prototype of [Element.prototype, Document.prototype])
    for (const name of ["matches", "closest", "querySelector", "querySelectorAll"]) {
      const real: unknown = Reflect.get(prototype, name);
      if (typeof real !== "function") continue;
      Reflect.set(prototype, name, function (this: unknown, selector: string) {
        if (unknown.test(selector)) throw new SyntaxError(`unknown selector ${selector}`);
        return Reflect.apply(real, this, [selector]);
      });
    }
  Object.defineProperty(Element.prototype, "asked", { value: Reflect.get(Element.prototype, "checkVisibility") });
  for (const name of ["showPopover", "hidePopover", "togglePopover", "attachInternals"])
    Reflect.deleteProperty(HTMLElement.prototype, name);
  Reflect.deleteProperty(Element.prototype, "checkVisibility");
  Reflect.deleteProperty(AbortSignal, "any");
};

const onPage = async (body: string, run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage();
  const errors = pageErrors(page);
  try {
    await page.setContent(`<!doctype html><html lang="en"><body>${body}</body></html>`);
    await page.evaluate(asSafari154);
    await page.addScriptTag({ content: script });
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

test("a popover opens and closes with its events, and the open one is found", async () => {
  // As the stylesheet has it where the browser dropped the rule for `:popover-open`.
  await onPage(`<style>#menu { display: none }</style><div id="menu">Menu</div>`, async (page) => {
    const seen = await page.evaluate(async () => {
      const menu = document.querySelector<HTMLElement>("#menu")!;
      const events: string[] = [];
      for (const name of ["beforetoggle", "toggle"])
        menu.addEventListener(name, (event) => events.push(`${name} ${Reflect.get(event, "oldState")} ${Reflect.get(event, "newState")}`));
      const state = () => [menu.matches(parts.POPOVER_OPEN), getComputedStyle(menu).display !== "none"];
      const toggled = () => new Promise((done) => menu.addEventListener("toggle", done, { once: true }));
      const states = [];
      for (const call of [parts.showPopover, parts.hidePopover]) {
        const event = toggled();
        call(menu);
        states.push(state());
        await event;
        // A second time changes nothing and says nothing.
        call(menu);
      }
      menu.addEventListener("beforetoggle", (event) => event.preventDefault(), { once: true });
      parts.showPopover(menu);
      states.push(state());
      parts.hidePopover(undefined);
      return { states, events };
    });
    expect(seen.states).toEqual([
      [true, true],
      [false, false],
      [false, false],
    ]);
    expect(seen.events).toEqual([
      "beforetoggle closed open",
      "toggle closed open",
      "beforetoggle open closed",
      "toggle open closed",
      "beforetoggle closed open",
    ]);
  });
});

test("an open dialog is found", async () => {
  await onPage(`<dialog>One</dialog><dialog id="open">Two</dialog>`, async (page) => {
    const found = await page.evaluate(() => {
      document.querySelector<HTMLDialogElement>("#open")!.showModal();
      return Array.from(document.querySelectorAll(`dialog${parts.MODAL}`), (dialog) => dialog.id);
    });
    expect(found).toEqual(["open"]);
  });
});

test("visible is what the browser itself calls visible", async () => {
  const body = `<p>Text</p><p hidden>Hidden</p><p style="visibility:hidden">Kept <b style="visibility:visible">shown</b></p>
    <div style="display:none"><i>Inside</i></div><div style="display:contents"><u>Contents</u></div><div style="height:0"></div>
    <p style="opacity:0">Clear</p><table><tr><td>Cell</td></tr></table><details><summary>Sum</summary></details>`;
  await onPage(body, async (page) => {
    const different = await page.evaluate(() =>
      [...document.body.querySelectorAll<Checked>("*")].flatMap((element) =>
        [undefined, { visibilityProperty: true }].flatMap((options) =>
          // An element without a box of its own, as with `display: contents`, is nothing that a person reaches.
          parts.isVisible(element, options) === element.asked!(options) ? [] : [`${element.outerHTML} ${JSON.stringify(options)}`],
        ),
      ),
    );
    expect(different).toEqual([]);
  });
});

test("the first signal that aborts ends the common one, with its reason", async () => {
  await onPage("", async (page) => {
    const seen = await page.evaluate(() => {
      const [one, two] = [new AbortController(), new AbortController()];
      const any = parts.anySignal([one.signal, two.signal]);
      const before = any.aborted;
      two.abort("two");
      one.abort("one");
      return [before, any.aborted, any.reason, parts.anySignal([one.signal, two.signal]).reason, parts.anySignal([]).aborted];
    });
    expect(seen).toEqual([false, true, "two", "one", false]);
  });
});

test("a field of an element stands in the data of its form once, and a disabled one does not", async () => {
  const body = `<form><x-a name="a"></x-a><x-a name="files"></x-a><fieldset disabled><x-a name="off"></x-a></fieldset></form>`;
  await onPage(body, async (page) => {
    const seen = await page.evaluate(() => {
      const [a, files, off] = Array.from(document.querySelectorAll<HTMLElement>("x-a"), (element) => parts.fieldInternals(element));
      const entries = new FormData();
      for (const name of ["1.txt", "2.txt"]) entries.append("files", new File(["x"], name));
      a!.setFormValue("old");
      a!.setFormValue("new");
      files!.setFormValue(entries);
      off!.setFormValue("off");
      a!.setValidity({ valueMissing: true }, "Missing");
      const missing = [a!.checkValidity(), a!.validity.valueMissing];
      a!.setValidity({});
      const data = [...new FormData(document.forms[0])].map(([name, value]) => [name, typeof value === "string" ? value : value.name]);
      return { data, missing, filled: a!.checkValidity() };
    });
    expect(seen).toEqual({
      data: [
        ["a", "new"],
        ["files", "1.txt"],
        ["files", "2.txt"],
      ],
      missing: [false, true],
      filled: true,
    });
  });
});
