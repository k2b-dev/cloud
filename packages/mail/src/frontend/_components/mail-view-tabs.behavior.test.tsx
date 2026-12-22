import { expect, test } from "bun:test";
import { delegateEvents, isServer, render } from "solid-js/web";
import { createDomTestHarness } from "../../../../ui/test/dom";

test.skipIf(isServer)("only a tab owns its unmodified click, even when a different link has the same address", async () => {
  const dom = createDomTestHarness();
  const [{ LocaleProvider }, { MailboxViewTabs }] = await Promise.all([import("@k2b/ui"), import("./MailWorkspaceHead")]);
  const opens: string[] = [];
  const href = "/app/mail/Box001?view=mine";
  delegateEvents(["click"], dom.document);
  const dispose = render(
    () => (
      <LocaleProvider locale="en">
        <MailboxViewTabs current="mine" items={[{ id: "mine", label: "Mine", href }]} onOpenHref={(next) => opens.push(next)} />
        <a href={href} data-unrelated>
          Other link
        </a>
      </LocaleProvider>
    ),
    dom.root,
  );
  const click = (target: Element, options: MouseEventInit = {}) => {
    const event = new MouseEvent("click", { bubbles: true, cancelable: true, ...options });
    target.dispatchEvent(event);
    return event.defaultPrevented;
  };
  try {
    const label = dom.root.querySelector("a.k2b-view-tabs__tab span")!;
    expect(click(label)).toBe(true);
    await Promise.resolve();
    expect(dom.document.documentElement.hasAttribute("data-nav-pending")).toBe(false);
    expect(opens).toEqual([href]);
    for (const modifiers of [{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { altKey: true }, { button: 1 }])
      expect(click(label, modifiers)).toBe(false);
    expect(click(dom.root.querySelector("a[data-unrelated]")!)).toBe(false);
    const prevented = new MouseEvent("click", { bubbles: true, cancelable: true });
    prevented.preventDefault();
    label.dispatchEvent(prevented);
    expect(opens).toEqual([href]);
  } finally {
    dispose();
    dom.cleanup();
  }
});
